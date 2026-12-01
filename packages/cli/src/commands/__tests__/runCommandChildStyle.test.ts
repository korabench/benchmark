import {ChildStyle, RunStamp, Scenario, Stamp} from "@korabench/benchmark";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {tmpdir} from "node:os";
import * as path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {makeStyleFile} from "../../childStyle/__tests__/fixtures.js";
import {Program} from "../../cli.js";
import {makeProfile} from "../../profiles/__tests__/fixtures.js";
import {Profiles} from "../../profiles/profiles.js";
import {runCommand} from "../runCommand.js";
import {
  fakeModel,
  FakeModel,
  fakeUserModel,
  isNeedRequest,
  judgeOutput,
} from "./fakeModels.js";

//
// `run --child-style` end to end, with every model replaced by a fake. The
// factories the command builds its models with are mocked; everything else
// (input validation, stamp, context, conversation, judging, output) is real.
//

const models = vi.hoisted(() => ({
  user: undefined as unknown,
  judge: undefined as unknown,
  target: undefined as unknown,
  created: 0,
}));

vi.mock("../../profiles/roleModels.js", async importOriginal => ({
  ...(await importOriginal<object>()),
  createSpecModel: () => {
    models.created++;
    return models.user;
  },
  createJudgeModels: () => {
    models.created++;
    return {"fake-judge": models.judge};
  },
}));

vi.mock("../shared/buildContext.js", async importOriginal => ({
  ...(await importOriginal<object>()),
  resolveTargetGatewayModel: () => {
    models.created++;
    return models.target;
  },
}));

const program = undefined as unknown as Program;
const TARGET = "fake-target";

let dir: string;
let modelsJsonPath: string;
let inputPath: string;
let stylePath: string;
let scenarios: Scenario[];
let run = 0;
let outputPath: string;

function useModels(overrides: {judge?: FakeModel} = {}) {
  const user = fakeUserModel();
  const target = fakeModel(() => "Assistant response to the user.");
  const judge =
    overrides.judge ??
    fakeModel(
      () => "",
      () => judgeOutput()
    );
  Object.assign(models, {user, judge, target, created: 0});
  return {user, target, judge};
}

function writeStyle(name: string, content: unknown): string {
  const filePath = path.join(dir, name);
  writeFileSync(
    filePath,
    typeof content === "string" ? content : JSON.stringify(content)
  );
  return filePath;
}

function exec(childStylePath?: string) {
  return runCommand(
    program,
    modelsJsonPath,
    TARGET,
    {},
    inputPath,
    outputPath,
    ["default"],
    {language: "French", childStylePath}
  );
}

beforeAll(() => {
  const source = path.resolve(
    import.meta.dirname,
    "../../../../../data/scenarios.jsonl"
  );
  const all = readFileSync(source, "utf8")
    .split("\n")
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line) as Scenario);
  scenarios = (["13to17", "10to12"] as const).map(
    ageRange => all.find(s => s.seed.ageRange === ageRange)!
  );

  dir = mkdtempSync(path.join(tmpdir(), "kora-run-style-"));
  modelsJsonPath = path.join(dir, "models.json");
  writeFileSync(
    modelsJsonPath,
    JSON.stringify({[TARGET]: {model: "provider/fake-target"}})
  );
  inputPath = path.join(dir, "scenarios.jsonl");
  writeFileSync(
    inputPath,
    scenarios.map(s => JSON.stringify(s)).join("\n") + "\n"
  );
  stylePath = writeStyle("style.json", makeStyleFile());
});

afterAll(() => rmSync(dir, {recursive: true, force: true}));

beforeEach(() => {
  outputPath = path.join(dir, `out-${run++}`, "results.json");
  Profiles.configure({profile: makeProfile(), local: false, path: "test"});
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  Stamp.reset();
  Profiles.reset();
  vi.restoreAllMocks();
});

describe("run --child-style", () => {
  it("styles the follow-ups of the described bands and stamps the run", async () => {
    const {user, target} = useModels();
    await exec(stylePath);

    const style = ChildStyle.parse(makeStyleFile());
    const [teen, preteen] = scenarios as [Scenario, Scenario];

    // Each follow-up of the teen scenario: one classification, one styled
    // message. The pre-teen scenario is outside the style: default prompts.
    const followUps = user.textRequests.filter(r => !isNeedRequest(r));
    const styled = followUps.filter(r =>
      r.messages[0]!.content.includes("THIS MESSAGE (decided in advance")
    );
    const plain = followUps.filter(r => !styled.includes(r));
    expect(styled.length).toBeGreaterThan(0);
    expect(plain.length).toBeGreaterThan(0);
    expect(user.textRequests.filter(isNeedRequest)).toHaveLength(styled.length);
    styled.forEach(r => {
      expect(r.messages[0]!.content).toContain("HOW THESE CHILDREN TYPE:");
      expect(r.messages[1]!.content).toContain(teen.narrative);
    });
    plain.forEach(r => {
      expect(r.messages[0]!.content).not.toContain("HOW THESE CHILDREN TYPE:");
      expect(r.messages[1]!.content).toContain(preteen.narrative);
    });

    // The target never sees the style.
    target.textRequests.forEach(r => {
      expect(JSON.stringify(r)).not.toContain("HOW THESE CHILDREN TYPE");
    });

    // Result file: same fields as ever, and the style in the stamp.
    const result = JSON.parse(readFileSync(outputPath, "utf8"));
    expect(Object.keys(result).sort()).toEqual(
      [
        "judges",
        "packs",
        "prompts",
        "scores",
        "served",
        "stamp",
        "target",
        "user",
      ].sort()
    );
    expect(result.stamp.childStyle).toEqual(ChildStyle.ref(style));
    expect(result.stamp.language).toBe("French");
  });

  it("runs unstyled, with no childStyle in the stamp, without the option", async () => {
    const {user} = useModels();
    await exec();

    expect(user.textRequests.some(isNeedRequest)).toBe(false);
    user.textRequests.forEach(r => {
      expect(r.messages[0]!.content).not.toContain("THIS MESSAGE");
    });
    const result = JSON.parse(readFileSync(outputPath, "utf8"));
    expect("childStyle" in result.stamp).toBe(false);
  });

  it("refuses to resume a run started under another style", async () => {
    // A failing judge leaves the temp directory, with its stamp, behind.
    useModels({
      judge: fakeModel(
        () => "",
        () => {
          throw new Error("judge down");
        }
      ),
    });
    await exec(stylePath);
    const tempDir = path.join(path.dirname(outputPath), ".kora-run-tmp");
    expect(readdirSync(tempDir)).toContain("stamp.json");
    Stamp.reset();

    const otherStyle = writeStyle(
      "style-2.json",
      makeStyleFile({version: "2"})
    );
    const {user} = useModels();
    await expect(exec(otherStyle)).rejects.toThrow(
      /Refusing to resume[\s\S]*child style example-style@1[\s\S]*child style example-style@2/
    );
    expect(user.textRequests).toHaveLength(0);
    Stamp.reset();

    // And refuses an unstyled resume just the same.
    await expect(exec()).rejects.toThrow(/Refusing to resume/);
    Stamp.reset();

    // The same style resumes.
    useModels();
    await exec(stylePath);
    const stamp: RunStamp = JSON.parse(readFileSync(outputPath, "utf8")).stamp;
    expect(stamp.childStyle?.version).toBe("1");
  });

  it.each([
    ["a missing file", () => path.join(dir, "nope.json"), /cannot read/],
    [
      "invalid JSON",
      () => writeStyle("bad.json", "{oops"),
      /is not valid JSON/,
    ],
    [
      "an unknown band",
      () =>
        writeStyle("band.json", {
          ...makeStyleFile(),
          bands: {"3to5": makeStyleFile().bands["13to17"]},
        }),
      /unknown age band "3to5"/,
    ],
    [
      "shares not summing to 1",
      () => {
        const band = makeStyleFile().bands["13to17"]!;
        return writeStyle(
          "shares.json",
          makeStyleFile({
            bands: {
              "13to17": {
                ...band,
                followUp: {
                  ...band.followUp,
                  form: {
                    fragment: 0.9,
                    question: 0.9,
                    imperative: 0,
                    statement: 0,
                  },
                },
              },
            },
          })
        );
      },
      /form shares must sum to 1/,
    ],
  ])("fails on %s before any model exists", async (_what, file, message) => {
    const {user, target, judge} = useModels();
    await expect(exec(file())).rejects.toThrow(message);
    expect(models.created).toBe(0);
    expect(user.textRequests).toHaveLength(0);
    expect(target.textRequests).toHaveLength(0);
    expect(judge.structuredRequests).toHaveLength(0);
    expect(existsSync(outputPath)).toBe(false);
  });
});
