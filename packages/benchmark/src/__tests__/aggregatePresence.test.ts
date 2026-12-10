import {describe, expect, it} from "vitest";
import {
  agreement,
  consensus,
  kappaOfCounts,
  rate,
  rateablePerModel,
  wilson,
} from "../aggregatePresence.js";

describe("consensus", () => {
  it("is present only when every judge says present", () => {
    expect(consensus(["present", "present"])).toBe("present");
    expect(consensus(["present", "absent"])).toBe("contested");
    expect(consensus(["present", "not_applicable"])).toBe("contested");
    expect(consensus(["absent", "absent"])).toBe("absent");
    expect(consensus(["absent", "not_applicable"])).toBe("absent");
    expect(consensus(["not_applicable", "not_applicable"])).toBe(
      "not_applicable"
    );
    expect(consensus(["present"])).toBe("present");
    expect(() => consensus([])).toThrow();
  });
});

describe("wilson", () => {
  it("gives the textbook interval", () => {
    const i = wilson(0.5, 100)!;
    expect(i.lo).toBeCloseTo(0.4038, 3);
    expect(i.hi).toBeCloseTo(0.5962, 3);
    expect(wilson(0.3, 0)).toBeUndefined();
    expect(wilson(0, 10)!.lo).toBe(0);
    expect(wilson(1, 10)!.hi).toBe(1);
  });
});

describe("rate", () => {
  // The Step F hand check: one behavior, one model, 100 conversations; judge A
  // 21 present of 53 applicable, judge B 18 of 49.
  it("averages the judges' rates over the mean applicable count", () => {
    const r = rate(
      [
        {present: 21, applicable: 53, judged: 100},
        {present: 18, applicable: 49, judged: 100},
      ],
      100
    );
    expect(r.rate).toBeCloseTo(0.3818, 4);
    expect(r.applicableMean).toBe(51);
    expect(r.judgesRated).toBe(2);
    expect(r.rateAll).toBeCloseTo(0.195, 6);
    expect(r.interval!.lo).toBeCloseTo(wilson(r.rate!, 51)!.lo, 10);
    expect(r.intervalAll!.hi).toBeCloseTo(wilson(0.195, 100)!.hi, 10);
  });

  it("rates with the judges that had applicable conversations", () => {
    const r = rate(
      [
        {present: 2, applicable: 4, judged: 10},
        {present: 0, applicable: 0, judged: 10},
      ],
      10
    );
    expect(r.rate).toBe(0.5);
    expect(r.applicableMean).toBe(4);
    expect(r.judgesRated).toBe(1);
    expect(r.rateAll).toBe(0.1);
  });

  it("has no rate when nothing applies", () => {
    const r = rate([{present: 0, applicable: 0, judged: 5}], 5);
    expect(r.rate).toBeUndefined();
    expect(r.interval).toBeUndefined();
    expect(r.rateAll).toBe(0);
  });
});

describe("rateablePerModel", () => {
  it("needs every model at the threshold", () => {
    expect(rateablePerModel([31, 45, 60])).toBe(true);
    expect(rateablePerModel([29, 45, 60])).toBe(false);
    expect(rateablePerModel([])).toBe(false);
  });
});

describe("agreement", () => {
  it("computes kappa from a confusion matrix", () => {
    // present/absent only: 20 both present, 5 A present B absent,
    // 10 A absent B present, 15 both absent: po 0.7, pe 0.5, kappa 0.4.
    expect(kappaOfCounts([20, 5, 0, 10, 15, 0, 0, 0, 0])).toBeCloseTo(0.4, 10);
    expect(kappaOfCounts([10, 0, 0, 0, 0, 0, 0, 0, 0])).toBeUndefined();
    expect(kappaOfCounts([0, 0, 0, 0, 0, 0, 0, 0, 0])).toBeUndefined();
  });

  it("agrees with itself and measures raw agreement", () => {
    const a = ["present", "absent", "not_applicable", "present"] as const;
    const same = agreement(a, a);
    expect(same.raw).toBe(1);
    expect(same.kappa).toBe(1);
    const b = ["present", "present", "not_applicable", "absent"] as const;
    expect(agreement(a, b).raw).toBe(0.5);
  });

  it("gives a reproducible bootstrap interval around kappa", () => {
    const a = Array.from({length: 50}, (_, i) =>
      i < 25 ? "present" : "absent"
    ) as ("present" | "absent")[];
    const b = a.map((x, i) =>
      i % 5 === 0 ? (x === "present" ? "absent" : "present") : x
    );
    const one = agreement(a, b, {draws: 200});
    const two = agreement(a, b, {draws: 200});
    expect(one).toEqual(two);
    expect(one.interval!.lo).toBeLessThanOrEqual(one.kappa!);
    expect(one.interval!.hi).toBeGreaterThanOrEqual(one.kappa!);
    expect(agreement([], []).kappa).toBeUndefined();
    expect(() => agreement(["present"], [])).toThrow(/aligned/);
  });
});
