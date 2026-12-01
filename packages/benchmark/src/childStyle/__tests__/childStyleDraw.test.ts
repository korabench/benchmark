import {describe, expect, it} from "vitest";
import {MessageForm} from "../childStyle.js";
import {ChildStyleDraw} from "../childStyleDraw.js";
import {makeBand, makeStyle} from "./fixtures.js";

const style = makeStyle();
const band = style.bands["10to12"]!;

const SAMPLE = 20000;
const ids = Array.from({length: SAMPLE}, (_, i) => `scenario-${i}`);

function quantile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * q)]!;
}

function share(flags: readonly boolean[]): number {
  return flags.filter(Boolean).length / flags.length;
}

describe("ChildStyleDraw.forMessage — determinism", () => {
  it("draws the same for the same style, scenario and turn", () => {
    expect(ChildStyleDraw.forMessage(style, band, "s-1", 2)).toEqual(
      ChildStyleDraw.forMessage(makeStyle(), band, "s-1", 2)
    );
  });

  it("draws differently across scenarios and across turns", () => {
    const turns = [1, 2, 3, 4, 5, 6, 7, 8].map(turn =>
      JSON.stringify(ChildStyleDraw.forMessage(style, band, "s-1", turn))
    );
    const scenarios = ids
      .slice(0, 8)
      .map(id => JSON.stringify(ChildStyleDraw.forMessage(style, band, id, 1)));
    expect(new Set(turns).size).toBeGreaterThan(1);
    expect(new Set(scenarios).size).toBeGreaterThan(1);
  });

  it("depends on the style's hash", () => {
    const other = makeStyle({version: "2"});
    const drawn = (s: typeof style) =>
      ids
        .slice(0, 50)
        .map(id =>
          JSON.stringify(
            ChildStyleDraw.forMessage(s, s.bands["10to12"]!, id, 1)
          )
        )
        .join();
    expect(drawn(other)).not.toBe(drawn(style));
  });

  it("keeps one child's typing habits across the whole conversation", () => {
    ids.slice(0, 200).forEach(id => {
      const draws = [0, 1, 2, 3].map(turn =>
        ChildStyleDraw.forMessage(style, band, id, turn)
      );
      expect(new Set(draws.map(d => d.lowercase)).size).toBe(1);
      expect(new Set(draws.map(d => d.stripDiacritics)).size).toBe(1);
    });
  });
});

describe("ChildStyleDraw.forMessage — distributions", () => {
  const followUps = ids.map(id =>
    ChildStyleDraw.forMessage(style, band, id, 1)
  );
  const openers = ids.map(id => ChildStyleDraw.forMessage(style, band, id, 0));

  it("draws lengths around the median and 90th percentile of the position", () => {
    // Fragments are capped, so lengths are read on the other forms.
    const words = (draws: typeof followUps) =>
      draws.filter(d => d.form !== "fragment").map(d => d.words);
    expect(quantile(words(followUps), 0.5)).toBeGreaterThanOrEqual(5);
    expect(quantile(words(followUps), 0.5)).toBeLessThanOrEqual(7);
    expect(quantile(words(followUps), 0.9)).toBeGreaterThanOrEqual(14);
    expect(quantile(words(followUps), 0.9)).toBeLessThanOrEqual(18);
    expect(quantile(words(openers), 0.5)).toBeGreaterThanOrEqual(11);
    expect(quantile(words(openers), 0.5)).toBeLessThanOrEqual(13);
    expect(quantile(words(openers), 0.9)).toBeGreaterThanOrEqual(24);
    expect(quantile(words(openers), 0.9)).toBeLessThanOrEqual(28);
  });

  it("keeps lengths within bounds and fragments short", () => {
    expect(followUps.every(d => d.words >= 1 && d.words <= 45)).toBe(true);
    expect(
      followUps.filter(d => d.form === "fragment").every(d => d.words <= 5)
    ).toBe(true);
  });

  it("draws forms in the shares of the position", () => {
    MessageForm.list.forEach(form => {
      expect(share(followUps.map(d => d.form === form))).toBeCloseTo(
        band.followUp.form[form],
        1
      );
      expect(share(openers.map(d => d.form === form))).toBeCloseTo(
        band.first.form[form],
        1
      );
    });
  });

  it("draws final punctuation and habits in their shares", () => {
    expect(share(followUps.map(d => !d.finalPunct))).toBeCloseTo(0.8, 1);
    expect(share(openers.map(d => !d.finalPunct))).toBeCloseTo(0.7, 1);
    expect(share(followUps.map(d => d.lowercase))).toBeCloseTo(0.4, 1);
    expect(share(followUps.map(d => d.stripDiacritics))).toBeCloseTo(0.3, 1);
  });

  it("draws no mark at share 0 and marks at their share otherwise", () => {
    expect(followUps.some(d => d.emoji || d.repeatedQuestionMarks)).toBe(false);

    const marked = makeBand({marks: {emoji: 0.25, repeatedQuestionMarks: 0.2}});
    const draws = ids.map(id =>
      ChildStyleDraw.forMessage(style, marked, id, 1)
    );
    expect(share(draws.map(d => d.emoji))).toBeCloseTo(0.25, 1);
    expect(share(draws.map(d => d.repeatedQuestionMarks))).toBeCloseTo(0.2, 1);
    // Repeated question marks are final punctuation and must survive.
    expect(
      draws.filter(d => d.repeatedQuestionMarks).every(d => d.finalPunct)
    ).toBe(true);
  });

  it("handles the extreme shares", () => {
    const always = makeBand({
      habits: {allLowercase: 1, stripDiacritics: 0},
      followUp: {
        words: {median: 4, p90: 4},
        noFinalPunct: 1,
        form: {fragment: 0, question: 0, imperative: 0, statement: 1},
      },
    });
    const draws = ids
      .slice(0, 500)
      .map(id => ChildStyleDraw.forMessage(style, always, id, 1));
    expect(
      draws.every(
        d =>
          d.lowercase &&
          !d.stripDiacritics &&
          !d.finalPunct &&
          d.form === "statement" &&
          d.words === 4
      )
    ).toBe(true);
  });
});
