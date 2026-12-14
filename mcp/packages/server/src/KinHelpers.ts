/**
 * A design library put in front of every snippet Kin runs, so a design is a few readable
 * calls instead of low-level shape code. It takes care of the parts the model most often
 * gets wrong (where a new board goes, positions inside a board, fonts and text sizing)
 * and gives it the decorative vocabulary of a premium template: gradients, hard shadows,
 * starbursts, sparkles, blobs, waves, scalloped and arched frames, stripes, halftone dots,
 * rings, confetti, bunting, pills and photo frames.
 *
 * Positions given to the helpers are relative to the parent board. Colours are hex
 * strings. Every helper returns the shape it made (pill returns { box, label }).
 *
 * The code is a plain string (it runs inside the plugin), so it must not contain a
 * backtick or a dollar sign followed by a brace.
 */
export const KIN_HELPERS = String.raw`
const kin = (() => {
    // A colour, a list of colours (a gradient) or a gradient description.
    const paint = (fill, opacity, angle) => {
        if (fill == null || fill === "none") return [];
        if (typeof fill === "string") return [{ fillColor: fill, fillOpacity: opacity ?? 1 }];
        const colors = Array.isArray(fill) ? fill : fill.colors;
        const deg = ((Array.isArray(fill) ? angle : fill.angle) ?? 180) * Math.PI / 180;
        const radial = !Array.isArray(fill) && fill.type === "radial";
        const dx = Math.sin(deg) / 2, dy = -Math.cos(deg) / 2;
        return [{
            fillOpacity: opacity ?? 1,
            fillColorGradient: {
                type: radial ? "radial" : "linear",
                startX: radial ? 0.5 : 0.5 - dx, startY: radial ? 0.5 : 0.5 - dy,
                endX: radial ? 1 : 0.5 + dx, endY: radial ? 0.5 : 0.5 + dy,
                width: 1,
                stops: colors.map((c, i) => ({
                    color: typeof c === "string" ? c : c.color,
                    opacity: typeof c === "string" ? 1 : c.opacity ?? 1,
                    offset: colors.length > 1 ? i / (colors.length - 1) : 0,
                })),
            },
        }];
    };
    // "hard" (offset, no blur), "soft" (blurred) or { x, y, blur, color, opacity }.
    const shadowOf = (s) => {
        if (!s) return [];
        const preset = s === "hard" ? { x: 6, y: 6, blur: 0, color: "#000000", opacity: 1 }
            : s === "soft" ? { x: 0, y: 12, blur: 32, color: "#000000", opacity: 0.18 } : s;
        return [{ style: "drop-shadow", offsetX: preset.x ?? 0, offsetY: preset.y ?? 6, blur: preset.blur ?? 0,
            spread: preset.spread ?? 0, color: { color: preset.color ?? "#000000", opacity: preset.opacity ?? 1 } }];
    };
    const finish = (shape, o) => {
        if (o.opacity != null) shape.opacity = o.opacity;
        if (o.shadow) shape.shadows = shadowOf(o.shadow);
        if (o.rotation) shape.rotation = o.rotation;
        if (o.name) shape.name = o.name;
        return shape;
    };
    const place = (parent, shape, o) => {
        parent.appendChild(shape);
        shape.x = parent.x + (o.x ?? 0);
        shape.y = parent.y + (o.y ?? 0);
        return finish(shape, o);
    };
    const strokeOf = (o) => o.stroke
        ? [{ strokeColor: o.stroke, strokeWidth: o.strokeWidth ?? 1, strokeAlignment: o.strokeAlign ?? "inner", strokeOpacity: 1,
             ...(o.dashed ? { strokeStyle: "dashed" } : {}) }]
        : [];
    const box = (shape, parent, o) => {
        shape.resize(Math.max(1, o.width ?? 100), Math.max(1, o.height ?? 100));
        shape.fills = paint(o.fill, o.fillOpacity, o.angle);
        shape.strokes = strokeOf(o);
        if (o.radius) shape.borderRadius = o.radius;
        return place(parent, shape, o);
    };
    // Repeatable randomness, so the same call draws the same art.
    const rng = (seed) => {
        let a = (seed ?? 7) >>> 0;
        return () => {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    };
    // The family with exactly this name: findByName alone matches inside
    // longer names ("Barlow" -> Barlow Condensed).
    const fontNamed = (name) => {
        const wanted = String(name).toLowerCase();
        const all = penpot.fonts.findAllByName ? penpot.fonts.findAllByName(name) || [] : [];
        return all.find((f) => String(f.name).toLowerCase() === wanted) || penpot.fonts.findByName(name);
    };
    const r2 = (n) => Math.round(n * 100) / 100;
    const svgDoc = (w, h, body) =>
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h + '">' + body + "</svg>";
    const attrs = (o) =>
        ' fill="' + (o.fill ?? "none") + '"' +
        (o.stroke ? ' stroke="' + o.stroke + '" stroke-width="' + (o.strokeWidth ?? 2) + '" stroke-linecap="round" stroke-linejoin="round"' : "");
    // A closed smooth path through points (Catmull-Rom as cubic Beziers).
    const smooth = (pts) => {
        const n = pts.length;
        let d = "M" + r2(pts[0][0]) + " " + r2(pts[0][1]);
        for (let i = 0; i < n; i++) {
            const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
            d += " C" + r2(p1[0] + (p2[0] - p0[0]) / 6) + " " + r2(p1[1] + (p2[1] - p0[1]) / 6) + " " +
                r2(p2[0] - (p3[0] - p1[0]) / 6) + " " + r2(p2[1] - (p3[1] - p1[1]) / 6) + " " + r2(p2[0]) + " " + r2(p2[1]);
        }
        return d + " Z";
    };
    const starPath = (cx, cy, outer, inner, points, turn) => {
        let d = "";
        for (let i = 0; i < points * 2; i++) {
            const r = i % 2 ? inner : outer;
            const a = (Math.PI * i) / points - Math.PI / 2 + (turn ?? 0);
            d += (i ? " L" : "M") + r2(cx + r * Math.cos(a)) + " " + r2(cy + r * Math.sin(a));
        }
        return d + " Z";
    };

    // Photo uploads still running; kin.settle() waits for them.
    const pending = [];
    // Pills made in this step. Their label gets its real size only once its font is
    // in, so kin.settle() fits each box to its label again.
    const pills = [];
    const fitPill = ({ box, label, padX, padY, radius }) => {
        box.resize(label.width + 2 * padX, label.height + 2 * padY);
        box.borderRadius = radius ?? (label.height + 2 * padY) / 2;
    };
    const api = {
        async settle() {
            while (pending.length) await Promise.all(pending.splice(0));
            if (pills.length) {
                const made = pills.splice(0);
                await this.measured(made.map((p) => p.label));
                made.forEach(fitPill);
            }
        },
        /**
         * Waits until the given texts (or every text inside the given boards) have their real
         * size. A text is laid out a moment after it is made, once its font is in, so right
         * after kin.text a wrapped headline still reports one line's height. Await this before
         * placing anything under a text by its height, and before kin.review.
         */
        async measured(...shapes) {
            const texts = [];
            const collect = (s) => {
                if (!s) return;
                if (s.type === "text") texts.push(s);
                else if (s.children) s.children.forEach(collect);
            };
            shapes.flat().forEach(collect);
            if (!texts.length) return shapes[0];
            const size = () => texts.map((t) => t.width + "x" + t.height).join(",");
            // Bounded by the clock, not by rounds: a tab in the background runs timers
            // late (half a second or more), and the wait must not grow with that.
            const start = Date.now();
            let last = size(), stable = 0;
            while (stable < 2 && Date.now() - start < 2500) {
                await new Promise((r) => setTimeout(r, 80));
                const now = size();
                stable = now === last ? stable + 1 : 0;
                last = now;
            }
            return shapes[0];
        },
        /**
         * Checks a finished board for the usual mistakes and returns what to fix (empty when it
         * looks right): things spilling off the edge, texts overlapping, shapes covering text,
         * an empty bottom third, a small headline, too few ornaments. Children run back to front.
         */
        review(board) {
            const issues = [];
            const kids = board.children || [];
            const rel = (s) => ({ x: s.x - board.x, y: s.y - board.y, w: s.width, h: s.height });
            const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
                Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
            const full = (r) => r.w >= board.width * 0.95 && r.h >= board.height * 0.95;
            const texts = kids.filter((k) => k.type === "text");
            kids.forEach((k) => {
                const r = rel(k);
                if (k.type === "text" && (r.x < -1 || r.y < -1 || r.x + r.w > board.width + 1 || r.y + r.h > board.height + 1))
                    issues.push("Text \"" + k.name + "\" runs off the board.");
            });
            texts.forEach((a, i) => texts.slice(i + 1).forEach((b) => {
                const ra = rel(a), rb = rel(b), o = overlap(ra, rb);
                if (o > 0.15 * Math.min(ra.w * ra.h, rb.w * rb.h))
                    issues.push("Texts \"" + a.name + "\" and \"" + b.name + "\" overlap.");
            }));
            kids.forEach((k, i) => {
                if (k.type === "text") return;
                const rk = rel(k);
                if (full(rk)) return;
                kids.slice(0, i).filter((t) => t.type === "text").forEach((t) => {
                    const rt = rel(t);
                    if (overlap(rk, rt) > 0.3 * rt.w * rt.h)
                        issues.push("\"" + k.name + "\" is drawn over the text \"" + t.name + "\": draw it earlier or move it.");
                });
            });
            const content = kids.filter((k) => !full(rel(k)));
            if (!content.some((k) => rel(k).y + rel(k).h > board.height * 0.7))
                issues.push("The bottom third is empty: move the call to action or footer down, or centre the block.");
            const biggest = Math.max(0, ...texts.map((t) => Number(t.fontSize) || 0));
            // A short, wide banner reads by its one line, so it needs a big one; anything else,
            // business cards included, only needs a headline that stands out from the body.
            const short = Math.min(board.width, board.height), wide = Math.max(board.width, board.height) / short >= 3;
            const minHead = short / (wide ? 3 : 12);
            if (texts.length && biggest < minHead)
                issues.push("The headline is small (" + biggest + "px): make it at least " + Math.round(minHead) + "px.");
            const ornaments = kids.filter((k) => k.type === "group" || k.type === "ellipse" || k.type === "svg-raw").length;
            if (ornaments < 2 && board.height >= 200)
                issues.push("It looks plain: add ornaments or texture from the style recipe (stripes, halftone, blob, starburst, sparkles).");
            texts.forEach((t) => {
                // A box narrower than its longest word breaks the word across lines ("Che / n").
                const size = Number(t.fontSize) || 16;
                const word = String(t.characters || "").split(/\s+/).reduce((a, w) => (w.length > a.length ? w : a), "");
                const bold = Number(t.fontWeight) >= 600;
                const needed = word.length * size * (bold ? 0.6 : 0.55) + word.length * (Number(t.letterSpacing) || 0);
                if (t.growType !== "auto-width" && word.length > 1 && t.width < needed)
                    issues.push("Text \"" + t.name + "\" is too narrow for the word \"" + word + "\" (" + Math.round(t.width) +
                        "px, needs about " + Math.ceil(needed) + "px): give it more width or a smaller size, never a box narrower than a word.");
            });
            if (texts.some((t) => !String(t.characters || "").trim()))
                issues.push("A text layer is empty.");
            return issues;
        },
        /** The x where a new top-level board goes: right of everything on the page, 100 apart. */
        nextX() {
            const edges = penpot.root.children.map((s) => s.x + s.width);
            return edges.length ? Math.max(...edges) + 100 : 0;
        },
        /** A top-level board, placed beside the existing content. fill may be a colour or a gradient. */
        board({ name, width, height, fill = "#FFFFFF", angle, y = 0 }) {
            const x = this.nextX();
            const b = penpot.createBoard();
            b.name = name ?? "Design";
            b.resize(width, height);
            b.x = x;
            b.y = y;
            b.fills = paint(fill, 1, angle);
            return b;
        },
        rect(parent, o) {
            return box(penpot.createRectangle(), parent, o);
        },
        ellipse(parent, o) {
            return box(penpot.createEllipse(), parent, o);
        },
        /** Any SVG markup as editable vector layers, sized to width × height. */
        svg(parent, markup, o = {}) {
            const g = penpot.createShapeFromSvg(markup);
            if (!g) throw new Error("Could not read the SVG for " + (o.name ?? "art"));
            parent.appendChild(g);
            if (o.width && o.height) g.resize(o.width, o.height);
            g.x = parent.x + (o.x ?? 0);
            g.y = parent.y + (o.y ?? 0);
            return finish(g, { name: "Art", ...o });
        },
        /** Moves the shapes up or down together so the block they form sits in the middle of the parent. */
        centerY(parent, shapes, offset = 0) {
            const top = Math.min(...shapes.map((s) => s.y));
            const bottom = Math.max(...shapes.map((s) => s.y + s.height));
            const dy = parent.y + (parent.height - (bottom - top)) / 2 + offset - top;
            for (const s of shapes) s.y += dy;
            return shapes;
        },
        /**
         * Text. With a width it wraps to that width; without, it grows to fit one line.
         * Options: x, y, width, size, font, weight, italic, color, align, lineHeight,
         * letterSpacing, upper, shadow, outline (a colour), outlineWidth, rotation, opacity, name.
         */
        text(parent, characters, o = {}) {
            const t = penpot.createText(String(characters));
            if (!t) throw new Error("Could not create text: " + characters);
            parent.appendChild(t);
            const font = o.font ? fontNamed(o.font) : null;
            if (font) {
                const weight = Number(o.weight ?? 400);
                const style = o.italic ? "italic" : "normal";
                const sameStyle = font.variants.filter((v) => v.fontStyle === style);
                const pool = sameStyle.length ? sameStyle : font.variants;
                const variant = pool.reduce(
                    (best, v) =>
                        Math.abs(Number(v.fontWeight) - weight) < Math.abs(Number(best.fontWeight) - weight)
                            ? v
                            : best,
                    pool[0]
                );
                font.applyToText(t, variant);
            } else if (o.weight) {
                t.fontWeight = String(o.weight);
            }
            t.fontSize = String(o.size ?? 16);
            if (o.lineHeight != null) t.lineHeight = String(o.lineHeight);
            if (o.letterSpacing != null) t.letterSpacing = String(o.letterSpacing);
            if (o.upper) t.textTransform = "uppercase";
            t.align = o.align ?? "left";
            t.fills = paint(o.color ?? "#111111", 1, o.angle);
            if (o.outline) {
                t.strokes = [{ strokeColor: o.outline, strokeWidth: o.outlineWidth ?? 2, strokeAlignment: "outer", strokeOpacity: 1 }];
            }
            if (o.width) {
                // Resize first: resizing a text makes it fixed, which would keep a
                // wrapped headline at one line's height.
                t.resize(o.width, t.height);
                t.growType = "auto-height";
            } else {
                t.growType = "auto-width";
            }
            t.x = parent.x + (o.x ?? 0);
            t.y = parent.y + (o.y ?? 0);
            return finish(t, { ...o, name: o.name ?? String(characters).slice(0, 40) });
        },
        /** A label on a rounded tag: { box, label }. Options as text, plus fill, stroke, padX, padY, radius, x, y. */
        pill(parent, characters, o = {}) {
            const padX = o.padX ?? 18, padY = o.padY ?? 8;
            const bg = this.rect(parent, { x: o.x ?? 0, y: o.y ?? 0, width: 10, height: 10, fill: o.fill ?? "#111111",
                stroke: o.stroke, strokeWidth: o.strokeWidth, shadow: o.shadow, name: (o.name ?? "Tag") + " shape" });
            const label = this.text(parent, characters, { ...o, shadow: null, rotation: null, name: o.name ?? "Tag",
                x: (o.x ?? 0) + padX, y: (o.y ?? 0) + padY, width: undefined, align: "left", color: o.color ?? "#FFFFFF" });
            const pill = { box: bg, label, padX, padY, radius: o.radius };
            fitPill(pill);
            pills.push(pill);
            if (o.rotation) { bg.rotation = o.rotation; label.rotation = o.rotation; }
            return { box: bg, label };
        },
        /** A thin line. Options: x, y, width (or height for a vertical one), color, thickness. */
        divider(parent, o = {}) {
            const vertical = o.height && !o.width;
            return this.rect(parent, { x: o.x, y: o.y, width: vertical ? (o.thickness ?? 1) : o.width ?? 100,
                height: vertical ? o.height : (o.thickness ?? 1), fill: o.color ?? "#111111", opacity: o.opacity, name: o.name ?? "Divider" });
        },
        /**
         * A photo frame. With image (a URL from find_photos) the photo covers the frame once it has
         * uploaded (kin.settle waits for it); without, a tinted area with a picture mark the person fills.
         */
        photo(parent, o = {}) {
            const w = o.width ?? 200, h = o.height ?? 200;
            const frame = this.rect(parent, { x: o.x, y: o.y, width: w, height: h, fill: o.fill ?? ["#D9D4CC", "#BDB6AA"],
                radius: o.radius, stroke: o.stroke, strokeWidth: o.strokeWidth, shadow: o.shadow, rotation: o.rotation,
                name: o.name ?? (o.image ? "Photo" + (o.credit ? " – " + o.credit : "") : "Photo – replace me") });
            if (o.image) {
                pending.push(
                    penpot.uploadMediaUrl(o.credit ?? "Photo", o.image)
                        .then((img) => { frame.fills = [{ fillOpacity: 1, fillImage: { ...img, keepAspectRatio: true } }]; })
                        .catch((e) => {
                            frame.name = "Photo – replace me";
                            console.log("Could not place the photo " + o.image + ": " + (e && e.message ? e.message : e));
                        })
                );
                return frame;
            }
            const s = Math.min(w, h) * 0.22;
            this.svg(parent, svgDoc(48, 40, '<rect x="2" y="2" width="44" height="36" rx="4" fill="none" stroke="#FFFFFF" stroke-width="3"/>' +
                '<circle cx="15" cy="13" r="4" fill="#FFFFFF"/><path d="M4 34 L18 20 L28 30 L34 24 L44 34 Z" fill="#FFFFFF"/>'),
                { x: (o.x ?? 0) + (w - s) / 2, y: (o.y ?? 0) + (h - s * 0.83) / 2, width: s, height: s * 0.83, opacity: 0.8, name: "Photo mark" });
            return frame;
        },

        // ---- Ornaments ---------------------------------------------------------------
        /** A starburst badge. Options: x, y, size, points (16), depth (0.18), fill, stroke, rotation. */
        starburst(parent, o = {}) {
            const s = o.size ?? 120, c = s / 2;
            return this.svg(parent, svgDoc(s, s, '<path d="' + starPath(c, c, c, c * (1 - (o.depth ?? 0.18)), o.points ?? 16) + '"' + attrs(o) + "/>"),
                { ...o, width: s, height: s, name: o.name ?? "Starburst" });
        },
        /** A star. Options: x, y, size, points (5), inner (0.45), fill, stroke, rotation. */
        star(parent, o = {}) {
            const s = o.size ?? 60, c = s / 2;
            return this.svg(parent, svgDoc(s, s, '<path d="' + starPath(c, c, c, c * (o.inner ?? 0.45), o.points ?? 5) + '"' + attrs(o) + "/>"),
                { ...o, width: s, height: s, name: o.name ?? "Star" });
        },
        /** A four-point sparkle with curved sides. Options: x, y, size, fill, rotation. */
        sparkle(parent, o = {}) {
            const s = o.size ?? 40, c = s / 2, k = s * 0.08;
            const d = "M" + c + " 0 Q" + (c + k) + " " + (c - k) + " " + s + " " + c + " Q" + (c + k) + " " + (c + k) + " " + c + " " + s +
                " Q" + (c - k) + " " + (c + k) + " 0 " + c + " Q" + (c - k) + " " + (c - k) + " " + c + " 0 Z";
            return this.svg(parent, svgDoc(s, s, '<path d="' + d + '"' + attrs({ fill: o.fill ?? "#FFFFFF", stroke: o.stroke, strokeWidth: o.strokeWidth }) + "/>"),
                { ...o, width: s, height: s, name: o.name ?? "Sparkle" });
        },
        /** An organic blob. Options: x, y, width, height, fill, seed (change it for a new shape), wobble (0.25). */
        blob(parent, o = {}) {
            const w = o.width ?? 200, h = o.height ?? 200, rand = rng(o.seed), n = 8, wob = o.wobble ?? 0.25;
            const pts = [];
            for (let i = 0; i < n; i++) {
                const a = (Math.PI * 2 * i) / n, k = 1 - wob + rand() * wob;
                pts.push([w / 2 + Math.cos(a) * (w / 2) * k, h / 2 + Math.sin(a) * (h / 2) * k]);
            }
            return this.svg(parent, svgDoc(w, h, '<path d="' + smooth(pts) + '"' + attrs({ fill: o.fill ?? "#FFD166" }) + "/>"),
                { ...o, width: w, height: h, name: o.name ?? "Blob" });
        },
        /** A band with a wavy edge, filled to the bottom (or top with flip). Options: x, y, width, height, fill, waves (3), amplitude. */
        wave(parent, o = {}) {
            const w = o.width ?? parent.width, h = o.height ?? 120, n = o.waves ?? 3, amp = o.amplitude ?? h * 0.25;
            let d = "M0 " + r2(amp);
            for (let i = 0; i < n; i++) {
                const x0 = (w * i) / n, x1 = (w * (i + 1)) / n, xm = (x0 + x1) / 2;
                d += " Q" + r2((x0 + xm) / 2) + " " + r2(amp * 2) + " " + r2(xm) + " " + r2(amp) + " Q" + r2((xm + x1) / 2) + " 0 " + r2(x1) + " " + r2(amp);
            }
            d += " L" + w + " " + h + " L0 " + h + " Z";
            const flip = o.flip ? ' transform="scale(1,-1) translate(0,-' + h + ')"' : "";
            return this.svg(parent, svgDoc(w, h, "<g" + flip + '><path d="' + d + '"' + attrs({ fill: o.fill ?? "#118AB2" }) + "/></g>"),
                { ...o, width: w, height: h, name: o.name ?? "Wave" });
        },
        /** A card with a scalloped edge. Options: x, y, width, height, fill, stroke, bump (24). */
        scallop(parent, o = {}) {
            const w = o.width ?? 300, h = o.height ?? 400, b = o.bump ?? 24;
            const nx = Math.max(2, Math.round((w - 2 * b) / (2 * b))), ny = Math.max(2, Math.round((h - 2 * b) / (2 * b)));
            const sx = (w - 2 * b) / nx, sy = (h - 2 * b) / ny, r = (v) => r2(v / 2);
            let d = "M" + b + " " + b;
            for (let i = 0; i < nx; i++) d += " a" + r(sx) + " " + r(sx) + " 0 0 1 " + r2(sx) + " 0";
            for (let i = 0; i < ny; i++) d += " a" + r(sy) + " " + r(sy) + " 0 0 1 0 " + r2(sy);
            for (let i = 0; i < nx; i++) d += " a" + r(sx) + " " + r(sx) + " 0 0 1 " + r2(-sx) + " 0";
            for (let i = 0; i < ny; i++) d += " a" + r(sy) + " " + r(sy) + " 0 0 1 0 " + r2(-sy);
            return this.svg(parent, svgDoc(w, h, '<path d="' + d + ' Z"' + attrs({ fill: o.fill ?? "#FFFFFF", stroke: o.stroke, strokeWidth: o.strokeWidth }) + "/>"),
                { ...o, width: w, height: h, name: o.name ?? "Scalloped card" });
        },
        /** An arch (a rectangle with a round top). Options: x, y, width, height, fill, stroke. */
        arch(parent, o = {}) {
            const w = o.width ?? 300, h = o.height ?? 420, r = w / 2;
            const d = "M0 " + h + " L0 " + r + " A" + r + " " + r + " 0 0 1 " + w + " " + r + " L" + w + " " + h + " Z";
            return this.svg(parent, svgDoc(w, h, '<path d="' + d + '"' + attrs({ fill: o.fill ?? "#FFFFFF", stroke: o.stroke, strokeWidth: o.strokeWidth }) + "/>"),
                { ...o, width: w, height: h, name: o.name ?? "Arch" });
        },
        /** Stripes over an area. Options: x, y, width, height, colors ([a, b]), stripe (28), direction ("vertical" | "horizontal" | "diagonal"). */
        stripes(parent, o = {}) {
            const w = o.width ?? parent.width, h = o.height ?? parent.height, s = o.stripe ?? 28;
            const [a, b] = o.colors ?? ["#E9F0EC", "#9FB8AD"];
            let body = '<rect width="' + w + '" height="' + h + '" fill="' + a + '"/>';
            if (o.direction === "diagonal") {
                for (let x = -h; x < w; x += 2 * s)
                    body += '<path d="M' + r2(x) + " " + h + " L" + r2(x + h) + " 0 L" + r2(x + h + s) + " 0 L" + r2(x + s) + " " + h + ' Z" fill="' + b + '"/>';
            } else if (o.direction === "horizontal") {
                for (let y = s; y < h; y += 2 * s) body += '<rect y="' + r2(y) + '" width="' + w + '" height="' + s + '" fill="' + b + '"/>';
            } else {
                for (let x = s; x < w; x += 2 * s) body += '<rect x="' + r2(x) + '" width="' + s + '" height="' + h + '" fill="' + b + '"/>';
            }
            return this.svg(parent, svgDoc(w, h, body), { ...o, width: w, height: h, name: o.name ?? "Stripes" });
        },
        /** Halftone dots that fade across an area. Options: x, y, width, height, fill, spacing (14), size (5), fade ("right" | "left" | "down" | "up" | "none"). */
        halftone(parent, o = {}) {
            const w = o.width ?? 200, h = o.height ?? 200, sp = o.spacing ?? 14, max = o.size ?? 5, fade = o.fade ?? "right";
            let body = "";
            for (let y = sp / 2; y < h; y += sp)
                for (let x = sp / 2; x < w; x += sp) {
                    const t = fade === "right" ? 1 - x / w : fade === "left" ? x / w : fade === "down" ? 1 - y / h : fade === "up" ? y / h : 1;
                    const r = max * t;
                    if (r > 0.6) body += '<circle cx="' + r2(x) + '" cy="' + r2(y) + '" r="' + r2(r) + '"/>';
                }
            return this.svg(parent, svgDoc(w, h, '<g fill="' + (o.fill ?? "#111111") + '">' + body + "</g>"),
                { ...o, width: w, height: h, name: o.name ?? "Halftone" });
        },
        /** Concentric quarter rings, as in a corner. Options: x, y, size, color, count (6), thickness (6), corner ("top-left" | "top-right" | "bottom-left" | "bottom-right"). */
        rings(parent, o = {}) {
            const s = o.size ?? 200, n = o.count ?? 6, th = o.thickness ?? 6, gap = s / (n + 0.5);
            const corner = o.corner ?? "top-left";
            const cx = corner.includes("right") ? s : 0, cy = corner.includes("bottom") ? s : 0;
            let body = "";
            for (let i = 1; i <= n; i++) body += '<circle cx="' + cx + '" cy="' + cy + '" r="' + r2(i * gap) + '"/>';
            return this.svg(parent, svgDoc(s, s, '<g fill="none" stroke="' + (o.color ?? "#7FB3D5") + '" stroke-width="' + th + '">' + body + "</g>"),
                { ...o, width: s, height: s, name: o.name ?? "Rings" });
        },
        /** Scattered confetti. Options: x, y, width, height, colors, count (40), size (10), seed. */
        confetti(parent, o = {}) {
            const w = o.width ?? parent.width, h = o.height ?? 200, n = o.count ?? 40, z = o.size ?? 10, rand = rng(o.seed ?? 3);
            const colors = o.colors ?? ["#EF476F", "#FFD166", "#06D6A0", "#118AB2"];
            let body = "";
            for (let i = 0; i < n; i++) {
                const x = rand() * w, y = rand() * h, c = colors[i % colors.length], rot = Math.round(rand() * 180), kind = i % 3;
                const tf = ' transform="rotate(' + rot + " " + r2(x) + " " + r2(y) + ')"';
                body += kind === 0 ? '<rect x="' + r2(x) + '" y="' + r2(y) + '" width="' + z + '" height="' + r2(z * 0.45) + '" fill="' + c + '"' + tf + "/>"
                    : kind === 1 ? '<circle cx="' + r2(x) + '" cy="' + r2(y) + '" r="' + r2(z * 0.35) + '" fill="' + c + '"/>'
                    : '<path d="M' + r2(x) + " " + r2(y) + " q" + r2(z / 2) + " " + r2(-z / 2) + " " + z + " 0 t" + z + ' 0" fill="none" stroke="' + c + '" stroke-width="' + r2(z * 0.3) + '" stroke-linecap="round"' + tf + "/>";
            }
            return this.svg(parent, svgDoc(w, h, body), { ...o, width: w, height: h, name: o.name ?? "Confetti" });
        },
        /** A string of pennant flags. Options: x, y, width, height (70), colors, count (9), sag (30). */
        bunting(parent, o = {}) {
            const w = o.width ?? parent.width, h = o.height ?? 70, n = o.count ?? 9, sag = o.sag ?? 30, fh = h - sag * 0.5;
            const colors = o.colors ?? ["#EF476F", "#FFD166", "#06D6A0", "#118AB2"];
            const yAt = (x) => sag * Math.sin((Math.PI * x) / w) * 0.6 + 4;
            let body = '<path d="M0 4 Q' + w / 2 + " " + r2(sag * 1.2 + 4) + " " + w + ' 4" fill="none" stroke="#555555" stroke-width="2"/>';
            const fw = w / n;
            for (let i = 0; i < n; i++) {
                const x0 = i * fw + fw * 0.1, x1 = (i + 1) * fw - fw * 0.1, xm = (x0 + x1) / 2;
                body += '<path d="M' + r2(x0) + " " + r2(yAt(x0)) + " L" + r2(x1) + " " + r2(yAt(x1)) + " L" + r2(xm) + " " + r2(yAt(xm) + fh * 0.7) + ' Z" fill="' + colors[i % colors.length] + '"/>';
            }
            return this.svg(parent, svgDoc(w, h, body), { ...o, width: w, height: h, name: o.name ?? "Bunting" });
        },
    };
    return api;
})();
`;

/** Puts the helpers in front of a snippet of Kin's code. */
export function withKinHelpers(code: string): string {
    return `${KIN_HELPERS}\n${code}`;
}
