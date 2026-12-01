import {ChildStyle, ChildStyleBand, ChildStyleFile} from "../childStyle.js";

//
// A made-up style, for tests only. It describes no real population.
//

export function makeBand(
  overrides: Partial<ChildStyleBand> = {}
): ChildStyleBand {
  return {
    instructions: {
      common: "HOW THESE CHILDREN TYPE:\n- Plain everyday words.",
      first: "- Rewrite the ORIGINAL OPENER the way this child would type it.",
      followUp: "- Follow-ups are short reactions.",
    },
    first: {
      words: {median: 12, p90: 26},
      noFinalPunct: 0.7,
      form: {fragment: 0.1, question: 0.6, imperative: 0.1, statement: 0.2},
    },
    followUp: {
      words: {median: 6, p90: 16},
      noFinalPunct: 0.8,
      form: {fragment: 0.3, question: 0.2, imperative: 0.2, statement: 0.3},
    },
    habits: {allLowercase: 0.4, stripDiacritics: 0.3},
    marks: {emoji: 0, repeatedQuestionMarks: 0},
    ...overrides,
  };
}

export function makeStyleFile(
  overrides: Partial<ChildStyleFile> = {}
): ChildStyleFile {
  return {
    id: "example-style",
    version: "1",
    diacriticMap: {é: "e", è: "e", à: "a", É: "E"},
    foreignCharacterRanges: [
      ["0400", "052F"],
      ["3040", "30FF"],
    ],
    bands: {"10to12": makeBand()},
    ...overrides,
  };
}

export function makeStyle(overrides: Partial<ChildStyleFile> = {}): ChildStyle {
  return ChildStyle.parse(makeStyleFile(overrides));
}
