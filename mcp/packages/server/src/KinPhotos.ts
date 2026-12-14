/**
 * Free stock photos for Kin's designs, from Unsplash and Pexels.
 *
 * Kin searches with `find_photos`, then places a result in a frame with
 * `kin.photo(parent, { image: url, credit })`. The keys stay on this server:
 * `OSTRAE_UNSPLASH_ACCESS_KEY` and `OSTRAE_PEXELS_API_KEY`, either or both.
 * Unsplash asks apps to report a download when a photo is used; that happens
 * after Kin's code places one (see `noteUsed`).
 */

export type PhotoSource = "unsplash" | "pexels";
export type Orientation = "landscape" | "portrait" | "square";

export interface Photo {
    source: PhotoSource;
    /** A sized image URL to place in the design. */
    url: string;
    width: number;
    height: number;
    /** The photo's main colour, handy for matching the palette. */
    color?: string;
    description?: string;
    /** "Photo by Name on Unsplash". */
    credit: string;
    photographerUrl?: string;
    /** Unsplash only: the endpoint to call when the photo is used. */
    downloadLocation?: string;
}

export interface PhotoQuery {
    query: string;
    orientation?: Orientation;
    count?: number;
    source?: PhotoSource;
}

export type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<any>;
}>;

/** A tool that runs on this server rather than in the open file. */
export interface LocalTool {
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
    run(input: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; ok: boolean }>;
}

const UTM = "utm_source=ostrae&utm_medium=referral";

export class PhotoSearch {
    /** Unsplash photos Kin has been shown, by URL, so a placed one can be reported. */
    private readonly shown = new Map<string, string>();
    private readonly reported = new Set<string>();

    constructor(
        private readonly keys: { unsplash?: string; pexels?: string },
        private readonly fetchFn: Fetch = fetch as unknown as Fetch
    ) {}

    public get sources(): PhotoSource[] {
        return [...(this.keys.unsplash ? ["unsplash" as const] : []), ...(this.keys.pexels ? ["pexels" as const] : [])];
    }

    public async search(q: PhotoQuery, signal?: AbortSignal): Promise<Photo[]> {
        const count = Math.min(Math.max(q.count ?? 6, 1), 12);
        const sources = q.source ? this.sources.filter((s) => s === q.source) : this.sources;
        if (!sources.length) throw new Error(q.source ? `${q.source} isn't set up on this server.` : "No photo library is set up.");
        const per = Math.ceil(count / sources.length);
        const lists = await Promise.all(
            sources.map((s) =>
                (s === "unsplash" ? this.unsplash(q, per, signal) : this.pexels(q, per, signal)).catch((e) => {
                    if (sources.length === 1) throw e;
                    return [] as Photo[];
                })
            )
        );
        // Alternate sources so both show up in a short list.
        const mixed: Photo[] = [];
        for (let i = 0; mixed.length < count && lists.some((l) => i < l.length); i++)
            for (const l of lists) if (i < l.length && mixed.length < count) mixed.push(l[i]);
        for (const p of mixed) if (p.downloadLocation) this.shown.set(p.url, p.downloadLocation);
        return mixed;
    }

    /** Reports the Unsplash photos whose URLs appear in code that ran, once each. */
    public async noteUsed(code: string): Promise<void> {
        if (!this.keys.unsplash) return;
        const used = [...this.shown.entries()].filter(([url]) => code.includes(url) && !this.reported.has(url));
        await Promise.all(
            used.map(async ([url, location]) => {
                this.reported.add(url);
                await this.fetchFn(location, { headers: { Authorization: `Client-ID ${this.keys.unsplash}` } }).catch(() => undefined);
            })
        );
    }

    private async unsplash(q: PhotoQuery, per: number, signal?: AbortSignal): Promise<Photo[]> {
        const params = new URLSearchParams({ query: q.query, per_page: String(per), content_filter: "high" });
        if (q.orientation) params.set("orientation", q.orientation === "square" ? "squarish" : q.orientation);
        const res = await this.fetchFn(`https://api.unsplash.com/search/photos?${params}`, {
            headers: { Authorization: `Client-ID ${this.keys.unsplash}`, "Accept-Version": "v1" },
            signal,
        });
        if (!res.ok) throw new Error(`Unsplash answered ${res.status}.`);
        const body = await res.json();
        return (body.results ?? []).map(
            (r: any): Photo => ({
                source: "unsplash",
                url: `${r.urls.raw}${r.urls.raw.includes("?") ? "&" : "?"}w=1600&q=80&fm=jpg&fit=max`,
                width: r.width,
                height: r.height,
                color: r.color ?? undefined,
                description: r.alt_description ?? r.description ?? undefined,
                credit: `Photo by ${r.user?.name ?? "Unknown"} on Unsplash`,
                photographerUrl: r.user?.links?.html ? `${r.user.links.html}?${UTM}` : undefined,
                downloadLocation: r.links?.download_location,
            })
        );
    }

    private async pexels(q: PhotoQuery, per: number, signal?: AbortSignal): Promise<Photo[]> {
        const params = new URLSearchParams({ query: q.query, per_page: String(per) });
        if (q.orientation) params.set("orientation", q.orientation);
        const res = await this.fetchFn(`https://api.pexels.com/v1/search?${params}`, {
            headers: { Authorization: String(this.keys.pexels) },
            signal,
        });
        if (!res.ok) throw new Error(`Pexels answered ${res.status}.`);
        const body = await res.json();
        return (body.photos ?? []).map(
            (p: any): Photo => ({
                source: "pexels",
                url: p.src?.large2x ?? p.src?.original,
                width: p.width,
                height: p.height,
                color: p.avg_color ?? undefined,
                description: p.alt || undefined,
                credit: `Photo by ${p.photographer ?? "Unknown"} on Pexels`,
                photographerUrl: p.photographer_url,
            })
        );
    }

    /** The `find_photos` tool Kin calls. */
    public tool(): LocalTool {
        return {
            name: "find_photos",
            description:
                "Search free stock photos (" +
                this.sources.join(" and ") +
                ") for a design. Returns photos with a url, size, main colour and credit. " +
                "Place one with kin.photo(parent, { x, y, width, height, image: url, credit }) inside execute_code " +
                "(await it). Search in plain English for what should be in the picture, e.g. \"jazz saxophone stage night\".",
            input_schema: {
                type: "object",
                properties: {
                    query: { type: "string", description: "What the photo should show." },
                    orientation: { type: "string", enum: ["landscape", "portrait", "square"] },
                    count: { type: "number", description: "How many to return, 1–12 (default 6)." },
                    source: { type: "string", enum: this.sources },
                },
                required: ["query"],
            },
            run: async (input, signal) => {
                const query = typeof input.query === "string" ? input.query.trim() : "";
                if (!query) return { text: "Say what the photo should show.", ok: false };
                try {
                    const photos = await this.search(
                        {
                            query,
                            orientation: input.orientation as Orientation | undefined,
                            count: typeof input.count === "number" ? input.count : undefined,
                            source: input.source as PhotoSource | undefined,
                        },
                        signal
                    );
                    if (!photos.length) return { text: `No photos found for "${query}". Try simpler words.`, ok: true };
                    const list = photos.map(({ url, width, height, color, description, credit }) => ({
                        url,
                        width,
                        height,
                        color,
                        description,
                        credit,
                    }));
                    return { text: JSON.stringify(list, null, 1), ok: true };
                } catch (error) {
                    return { text: error instanceof Error ? error.message : String(error), ok: false };
                }
            },
        };
    }
}

/** The photo search for the keys this server has, or undefined when it has none. */
export function photoSearchFromEnv(env: Record<string, string | undefined>, fetchFn?: Fetch): PhotoSearch | undefined {
    const unsplash = env.OSTRAE_UNSPLASH_ACCESS_KEY?.trim() || undefined;
    const pexels = env.OSTRAE_PEXELS_API_KEY?.trim() || undefined;
    if (!unsplash && !pexels) return undefined;
    return new PhotoSearch({ unsplash, pexels }, fetchFn);
}
