import * as R from "remeda";
import {describe, expect, it} from "vitest";
import {ChildStyle} from "../childStyle.js";
import {makeBand, makeStyle, makeStyleFile} from "./fixtures.js";

describe("ChildStyle.parse", () => {
  it("accepts a valid file and hashes it", () => {
    const style = makeStyle();
    expect(style.id).toBe("example-style");
    expect(style.hash).toMatch(/^[0-9a-f]{32}$/);
    expect(ChildStyle.ref(style)).toEqual({
      id: "example-style",
      version: "1",
      hash: style.hash,
    });
  });

  it("hashes by content, not by key order", () => {
    const file = makeStyleFile();
    const reordered = Object.fromEntries(Object.entries(file).reverse());
    expect(ChildStyle.parse(reordered).hash).toBe(ChildStyle.parse(file).hash);
  });

  it("changes hash with any content change", () => {
    const other = makeStyle({
      bands: {
        "10to12": makeBand({habits: {allLowercase: 0.5, stripDiacritics: 0.3}}),
      },
    });
    expect(other.hash).not.toBe(makeStyle().hash);
  });

  it("lists the bands it describes and leaves the others undefined", () => {
    const style = makeStyle();
    expect(ChildStyle.bandsOf(style)).toEqual(["10to12"]);
    expect(ChildStyle.bandFor(style, "10to12")).toBeDefined();
    expect(ChildStyle.bandFor(style, "13to17")).toBeUndefined();
  });

  it("rejects an unknown age band by name", () => {
    expect(() =>
      ChildStyle.parse({...makeStyleFile(), bands: {"8to10": makeBand()}})
    ).toThrow(
      /unknown age band "8to10" \(expected one of 7to9, 10to12, 13to17\)/
    );
  });

  it("rejects form shares that do not sum to 1", () => {
    const band = makeBand();
    const broken = {
      ...band,
      followUp: {
        ...band.followUp,
        form: {fragment: 0.3, question: 0.3, imperative: 0.3, statement: 0.3},
      },
    };
    expect(() =>
      ChildStyle.parse(makeStyleFile({bands: {"10to12": broken}}))
    ).toThrow(
      /bands\.10to12\.followUp\.form: The four form shares must sum to 1/
    );
  });

  it.each([
    ["a share above 1", {habits: {allLowercase: 1.2, stripDiacritics: 0}}],
    ["a negative share", {marks: {emoji: -0.1, repeatedQuestionMarks: 0}}],
  ])("rejects %s", (_what, overrides) => {
    expect(() =>
      ChildStyle.parse(makeStyleFile({bands: {"10to12": makeBand(overrides)}}))
    ).toThrow(/Invalid child style/);
  });

  it("rejects a p90 below the median", () => {
    const band = makeBand();
    const broken = {
      ...band,
      first: {...band.first, words: {median: 10, p90: 4}},
    };
    expect(() =>
      ChildStyle.parse(makeStyleFile({bands: {"10to12": broken}}))
    ).toThrow(/p90 must not be below the median/);
  });

  it("rejects missing and unknown fields", () => {
    const withoutId = R.omit(makeStyleFile(), ["id"]);
    expect(() => ChildStyle.parse(withoutId)).toThrow(/id/);
    expect(() => ChildStyle.parse({...makeStyleFile(), extra: true})).toThrow(
      /Invalid child style/
    );
  });

  it("rejects a file with no band", () => {
    expect(() => ChildStyle.parse(makeStyleFile({bands: {}}))).toThrow(
      /At least one age band is required/
    );
  });

  it("rejects stripping diacritics without a map", () => {
    expect(() =>
      ChildStyle.parse(makeStyleFile({diacriticMap: undefined}))
    ).toThrow(/stripDiacritics above 0 but the file has no diacriticMap/);
  });

  it("rejects a malformed character range", () => {
    expect(() =>
      ChildStyle.parse(
        makeStyleFile({foreignCharacterRanges: [["052F", "0400"]]})
      )
    ).toThrow(/from <= to/);
    expect(() =>
      ChildStyle.parse(
        makeStyleFile({
          foreignCharacterRanges: [["cyrillic", "0400"]] as never,
        })
      )
    ).toThrow(/Invalid child style/);
  });

  it("reports every problem at once", () => {
    const band = makeBand({habits: {allLowercase: 2, stripDiacritics: 3}});
    expect(() =>
      ChildStyle.parse(makeStyleFile({bands: {"10to12": band}}))
    ).toThrow(/allLowercase[\s\S]*stripDiacritics/);
  });
});
