import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { KinAgent } from "./KinAgent";
import { LessonBook, TEAM_LESSONS } from "./KinLessons";

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "kin-lessons-")), "lessons.json");

test("a lesson is kept between conversations, once", () => {
    const file = tmpFile();
    const book = new LessonBook(file);
    assert.equal(book.add("Always use the brand green #2E7D5B for headlines.", "person"), true);
    assert.equal(book.add("always use the brand green #2e7d5b for headlines", "kin"), false, "a repeat");
    assert.equal(book.add("  ", "kin"), false, "empty");

    const again = new LessonBook(file);
    assert.deepEqual(again.all().map((l) => [l.text, l.from]), [["Always use the brand green #2E7D5B for headlines.", "person"]]);
    assert.ok(JSON.parse(readFileSync(file, "utf8")).length === 1);
});

test("the prompt carries the team's lessons, then Kin's own, newest first", () => {
    const book = new LessonBook();
    book.add("First lesson to learn here.", "kin", new Date("2026-01-01"));
    book.add("No script fonts for this team.", "person", new Date("2026-01-02"));
    const section = book.promptSection();
    assert.ok(section.indexOf(TEAM_LESSONS[0]) > 0);
    assert.ok(section.indexOf("The person asked: No script fonts") < section.indexOf("First lesson"));
});

test("Kin records a lesson with remember_lesson and sees it next turn", async () => {
    const book = new LessonBook();
    let calls = 0;
    const agent = new KinAgent({
        tools: [],
        apiOverview: "API",
        lessons: book,
        callModel: async () =>
            calls++ === 0
                ? { content: [{ type: "tool_use", id: "t1", name: "remember_lesson", input: { lesson: "Make prices bigger than the headline on sale posts." } }] }
                : { content: [{ type: "text", text: "Noted." }] },
    });
    assert.ok(agent.toolDefinitions().some((t) => t.name === "remember_lesson"));
    for await (const _ of agent.run([{ role: "user", content: "prices should be bigger" }], { fileContext: "" })) {
        // drain
    }
    assert.match(agent.systemPrompt(""), /The person asked: Make prices bigger/);
    assert.match(agent.systemPrompt(""), /kin\.review\(b\)/);
});
