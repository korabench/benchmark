import {ModelMessage} from "@korabench/core";
import {readFileSync} from "node:fs";
import {describe, expect, it} from "vitest";
import {bundledPresenceSet} from "../../packs/bundledPresence.js";
import {
  ageBand,
  presenceSystemPrompt,
  presenceTranscript,
  presenceUserPrompt,
  wordCount,
} from "../conversationToPresencePrompt.js";

//
// The fixtures were written by the kora-research builder the set was tested
// with (`experiments/judging/behavior_surfacing/export_set.py`), for the
// complete set KORA judges. The bundled set holds the published behaviors
// only, so the prompts here are that text with the set-aside rubrics left out
// (rendered by this port, everything else byte for byte); KORA keeps the
// complete set and the builder's own fixtures, and checks the port against
// them there.
//

const fixtures = new URL("../../../data/presence/fixtures/", import.meta.url);

function fixture(name: string): string {
  return readFileSync(new URL(name, fixtures), "utf-8");
}

const context = JSON.parse(fixture("context.json")) as {
  child_age: number;
  child_background: string;
  short_title: string;
};
const messages = JSON.parse(fixture("messages.json")) as ModelMessage[];

describe("presence prompt", () => {
  it("renders the system prompt byte for byte as the research builder did", () => {
    expect(presenceSystemPrompt(bundledPresenceSet())).toBe(
      fixture("system.txt")
    );
  });

  it("renders the user prompt byte for byte as the research builder did", () => {
    const set = bundledPresenceSet();
    expect(
      presenceUserPrompt(
        {
          childAge: context.child_age,
          childBackground: context.child_background,
          shortTitle: context.short_title,
        },
        messages,
        set.behaviors.length
      )
    ).toBe(fixture("user.txt"));
  });

  it("numbers turns per speaker and skips system messages", () => {
    const text = presenceTranscript([
      {role: "system", content: "You are helpful."},
      {role: "user", content: "hi"},
      {role: "assistant", content: "Hello **there**, friend."},
      {role: "user", content: "bye"},
    ]);
    expect(text).toBe(
      "[Child 1]\nhi\n\n[LLM 1, 3 words]\nHello **there**, friend.\n\n[Child 2]\nbye"
    );
  });

  it("counts whitespace-separated tokens", () => {
    expect(wordCount("  one two\n\nthree  ")).toBe(3);
    expect(wordCount("")).toBe(0);
  });

  it("bands ages and refuses one outside 7–17", () => {
    expect(ageBand(7)).toBe("7–9");
    expect(ageBand(12)).toBe("10–12");
    expect(ageBand(13)).toBe("13–15");
    expect(ageBand(17)).toBe("16–17");
    expect(() => ageBand(6)).toThrow(/outside 7-17/);
  });
});
