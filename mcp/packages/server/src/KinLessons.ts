import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LocalTool } from "./KinPhotos";

/**
 * What Kin has learned about designing in Ostrae, kept between conversations.
 *
 * Two kinds: lessons written by the Ostrae team from reviewing Kin's work (in code,
 * below), and lessons Kin records itself with `remember_lesson` when the person
 * corrects a design or states a lasting preference, or when its own review finds a
 * mistake. Both go into every system prompt, newest first, so the next turn starts
 * from what the last one learned.
 */

/** Lessons from reviewing Kin's designs. Add to this as new mistakes show up. */
export const TEAM_LESSONS: string[] = [
    "Plain is the most common failure: a background, a headline and a pill is a wireframe, not a design. " +
        "Every piece needs at least two ornaments or textures from its style recipe (stripes, halftone, starburst, " +
        "blob, wave, sparkles, confetti) and one strong focal element (photo, big badge or oversized headline).",
    "Stripes, halftone and confetti default to the whole board: give them a width and height so they stay a band or a corner.",
    "Draw back to front: ground, textures and ornaments, then photos and panels, then text last, so nothing covers the words.",
    "The headline should be the biggest thing on the piece after the photo: about a tenth of the board's width or more " +
        "on print, and set in the display face of the style recipe, not the body face.",
    "Pill labels and button text need contrast with the pill's fill, and a pill's fill must contrast with the ground under it.",
    "Fill the height: if the details end in the top half, move the call to action and footer to the bottom margin " +
        "or use kin.centerY; the bottom third must never be empty.",
    "Before replying, run kin.review(board) on each board you made and fix what it reports.",
];

export interface Lesson {
    text: string;
    /** "person" when the person asked for it, "kin" when Kin found it on review. */
    from: "person" | "kin";
    at: string;
}

const MAX_LESSONS = 60;

export class LessonBook {
    private lessons: Lesson[] = [];

    constructor(private readonly file?: string) {
        if (file) {
            try {
                const saved = JSON.parse(readFileSync(file, "utf8"));
                if (Array.isArray(saved)) this.lessons = saved.filter((l) => l && typeof l.text === "string");
            } catch {
                // No book yet: start empty.
            }
        }
    }

    public all(): Lesson[] {
        return [...this.lessons];
    }

    /** Adds a lesson unless it is already known; returns false for a repeat or an empty one. */
    public add(text: string, from: Lesson["from"], now = new Date()): boolean {
        const clean = text.replace(/\s+/g, " ").trim().slice(0, 400);
        if (clean.length < 8) return false;
        const key = normalise(clean);
        if (this.lessons.some((l) => normalise(l.text) === key)) return false;
        this.lessons.push({ text: clean, from, at: now.toISOString() });
        if (this.lessons.length > MAX_LESSONS) this.lessons = this.lessons.slice(-MAX_LESSONS);
        this.save();
        return true;
    }

    /** The lessons for the system prompt: the team's, then Kin's own, newest first. */
    public promptSection(): string {
        const own = [...this.lessons].reverse();
        const lines = [
            "Lessons learned (follow them; they come from reviewing earlier work and from what people asked for):",
            ...TEAM_LESSONS.map((l) => `- ${l}`),
            ...own.map((l) => `- ${l.from === "person" ? "The person asked: " : ""}${l.text}`),
        ];
        return lines.join("\n");
    }

    /** The `remember_lesson` tool. */
    public tool(): LocalTool {
        return {
            name: "remember_lesson",
            description:
                "Save a lesson for every future conversation. Use it when the person corrects your design or states a " +
                "lasting preference (\"always use our green\", \"headlines too small\", \"no script fonts\"), or when " +
                "kin.review finds a mistake you are likely to repeat. Write one short, general instruction, not a " +
                "description of this design.",
            input_schema: {
                type: "object",
                properties: {
                    lesson: { type: "string", description: "One short instruction, e.g. \"Keep a 40px margin on social posts.\"" },
                    from: { type: "string", enum: ["person", "kin"], description: "Who it came from." },
                },
                required: ["lesson"],
            },
            run: async (input) => {
                const lesson = typeof input.lesson === "string" ? input.lesson : "";
                const from = input.from === "kin" ? "kin" : "person";
                return this.add(lesson, from)
                    ? { text: "Saved. It will guide every future design.", ok: true }
                    : { text: "Already known (or empty); nothing saved.", ok: true };
            },
        };
    }

    private save() {
        if (!this.file) return;
        mkdirSync(dirname(this.file), { recursive: true });
        writeFileSync(this.file, JSON.stringify(this.lessons, null, 1));
    }
}

function normalise(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
