import assert from "node:assert/strict";
import test from "node:test";
import { DESIGN_GUIDE } from "./KinAgent";
import { KIN_HELPERS } from "./KinHelpers";

/** A minimal stand-in for the plugin API: shapes with positions, sizes and children. */
function fakePenpot(existing: { x: number; width: number }[] = []) {
    const shape = (type: string): any => ({
        type,
        x: 0,
        y: 0,
        width: 100,
        height: 20,
        children: [] as any[],
        resize(w: number, h: number) {
            this.width = w;
            this.height = h;
            // As in Ostrae: resizing a text makes its size fixed.
            if (this.type === "text") this.growType = "fixed";
        },
        appendChild(c: any) {
            this.children.push(c);
        },
    });
    const root = { children: existing.map((e) => ({ ...shape("board"), ...e })) };
    const applied: any[] = [];
    const penpot = {
        root,
        applied,
        createBoard() {
            const b = shape("board");
            root.children.push(b);
            return b;
        },
        createRectangle: () => shape("rect"),
        createEllipse: () => shape("ellipse"),
        createText: (s: string) => ({ ...shape("text"), characters: s }),
        svgs: [] as string[],
        uploads: [] as string[],
        async uploadMediaUrl(name: string, url: string) {
            this.uploads.push(url);
            if (url.includes("broken")) throw new Error("404");
            return { id: "img-1", name, width: 800, height: 600, mtype: "image/jpeg" };
        },
        createShapeFromSvg(markup: string) {
            this.svgs.push(markup);
            return shape("group");
        },
        fonts: {
            findByName: (name: string) =>
                name === "Playfair Display"
                    ? {
                          variants: [
                              { fontWeight: "400", fontStyle: "normal" },
                              { fontWeight: "700", fontStyle: "normal" },
                          ],
                          applyToText: (t: any, v: any) => applied.push([t.characters, v.fontWeight]),
                      }
                    : null,
        },
    };
    return penpot;
}

function run(penpot: any, code: string) {
    return new Function("penpot", `${KIN_HELPERS}\n${code}`)(penpot);
}

/** Runs code the way Kin's steps run: async, then waits for photo uploads. */
function runAsync(penpot: any, code: string) {
    return new Function(
        "penpot",
        `return (async () => { ${KIN_HELPERS}\nconst r = await (async () => { ${code} })(); await kin.settle(); return r; })();`
    )(penpot);
}

test("a new board goes to the right of what's on the page", () => {
    const penpot = fakePenpot([{ x: 0, width: 1080 }]);
    const b = run(penpot, `return kin.board({ name: "Flyer", width: 559, height: 794 });`);
    assert.equal(b.x, 1180);
    assert.equal(b.width, 559);
    assert.deepEqual(b.fills, [{ fillColor: "#FFFFFF", fillOpacity: 1 }]);
});

test("the first board on an empty page starts at 0", () => {
    const b = run(fakePenpot(), `return kin.board({ width: 10, height: 10 });`);
    assert.equal(b.x, 0);
});

test("children are positioned relative to their board", () => {
    const penpot = fakePenpot([{ x: 0, width: 400 }]);
    const r = run(
        penpot,
        `const b = kin.board({ width: 300, height: 300, y: 50 });
         return kin.rect(b, { x: 10, y: 20, width: 40, height: 30, fill: "#FF0000", radius: 6 });`
    );
    assert.equal(r.x, 510);
    assert.equal(r.y, 70);
    assert.equal(r.borderRadius, 6);
});

test("text gets its font variant, size, colour and wrapping width", () => {
    const penpot = fakePenpot();
    const t = run(
        penpot,
        `const b = kin.board({ width: 480, height: 672 });
         return kin.text(b, "Ada & Tunde", { x: 40, y: 100, width: 400, size: 56, font: "Playfair Display", weight: 700, align: "center", color: "#2B2B2B" });`
    );
    assert.deepEqual(penpot.applied, [["Ada & Tunde", "700"]]);
    assert.equal(t.fontSize, "56");
    assert.equal(t.growType, "auto-height");
    assert.equal(t.width, 400);
    assert.equal(t.align, "center");
    assert.deepEqual(t.fills, [{ fillColor: "#2B2B2B", fillOpacity: 1 }]);
    assert.equal(t.x, 40);
});

test("measured waits until a text's late layout has given it its real height", async () => {
    const penpot = fakePenpot();
    const height = await runAsync(
        penpot,
        `const b = kin.board({ width: 400, height: 400 });
         const t = kin.text(b, "A headline long enough to wrap", { width: 200, size: 40 });
         // The renderer lays the text out a moment later, as in the app.
         setTimeout(() => { t.height = 96; }, 100);
         await kin.measured(b);
         return t.height;`
    );
    assert.equal(height, 96);
});

test("settle fits a pill's box to its label once the label has its real size", async () => {
    const penpot = fakePenpot();
    const box = await runAsync(
        penpot,
        `const b = kin.board({ width: 400, height: 400 });
         const { box, label } = kin.pill(b, "Shop now →", { padX: 20, padY: 10 });
         // The font arrives late and the label grows, as in the app.
         setTimeout(() => { label.width = 180; label.height = 30; }, 100);
         return box;`
    );
    assert.equal(box.width, 220);
    assert.equal(box.height, 50);
    assert.equal(box.borderRadius, 25);
});

test("text with an unknown font still gets made", () => {
    const t = run(
        fakePenpot(),
        `const b = kin.board({ width: 10, height: 10 }); return kin.text(b, "Hi", { font: "Nope", weight: 600 });`
    );
    assert.equal(t.fontWeight, "600");
    assert.equal(t.growType, "auto-width");
});

test("centerY moves a block of shapes to the board's vertical middle", () => {
    const shapes = run(
        fakePenpot(),
        `const b = kin.board({ width: 400, height: 600, y: 100 });
         const a = kin.rect(b, { x: 0, y: 0, width: 10, height: 100 });
         const c = kin.rect(b, { x: 0, y: 120, width: 10, height: 80 });
         return kin.centerY(b, [a, c]);`
    );
    // The block is 200 tall, so it starts 200 below the board's top (100) and keeps its inner gap.
    assert.equal(shapes[0].y, 300);
    assert.equal(shapes[1].y, 420);
});

test("a font name picks that exact family and the nearest weight", () => {
    const penpot: any = fakePenpot();
    const family = (name: string) => ({
        name,
        variants: [
            { fontWeight: "400", fontStyle: "normal" },
            { fontWeight: "700", fontStyle: "normal" },
            { fontWeight: "400", fontStyle: "italic" },
        ],
        applyToText: (t: any, v: any) => penpot.applied.push([name, v.fontWeight, v.fontStyle]),
    });
    penpot.fonts = {
        findByName: () => family("Barlow Condensed"),
        findAllByName: () => [family("Barlow Condensed"), family("Barlow")],
    };
    run(
        penpot,
        `const b = kin.board({ width: 300, height: 300 });
                 kin.text(b, "Hi", { font: "Barlow", weight: 600 });
                 kin.text(b, "Hey", { font: "Barlow", italic: true, weight: 700 });`
    );
    assert.deepEqual(penpot.applied, [
        ["Barlow", "700", "normal"],
        ["Barlow", "400", "italic"],
    ]);
});

test("gradients, hard shadows and rotation reach the shape", () => {
    const r = run(
        fakePenpot(),
        `const b = kin.board({ width: 300, height: 300 });
         return kin.rect(b, { width: 50, height: 50, fill: ["#FF0000", "#0000FF"], shadow: "hard", rotation: 12 });`
    );
    assert.equal(r.fills[0].fillColorGradient.type, "linear");
    assert.deepEqual(
        r.fills[0].fillColorGradient.stops.map((s: any) => [s.color, s.offset]),
        [
            ["#FF0000", 0],
            ["#0000FF", 1],
        ]
    );
    assert.equal(r.shadows[0].blur, 0);
    assert.equal(r.shadows[0].offsetX, 6);
    assert.equal(r.rotation, 12);
});

test("a pill sizes its shape around the label", () => {
    const { box, label } = run(
        fakePenpot(),
        `const b = kin.board({ width: 300, height: 300 });
         return kin.pill(b, "Free", { x: 10, y: 20, fill: "#00AA00" });`
    );
    assert.equal(box.width, label.width + 36);
    assert.equal(box.height, label.height + 16);
    assert.equal(box.borderRadius, box.height / 2);
    assert.equal(label.x, box.x + 18);
});

test("every ornament draws valid-looking SVG at its size", () => {
    const penpot: any = fakePenpot();
    run(
        penpot,
        `const b = kin.board({ width: 600, height: 800 });
         for (const n of ["starburst", "star", "sparkle", "blob", "wave", "scallop", "arch", "stripes", "halftone", "rings", "confetti", "bunting"])
             kin[n](b, { x: 10, y: 10 });
         kin.stripes(b, { direction: "diagonal", width: 100, height: 100 });`
    );
    assert.equal(penpot.svgs.length, 13);
    for (const svg of penpot.svgs) {
        assert.match(svg, /^<svg[^>]*viewBox="0 0 [\d.]+ [\d.]+"/);
        assert.doesNotMatch(svg, /NaN|undefined/);
    }
});

test("the design guide's example runs against the helpers", async () => {
    const code = DESIGN_GUIDE.split("```js\n")[1].split("```")[0];
    const penpot: any = fakePenpot();
    const id = await runAsync(penpot, code.replace("return { id: b.id, review: kin.review(b) };", "return b;"));
    assert.equal(id.name, "Flyer – Retro");
    assert.ok(penpot.svgs.length >= 5);
});

test("a photo with an image is filled with the uploaded photo and named with its credit", async () => {
    const penpot: any = fakePenpot();
    const frame = await runAsync(
        penpot,
        `const b = kin.board({ width: 400, height: 400 });
         return kin.photo(b, { width: 300, height: 200, image: "https://img/1.jpg", credit: "Photo by Ana on Unsplash" });`
    );
    assert.deepEqual(penpot.uploads, ["https://img/1.jpg"]);
    assert.equal(frame.fills[0].fillImage.id, "img-1");
    assert.equal(frame.fills[0].fillImage.keepAspectRatio, true);
    assert.equal(frame.name, "Photo – Photo by Ana on Unsplash");
    assert.equal(penpot.svgs.length, 0, "no placeholder mark over a real photo");
});

test("a photo that fails to upload stays a placeholder the person can fill", async () => {
    const penpot: any = fakePenpot();
    const frame = await runAsync(
        penpot,
        `const b = kin.board({ width: 400, height: 400 });
         return kin.photo(b, { width: 300, height: 200, image: "https://img/broken.jpg" });`
    );
    assert.equal(frame.name, "Photo – replace me");
    assert.ok(frame.fills[0].fillColorGradient);
});

test("gradient stops can be see-through for scrims", () => {
    const r = run(
        fakePenpot(),
        `const b = kin.board({ width: 300, height: 300 });
         return kin.rect(b, { fill: [{ color: "#000000", opacity: 0 }, { color: "#000000", opacity: 0.75 }] });`
    );
    assert.deepEqual(
        r.fills[0].fillColorGradient.stops.map((s: any) => s.opacity),
        [0, 0.75]
    );
});

test("review finds the usual mistakes and passes a finished board", () => {
    const penpot: any = fakePenpot();
    const issues = run(
        penpot,
        `const b = kin.board({ width: 500, height: 700 });
         const t = kin.text(b, "Small headline", { x: 20, y: 20, size: 20 });
         t.fontSize = "20";
         const r = kin.rect(b, { x: 10, y: 10, width: 200, height: 60, fill: "#000000", name: "Panel" });
         return kin.review(b);`
    );
    assert.ok(issues.some((i: string) => /drawn over the text/.test(i)));
    assert.ok(issues.some((i: string) => /bottom third is empty/.test(i)));
    assert.ok(issues.some((i: string) => /headline is small/.test(i)));
    assert.ok(issues.some((i: string) => /plain/.test(i)));

    const good = run(
        fakePenpot(),
        `const b = kin.board({ width: 500, height: 700 });
         kin.blob(b, { x: 300, y: 0, width: 200, height: 200 });
         kin.sparkle(b, { x: 20, y: 600, size: 30 });
         const t = kin.text(b, "Big headline", { x: 20, y: 300, width: 300, size: 64 });
         t.fontSize = "64";
         kin.text(b, "Footer", { x: 20, y: 640, width: 300, size: 14 });
         return kin.review(b);`
    );
    assert.deepEqual(good, []);
});

test("review flags a text box narrower than its longest word", () => {
    const issues = run(
        fakePenpot(),
        `const b = kin.board({ width: 336, height: 192 });
         const t = kin.text(b, "Freelance Photographer", { x: 20, y: 20, width: 64, size: 14, weight: 700 });
         t.fontSize = "14"; t.fontWeight = "700";
         return kin.review(b);`
    );
    assert.ok(issues.some((i: string) => /too narrow for the word "Photographer"/.test(i)));
});

test("review asks a business card for a modest headline, a short banner for a big one", () => {
    const card = run(
        fakePenpot(),
        `const b = kin.board({ width: 336, height: 192 });
         const t = kin.text(b, "Mira Chen", { x: 20, y: 20, width: 200, size: 22 });
         t.fontSize = "22";
         return kin.review(b);`
    );
    assert.ok(!card.some((i: string) => /headline is small/.test(i)));

    const banner = run(
        fakePenpot(),
        `const b = kin.board({ width: 728, height: 90 });
         const t = kin.text(b, "Sale", { x: 20, y: 20, width: 200, size: 22 });
         t.fontSize = "22";
         return kin.review(b);`
    );
    assert.ok(banner.some((i: string) => /headline is small/.test(i)));
});
