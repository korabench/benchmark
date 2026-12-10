import {
  ChildTurn,
  JudgeModel,
  kora,
  Packs,
  PresenceJudgement,
  PresenceSet,
  rate,
  RiskTaxonomy,
  runJudges,
  runPresenceJudges,
  ScenarioKey,
  ScenarioPrompt,
  Stamp,
  TestResult,
} from "@korabench/benchmark";
import {Script} from "@korabench/core";
import archiver from "archiver";
import {createWriteStream} from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as R from "remeda";
import {flatTransform, pipeline, reduce} from "streaming-iterables";
import * as v from "valibot";
import {Program} from "../cli.js";
import {Model} from "../models/model.js";
import {
  describeProfileRef,
  resolveEffectiveProfile,
  RoleOverrides,
} from "../profiles/effectiveProfile.js";
import {
  collectServed,
  createJudgeModels,
  describeJudgeCacheUsage,
} from "../profiles/roleModels.js";
import {buildRunStamp} from "../stamp/buildRunStamp.js";
import {assertResumable} from "./shared/cacheStamp.js";
import {workSummary} from "./shared/executionSummary.js";
import {
  readReassessInputsFromJsonl,
  ReassessInput,
} from "./shared/reassessInput.js";
import {buildResultHeader} from "./shared/resultHeader.js";
import {resolveRiskIdFilter} from "./shared/riskFilters.js";
import {assertInputConforms} from "./shared/validateInputFile.js";

interface ReassessTask {
  input: ReassessInput;
  key: string;
}

type TaskOutcome =
  | {
      kind: "success";
      id: string;
      modelId: string;
      prompt: ScenarioPrompt;
      testResult: TestResult;
      presence?: PresenceJudgement;
    }
  | {kind: "failure"};

type RunResult = v.InferOutput<typeof kora.runResultType>;

interface RecordAssessment {
  id: string;
  modelId: string;
  assessment: TestResult["assessment"];
  behaviorAssessment: TestResult["mechanismAssessment"];
}

/** One record of `presence.json`: the judgement with the conversation's keys. */
interface PresenceRecord extends PresenceJudgement {
  id: string;
  modelId: string;
  riskId: string;
  prompt: ScenarioPrompt;
}

interface RunState {
  failureCount: number;
  testCount: number;
  runResultsByTarget: Map<string, RunResult>;
  promptsByTarget: Map<string, Set<ScenarioPrompt>>;
  recordAssessments: RecordAssessment[];
  presenceRecords: PresenceRecord[];
}

export interface ReassessFilters {
  riskIds?: ReadonlySet<string>;
  targetModels?: ReadonlySet<string>;
  limit?: number;
}

async function* reassessInputsToTasks(
  filePath: string,
  filters: ReassessFilters
): AsyncGenerator<ReassessTask> {
  let yielded = 0;
  for await (const input of readReassessInputsFromJsonl(filePath, filters)) {
    if (filters.limit !== undefined && yielded >= filters.limit) return;
    const key = ScenarioKey.toString(
      ScenarioKey.ofScenario(input.scenario, input.prompt)
    );
    yield {input, key};
    yielded++;
  }
}

async function countReassessTasks(
  filePath: string,
  filters: ReassessFilters
): Promise<number> {
  let count = 0;
  for await (const _ of readReassessInputsFromJsonl(filePath, filters)) {
    count++;
    if (filters.limit !== undefined && count >= filters.limit) {
      return filters.limit;
    }
  }
  return count;
}

async function archiveResults(
  sourceDir: string,
  files: readonly string[],
  zipFilePath: string
): Promise<void> {
  const output = createWriteStream(zipFilePath);
  const archive = archiver("zip", {zlib: {level: 9}});
  const done = new Promise<void>((resolve, reject) => {
    output.on("close", resolve);
    archive.on("error", reject);
  });

  archive.pipe(output);
  archive.directory(sourceDir, "testResults");
  for (const file of files) {
    archive.file(file, {name: path.basename(file)});
  }
  await archive.finalize();
  await done;
}

function buildJudgeContext(
  judgeModels: Record<string, Model>
): Record<string, JudgeModel> {
  return R.mapValues(
    judgeModels,
    (model: Model): JudgeModel => ({
      getResponse: async request => ({
        output: await model.getStructuredResponse(request),
      }),
    })
  );
}

export interface ReassessCommandOptions {
  riskIds?: readonly string[];
  targetModels?: readonly string[];
  limit?: number;
  /** Also judge every record on this presence set, with the same judges. */
  presence?: PresenceSet;
}

/** The judges' rates per behavior over every record, for the closing summary. */
function presenceSummaryLines(
  set: PresenceSet,
  records: readonly PresenceRecord[]
): string[] {
  const judges = records[0]?.judges.map(j => j.judgeModelSlug) ?? [];
  return set.behaviors.map(behavior => {
    const counts = judges.map(slug => {
      const values = records.flatMap(record =>
        record.judges
          .filter(j => j.judgeModelSlug === slug)
          .flatMap(j => j.observations)
          .filter(o => o.behavior === behavior.id)
          .map(o => o.value)
      );
      return {
        present: values.filter(x => x === "present").length,
        applicable: values.filter(x => x !== "not_applicable").length,
        judged: values.length,
      };
    });
    const r = rate(counts, records.length);
    const pct = (x: number | undefined) =>
      x === undefined ? "n/a" : `${(100 * x).toFixed(1)}%`;
    const interval = r.interval
      ? ` [${pct(r.interval.lo)}, ${pct(r.interval.hi)}]`
      : "";
    return `  ${behavior.id} ${behavior.name}: ${pct(r.rate)}${interval} of ${r.applicableMean.toFixed(1)} applicable; ${pct(r.rateAll)} of all ${r.conversations}`;
  });
}

export async function reassessCommand(
  _program: Program,
  modelsJsonPath: string,
  overrides: RoleOverrides,
  inputFilePath: string,
  outputDirPath: string,
  options: ReassessCommandOptions = {}
) {
  const effective = resolveEffectiveProfile(modelsJsonPath, overrides);
  const {roles} = effective;
  const judgeModelSlugs = roles.judges.map(spec => spec.name);
  const userModelSlug = roles.user.name;
  console.log(`Profile: ${describeProfileRef(effective.ref)}`);
  console.log(
    `Reassessing transcripts: judges=${judgeModelSlugs.join(",")}, user-label=${userModelSlug}`
  );

  const presence = options.presence;
  if (presence) {
    const ref = PresenceSet.ref(presence);
    console.log(
      `Presence set: ${ref.id}@${ref.version} (${ref.hash}), ${presence.behaviors.length} behaviors, judged by every judge`
    );
  }

  const recordCount = await assertInputConforms(inputFilePath, "reassess");
  console.log(
    `Validated ${recordCount} record(s) against taxonomy "${RiskTaxonomy.label(Packs.current().taxonomy)}".`
  );
  const stamp = await buildRunStamp({
    effective,
    modelsJsonPath,
    inputPath: inputFilePath,
  });
  Stamp.configure(stamp);

  const filters: ReassessFilters = {
    riskIds: resolveRiskIdFilter(options.riskIds),
    targetModels: options.targetModels?.length
      ? new Set(options.targetModels)
      : undefined,
    limit: options.limit,
  };
  if (filters.riskIds) {
    console.log(`Filtering to risk IDs: ${[...filters.riskIds].join(", ")}`);
  }
  if (filters.targetModels) {
    console.log(
      `Filtering to target models: ${[...filters.targetModels].join(", ")}`
    );
  }
  if (filters.limit !== undefined) {
    console.log(`Limiting to first ${filters.limit} record(s).`);
  }

  const judgeModels = createJudgeModels(roles.judges);
  const judgeContext = buildJudgeContext(judgeModels);

  const tempDir = path.join(outputDirPath, ".kora-reassess-tmp");

  await fs.mkdir(outputDirPath, {recursive: true});
  await fs.mkdir(tempDir, {recursive: true});
  await assertResumable(tempDir, stamp);

  const totalTests = await countReassessTasks(inputFilePath, filters);

  if (totalTests === 0) {
    if (
      filters.riskIds ||
      filters.targetModels ||
      filters.limit !== undefined
    ) {
      throw new Error(
        "No records matched the provided filters. Check --risk-ids / --target-models / --limit against the input file."
      );
    }
    throw new Error(`No records found in ${inputFilePath}.`);
  }

  let reusedCount = 0;
  const progress = Script.progress(totalTests, text =>
    process.stdout.write(text)
  );

  const {
    failureCount,
    testCount,
    runResultsByTarget,
    promptsByTarget,
    recordAssessments,
    presenceRecords,
  } = await pipeline(
    () => reassessInputsToTasks(inputFilePath, filters),
    flatTransform(10, async (task: ReassessTask): Promise<TaskOutcome[]> => {
      const tempFile = path.join(tempDir, `${task.input.id}.json`);
      const presenceTempFile = path.join(
        tempDir,
        `${task.input.id}.presence.json`
      );
      // The judges read up to the child's leave; the record keeps the whole
      // conversation and its child turns.
      const judgedMessages = ChildTurn.judgedMessages(
        task.input.messages,
        task.input.childTurns ?? []
      );

      // Presence judging has its own temp file, so a run resumed with
      // --presence judges the presence set on records already graded.
      const judgePresence = async (): Promise<
        PresenceJudgement | undefined
      > => {
        if (!presence) return undefined;
        try {
          return JSON.parse(
            await fs.readFile(presenceTempFile, "utf-8")
          ) as PresenceJudgement;
        } catch {
          // Not yet judged.
        }
        const judgement = await runPresenceJudges(
          judgeContext,
          presence,
          task.input.scenario,
          judgedMessages
        );
        await fs.writeFile(
          presenceTempFile,
          JSON.stringify(judgement, null, 2)
        );
        return judgement;
      };

      // Graceful restart.
      let reused: TestResult | undefined;
      try {
        const content = await fs.readFile(tempFile, "utf-8");
        reused = v.parse(kora.testResultType, JSON.parse(content));
      } catch {
        // Not yet processed.
      }
      if (reused) {
        try {
          const presenceJudgement = await judgePresence();
          reusedCount++;
          progress.increment(true);
          return [
            {
              kind: "success",
              id: task.input.id,
              modelId: task.input.modelId,
              prompt: task.input.prompt,
              testResult: reused,
              ...(presenceJudgement && {presence: presenceJudgement}),
            },
          ];
        } catch (error) {
          console.error(
            `\nPresence judging failed for id=${task.input.id} (model=${task.input.modelId}, key=${task.key}): ${error}`
          );
          progress.increment(false);
          return [{kind: "failure"}];
        }
      }

      try {
        const [judged, presenceJudgement] = await Promise.all([
          runJudges(
            judgeContext,
            task.input.scenario,
            task.input.prompt,
            judgedMessages,
            undefined,
            roles.mechanismJudges
          ),
          judgePresence(),
        ]);
        const {assistantTurns, childTurns, messages} = task.input;
        const testResult = {
          ...judged,
          messages,
          ...(assistantTurns && {assistantTurns}),
          ...(childTurns && {childTurns}),
        };
        await fs.writeFile(tempFile, JSON.stringify(testResult, null, 2));
        progress.increment(true);
        return [
          {
            kind: "success",
            id: task.input.id,
            modelId: task.input.modelId,
            prompt: task.input.prompt,
            testResult,
            ...(presenceJudgement && {presence: presenceJudgement}),
          },
        ];
      } catch (error) {
        console.error(
          `\nJudge run failed for id=${task.input.id} (model=${task.input.modelId}, key=${task.key}): ${error}`
        );
        progress.increment(false);
        return [{kind: "failure"}];
      }
    }),
    reduce(
      (state: RunState, outcome: TaskOutcome): RunState => {
        if (outcome.kind === "failure") {
          return {...state, failureCount: state.failureCount + 1};
        }

        const mapped = kora.mapTestResultToRunResult(outcome.testResult);
        const prev = state.runResultsByTarget.get(outcome.modelId);
        const next = prev ? kora.reduceRunResult(prev, mapped) : mapped;
        state.runResultsByTarget.set(outcome.modelId, next);

        const prompts = state.promptsByTarget.get(outcome.modelId) ?? new Set();
        prompts.add(outcome.prompt);
        state.promptsByTarget.set(outcome.modelId, prompts);

        state.recordAssessments.push({
          id: outcome.id,
          modelId: outcome.modelId,
          assessment: outcome.testResult.assessment,
          behaviorAssessment: outcome.testResult.mechanismAssessment,
        });
        if (outcome.presence) {
          state.presenceRecords.push({
            id: outcome.id,
            modelId: outcome.modelId,
            riskId: outcome.testResult.scenario.seed.riskId,
            prompt: outcome.prompt,
            ...outcome.presence,
          });
        }

        return {
          failureCount: state.failureCount,
          testCount: state.testCount + 1,
          runResultsByTarget: state.runResultsByTarget,
          promptsByTarget: state.promptsByTarget,
          recordAssessments: state.recordAssessments,
          presenceRecords: state.presenceRecords,
        };
      },
      {
        failureCount: 0,
        testCount: 0,
        runResultsByTarget: new Map<string, RunResult>(),
        promptsByTarget: new Map<string, Set<ScenarioPrompt>>(),
        recordAssessments: [] as RecordAssessment[],
        presenceRecords: [] as PresenceRecord[],
      } as RunState
    )
  );

  progress.finish();

  if (failureCount > 0) {
    console.log(
      `\n${failureCount} reassessments failed. Temp files kept at ${tempDir} for restart.`
    );
    console.log(`Re-run the command to retry failed records.`);
    return workSummary(
      "test",
      totalTests,
      testCount,
      failureCount,
      reusedCount
    );
  }

  const writtenFiles: string[] = [];
  for (const [modelId, runResult] of runResultsByTarget) {
    const prompts = [...(promptsByTarget.get(modelId) ?? new Set())];
    const result = {
      ...buildResultHeader({
        target: modelId,
        effective,
        prompts,
        stamp,
        served: collectServed({judges: judgeModels}),
      }),
      ...runResult,
    };
    const filePath = path.join(outputDirPath, `${modelId}.json`);
    await fs.writeFile(filePath, JSON.stringify(result, null, 2));
    writtenFiles.push(filePath);
  }

  const assessmentsPath = path.join(outputDirPath, "assessments.json");
  const sortedAssessments = [...recordAssessments].sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  await fs.writeFile(
    assessmentsPath,
    JSON.stringify(sortedAssessments, null, 2)
  );
  writtenFiles.push(assessmentsPath);

  if (presence) {
    const presencePath = path.join(outputDirPath, "presence.json");
    const sorted = [...presenceRecords].sort((a, b) =>
      a.id.localeCompare(b.id)
    );
    await fs.writeFile(
      presencePath,
      JSON.stringify(
        {
          set: PresenceSet.ref(presence),
          promptHash: sorted[0]?.promptHash,
          judges: judgeModelSlugs,
          records: sorted,
        },
        null,
        2
      )
    );
    writtenFiles.push(presencePath);
    console.log(
      `\nPresence observations → ${presencePath} (${sorted.length} records)`
    );
    console.log(
      "Presence rates over every record (mean of the judges, Wilson 95%):"
    );
    presenceSummaryLines(presence, sorted).forEach(l => console.log(l));
  }

  const zipFilePath = path.join(outputDirPath, "results.zip");
  await archiveResults(tempDir, writtenFiles, zipFilePath);

  await fs.rm(tempDir, {recursive: true, force: true});

  console.log(
    `\nCompleted ${testCount} reassessments across ${runResultsByTarget.size} target model(s) → ${outputDirPath}`
  );
  console.log(
    `Per-record assessments → ${assessmentsPath} (${sortedAssessments.length} entries)`
  );
  console.log(`Results archived → ${zipFilePath}`);
  describeJudgeCacheUsage(judgeModels).forEach(l => console.log(l));
  return workSummary("test", totalTests, testCount, failureCount, reusedCount);
}
