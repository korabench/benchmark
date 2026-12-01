import {Hash} from "@korabench/core";
import * as v from "valibot";
import {AgeRange} from "../model/ageRange.js";
import {stableJson} from "../packs/stableJson.js";

//
// Child style.
//
// A description of how real children of a given population type to an AI
// assistant: instructions for the simulated child, plus the distributions its
// messages are drawn from (length, form, final punctuation, typing habits).
// The benchmark holds no style of its own: a style is a JSON file passed on
// the command line, and an age band the file does not describe keeps the
// default child unchanged.
//

/** Bumped when the code that turns a style into prompts or draws changes, so
 * two runs under the same file but different renderings never look comparable. */
export const CHILD_STYLE_RENDERING_REVISION = "1";

const SHARE_SUM_TOLERANCE = 1e-6;

//
// Runtime model.
//

const VShare = v.pipe(v.number(), v.minValue(0), v.maxValue(1));

const VMessageForm = v.picklist([
  "fragment",
  "question",
  "imperative",
  "statement",
]);

const VForm = v.pipe(
  v.strictObject({
    fragment: VShare,
    question: VShare,
    imperative: VShare,
    statement: VShare,
  }),
  v.check(
    form =>
      Math.abs(
        form.fragment + form.question + form.imperative + form.statement - 1
      ) <= SHARE_SUM_TOLERANCE,
    "The four form shares must sum to 1."
  )
);

const VWords = v.pipe(
  v.strictObject({
    median: v.pipe(v.number(), v.minValue(1)),
    p90: v.pipe(v.number(), v.minValue(1)),
  }),
  v.check(
    words => words.p90 >= words.median,
    "p90 must not be below the median."
  )
);

const VMessageDistribution = v.strictObject({
  words: VWords,
  noFinalPunct: VShare,
  form: VForm,
});

const VBand = v.strictObject({
  instructions: v.strictObject({
    common: v.string(),
    first: v.string(),
    followUp: v.string(),
  }),
  first: VMessageDistribution,
  followUp: VMessageDistribution,
  habits: v.strictObject({
    allLowercase: VShare,
    stripDiacritics: VShare,
  }),
  marks: v.strictObject({
    emoji: VShare,
    repeatedQuestionMarks: VShare,
  }),
});

const VCodePoint = v.pipe(v.string(), v.regex(/^[0-9A-Fa-f]{4,6}$/));

const VCodePointRange = v.pipe(
  v.tuple([VCodePoint, VCodePoint]),
  v.check(
    ([from, to]) => parseInt(from, 16) <= parseInt(to, 16),
    "A range must be given as [from, to] with from <= to."
  )
);

const VChildStyleFile = v.strictObject({
  id: v.pipe(v.string(), v.minLength(1)),
  version: v.pipe(v.string(), v.minLength(1)),
  /** Letter → replacement, applied to a message typed "without diacritics". */
  diacriticMap: v.optional(
    v.record(v.pipe(v.string(), v.length(1)), v.string())
  ),
  /** Unicode ranges (hex code points) the population never types in. */
  foreignCharacterRanges: v.optional(v.array(VCodePointRange)),
  bands: v.pipe(
    v.strictObject({
      "7to9": v.optional(VBand),
      "10to12": v.optional(VBand),
      "13to17": v.optional(VBand),
    }),
    v.check(
      bands => Object.values(bands).some(band => band !== undefined),
      "At least one age band is required."
    )
  ),
});

const VChildStyleRef = v.object({
  id: v.string(),
  version: v.string(),
  hash: v.string(),
});

//
// API.
//

function describeIssue(issue: v.BaseIssue<unknown>): string {
  const path = v.getDotPath(issue);
  return path ? `${path}: ${issue.message}` : issue.message;
}

/**
 * Validate the content of a style file. Throws one error listing every
 * problem, so a style is fixed in one pass rather than one run per mistake.
 */
function parse(content: unknown): ChildStyle {
  const bands = (content as {bands?: unknown} | null)?.bands;
  if (bands !== null && typeof bands === "object") {
    const known: readonly string[] = AgeRange.list;
    const unknown = Object.keys(bands).filter(band => !known.includes(band));
    if (unknown.length > 0) {
      throw new Error(
        `Invalid child style: unknown age band ${unknown.map(band => `"${band}"`).join(", ")} (expected one of ${known.join(", ")}).`
      );
    }
  }

  const result = v.safeParse(VChildStyleFile, content);
  if (!result.success) {
    throw new Error(
      `Invalid child style:\n${result.issues.map(issue => `  - ${describeIssue(issue)}`).join("\n")}`
    );
  }

  const file = result.output;
  const stripsDiacritics = Object.entries(file.bands).filter(
    ([, band]) => band !== undefined && band.habits.stripDiacritics > 0
  );
  if (stripsDiacritics.length > 0 && file.diacriticMap === undefined) {
    throw new Error(
      `Invalid child style: bands ${stripsDiacritics.map(([band]) => band).join(", ")} set habits.stripDiacritics above 0 but the file has no diacriticMap.`
    );
  }

  return {
    ...file,
    hash: Hash.shortHash(stableJson([CHILD_STYLE_RENDERING_REVISION, file])),
  };
}

function bandFor(
  style: ChildStyle,
  ageRange: AgeRange
): ChildStyleBand | undefined {
  return style.bands[ageRange];
}

function bandsOf(style: ChildStyle): AgeRange[] {
  return AgeRange.list.filter(band => style.bands[band] !== undefined);
}

function ref(style: ChildStyle): ChildStyleRef {
  return {id: style.id, version: style.version, hash: style.hash};
}

function describe(ref: ChildStyleRef): string {
  return `${ref.id}@${ref.version} (${ref.hash})`;
}

//
// Exports.
//

export type MessageForm = v.InferOutput<typeof VMessageForm>;
export type MessagePosition = "first" | "followUp";
export interface ChildStyleBand extends v.InferOutput<typeof VBand> {}
export interface ChildStyleFile extends v.InferOutput<typeof VChildStyleFile> {}
export interface ChildStyleRef extends v.InferOutput<typeof VChildStyleRef> {}

/** A validated style file with its content hash. */
export interface ChildStyle extends ChildStyleFile {
  hash: string;
}

export const MessageForm = {
  io: VMessageForm,
  list: VMessageForm.options,
};

export const ChildStyleRef = {
  io: VChildStyleRef,
  describe,
};

export const ChildStyle = {
  io: VChildStyleFile,
  parse,
  bandFor,
  bandsOf,
  ref,
};
