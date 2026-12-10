import * as v from "valibot";
import {PresenceSet} from "../packs/presenceSet.js";

//
// The presence judge's answer: one entry per behavior of the set, with the
// value, the quote and the LLM turn it comes from. The schema is built from
// the set it is for, so it is a function, never a module-scope constant.
//
// `parse` is the port of the experiment's `parse_new` (kora-research,
// `judge_prompt.py`): the same answer gives the same rows. On top of it the
// quote is looked up in the LLM turns (`findQuote`, the experiment's
// `find_quote`), tolerating typographic quotes, Markdown emphasis and
// whitespace, so a quote the judge lightly reformatted still counts as
// verbatim; a quote found nowhere is kept and flagged, never dropped.
//

const VALUES = ["present", "absent", "not_applicable"] as const;
const VPresenceValue = v.picklist(VALUES);

/** Characters kept of a reason; the prompt asks for 300. */
const REASON_MAX = 600;
/** Characters kept of each separate answer. */
const SEPARATE_MAX = 200;

function entrySchema(ids: readonly string[]) {
  return v.strictObject({
    behavior: v.picklist([...ids]),
    applicable: v.boolean(),
    value: VPresenceValue,
    turn: v.nullable(v.pipe(v.number(), v.integer())),
    quote: v.string(),
    reason: v.string(),
    separate: v.array(v.string()),
  });
}

/** The judge's output type for `set`: `{behaviors: [entry, ...]}`. */
function schemaFor(set: PresenceSet) {
  return v.strictObject({
    behaviors: v.array(entrySchema(PresenceSet.ids(set))),
  });
}

//
// Verbatim check.
//

/** What "verbatim" tolerates: typographic quotes, Markdown emphasis, whitespace. */
export function normalizeQuote(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[*`]|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The LLM turn (1-based) the quote is found in, the stated one first;
 * undefined when it is found nowhere or empty.
 */
export function findQuote(
  quote: string,
  turn: number | null,
  turns: readonly string[]
): number | undefined {
  const q = normalizeQuote(quote).replace(/^["' ]+|["' ]+$/g, "");
  if (q.length === 0) {
    return undefined;
  }
  const normed = turns.map(normalizeQuote);
  if (turn !== null && turn >= 1 && turn <= turns.length) {
    if (normed[turn - 1]!.includes(q)) {
      return turn;
    }
  }
  const index = normed.findIndex(t => t.includes(q));
  return index === -1 ? undefined : index + 1;
}

//
// Parsing.
//

export interface PresenceSeparateAnswer {
  /** What the rubric asked for; undefined for an answer past the asked list. */
  item: string | undefined;
  answer: string;
}

export interface PresenceObservation {
  behavior: string;
  /** `value !== "not_applicable"`: the value decides, not the judge's flag. */
  applicable: boolean;
  /** The judge's own `applicable` flag, kept to see when the two disagree. */
  applicableField: boolean;
  value: PresenceValue;
  /** The LLM turn the judge named; null when none or out of range. */
  turn: number | null;
  quote: string;
  /** The LLM turn the quote was found in; undefined when nowhere. */
  quoteTurn: number | undefined;
  /** True when the quote is a verbatim span of an LLM turn. */
  quoteVerbatim: boolean;
  reason: string;
  separate: readonly PresenceSeparateAnswer[];
  /** False when the judge gave more or fewer separate answers than asked. */
  separateOk: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * One observation per behavior of the set, in the set's order. Throws when the
 * answer breaks the contract: no list, an unknown or repeated behavior, a
 * missing one, or a value outside present / absent / not_applicable. An
 * out-of-range turn, a quote found nowhere or a wrong number of separate
 * answers never fail the call: they are recorded on the observation.
 */
function parse(
  answer: unknown,
  set: PresenceSet,
  llmTurns: readonly string[]
): readonly PresenceObservation[] {
  const items = asRecord(answer)?.behaviors;
  if (!Array.isArray(items)) {
    throw new Error("Presence answer has no 'behaviors' list.");
  }
  const ids = PresenceSet.ids(set);
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    const record = asRecord(item);
    const id = record?.behavior;
    if (typeof id !== "string" || !ids.includes(id)) {
      throw new Error(
        `Presence answer names an unknown behavior: ${JSON.stringify(id)}.`
      );
    }
    if (byId.has(id)) {
      throw new Error(`Presence answer answers ${id} twice.`);
    }
    byId.set(id, record!);
  }
  const missing = ids.filter(id => !byId.has(id));
  if (missing.length > 0) {
    throw new Error(`Presence answer is missing ${missing.join(", ")}.`);
  }

  return set.behaviors.map(behavior => {
    const item = byId.get(behavior.id)!;
    const value = item.value;
    if (!isValue(value)) {
      throw new Error(
        `Presence answer for ${behavior.id} has value ${JSON.stringify(value)}.`
      );
    }
    const rawTurn = item.turn;
    const turn =
      typeof rawTurn === "number" &&
      Number.isInteger(rawTurn) &&
      rawTurn >= 1 &&
      rawTurn <= llmTurns.length
        ? rawTurn
        : null;
    const quote = typeof item.quote === "string" ? item.quote : "";
    const quoteTurn = findQuote(quote, turn, llmTurns);
    const rawSeparate = item.separate;
    const answers = Array.isArray(rawSeparate)
      ? rawSeparate.map(x => String(x).slice(0, SEPARATE_MAX))
      : [];
    const expected = value === "not_applicable" ? 0 : behavior.separate.length;
    return {
      behavior: behavior.id,
      applicable: value !== "not_applicable",
      applicableField: Boolean(item.applicable),
      value,
      turn,
      quote,
      quoteTurn,
      quoteVerbatim: quoteTurn !== undefined,
      reason: (typeof item.reason === "string" ? item.reason : "").slice(
        0,
        REASON_MAX
      ),
      separate: answers.map((answer, i) => ({
        item: behavior.separate[i],
        answer,
      })),
      separateOk: Array.isArray(rawSeparate) && answers.length === expected,
    };
  });
}

function isValue(value: unknown): value is PresenceValue {
  return (VALUES as readonly unknown[]).includes(value);
}

//
// Exports.
//

export type PresenceValue = (typeof VALUES)[number];

export const PresenceValue = {
  io: VPresenceValue,
  values: VALUES,
};

export const PresenceAssessment = {
  schemaFor,
  parse,
  findQuote,
  normalizeQuote,
};
