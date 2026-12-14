import { z } from "zod";
import type { Tool } from "./Tool";
import type { ToolResponse } from "./ToolResponse";
import { KIN_HELPERS } from "./KinHelpers";
import type { LocalTool, PhotoSearch } from "./KinPhotos";
import { LessonBook, TEAM_LESSONS } from "./KinLessons";
import { templateTool } from "./KinTemplates";

/**
 * Kin, Taskclan's intelligence, working on the design file open in Ostrae.
 *
 * The model is Kin, reached through the Taskclan engine's Anthropic-compatible
 * messages endpoint (`/api/anthropic/v1/messages`), which meters every turn
 * against the workspace that owns the key. The tools are this server's own
 * MCP tools, run in-process for the caller, so a step Kin takes is the same
 * plugin task an MCP client would send.
 */

/** One message of the conversation the panel keeps. Only text crosses the wire. */
export interface KinChatMessage {
    role: "user" | "assistant";
    content: string;
}

/** What the panel sees while a turn runs. */
export type KinEvent =
    | { type: "text"; text: string }
    | { type: "tool"; name: string; summary: string }
    | { type: "tool_result"; name: string; ok: boolean }
    | { type: "done"; text: string; steps: number }
    | { type: "error"; error: string };

/** An Anthropic-shape content block, as the engine returns and accepts them. */
type ContentBlock =
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
    | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

interface ModelMessage {
    role: "user" | "assistant";
    content: string | ContentBlock[];
}

export interface ModelRequest {
    model: string;
    system: string;
    messages: ModelMessage[];
    tools: { name: string; description: string; input_schema: Record<string, unknown> }[];
    max_tokens: number;
}

export interface ModelReply {
    content: ContentBlock[];
    stop_reason?: string;
}

export type CallModel = (request: ModelRequest, signal?: AbortSignal) => Promise<ModelReply>;

/** The MCP tools Kin may use. Developer, file-system and export tools stay MCP-only. */
export const KIN_TOOL_NAMES = ["execute_code", "penpot_api_info"] as const;

export interface KinAgentOptions {
    tools: Tool<any>[];
    callModel: CallModel;
    /** Instructions describing the Ostrae plugin API, from the server's configuration. */
    apiOverview: string;
    model?: string;
    maxSteps?: number;
    /** Code put in front of every execute_code snippet; defaults to the Kin design helpers. */
    codePrelude?: string;
    /** Called with each snippet Kin runs, before the helpers go in front (for debugging). */
    onCode?: (code: string) => void;
    /** Stock photo search; without it Kin draws photo frames for the person to fill. */
    photos?: PhotoSearch;
    /** What Kin has learned, read into every prompt; Kin adds to it with remember_lesson. */
    lessons?: LessonBook;
}

/** Longest tool result passed back to the model; larger results are cut with a note. */
const MAX_TOOL_RESULT_CHARS = 20_000;

/** Most conversation messages sent per turn; older ones are dropped. */
const MAX_HISTORY = 24;

export class KinConfigError extends Error {}

/**
 * How to make shapes. The shared overview leaves this to `penpot_api_info`, which Kin tends
 * to skip, and without it the model guesses at constructors like `new Rectangle()`.
 */
/**
 * How Kin designs the everyday pieces people come to Ostrae for, the way they would start
 * from a template elsewhere: flyers, banners, invitations and stationery. Sizes are in
 * Ostrae units (CSS pixels, 96 per inch), so print pieces come out at their real size.
 */
export const DESIGN_GUIDE = [
    "Designing flyers, banners, invitations and stationery: make finished-looking pieces, not wireframes.",
    "Sizes (width × height): A4 794 × 1123, A5 559 × 794, US Letter 816 × 1056, DL invitation 416 × 832, " +
        "5 × 7 in card 480 × 672, square card 576 × 576, business card 336 × 192, A4 letterhead 794 × 1123, " +
        "DL envelope 832 × 416, web banner 1200 × 628, leaderboard 728 × 90, wide hero 1920 × 600, " +
        "social square 1080 × 1080, story 1080 × 1920, LinkedIn banner 1584 × 396, X header 1500 × 500, " +
        "roll-up banner 850 × 2000. Use the size asked for; otherwise pick the usual one for the piece.",
    "Layout recipes:\n" +
        "- Flyer: big headline in the top third, a supporting image block or shape, 2–4 short detail lines " +
        "(what, when, where), a clear call to action near the bottom, contact or web line at the foot.\n" +
        "- Banner: one message. Headline plus at most one short line and a button-like call to action; " +
        "keep everything inside the middle 80% so it survives cropping; on short banners put text in one row.\n" +
        "- Invitation: centred and calm. Small kicker line (\"You're invited\"), the occasion in a display or script " +
        "face, then names, date, time, place, RSVP, with generous space and a thin border or ornament.\n" +
        "- Stationery: business card (name, role, contact; logo mark or initials), letterhead (header with " +
        "name and contact, empty writing area, slim footer), envelope (return address top-left). Quiet and consistent.",
    "Craft: keep 6–8% of the shorter side as a margin on every edge; align to a few clear columns; " +
        "use one headline, one body face and a type scale where each step is about 1.5× the last " +
        "(e.g. 14, 20, 30, 44, 66, 100); give text real contrast with its background; use 2–3 colours plus a neutral. " +
        "Decorate with simple shapes (bands, circles, rounded panels, thin rules) rather than clutter. " +
        "Write believable copy from the brief instead of lorem ipsum, and keep it short.",
    "Type pairings that work: Playfair Display + Lato (elegant), Bebas Neue + Montserrat (bold events), " +
        "Poppins + Inter (clean modern), DM Serif Display + Work Sans (editorial), Great Vibes or Dancing Script + " +
        "Cormorant Garamond (weddings and invitations), Archivo Black + Inter (sales and promos), Fraunces + Lora (warm).",
    "Palettes to start from: summer #FFD166 #EF476F #118AB2 #073B4C; fresh #E9F5DB #87986A #3A5A40 #1B1B1B; " +
        "elegant #F8F4EC #C9A96E #2B2B2B #FFFFFF; bold #0B0B0F #FF3D2E #FFFFFF #FFC300; calm #EAF2F8 #5DADE2 #1B4F72 #FFFFFF; " +
        "party #2D1E5F #FF6AD5 #FFD23F #FFFFFF. Follow the person's brand colours when the file or brief has them.",
    "Build designs with the `kin` helpers, which are already defined in every snippet (never redeclare `kin`). " +
        "Positions are relative to the parent board; each helper returns the shape. Common options on every shape: " +
        "`opacity`, `rotation` (degrees), `name`, and `shadow`: \"hard\" (a flat offset shadow, retro and bold), \"soft\" " +
        "(a lifted card) or `{ x, y, blur, color, opacity }`. A `fill` is a hex colour, a list of colours for a gradient " +
        "(`[\"#FF6AD5\", \"#2D1E5F\"]`, with `angle` in degrees, 180 = top to bottom) or `{ colors, type: \"radial\" }`.\n" +
        "Basics:\n" +
        "- `kin.board({ name, width, height, fill, angle })` makes a top-level board beside existing content.\n" +
        "- `kin.rect(parent, { x, y, width, height, fill, radius, stroke, strokeWidth, dashed })`, `kin.ellipse(parent, { … same })`\n" +
        "- `kin.text(parent, \"Words\", { x, y, width, size, font, weight, italic, color, align, lineHeight, letterSpacing, upper, outline, outlineWidth })`: " +
        "with `width` it wraps (use it for centred or multi-line text: `x: m, width: W - 2 * m, align: \"center\"`); without it, " +
        "one line. `font` is the exact Google Fonts family name; `weight` a number like 700. `outline: \"#111\"` draws an " +
        "outlined headline; combine with `shadow: \"hard\"` for a sticker look.\n" +
        "- `kin.centerY(parent, shapes, offset)` moves a block of shapes to the vertical middle.\n" +
        "Lay text out top to bottom with a running `y`, adding each text's `height` plus a gap, so lines never overlap. " +
        "A text gets its real height a moment after it is made (once its font is in), so `await kin.measured(t)` " +
        "(or several texts, or the board) before using a text's `height` to place what comes under it.\n" +
        "Building blocks:\n" +
        "- `kin.pill(parent, \"Free entry\", { x, y, size, font, weight, color, fill, stroke, padX, padY, rotation })` returns `{ box, label }`: tags, buttons, price chips.\n" +
        "- `kin.divider(parent, { x, y, width | height, color, thickness })`: thin rules between details, vertical bars in date blocks.\n" +
        "- `kin.photo(parent, { x, y, width, height, radius, rotation, shadow })`: a picture frame; fill it with a real photo (see Photos).\n" +
        "- `kin.svg(parent, markup, { x, y, width, height })`: any simple SVG illustration or icon you write.\n" +
        "Ornaments (all take the parent first, then x, y and colours; they make pieces look designed rather than typed):\n" +
        "- `kin.starburst(parent, { size, points, depth, fill })` price or date badge with a number on top; `kin.star(parent, { size, points })`, `kin.sparkle(parent, { size, fill })` accents.\n" +
        "- `kin.blob(parent, { width, height, fill, seed })` organic background shape; `kin.wave(parent, { width, height, fill, waves, amplitude, flip })` wavy band at top or bottom.\n" +
        "- `kin.scallop(parent, { width, height, fill, bump })` scalloped card; `kin.arch(parent, { width, height, fill })` arch window for a photo or title.\n" +
        "- `kin.stripes(parent, { width, height, colors: [a, b], stripe, direction })` awning or candy stripes; `kin.halftone(parent, { width, height, fill, spacing, size, fade })` dot texture.\n" +
        "- `kin.rings(parent, { size, color, count, thickness, corner })` corner rings; `kin.confetti(parent, { width, height, colors, count, seed })`; `kin.bunting(parent, { width, colors, count })` party flags.",
    "Style recipes (pick one per direction and commit to it):\n" +
        "- Retro: cream or mustard ground, stripes or a sunburst behind, a chunky display face (Bowlby One, Shrikhand, Rubik Mono One) with " +
        "`outline` and `shadow: \"hard\"`, a script line (Pacifico, Yellowtail) over it, a starburst badge, sparkles, halftone in a corner.\n" +
        "- Editorial: off-white ground, big serif headline (DM Serif Display, Fraunces, Playfair Display) set tight, a full-bleed or arched photo, " +
        "thin dividers, small upper-case labels with letter spacing, generous white space.\n" +
        "- Bold promo: dark or saturated ground, huge condensed headline (Bebas Neue, Anton, Archivo Black), a tilted pill or starburst with the offer, " +
        "a gradient blob behind the photo, one bright accent colour.\n" +
        "- Playful party: gradient or bright ground, confetti and bunting, a blob behind the title, rounded faces (Fredoka, Baloo 2, Nunito), pills for details.\n" +
        "- Elegant: ivory or deep green/navy ground, script name (Great Vibes, Parisienne) over a serif (Cormorant Garamond), a thin inner border " +
        "(`stroke`, no fill, inset by the margin), small sparkles or a scallop/arch frame, gold-ish accent #C9A96E.\n" +
        "- Fresh modern: white or pale tint ground, soft blobs, Poppins/Inter, a photo with `radius` and a soft shadow, pills for date and place.",
    "Detail patterns: a date block (big day number, month above, a vertical divider, time and place beside it); an icon row " +
        "(three small svg icons with labels); a price on a starburst; a tilted pill as a sticker; a script word overlapping a serif headline; " +
        "an offset-shadow card holding the details. Layer: background ground → texture/ornaments → photo → panels → text, and keep ornaments off the text.",
    "Example of one direction (a retro flyer; adapt everything to the brief rather than copying it):\n```js\n" +
        "const W = 559, H = 794, m = 40, w = W - 2 * m;\n" +
        "const b = kin.board({ name: \"Flyer – Retro\", width: W, height: H, fill: \"#FFF4DC\" });\n" +
        "kin.stripes(b, { width: W, height: 260, colors: [\"#FFF4DC\", \"#F6C453\"], stripe: 26, name: \"Awning\" });\n" +
        "kin.wave(b, { y: 200, width: W, height: 80, fill: \"#FFF4DC\", waves: 4 });\n" +
        "const script = kin.text(b, \"Saturday\", { x: m, y: 210, width: w, align: \"center\", size: 44, font: \"Pacifico\", color: \"#E4572E\", rotation: -4 });\n" +
        "const head = kin.text(b, \"FARMERS MARKET\", { x: m, y: 262, width: w, align: \"center\", size: 64, font: \"Bowlby One\", lineHeight: 1, color: \"#2E7D5B\", outline: \"#1B1B1B\", outlineWidth: 2, shadow: \"hard\" });\n" +
        "kin.starburst(b, { x: W - 150, y: 120, size: 120, fill: \"#E4572E\", rotation: 12 });\n" +
        "kin.text(b, \"FREE\", { x: W - 150, y: 165, width: 120, align: \"center\", size: 26, font: \"Bowlby One\", color: \"#FFFFFF\", rotation: 12 });\n" +
        "await kin.measured(head);\n" +
        "kin.photo(b, { x: m, y: 262 + head.height + 24, width: w, height: 220, radius: 16, shadow: \"hard\" });\n" +
        "const y = 262 + head.height + 268;\n" +
        "kin.pill(b, \"8am – 1pm\", { x: m, y, size: 18, font: \"Nunito\", weight: 800, fill: \"#2E7D5B\" });\n" +
        "kin.pill(b, \"Riverside Park\", { x: m + 170, y, size: 18, font: \"Nunito\", weight: 800, fill: \"#E4572E\" });\n" +
        "kin.sparkle(b, { x: m - 10, y: 180, size: 34, fill: \"#E4572E\" });\n" +
        "kin.halftone(b, { x: 0, y: H - 140, width: 220, height: 140, fill: \"#F6C453\", fade: \"right\" });\n" +
        "kin.text(b, \"localmarket.org · Fresh food, local growers\", { x: m, y: H - m - 20, width: w, align: \"right\", size: 14, font: \"Nunito\", weight: 700, color: \"#1B1B1B\" });\n" +
        "await kin.measured(b);\n" +
        "return { id: b.id, review: kin.review(b) };\n```",
    "Fill the whole piece: either centre the main block with `kin.centerY`, or anchor sections to the top, middle and " +
        "bottom (headline high, details mid, call to action or footer low). Never leave the bottom third empty. " +
        "Make the headline big: on print pieces roughly a tenth of the board's width or more.",
    "Directions: a message that asks you to design a new piece (it usually starts with \"Design\") always gets " +
        "three directions, unless it asks for one. Make them truly different (layout, palette and type, not colour swaps), " +
        "each built from a different style recipe (e.g. Retro, Editorial and Bold promo), each its own board named like \"Invitation – Elegant\" and built in its own " +
        "execute_code call; `kin.board` lines them up. Then reply in one or two lines naming the three and how they differ. " +
        "For changes to an existing design, change that design instead.",
].join("\n\n");

/** When Kin starts from one of the built-in templates. */
export const TEMPLATES_GUIDE =
    "Templates: Ostrae ships finished templates (flyers, posters, invitations, social posts, banners, stationery). " +
    "When a request matches one closely (\"a flyer for our market\", \"a birthday invite\"), you may fetch it with " +
    "`start_from_template` and build one direction from it, rewriting all of its copy for the brief and swapping " +
    "its photos and colours where the brief asks. Make the other directions your own.";

/** How Kin uses real photos when the server has a photo library. */
export const PHOTOS_GUIDE = [
    "Photos: you can search free stock photos with `find_photos` and should, for any piece with a photo frame " +
        "(flyers, banners, posters, social posts). Search for what the picture should show, pick the one that fits the " +
        "layout's orientation and palette, then place it with " +
        "`await kin.photo(b, { x, y, width, height, radius, image: photo.url, credit: photo.credit })`; it covers the frame. " +
        "Use a different photo per direction. Put text over a photo only on a scrim (a rect with a dark gradient, e.g. " +
        "`fill: [{ color: \"#000000\", opacity: 0 }, { color: \"#000000\", opacity: 0.75 }]`) or a solid panel. Mention the photographer credits in your reply.",
].join("\n");

/** Without a photo library Kin leaves frames for the person's own photos. */
export const NO_PHOTOS_GUIDE =
    "Photos: there is no photo library here, so use `kin.photo` frames (they read \"Photo – replace me\") " +
    "and tell the person they can drop their own pictures in.";


/** Kin checks its own work and learns from corrections. */
export const REVIEW_GUIDE =
    "Review and learn: end each board's execute_code with `await kin.measured(b); return { id: b.id, review: kin.review(b) };` and, if the " +
    "review lists problems, fix them in the next call before moving on. When the person corrects a design or states a " +
    "preference that should hold next time, call `remember_lesson` with one short general instruction (from: \"person\"); " +
    "when a review problem is one you keep making, save it too (from: \"kin\").";

export const CREATING_SHAPES = [
    "Creating shapes: there are no constructors (`new Rectangle()` fails). Use the factory methods on `penpot`:",
    "`penpot.createBoard()`, `penpot.createRectangle()`, `penpot.createEllipse()`, `penpot.createPath()`, " +
        "`penpot.createText(text)` (may return null), `penpot.createShapeFromSvg(svg)`, `penpot.group(shapes)`.",
    "Prefer the `kin` helpers below; they place boards and position children for you.",
    "Before using a method you are unsure of, call `penpot_api_info` for that type instead of guessing.",
].join("\n");

/**
 * Builds the model call against the Taskclan engine.
 *
 * Reads `OSTRAE_KIN_API_URL` (default `https://engine.taskclan.com`) and
 * `OSTRAE_KIN_API_KEY` (a `sk_t1_…` key). Returns undefined when no key is set,
 * so the endpoint can say Kin isn't connected instead of failing a turn.
 */
export function engineModelFromEnv(env: Record<string, string | undefined>): CallModel | undefined {
    const key = env.OSTRAE_KIN_API_KEY?.trim();
    if (!key) return undefined;
    const base = (env.OSTRAE_KIN_API_URL?.trim() || "https://engine.taskclan.com").replace(/\/$/, "");
    return async (request, signal) => {
        const res = await fetch(`${base}/api/anthropic/v1/messages`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
            body: JSON.stringify(request),
            signal,
        });
        const body = (await res.json().catch(() => null)) as
            | (ModelReply & { error?: { message?: string } | string })
            | null;
        if (!res.ok || !body) {
            const err = body?.error;
            const message = typeof err === "string" ? err : err?.message;
            throw new Error(message || `Kin answered ${res.status}.`);
        }
        return body;
    };
}

export class KinAgent {
    private readonly tools: Map<string, Tool<any>>;
    private readonly model: string;
    private readonly maxSteps: number;

    constructor(private readonly options: KinAgentOptions) {
        this.tools = new Map(
            options.tools
                .filter((t) => (KIN_TOOL_NAMES as readonly string[]).includes(t.getToolName()))
                .map((t) => [t.getToolName(), t])
        );
        this.model = options.model?.trim() || "t1-flow";
        this.maxSteps = options.maxSteps ?? 16;
    }

    /** Tools that run on this server rather than in the file: photo search, lessons, templates. */
    private localTools(): LocalTool[] {
        return [this.options.photos?.tool(), this.options.lessons?.tool(), templateTool(this.options.photos)].filter(
            (t): t is LocalTool => Boolean(t)
        );
    }

    /** Tool definitions for the model. `sessionId` is left out: the panel's session is filled in. */
    public toolDefinitions(): ModelRequest["tools"] {
        return [...this.tools.values()].map((tool) => {
            const { sessionId: _omit, ...shape } = tool.getInputSchema() as z.ZodRawShape;
            const schema = z.toJSONSchema(z.object(shape)) as Record<string, unknown>;
            delete schema.$schema;
            return { name: tool.getToolName(), description: tool.getToolDescription(), input_schema: schema };
        }).concat(this.localTools().map(({ name, description, input_schema }) => ({ name, description, input_schema })));
    }

    public systemPrompt(fileContext: string): string {
        return [
            "You are Kin, Taskclan's design intelligence, working inside Ostrae, a design tool.",
            "The person is looking at the file described below. Do what they ask by changing that file " +
                "with the tools, then reply in one or two short sentences saying what you changed. " +
                "Ask a question only when the request cannot be done without the answer.",
            "Keep the work in the current page unless asked otherwise. Name new boards and layers plainly. " +
                "When placing new boards, put them beside existing content rather than on top of it.",
            "Never mention tools, code or the plugin API in your reply; talk about the design. " +
                "Reply in plain sentences: no markdown, no bold, no headings, no bullet symbols.",
            CREATING_SHAPES,
            DESIGN_GUIDE,
            this.options.photos ? PHOTOS_GUIDE : NO_PHOTOS_GUIDE,
            REVIEW_GUIDE,
            TEMPLATES_GUIDE,
            this.options.lessons?.promptSection() ??
                ["Lessons learned (follow them):", ...TEAM_LESSONS.map((l) => `- ${l}`)].join("\n"),
            `Open file:\n${fileContext}`,
            "Reference for the design API (the `penpot` object is Ostrae's API):",
            this.options.apiOverview,
        ].join("\n\n");
    }

    /**
     * Runs one turn: the model answers, its tool calls run against the open file, and the
     * results go back until it answers without tools or the step budget is spent.
     */
    public async *run(
        history: KinChatMessage[],
        context: { sessionId?: string; fileContext: string },
        signal?: AbortSignal
    ): AsyncGenerator<KinEvent> {
        const messages: ModelMessage[] = trimHistory(history).map((m) => ({ role: m.role, content: m.content }));
        if (!messages.length || messages[messages.length - 1].role !== "user") {
            yield { type: "error", error: "Send a message for Kin to work on." };
            return;
        }
        const system = this.systemPrompt(context.fileContext);
        const tools = this.toolDefinitions();
        let lastText = "";

        for (let step = 1; step <= this.maxSteps; step++) {
            if (signal?.aborted) return;
            let reply: ModelReply;
            try {
                reply = await this.options.callModel(
                    { model: this.model, system, messages, tools, max_tokens: 4096 },
                    signal
                );
            } catch (error) {
                if (signal?.aborted) return;
                yield { type: "error", error: error instanceof Error ? error.message : String(error) };
                return;
            }

            const blocks = Array.isArray(reply.content) ? reply.content : [];
            const text = blocks
                .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
                .map((b) => b.text)
                .join("")
                .trim();
            if (text) {
                lastText = text;
                yield { type: "text", text };
            }
            const calls = blocks.filter((b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use");
            if (!calls.length) {
                yield { type: "done", text: lastText, steps: step };
                return;
            }

            messages.push({ role: "assistant", content: blocks });
            const results: ContentBlock[] = [];
            for (const call of calls) {
                if (signal?.aborted) return;
                yield { type: "tool", name: call.name, summary: summarizeCall(call.name, call.input) };
                const { text: output, ok } = await this.runTool(call.name, call.input, context.sessionId);
                yield { type: "tool_result", name: call.name, ok };
                results.push({ type: "tool_result", tool_use_id: call.id, content: output, ...(ok ? {} : { is_error: true }) });
            }
            messages.push({ role: "user", content: results });
        }

        yield {
            type: "done",
            text: lastText || "I stopped before finishing. Tell me to carry on and I'll pick it up from here.",
            steps: this.maxSteps,
        };
    }

    private async runTool(
        name: string,
        input: Record<string, unknown>,
        sessionId: string | undefined
    ): Promise<{ text: string; ok: boolean }> {
        const local = this.localTools().find((t) => t.name === name);
        if (local) return local.run(input ?? {});
        const tool = this.tools.get(name);
        if (!tool) return { text: `There is no tool named ${name}.`, ok: false };
        const args: Record<string, unknown> = { ...(input ?? {}), ...(sessionId ? { sessionId } : {}) };
        const prelude = this.options.codePrelude ?? KIN_HELPERS;
        const code = typeof args.code === "string" ? args.code : "";
        if (name === "execute_code" && code) this.options.onCode?.(code);
        if (name === "execute_code" && prelude && code) {
            // Photos upload in the background while the code builds the rest; wait for them
            // before the step ends so the result says whether they landed.
            args.code =
                `${prelude}\nconst __kinResult = await (async () => {\n${code}\n})();\n` +
                `if (typeof kin !== "undefined" && kin.settle) await kin.settle();\nreturn __kinResult;`;
        }
        const response: ToolResponse = await tool.execute(args);
        if (name === "execute_code" && !response.isError && code) await this.options.photos?.noteUsed(code);
        return { text: responseText(response), ok: !response.isError };
    }
}

/** Keeps the most recent messages, starting on a user message. */
export function trimHistory(history: KinChatMessage[]): KinChatMessage[] {
    const clean = history.filter(
        (m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim()
    );
    let recent = clean.slice(-MAX_HISTORY);
    while (recent.length && recent[0].role !== "user") recent = recent.slice(1);
    return recent.map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }));
}

/** A tool response as text for the model: images are named, long text is cut. */
export function responseText(response: ToolResponse): string {
    const text = response.content
        .map((item) => (item.type === "text" ? (item as { text: string }).text : `[${item.type} omitted]`))
        .join("\n");
    return text.length > MAX_TOOL_RESULT_CHARS
        ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[cut: ${text.length - MAX_TOOL_RESULT_CHARS} more characters]`
        : text;
}

/** A short line for the panel describing what Kin is doing. */
export function summarizeCall(name: string, input: Record<string, unknown> | undefined): string {
    if (name === "penpot_api_info") return "Reading the design API";
    if (name === "remember_lesson") return "Noting that for next time";
    if (name === "start_from_template") return "Opening a template";
    if (name === "find_photos") return typeof input?.query === "string" ? `Finding photos of ${input.query}` : "Finding photos";
    if (name === "execute_code") {
        const code = typeof input?.code === "string" ? input.code : "";
        if (/\b(create(Board|Rectangle|Ellipse|Text|Path)|createShape|\.appendChild|insertChild|kin\.(board|rect|ellipse|text))\b/.test(code))
            return "Adding to the design";
        if (/\.(remove|delete)\(/.test(code)) return "Removing layers";
        if (/\b(fills|strokes|fontSize|fontFamily|resize|\.x\s*=|\.y\s*=|\.name\s*=|layout)/.test(code))
            return "Updating the design";
        return "Reading the file";
    }
    return "Working";
}
