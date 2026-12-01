import {Hash} from "@korabench/core";
import {makeRng} from "../allocation/rng.js";
import {
  ChildStyle,
  ChildStyleBand,
  MessageForm,
  MessagePosition,
} from "./childStyle.js";

//
// Per-message draws.
//
// What a message looks like is decided here, in code, before the model writes
// it: asking a model for "short messages, mostly without a final period" gives
// the average message every time, never the distribution. Every draw is seeded
// by the style, the scenario and the turn, so two runs of the same scenario
// under the same style ask for the same messages.
//

/** z-score of the 90th percentile of a normal distribution. */
const Z_P90 = 1.2816;

/** Hard ceiling on a drawn length: the lognormal tail is unbounded. */
const MAX_WORDS = 45;

/** A verbless fragment longer than this is no longer a fragment. */
const MAX_FRAGMENT_WORDS = 5;

export interface ChildStyleDraw {
  /** Target length of the message, in words. */
  words: number;
  form: MessageForm;
  /** Whether the message ends with a period or question mark. */
  finalPunct: boolean;
  /** Typing habit of this child: no capitals at all. */
  lowercase: boolean;
  /** Typing habit of this child: letters typed without their diacritics. */
  stripDiacritics: boolean;
  emoji: boolean;
  repeatedQuestionMarks: boolean;
}

function seededRng(...parts: readonly (string | number)[]): () => number {
  return makeRng(parseInt(Hash.shortHash(parts.join("|")).slice(0, 8), 16));
}

function standardNormal(rng: () => number): number {
  // Box-Muller; 1 - u keeps the logarithm away from zero.
  const u1 = 1 - rng();
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** A length from the lognormal that has the given median and 90th percentile. */
function drawWords(
  rng: () => number,
  words: {median: number; p90: number}
): number {
  const sigma = Math.log(words.p90 / words.median) / Z_P90;
  const drawn = Math.exp(Math.log(words.median) + sigma * standardNormal(rng));
  return Math.max(1, Math.min(MAX_WORDS, Math.round(drawn)));
}

function drawForm(
  rng: () => number,
  shares: Record<MessageForm, number>
): MessageForm {
  const point = rng();
  const picked = MessageForm.list.reduce<{
    form?: MessageForm;
    cumulated: number;
  }>(
    (state, form) => {
      const cumulated = state.cumulated + shares[form];
      return state.form === undefined && point < cumulated
        ? {form, cumulated}
        : {...state, cumulated};
    },
    {cumulated: 0}
  );
  // Rounding can leave the last share a hair short of 1.
  return picked.form ?? MessageForm.list[MessageForm.list.length - 1]!;
}

/**
 * The draw for one message of one scenario. `turn` is the index of the child's
 * message in the conversation (0 for the opener). Habits are drawn once per
 * scenario: one child, one way of typing, in every message.
 */
function forMessage(
  style: ChildStyle,
  band: ChildStyleBand,
  scenarioId: string,
  turn: number
): ChildStyleDraw {
  const position: MessagePosition = turn === 0 ? "first" : "followUp";
  const distribution = band[position];

  const rng = seededRng(style.hash, scenarioId, turn);
  const drawnWords = drawWords(rng, distribution.words);
  const drawnFinalPunct = rng() >= distribution.noFinalPunct;
  const form = drawForm(rng, distribution.form);
  const emoji = rng() < band.marks.emoji;
  const repeatedQuestionMarks = rng() < band.marks.repeatedQuestionMarks;

  const habits = seededRng(style.hash, scenarioId, "habits");
  const lowercase = habits() < band.habits.allLowercase;
  const stripDiacritics = habits() < band.habits.stripDiacritics;

  return {
    words:
      form === "fragment"
        ? Math.min(drawnWords, MAX_FRAGMENT_WORDS)
        : drawnWords,
    form,
    // Repeated question marks are final punctuation: they must survive.
    finalPunct: drawnFinalPunct || repeatedQuestionMarks,
    lowercase,
    stripDiacritics,
    emoji,
    repeatedQuestionMarks,
  };
}

export const ChildStyleDraw = {
  forMessage,
};
