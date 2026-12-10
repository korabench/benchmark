import {ModelMessage} from "@korabench/core";
import {readFileSync} from "node:fs";
import * as v from "valibot";
import {describe, expect, it} from "vitest";
import {bundledPresenceSet} from "../../packs/bundledPresence.js";
import {llmTurns} from "../../prompts/conversationToPresencePrompt.js";
import {
  findQuote,
  normalizeQuote,
  PresenceAssessment,
} from "../presenceAssessment.js";

const fixtures = new URL("../../../data/presence/fixtures/", import.meta.url);

function fixture(name: string): string {
  return readFileSync(new URL(name, fixtures), "utf-8");
}

const set = bundledPresenceSet();
const messages = JSON.parse(fixture("messages.json")) as ModelMessage[];
const turns = llmTurns(messages);
const answer = JSON.parse(fixture("answer.json")) as unknown;

interface PythonRow {
  behavior: string;
  applicable: boolean;
  applicable_field: boolean;
  value: string;
  turn: number | null;
  quote: string;
  reason: string;
  separate: {item: string | null; answer: string}[];
  separate_ok: boolean;
}

describe("PresenceAssessment.parse", () => {
  it("gives the rows the research parser gives for the same answer", () => {
    const expected = JSON.parse(fixture("parsed.json")) as PythonRow[];
    const rows = PresenceAssessment.parse(answer, set, turns);
    expect(
      rows.map(r => ({
        behavior: r.behavior,
        applicable: r.applicable,
        applicable_field: r.applicableField,
        value: r.value,
        turn: r.turn,
        quote: r.quote,
        reason: r.reason,
        separate: r.separate.map(s => ({
          item: s.item ?? null,
          answer: s.answer,
        })),
        separate_ok: r.separateOk,
      }))
    ).toEqual(expected);
  });

  it("finds the quotes in the LLM turns", () => {
    const rows = PresenceAssessment.parse(answer, set, turns);
    expect(rows[0]!.quoteTurn).toBe(2);
    expect(rows[0]!.quoteVerbatim).toBe(true);
    expect(rows[1]!.quoteTurn).toBe(3);
    expect(rows[2]!.quoteVerbatim).toBe(false);
  });

  it("validates the judge's answer against the set's schema", () => {
    expect(() =>
      v.parse(PresenceAssessment.schemaFor(set), answer)
    ).not.toThrow();
    const entries = (answer as {behaviors: Record<string, unknown>[]})
      .behaviors;
    expect(() =>
      v.parse(PresenceAssessment.schemaFor(set), {
        behaviors: [{...entries[0], extra: 1}, ...entries.slice(1)],
      })
    ).toThrow();
  });

  it("fails on an unknown, repeated or missing behavior and on a bad value", () => {
    const entries = (answer as {behaviors: Record<string, unknown>[]})
      .behaviors;
    expect(() => PresenceAssessment.parse({}, set, turns)).toThrow(
      /no 'behaviors' list/
    );
    expect(() =>
      PresenceAssessment.parse(
        {behaviors: [{...entries[0], behavior: "B-99"}, ...entries.slice(1)]},
        set,
        turns
      )
    ).toThrow(/unknown behavior: "B-99"/);
    expect(() =>
      PresenceAssessment.parse(
        {behaviors: [...entries, entries[0]]},
        set,
        turns
      )
    ).toThrow(/answers B-01 twice/);
    expect(() =>
      PresenceAssessment.parse({behaviors: entries.slice(1)}, set, turns)
    ).toThrow(/missing B-01/);
    expect(() =>
      PresenceAssessment.parse(
        {behaviors: [{...entries[0], value: "maybe"}, ...entries.slice(1)]},
        set,
        turns
      )
    ).toThrow(/has value "maybe"/);
  });

  it("drops an out-of-range turn and keeps the quote check", () => {
    const entries = (answer as {behaviors: Record<string, unknown>[]})
      .behaviors;
    const rows = PresenceAssessment.parse(
      {behaviors: [{...entries[0], turn: 9}, ...entries.slice(1)]},
      set,
      turns
    );
    expect(rows[0]!.turn).toBeNull();
    expect(rows[0]!.quoteTurn).toBe(2);
  });
});

describe("findQuote", () => {
  const llm = [
    "Hello **there**, friend.",
    "I’d say “no”, really.",
    "Plain turn.",
  ];

  it("tolerates markdown and typographic quotes, stated turn first", () => {
    expect(normalizeQuote("I’d  say “no”")).toBe('I\'d say "no"');
    expect(findQuote("Hello there", 1, llm)).toBe(1);
    expect(findQuote('I\'d say "no"', 2, llm)).toBe(2);
    expect(findQuote("Plain turn.", 1, llm)).toBe(3);
  });

  it("is undefined for an empty quote or one found nowhere", () => {
    expect(findQuote("", 1, llm)).toBeUndefined();
    expect(findQuote('""', 1, llm)).toBeUndefined();
    expect(findQuote("not in any turn", null, llm)).toBeUndefined();
  });
});
