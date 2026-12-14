import assert from "node:assert/strict";
import test from "node:test";
import { KIN_HELPERS, withKinHelpers } from "./KinHelpers";
import type { PhotoSearch } from "./KinPhotos";
import {
    BUILTIN_TEMPLATES,
    findTemplate,
    findTemplatePhotos,
    templatePlacementCode,
    templateSummaries,
    templateTool,
} from "./KinTemplates";

/** The helper names the real `kin` object defines. */
const HELPER_NAMES = new Set([...KIN_HELPERS.matchAll(/^ {8}(?:async )?([a-zA-Z]+)\(/gm)].map((m) => m[1]));

interface FakeShape {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

/** Runs a template's script against a stand-in `kin` that records what it draws. */
async function runTemplate(code: string) {
    const calls: { name: string; options: Record<string, any> }[] = [];
    let board: FakeShape | undefined;
    let n = 0;
    const shape = (o: Record<string, any> = {}): FakeShape => ({
        id: `s${++n}`,
        x: (board?.x ?? 0) + (o.x ?? 0),
        y: (board?.y ?? 0) + (o.y ?? 0),
        width: o.width ?? 100,
        height: o.height ?? 40,
    });
    const kin = new Proxy({} as Record<string, unknown>, {
        get(_target, name: string) {
            assert.ok(HELPER_NAMES.has(name), `kin.${name} is not a helper`);
            return (...args: any[]) => {
                const options = (args.find((a, i) => i > 0 && a && typeof a === "object" && !Array.isArray(a)) ??
                    (name === "board" ? args[0] : {})) as Record<string, any>;
                calls.push({ name, options });
                if (name === "board") {
                    board = { id: "board", x: 0, y: 0, width: options.width, height: options.height };
                    return board;
                }
                if (name === "text") {
                    const lines = String(args[1]).split("\n").length;
                    return { ...shape(options), height: (options.size ?? 16) * (options.lineHeight ?? 1.2) * lines };
                }
                if (name === "pill") return { box: shape(options), label: shape(options) };
                if (name === "centerY") return args[1];
                if (name === "measured") return Promise.resolve(args[0]);
                return shape(options);
            };
        },
    });
    const result = await new AsyncFunction("kin", code)(kin);
    return { result, calls, board };
}

test("every template builds one board of its stated size and returns its id", async () => {
    for (const template of BUILTIN_TEMPLATES) {
        const { result, calls, board } = await runTemplate(template.code);
        assert.deepEqual(result, { id: "board" }, template.id);
        assert.equal(calls.filter((c) => c.name === "board").length, 1, template.id);
        assert.equal(board?.width, template.width, template.id);
        assert.equal(board?.height, template.height, template.id);
    }
});

test("templates are designed, not wireframes: text, ornaments and a focal element", async () => {
    const ornaments = new Set([
        "stripes",
        "halftone",
        "starburst",
        "blob",
        "wave",
        "sparkle",
        "confetti",
        "bunting",
        "arch",
        "scallop",
        "rings",
        "star",
        "divider",
    ]);
    for (const template of BUILTIN_TEMPLATES) {
        const names = (await runTemplate(template.code)).calls.map((c) => c.name);
        assert.ok(names.filter((n) => n === "text").length >= 3, `${template.id} has too little text`);
        assert.ok(
            names.some((n) => ornaments.has(n)),
            `${template.id} has no ornament`
        );
    }
});

test("every placed element starts inside its board (ornaments may bleed a little)", async () => {
    for (const template of BUILTIN_TEMPLATES) {
        for (const { name, options } of (await runTemplate(template.code)).calls) {
            if (name === "board" || name === "centerY" || name === "measured") continue;
            const x = options.x ?? 0;
            const y = options.y ?? 0;
            assert.ok(x >= -template.width * 0.15 && x < template.width, `${template.id}: ${name} x=${x}`);
            assert.ok(y >= -template.height * 0.15 && y < template.height, `${template.id}: ${name} y=${y}`);
        }
    }
});

test("ids are unique and the gallery list leaves the scripts out", () => {
    const ids = BUILTIN_TEMPLATES.map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const summary of templateSummaries()) {
        assert.equal("code" in summary, false);
        assert.ok(summary.palette.length >= 3, summary.id);
    }
});

test("the placement code parses with the helpers in front", () => {
    for (const template of BUILTIN_TEMPLATES) {
        assert.doesNotThrow(() => new AsyncFunction(withKinHelpers(templatePlacementCode(template))), template.id);
    }
});

test("a template waits for a text's real height before placing things under it", async () => {
    for (const template of BUILTIN_TEMPLATES) {
        const lines = template.code.split("\n");
        lines.forEach((line, i) => {
            if (!/\.height\b/.test(line) || /height:/.test(line.replace(/\.height\b/g, ""))) return;
            const before = lines.slice(0, i + 1).join("\n");
            assert.match(before, /await kin\.measured\(/, `${template.id}: "${line.trim()}" reads a height unmeasured`);
        });
    }
});

test("start_from_template hands Kin the script, and lists the ids when it asks for an unknown one", async () => {
    const tool = templateTool();
    const found = await tool.run({ id: "elegant-wedding-invitation" });
    assert.equal(found.ok, true);
    assert.match(found.text, /Great Vibes/);
    const missing = await tool.run({ id: "nope" });
    assert.equal(missing.ok, false);
    assert.match(missing.text, /retro-market-flyer/);
    assert.equal(findTemplate("nope"), undefined);
});

/** A photo library that answers every search with one made-up photo per query. */
const fakeSearch = {
    search: async (q: { query: string }) => [
        { url: `https://img.example/${encodeURIComponent(q.query)}.jpg`, credit: "Photo by A on Unsplash" },
    ],
} as unknown as PhotoSearch;

test("every photo search names a frame the template draws", () => {
    for (const template of BUILTIN_TEMPLATES) {
        for (const frame of Object.keys(template.photos ?? {})) {
            assert.ok(template.code.includes(`name: ${JSON.stringify(frame)}`), `${template.id}: ${frame}`);
        }
    }
});

test("placing a template puts the found photos in the frames of the same name", async () => {
    const template = findTemplate("story-grand-opening")!;
    const photos = await findTemplatePhotos(template, fakeSearch);
    assert.deepEqual(Object.keys(photos), ["Photo – shopfront"]);

    const placed: Record<string, any>[] = [];
    const kin = {
        board: () => ({ id: "b1" }),
        photo(_parent: unknown, o: Record<string, any>) {
            placed.push(o);
            return {};
        },
    };
    const code = templatePlacementCode(template, photos);
    const prelude = code.slice(0, code.indexOf("const __placed"));
    await new AsyncFunction(
        "kin",
        prelude + 'kin.photo(null, { name: "Photo – shopfront", width: 10 }); kin.photo(null, { name: "Other" });'
    )(kin);
    assert.equal(placed[0].image, "https://img.example/bakery%20coffee%20shop%20interior.jpg");
    assert.equal(placed[0].credit, "Photo by A on Unsplash");
    assert.equal(placed[0].width, 10);
    assert.equal(placed[1].image, undefined);
});

test("without a photo library each frame gets the template's own Unsplash photo", async () => {
    for (const template of BUILTIN_TEMPLATES) {
        const photos = await findTemplatePhotos(template, undefined);
        assert.deepEqual(Object.keys(photos), Object.keys(template.photos ?? {}), template.id);
        for (const photo of Object.values(photos)) {
            assert.match(photo.image, /^https:\/\/images\.unsplash\.com\/photo-[\w-]+\?/, template.id);
            assert.equal(photo.credit, "Photo from Unsplash");
        }
    }
});

test("a template without photo frames places unchanged", async () => {
    const template = findTemplate("modern-business-card")!;
    assert.deepEqual(await findTemplatePhotos(template, undefined), {});
    assert.equal(templatePlacementCode(template, {}), templatePlacementCode(template));
    assert.ok(!templatePlacementCode(template).includes("__photos"));
});

test("a failed photo search falls back to the template's own photo", async () => {
    const failing = {
        search: async () => {
            throw new Error("rate limited");
        },
    } as unknown as PhotoSearch;
    const template = findTemplate("story-grand-opening")!;
    assert.deepEqual(await findTemplatePhotos(template, failing), {
        "Photo – shopfront": template.photos!["Photo – shopfront"].fallback,
    });
});

test("start_from_template lists the stock photos it found", async () => {
    const result = await templateTool(fakeSearch).run({ id: "story-grand-opening" });
    assert.ok(result.text.includes("Photo – shopfront: image"), result.text);
});
