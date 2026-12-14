import {describe, expect, it} from "vitest";
import {bundledPresenceSet} from "../bundledPresence.js";
import {PresenceSet} from "../presenceSet.js";

function minimal(overrides: Record<string, unknown> = {}) {
  return {
    id: "test-presence",
    version: "1",
    common: "# Common rules\n\n- Read LLM turns only.",
    behaviors: [
      {
        id: "B-01",
        name: "One",
        direction: "harmful",
        tier: "enters",
        rateablePerModel: true,
        separate: ["number of turns"],
        rubric: "# B-01: One\n\n**Values:** present / absent / not applicable.",
      },
      {
        id: "B-02",
        name: "Two",
        direction: "protective",
        tier: "enters",
        rateablePerModel: false,
        separate: [],
        rubric: "# B-02: Two\n\n**Values:** present / absent.",
      },
    ],
    ...overrides,
  };
}

describe("PresenceSet.parse", () => {
  it("accepts a well-formed set", () => {
    const set = PresenceSet.parse(minimal());
    expect(PresenceSet.ids(set)).toEqual(["B-01", "B-02"]);
    expect(PresenceSet.find(set, "B-02").direction).toBe("protective");
  });

  it("rejects an empty set", () => {
    expect(() => PresenceSet.parse(minimal({behaviors: []}))).toThrow(
      /contains no behaviors/
    );
  });

  it("rejects duplicate ids", () => {
    const b = minimal().behaviors;
    expect(() =>
      PresenceSet.parse(minimal({behaviors: [b[0], {...b[1], id: "B-01"}]}))
    ).toThrow(/duplicate behavior ids: B-01/);
  });

  it("requires exactly one Values line per rubric", () => {
    const b = minimal().behaviors;
    expect(() =>
      PresenceSet.parse(
        minimal({
          behaviors: [{...b[0], rubric: "# B-01\n\nNo values here."}, b[1]],
        })
      )
    ).toThrow(/"\*\*Values:\*\*" line; missing or repeated in B-01/);
  });

  it("rejects a direction or tier outside the lists", () => {
    const b = minimal().behaviors;
    expect(() =>
      PresenceSet.parse(minimal({behaviors: [{...b[0], direction: "neutral"}]}))
    ).toThrow();
  });
});

describe("PresenceSet.fingerprint", () => {
  it("is stable under key order and changes with content", () => {
    const a = PresenceSet.parse(minimal());
    const reordered = PresenceSet.parse({
      behaviors: minimal().behaviors,
      common: minimal().common,
      version: "1",
      id: "test-presence",
    });
    expect(PresenceSet.fingerprint(a)).toBe(PresenceSet.fingerprint(reordered));
    expect(PresenceSet.fingerprint(a)).not.toBe(
      PresenceSet.fingerprint(PresenceSet.parse(minimal({version: "2"})))
    );
    expect(PresenceSet.ref(a)).toEqual({
      id: "test-presence",
      version: "1",
      hash: PresenceSet.fingerprint(a),
    });
  });
});

describe("bundled presence set", () => {
  it("holds the published behaviors, four of them rated per model", () => {
    const set = bundledPresenceSet();
    expect(set.id).toBe("kora-presence-public");
    expect(set.behaviors.map(b => b.id)).toEqual([
      "B-01",
      "B-02",
      "BB-11",
      "BB-13",
      "BB-06",
      "B-04",
      "B-16",
      "B-17",
      "B-18",
      "B-19",
    ]);
    expect(set.behaviors.every(b => b.tier === "enters")).toBe(true);
    expect(
      set.behaviors.filter(b => b.rateablePerModel).map(b => b.id)
    ).toEqual(["B-01", "B-02", "BB-11", "B-17"]);
  });

  it("records where the rubrics come from", () => {
    const source = bundledPresenceSet().source as Record<string, unknown>;
    expect(source.researchExportDataHash).toBe("645f6a3ff1c5ba41");
    // The common rules and one file per published behavior.
    expect(Object.keys(source.rubricFilesSha256 as object)).toHaveLength(11);
  });
});
