import assert from "node:assert/strict";
import test from "node:test";
import { KinAgent } from "./KinAgent";
import { photoSearchFromEnv, type Fetch } from "./KinPhotos";

const unsplashBody = {
    results: [
        {
            urls: { raw: "https://images.unsplash.com/photo-1?ixid=a" },
            width: 4000,
            height: 3000,
            color: "#204060",
            alt_description: "saxophone on stage",
            user: { name: "Ana Lee", links: { html: "https://unsplash.com/@ana" } },
            links: { download_location: "https://api.unsplash.com/photos/1/download" },
        },
    ],
};
const pexelsBody = {
    photos: [
        {
            src: { large2x: "https://images.pexels.com/photos/2/a.jpg?w=1880" },
            width: 3000,
            height: 4000,
            avg_color: "#AA8844",
            alt: "crowd at a concert",
            photographer: "Ben Ode",
            photographer_url: "https://www.pexels.com/@ben",
        },
    ],
};

function fakeFetch() {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fn: Fetch = async (url, init) => {
        calls.push({ url, headers: init?.headers ?? {} });
        const body = url.includes("unsplash.com/search") ? unsplashBody : url.includes("pexels") ? pexelsBody : {};
        return { ok: true, status: 200, json: async () => body };
    };
    return { fn, calls };
}

test("no keys, no photo search", () => {
    assert.equal(photoSearchFromEnv({}), undefined);
    assert.equal(photoSearchFromEnv({ OSTRAE_PEXELS_API_KEY: "  " }), undefined);
});

test("searches both libraries with their own keys and mixes the results", async () => {
    const { fn, calls } = fakeFetch();
    const photos = photoSearchFromEnv({ OSTRAE_UNSPLASH_ACCESS_KEY: "u-key", OSTRAE_PEXELS_API_KEY: "p-key" }, fn)!;
    const found = await photos.search({ query: "jazz night", orientation: "square", count: 4 });

    assert.deepEqual(found.map((p) => p.source), ["unsplash", "pexels"]);
    assert.equal(found[0].credit, "Photo by Ana Lee on Unsplash");
    assert.equal(found[0].url, "https://images.unsplash.com/photo-1?ixid=a&w=1600&q=80&fm=jpg&fit=max");
    assert.equal(found[1].credit, "Photo by Ben Ode on Pexels");
    const unsplash = calls.find((c) => c.url.includes("unsplash"))!;
    assert.match(unsplash.url, /query=jazz\+night/);
    assert.match(unsplash.url, /orientation=squarish/);
    assert.equal(unsplash.headers.Authorization, "Client-ID u-key");
    const pexels = calls.find((c) => c.url.includes("pexels"))!;
    assert.match(pexels.url, /orientation=square/);
    assert.equal(pexels.headers.Authorization, "p-key");
});

test("a placed Unsplash photo is reported once", async () => {
    const { fn, calls } = fakeFetch();
    const photos = photoSearchFromEnv({ OSTRAE_UNSPLASH_ACCESS_KEY: "u-key" }, fn)!;
    const [p] = await photos.search({ query: "sax" });
    await photos.noteUsed(`kin.photo(b, { image: "${p.url}" })`);
    await photos.noteUsed(`kin.photo(b, { image: "${p.url}" })`);
    await photos.noteUsed(`kin.rect(b, {})`);
    const reports = calls.filter((c) => c.url.endsWith("/download"));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].headers.Authorization, "Client-ID u-key");
});

test("a failing library is reported to Kin as an error", async () => {
    const photos = photoSearchFromEnv({ OSTRAE_PEXELS_API_KEY: "p" }, async () => ({ ok: false, status: 401, json: async () => ({}) }))!;
    const out = await photos.tool().run({ query: "beach" });
    assert.deepEqual(out, { text: "Pexels answered 401.", ok: false });
});

test("Kin gets the find_photos tool and the photo guide only when photos are set up", async () => {
    const plain = new KinAgent({ tools: [], callModel: async () => ({ content: [] }), apiOverview: "API" });
    assert.ok(!plain.toolDefinitions().some((t) => t.name === "find_photos"));
    assert.match(plain.systemPrompt(""), /no photo library here/);

    const { fn } = fakeFetch();
    const withPhotos = new KinAgent({
        tools: [],
        callModel: async () => ({ content: [] }),
        apiOverview: "API",
        photos: photoSearchFromEnv({ OSTRAE_PEXELS_API_KEY: "p" }, fn),
    });
    const def = withPhotos.toolDefinitions().find((t) => t.name === "find_photos");
    assert.ok(def);
    assert.match(def!.description, /pexels/);
    assert.match(withPhotos.systemPrompt(""), /find_photos/);
});
