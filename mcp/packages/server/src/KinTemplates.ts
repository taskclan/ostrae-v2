import type { LocalTool, Orientation, PhotoSearch } from "./KinPhotos";

/**
 * Ostrae's built-in templates: finished starting points people pick from a gallery, the way
 * they would on other design tools. Each one is a short script over the `kin` helpers, so it
 * builds real, editable layers in the open file without a model call, and Kin can start from
 * one too (`start_from_template`) and then adapt the copy, photos and colours to the brief.
 *
 * Team templates (boards a team saved) live in the backend; these ship with the server.
 */

export type TemplateCategory =
    "flyer" | "poster" | "invitation" | "social" | "banner" | "card" | "stationery" | "presentation" | "other";

export interface BuiltinTemplate {
    id: string;
    name: string;
    category: TemplateCategory;
    /** The style recipe it follows (Retro, Editorial, Bold promo, ...). */
    style: string;
    width: number;
    height: number;
    /** The main colours, for the gallery card. */
    palette: string[];
    description: string;
    /**
     * Script over the `kin` helpers; builds one board `b` and returns `{ id }`. It may use
     * `await` (for `kin.measured` before placing things under a text by its height).
     */
    code: string;
    /**
     * Stock photo searches for the template's photo frames, by frame name. When the server has a
     * photo library, placing the template fills each frame with the first match.
     */
    photos?: Record<string, { query: string; orientation?: Orientation; fallback: FramePhoto }>;
}

/** A photo chosen for a frame: what `kin.photo` takes as image and credit. */
export interface FramePhoto {
    image: string;
    credit: string;
}

/**
 * A photo on Unsplash's image CDN, which templates use when the server has no photo library
 * key (or its search finds nothing). Unsplash photos are free to use under the Unsplash License.
 */
function unsplash(photoId: string): FramePhoto {
    return {
        image: `https://images.unsplash.com/${photoId}?ixlib=rb-4.1.0&fm=jpg&q=80&w=1200&fit=max`,
        credit: "Photo from Unsplash",
    };
}

/** What the gallery lists: everything but the script and its photo searches. */
export type TemplateSummary = Omit<BuiltinTemplate, "code" | "photos">;

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
    {
        id: "retro-market-flyer",
        name: "Farmers market",
        category: "flyer",
        style: "Retro",
        width: 559,
        height: 794,
        palette: ["#FFF4DC", "#F6C453", "#2E7D5B", "#E4572E"],
        description: "A5 flyer with an awning stripe, outlined headline, price starburst and pills.",
        code: String.raw`
const W = 559, H = 794, m = 40, w = W - 2 * m;
const b = kin.board({ name: "Flyer – Farmers market", width: W, height: H, fill: "#FFF4DC" });
kin.stripes(b, { width: W, height: 260, colors: ["#FFF4DC", "#F6C453"], stripe: 26, name: "Awning" });
kin.wave(b, { y: 200, width: W, height: 80, fill: "#FFF4DC", waves: 4 });
kin.halftone(b, { x: 0, y: H - 150, width: 230, height: 150, fill: "#F6C453", fade: "right" });
kin.starburst(b, { x: W - 160, y: 110, size: 124, fill: "#E4572E", rotation: 12 });
kin.text(b, "FREE", { x: W - 160, y: 157, width: 124, align: "center", size: 26, font: "Bowlby One", color: "#FFFFFF", rotation: 12 });
kin.sparkle(b, { x: m - 10, y: 176, size: 34, fill: "#E4572E" });
kin.text(b, "Saturday", { x: m, y: 210, width: w, align: "center", size: 44, font: "Pacifico", color: "#E4572E", rotation: -4 });
const head = kin.text(b, "FARMERS MARKET", { x: m, y: 262, width: w, align: "center", size: 64, font: "Bowlby One", lineHeight: 1, color: "#2E7D5B", outline: "#1B1B1B", outlineWidth: 2, shadow: "hard" });
await kin.measured(head);
const py = 262 + head.height + 24;
kin.photo(b, { x: m, y: py, width: w, height: 170, radius: 16, shadow: "hard", name: "Photo – produce" });
const y = py + 190;
kin.pill(b, "8am – 1pm", { x: m, y, size: 18, font: "Nunito", weight: 800, fill: "#2E7D5B" });
kin.pill(b, "Riverside Park", { x: m + 160, y, size: 18, font: "Nunito", weight: 800, fill: "#E4572E" });
kin.text(b, "Fresh bread, seasonal fruit and local growers. Bring a bag!", { x: m, y: y + 56, width: w, size: 18, font: "Nunito", weight: 600, color: "#1B1B1B", lineHeight: 1.4 });
kin.text(b, "localmarket.example · Every week, rain or shine", { x: m, y: H - m - 20, width: w, align: "right", size: 14, font: "Nunito", weight: 700, color: "#1B1B1B" });
return { id: b.id };`,
        photos: {
            "Photo – produce": {
                query: "fresh vegetables farmers market",
                orientation: "landscape",
                fallback: unsplash("photo-1591586116988-62fe65164f8d"),
            },
        },
    },
    {
        id: "editorial-talk-poster",
        name: "Design talk",
        category: "poster",
        style: "Editorial",
        width: 794,
        height: 1123,
        palette: ["#F7F3EC", "#1C1C1C", "#B5523B", "#D9CFC1"],
        description: "A4 poster with an arched photo, a tight serif headline and small spaced labels.",
        code: String.raw`
const W = 794, H = 1123, m = 56, w = W - 2 * m;
const b = kin.board({ name: "Poster – Design talk", width: W, height: H, fill: "#F7F3EC" });
kin.text(b, "THE AUTUMN LECTURES  ·  NO. 04", { x: m, y: m, width: w, size: 14, font: "Work Sans", weight: 600, letterSpacing: 3, color: "#B5523B" });
kin.divider(b, { x: m, y: m + 34, width: w, color: "#1C1C1C", thickness: 1 });
kin.arch(b, { x: W / 2 - 230, y: 130, width: 460, height: 520, fill: "#D9CFC1", name: "Arch" });
kin.photo(b, { x: W / 2 - 210, y: 150, width: 420, height: 500, radius: 210, name: "Photo – speaker" });
const head = kin.text(b, "Slow design for a fast world", { x: m, y: 690, width: w, align: "center", size: 78, font: "DM Serif Display", lineHeight: 1.02, color: "#1C1C1C" });
await kin.measured(head);
const y = 690 + head.height + 28;
kin.text(b, "An evening with the studio behind the city's new library", { x: m + 60, y, width: w - 120, align: "center", size: 20, font: "Work Sans", color: "#1C1C1C", lineHeight: 1.4 });
kin.divider(b, { x: m, y: H - m - 70, width: w, color: "#1C1C1C", thickness: 1 });
kin.text(b, "THU 14 NOV", { x: m, y: H - m - 48, width: 220, size: 16, font: "Work Sans", weight: 700, letterSpacing: 2, color: "#1C1C1C" });
kin.text(b, "7 PM  ·  MAIN HALL", { x: m, y: H - m - 48, width: w, align: "center", size: 16, font: "Work Sans", weight: 700, letterSpacing: 2, color: "#1C1C1C" });
kin.text(b, "FREE ENTRY", { x: m, y: H - m - 48, width: w, align: "right", size: 16, font: "Work Sans", weight: 700, letterSpacing: 2, color: "#B5523B" });
return { id: b.id };`,
        photos: {
            "Photo – speaker": {
                query: "portrait of a designer speaking",
                orientation: "portrait",
                fallback: unsplash("photo-1587825140708-dfaf72ae4b04"),
            },
        },
    },
    {
        id: "bold-sale-square",
        name: "Flash sale",
        category: "social",
        style: "Bold promo",
        width: 1080,
        height: 1080,
        palette: ["#0B0B0F", "#FF3D2E", "#FFC300", "#FFFFFF"],
        description: "Square social post with a huge condensed headline, gradient blob and tilted offer badge.",
        code: String.raw`
const W = 1080, H = 1080, m = 72, w = W - 2 * m;
const b = kin.board({ name: "Social – Flash sale", width: W, height: H, fill: "#0B0B0F" });
kin.blob(b, { x: 420, y: 300, width: 640, height: 640, fill: "#FF3D2E", seed: 7 });
kin.blob(b, { x: 820, y: 260, width: 240, height: 240, fill: "#FFC300", seed: 2 });
kin.photo(b, { x: 520, y: 380, width: 460, height: 520, radius: 28, shadow: "soft", name: "Photo – product" });
kin.text(b, "WEEKEND ONLY", { x: m, y: m, size: 30, font: "Archivo Black", letterSpacing: 4, color: "#FFC300" });
const head = kin.text(b, "FLASH SALE", { x: m, y: m + 60, width: 560, size: 190, font: "Bebas Neue", lineHeight: 0.86, color: "#FFFFFF" });
await kin.measured(head);
kin.text(b, "Everything in store, while stocks last.", { x: m, y: m + 70 + head.height, width: 420, size: 34, font: "Inter", weight: 600, color: "#FFFFFF", lineHeight: 1.25 });
kin.starburst(b, { x: 300, y: 620, size: 250, points: 18, fill: "#FFC300", rotation: -10 });
kin.text(b, "50%", { x: 300, y: 680, width: 250, align: "center", size: 92, font: "Bebas Neue", color: "#0B0B0F", rotation: -10 });
kin.text(b, "OFF", { x: 300, y: 770, width: 250, align: "center", size: 40, font: "Archivo Black", color: "#0B0B0F", rotation: -10 });
kin.pill(b, "Shop now →", { x: m, y: H - m - 70, size: 32, font: "Inter", weight: 800, color: "#0B0B0F", fill: "#FFFFFF", padX: 32, padY: 16 });
kin.text(b, "shop.example", { x: m, y: H - m - 52, width: w, align: "right", size: 26, font: "Inter", weight: 700, color: "#FFFFFF" });
return { id: b.id };`,
        photos: {
            "Photo – product": {
                query: "sneaker product photo",
                orientation: "portrait",
                fallback: unsplash("photo-1558121556-2a39fc528338"),
            },
        },
    },
    {
        id: "elegant-wedding-invitation",
        name: "Wedding invitation",
        category: "invitation",
        style: "Elegant",
        width: 480,
        height: 672,
        palette: ["#1F3B33", "#C9A96E", "#F8F4EC"],
        description: "5 × 7 in invitation on deep green with a thin gold border and a script name.",
        code: String.raw`
const W = 480, H = 672, m = 32, w = W - 2 * m;
const b = kin.board({ name: "Invitation – Wedding", width: W, height: H, fill: "#1F3B33" });
kin.rect(b, { x: m, y: m, width: w, height: H - 2 * m, stroke: "#C9A96E", strokeWidth: 1.5, name: "Border" });
kin.rect(b, { x: m + 8, y: m + 8, width: w - 16, height: H - 2 * m - 16, stroke: "#C9A96E", strokeWidth: 0.75, name: "Inner border" });
kin.sparkle(b, { x: W / 2 - 14, y: 70, size: 28, fill: "#C9A96E" });
const blocks = [];
blocks.push(kin.text(b, "TOGETHER WITH THEIR FAMILIES", { x: m + 24, y: 0, width: w - 48, align: "center", size: 12, font: "Cormorant Garamond", weight: 600, letterSpacing: 3, color: "#F8F4EC" }));
blocks.push(kin.text(b, "Amelia & James", { x: m + 10, y: 0, width: w - 20, align: "center", size: 58, font: "Great Vibes", color: "#C9A96E", lineHeight: 1.1 }));
blocks.push(kin.text(b, "request the pleasure of your company at the celebration of their marriage", { x: m + 40, y: 0, width: w - 80, align: "center", size: 16, font: "Cormorant Garamond", italic: true, color: "#F8F4EC", lineHeight: 1.45 }));
blocks.push(kin.divider(b, { x: W / 2 - 40, y: 0, width: 80, color: "#C9A96E", thickness: 1 }));
blocks.push(kin.text(b, "SATURDAY, 21 JUNE\nFOUR O'CLOCK IN THE AFTERNOON", { x: m + 24, y: 0, width: w - 48, align: "center", size: 14, font: "Cormorant Garamond", weight: 700, letterSpacing: 2, color: "#F8F4EC", lineHeight: 1.6 }));
blocks.push(kin.text(b, "The Old Orangery, Kew", { x: m + 24, y: 0, width: w - 48, align: "center", size: 20, font: "Cormorant Garamond", italic: true, color: "#C9A96E" }));
await kin.measured(...blocks);
let y = 0;
for (const s of blocks) { s.y = b.y + y; y += s.height + 22; }
kin.centerY(b, blocks, 10);
kin.text(b, "RSVP BY 1 MAY", { x: m + 24, y: H - m - 46, width: w - 48, align: "center", size: 11, font: "Cormorant Garamond", weight: 700, letterSpacing: 3, color: "#C9A96E" });
return { id: b.id };`,
    },
    {
        id: "party-birthday-invitation",
        name: "Birthday party",
        category: "invitation",
        style: "Playful party",
        width: 576,
        height: 576,
        palette: ["#2D1E5F", "#FF6AD5", "#FFD23F", "#FFFFFF"],
        description: "Square party invite with bunting, confetti, a blob behind the title and detail pills.",
        code: String.raw`
const W = 576, H = 576, m = 36, w = W - 2 * m;
const b = kin.board({ name: "Invitation – Birthday", width: W, height: H, fill: ["#2D1E5F", "#5B2A86"], angle: 180 });
kin.confetti(b, { width: W, height: H, colors: ["#FF6AD5", "#FFD23F", "#7CF3FF"], count: 46, seed: 3 });
kin.bunting(b, { width: W, colors: ["#FF6AD5", "#FFD23F", "#7CF3FF"], count: 11 });
kin.blob(b, { x: 70, y: 150, width: W - 140, height: 250, fill: "#FF6AD5", seed: 11 });
kin.text(b, "You're invited to", { x: m, y: 120, width: w, align: "center", size: 22, font: "Baloo 2", weight: 700, color: "#FFD23F" });
kin.text(b, "Maya turns 7!", { x: m, y: 200, width: w, align: "center", size: 76, font: "Fredoka", weight: 700, color: "#FFFFFF", lineHeight: 1, shadow: "hard" });
kin.text(b, "Cake, games and a bouncy castle", { x: m, y: 300, width: w, align: "center", size: 20, font: "Nunito", weight: 700, color: "#2D1E5F" });
const y = 440;
kin.pill(b, "Sat 12 April", { x: 60, y, size: 18, font: "Nunito", weight: 800, color: "#2D1E5F", fill: "#FFD23F" });
kin.pill(b, "2 – 5 pm", { x: 230, y, size: 18, font: "Nunito", weight: 800, color: "#2D1E5F", fill: "#7CF3FF" });
kin.pill(b, "12 Oak Lane", { x: 350, y, size: 18, font: "Nunito", weight: 800, color: "#FFFFFF", fill: "#FF6AD5" });
kin.text(b, "RSVP to Sam · 555 0142", { x: m, y: H - m - 24, width: w, align: "center", size: 15, font: "Nunito", weight: 700, color: "#FFFFFF" });
return { id: b.id };`,
    },
    {
        id: "fresh-webinar-banner",
        name: "Webinar banner",
        category: "banner",
        style: "Fresh modern",
        width: 1200,
        height: 628,
        palette: ["#F2F7F5", "#1E6F5C", "#9BD3C2", "#14213D"],
        description: "Web banner with soft blobs, a rounded photo and date and time pills.",
        code: String.raw`
const W = 1200, H = 628, m = 64;
const b = kin.board({ name: "Banner – Webinar", width: W, height: H, fill: "#F2F7F5" });
kin.blob(b, { x: 700, y: -80, width: 560, height: 520, fill: "#9BD3C2", seed: 5 });
kin.blob(b, { x: 860, y: 340, width: 360, height: 320, fill: "#1E6F5C", opacity: 0.18, seed: 9 });
kin.photo(b, { x: 760, y: 104, width: 360, height: 420, radius: 24, shadow: "soft", name: "Photo – host" });
kin.pill(b, "FREE LIVE WEBINAR", { x: m, y: 92, size: 16, font: "Inter", weight: 800, color: "#1E6F5C", fill: "#D9EEE7", letterSpacing: 2 });
const head = kin.text(b, "Grow your shop with email that people open", { x: m, y: 150, width: 600, size: 52, font: "Poppins", weight: 700, color: "#14213D", lineHeight: 1.12 });
await kin.measured(head);
const y = 150 + head.height + 24;
kin.text(b, "Forty minutes of practical tips, then your questions answered live.", { x: m, y, width: 560, size: 20, font: "Inter", color: "#14213D", lineHeight: 1.45 });
kin.pill(b, "Tue 3 Dec", { x: m, y: H - m - 60, size: 20, font: "Inter", weight: 700, color: "#FFFFFF", fill: "#1E6F5C", padX: 22, padY: 12 });
kin.pill(b, "6 pm GMT", { x: m + 170, y: H - m - 60, size: 20, font: "Inter", weight: 700, color: "#14213D", fill: "#FFFFFF", stroke: "#14213D", padX: 22, padY: 12 });
kin.text(b, "Save your seat →", { x: m + 330, y: H - m - 48, size: 20, font: "Inter", weight: 800, color: "#1E6F5C" });
return { id: b.id };`,
        photos: {
            "Photo – host": {
                query: "smiling woman portrait laptop",
                orientation: "portrait",
                fallback: unsplash("photo-1750378863709-7d058a79842f"),
            },
        },
    },
    {
        id: "modern-business-card",
        name: "Business card",
        category: "stationery",
        style: "Fresh modern",
        width: 336,
        height: 192,
        palette: ["#FFFFFF", "#14213D", "#FCA311"],
        description: "Business card with an initials mark, a colour band and contact lines.",
        code: String.raw`
const W = 336, H = 192, m = 20;
const b = kin.board({ name: "Business card", width: W, height: H, fill: "#FFFFFF" });
kin.rect(b, { x: 0, y: 0, width: 96, height: H, fill: "#14213D", name: "Band" });
kin.ellipse(b, { x: 18, y: 66, width: 60, height: 60, fill: "#FCA311", name: "Mark" });
kin.text(b, "RL", { x: 18, y: 82, width: 60, align: "center", size: 22, font: "Poppins", weight: 800, color: "#14213D" });
kin.text(b, "Rosa Lindqvist", { x: 116, y: 38, width: W - 116 - m, size: 20, font: "Poppins", weight: 700, color: "#14213D" });
kin.text(b, "INTERIOR DESIGNER", { x: 116, y: 66, width: W - 116 - m, size: 9, font: "Inter", weight: 700, letterSpacing: 2, color: "#FCA311" });
kin.divider(b, { x: 116, y: 92, width: 40, color: "#14213D", thickness: 1.5 });
kin.text(b, "555 0187\nrosa@studio.example\nstudio.example", { x: 116, y: 106, width: W - 116 - m, size: 11, font: "Inter", color: "#14213D", lineHeight: 1.55 });
return { id: b.id };`,
    },
    {
        id: "story-grand-opening",
        name: "Grand opening story",
        category: "social",
        style: "Retro",
        width: 1080,
        height: 1920,
        palette: ["#FFE8C7", "#E4572E", "#2B2D42", "#F6C453"],
        description: "Vertical story with a sunburst, script over an outlined headline and a big date badge.",
        code: String.raw`
const W = 1080, H = 1920, m = 90, w = W - 2 * m;
const b = kin.board({ name: "Story – Grand opening", width: W, height: H, fill: "#FFE8C7" });
kin.stripes(b, { width: W, height: 720, colors: ["#FFE8C7", "#F6C453"], stripe: 60, direction: "vertical" });
kin.wave(b, { y: 640, width: W, height: 140, fill: "#FFE8C7", waves: 3 });
kin.halftone(b, { x: W - 420, y: H - 420, width: 420, height: 420, fill: "#E4572E", fade: "left" });
kin.text(b, "The", { x: m, y: 770, width: w, align: "center", size: 96, font: "Pacifico", color: "#E4572E", rotation: -5 });
const head = kin.text(b, "GRAND OPENING", { x: m, y: 900, width: w, align: "center", size: 150, font: "Bowlby One", lineHeight: 0.95, color: "#2B2D42", outline: "#1B1B1B", outlineWidth: 3, shadow: "hard" });
await kin.measured(head);
const y = 900 + head.height + 60;
kin.photo(b, { x: m, y, width: w, height: 300, radius: 30, shadow: "hard", name: "Photo – shopfront" });
kin.starburst(b, { x: W - 380, y: 160, size: 300, fill: "#E4572E", rotation: 10 });
kin.text(b, "SAT\n5 OCT", { x: W - 380, y: 230, width: 300, align: "center", size: 60, font: "Bowlby One", color: "#FFFFFF", lineHeight: 1, rotation: 10 });
kin.sparkle(b, { x: m, y: 200, size: 80, fill: "#E4572E" });
kin.pill(b, "Free coffee all day", { x: m, y: H - m - 230, size: 44, font: "Nunito", weight: 800, fill: "#2B2D42", padX: 40, padY: 22 });
kin.text(b, "14 Mill Street · @corner.bakery", { x: m, y: H - m - 80, width: w, size: 38, font: "Nunito", weight: 800, color: "#2B2D42" });
return { id: b.id };`,
        photos: {
            "Photo – shopfront": {
                query: "bakery coffee shop interior",
                orientation: "landscape",
                fallback: unsplash("photo-1741290723786-894842dd519c"),
            },
        },
    },
];

export function templateSummaries(): TemplateSummary[] {
    return BUILTIN_TEMPLATES.map(({ code: _code, photos: _photos, ...summary }) => summary);
}

export function findTemplate(id: string): BuiltinTemplate | undefined {
    return BUILTIN_TEMPLATES.find((t) => t.id === id);
}

/**
 * Picks a photo for each of the template's photo frames: the first match of its search when the
 * server has a photo library, else (or when the search fails) the template's own Unsplash photo.
 */
export async function findTemplatePhotos(
    template: BuiltinTemplate,
    search: PhotoSearch | undefined,
    signal?: AbortSignal
): Promise<Record<string, FramePhoto>> {
    if (!template.photos) return {};
    const found = await Promise.all(
        Object.entries(template.photos).map(async ([frame, { fallback, ...q }]) => {
            const [photo] = search ? await search.search({ ...q, count: 1 }, signal).catch(() => []) : [];
            return [frame, photo ? { image: photo.url, credit: photo.credit } : fallback] as const;
        })
    );
    return Object.fromEntries(found);
}

/**
 * The code that places a template in the open file: the template's own script, with the given
 * photos put in the frames of the same name, then select the new board and bring it into view
 * so the person can start editing at once.
 */
export function templatePlacementCode(template: BuiltinTemplate, photos: Record<string, FramePhoto> = {}): string {
    const fill = Object.keys(photos).length
        ? `const __photos = ${JSON.stringify(photos)};
const __photo = kin.photo;
kin.photo = function (parent, o = {}) { return __photo.call(this, parent, { ...o, ...(__photos[o.name] ?? {}) }); };
`
        : "";
    return `${fill}const __placed = await (async () => {\n${template.code}\n})();
await kin.settle();
const __board = penpot.currentPage.getShapeById(__placed.id);
if (__board) {
    penpot.selection = [__board];
    penpot.viewport.zoomIntoView([__board]);
}
return { id: __placed.id, name: __board ? __board.name : ${JSON.stringify(template.name)} };`;
}

/** One line per template, for Kin's instructions. */
export function templateCatalogue(): string {
    return BUILTIN_TEMPLATES.map(
        (t) => `- ${t.id}: ${t.name} (${t.category}, ${t.style}, ${t.width} × ${t.height}). ${t.description}`
    ).join("\n");
}

/**
 * Kin's `start_from_template` tool. It returns the template's script rather than running it,
 * so Kin can change the copy, colours and photos to the brief before its own execute_code.
 */
export function templateTool(search?: PhotoSearch): LocalTool {
    return {
        name: "start_from_template",
        description:
            "Get the script of one of Ostrae's built-in templates to start a design from. Use it when a template " +
            "fits the request; then adapt its copy, colours, fonts and photos to the brief and run it with " +
            "execute_code. Templates:\n" +
            templateCatalogue(),
        input_schema: {
            type: "object",
            properties: { id: { type: "string", description: "The template id, e.g. retro-market-flyer." } },
            required: ["id"],
        },
        run: async (input) => {
            const template = typeof input.id === "string" ? findTemplate(input.id) : undefined;
            if (!template) {
                return { text: `No template with that id. Pick one of:\n${templateCatalogue()}`, ok: false };
            }
            const photos = await findTemplatePhotos(template, search);
            const photoNote = Object.keys(photos).length
                ? "\nStock photos for its frames (pass image and credit to kin.photo, or find better ones for the brief):\n" +
                  Object.entries(photos)
                      .map(
                          ([frame, p]) =>
                              `- ${frame}: image ${JSON.stringify(p.image)}, credit ${JSON.stringify(p.credit)}`
                      )
                      .join("\n")
                : "";
            return {
                text:
                    `Template "${template.name}" (${template.width} × ${template.height}). Adapt it to the brief, ` +
                    "keep its structure and ornaments, then run it with execute_code:\n```js\n" +
                    template.code.trim() +
                    "\n```" +
                    photoNote,
                ok: true,
            };
        },
    };
}
