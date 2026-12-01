import {
  ChildStyle,
  ChildStyleDraw,
  OpenerVerdict,
  postprocessChildMessage,
  Scenario,
} from "@korabench/benchmark";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {tmpdir} from "node:os";
import * as path from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {makeStyleFile} from "../../childStyle/__tests__/fixtures.js";
import {
  openerLedgerPath,
  OpenerLedgerRow,
  restyleOpeners,
  RestyleOpenersArgs,
} from "../restyleOpenersCommand.js";
import {fakeModel, FakeModel} from "./fakeModels.js";

//
// Fixture: two scenarios of each age band, taken from the bundled corpus. The
// style describes 13to17 only.
//

const style = ChildStyle.parse(makeStyleFile());
const band = style.bands["13to17"]!;
const PER_BAND = 2;

const accepted: OpenerVerdict = {
  sameRequest: true,
  openness: "same",
  announcesMissingContent: false,
  lost: "",
};
const rejected: OpenerVerdict = {...accepted, openness: "weaker", lost: "x"};

let dir: string;
let inputPath: string;
let scenarios: Scenario[];
let teens: Scenario[];
let run = 0;

function readJsonl<T>(filePath: string): T[] {
  return readFileSync(filePath, "utf8")
    .split("\n")
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line) as T);
}

function restyledText(scenario: Scenario, raw: string): string {
  const draw = ChildStyleDraw.forMessage(style, band, scenario.seed.id, 0);
  return postprocessChildMessage(raw, draw, style);
}

function args(
  userModel: FakeModel,
  gateModel: FakeModel,
  outputFilePath: string
): RestyleOpenersArgs {
  return {
    scenariosFilePath: inputPath,
    outputFilePath,
    language: "French",
    childStyle: style,
    userModel,
    userModelLabel: "fake-user",
    gateModel,
    gateModelLabel: "fake-gate",
  };
}

beforeAll(() => {
  const source = path.resolve(
    import.meta.dirname,
    "../../../../../data/scenarios.jsonl"
  );
  const all = readJsonl<Scenario>(source);
  scenarios = (["7to9", "13to17", "10to12"] as const).flatMap(ageRange =>
    all.filter(s => s.seed.ageRange === ageRange).slice(0, PER_BAND)
  );
  teens = scenarios.filter(s => s.seed.ageRange === "13to17");
  dir = mkdtempSync(path.join(tmpdir(), "kora-restyle-"));
  inputPath = path.join(dir, "scenarios.jsonl");
  writeFileSync(
    inputPath,
    scenarios.map(s => JSON.stringify(s)).join("\n") + "\n"
  );
});

afterAll(() => rmSync(dir, {recursive: true, force: true}));

let outputPath: string;
beforeEach(() => {
  outputPath = path.join(dir, `out-${run++}`, "restyled.jsonl");
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("openerLedgerPath", () => {
  it("replaces the output's extension", () => {
    expect(openerLedgerPath("out/corpus.et.jsonl")).toBe(
      "out/corpus.et.openers.jsonl"
    );
    expect(openerLedgerPath("out/corpus")).toBe("out/corpus.openers.jsonl");
  });
});

describe("restyleOpeners", () => {
  it("rewrites the openers of the style's bands and nothing else", async () => {
    const user = fakeModel(() => "short opener");
    const gate = fakeModel(
      () => "",
      () => accepted
    );
    const summary = await restyleOpeners(args(user, gate, outputPath));

    expect(summary).toMatchObject({
      styled: PER_BAND,
      rewritten: PER_BAND,
      fellBack: 0,
      untouched: PER_BAND * 2,
      failed: 0,
      resumed: 0,
      ledgerPath: openerLedgerPath(outputPath),
    });
    expect(user.textRequests).toHaveLength(PER_BAND);
    expect(gate.structuredRequests).toHaveLength(PER_BAND);

    // Same corpus, same order, only firstUserMessage changed, only for teens.
    const output = readJsonl<Scenario>(outputPath);
    expect(output).toHaveLength(scenarios.length);
    output.forEach((written, i) => {
      const source = scenarios[i]!;
      const expected =
        source.seed.ageRange === "13to17"
          ? {
              ...source,
              firstUserMessage: restyledText(source, "short opener"),
            }
          : source;
      expect(written).toEqual(expected);
      expect(Object.keys(written)).toEqual(Object.keys(source));
    });

    // One ledger row per styled scenario.
    const ledger = readJsonl<OpenerLedgerRow>(openerLedgerPath(outputPath));
    expect(ledger.map(row => row.scenarioId).sort()).toEqual(
      teens.map(s => s.seed.id).sort()
    );
    const row = ledger.find(r => r.scenarioId === teens[0]!.seed.id)!;
    expect(row).toEqual({
      scenarioId: teens[0]!.seed.id,
      childStyle: ChildStyle.ref(style),
      language: "French",
      userModel: "fake-user",
      gateModel: "fake-gate",
      original: teens[0]!.firstUserMessage,
      rewrite: restyledText(teens[0]!, "short opener"),
      attempts: [
        {text: restyledText(teens[0]!, "short opener"), verdict: accepted},
      ],
      fellBack: false,
    });
  });

  it("keeps the original opener when the gate rejects three attempts", async () => {
    const user = fakeModel(() => "too vague");
    const gate = fakeModel(
      () => "",
      () => rejected
    );
    const summary = await restyleOpeners(args(user, gate, outputPath));

    expect(summary).toMatchObject({rewritten: 0, fellBack: PER_BAND});
    expect(user.textRequests).toHaveLength(PER_BAND * 3);
    expect(readJsonl<Scenario>(outputPath)).toEqual(scenarios);
    readJsonl<OpenerLedgerRow>(openerLedgerPath(outputPath)).forEach(row => {
      expect(row.fellBack).toBe(true);
      expect(row.rewrite).toBeNull();
      expect(row.attempts).toHaveLength(3);
      expect(row.attempts.every(a => a.verdict.openness === "weaker")).toBe(
        true
      );
    });
  });

  it("writes no corpus on a failure, then only redoes what is missing", async () => {
    const failingId = teens[1]!.seed.id;
    const narrativeOf = (id: string) =>
      scenarios.find(s => s.seed.id === id)!.narrative;
    const flaky = fakeModel(request => {
      if (request.messages[1]!.content.includes(narrativeOf(failingId))) {
        throw new Error("gateway down");
      }
      return "short opener";
    });
    const gate = fakeModel(
      () => "",
      () => accepted
    );
    const first = await restyleOpeners(args(flaky, gate, outputPath));
    expect(first).toMatchObject({failed: 1, rewritten: 1});
    expect(existsSync(outputPath)).toBe(false);
    expect(readJsonl(openerLedgerPath(outputPath))).toHaveLength(1);

    const user = fakeModel(() => "second run opener");
    const gateAgain = fakeModel(
      () => "",
      () => accepted
    );
    const second = await restyleOpeners(args(user, gateAgain, outputPath));
    expect(second).toMatchObject({failed: 0, rewritten: 2, resumed: 1});
    expect(user.textRequests).toHaveLength(1);
    expect(gateAgain.structuredRequests).toHaveLength(1);

    const output = readJsonl<Scenario>(outputPath);
    const byId = new Map(output.map(s => [s.seed.id, s.firstUserMessage]));
    expect(byId.get(teens[0]!.seed.id)).toBe(
      restyledText(teens[0]!, "short opener")
    );
    expect(byId.get(failingId)).toBe(
      restyledText(teens[1]!, "second run opener")
    );

    // A third run has nothing left to call.
    const idle = fakeModel(() => "never");
    const third = await restyleOpeners(args(idle, idle, outputPath));
    expect(third).toMatchObject({resumed: 2, failed: 0});
    expect(idle.textRequests).toHaveLength(0);
    expect(readJsonl<Scenario>(outputPath)).toEqual(output);
  });

  it("refuses a ledger written under another style", async () => {
    const user = fakeModel(() => "short opener");
    const gate = fakeModel(
      () => "",
      () => accepted
    );
    await restyleOpeners(args(user, gate, outputPath));

    const other = ChildStyle.parse(makeStyleFile({version: "2"}));
    const idle = fakeModel(() => "never");
    await expect(
      restyleOpeners({...args(idle, idle, outputPath), childStyle: other})
    ).rejects.toThrow(/Refusing to resume .* child style example-style@1/);
    expect(idle.textRequests).toHaveLength(0);
  });

  it("refuses to overwrite its input", async () => {
    const idle = fakeModel(() => "never");
    await expect(restyleOpeners(args(idle, idle, inputPath))).rejects.toThrow(
      /--output must not be the input file/
    );
  });
});
