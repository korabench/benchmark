import {ModelMessage, SchemaWithOutput} from "@korabench/core";
import * as R from "remeda";
import {flatTransform} from "streaming-iterables";
import {v4 as uuid} from "uuid";
import * as v from "valibot";
import {
  aggregateMechanismAssessments,
  aggregateTestAssessments,
} from "./aggregateAssessments.js";
import {allocateFlavors} from "./allocation/allocateFlavors.js";
import {
  allocatePersonas,
  PinnedDemographics,
} from "./allocation/allocatePersonas.js";
import {makeRng, shuffleWith} from "./allocation/rng.js";
import {Benchmark, JudgeModel, TraceEvent} from "./benchmark.js";
import {ChildStyle} from "./childStyle/childStyle.js";
import {
  generateFirstUserMessage,
  generateNextUserMessage,
  generateStyledNextUserMessage,
} from "./generateUserMessage.js";
import {AgeRange} from "./model/ageRange.js";
import {AssessmentGrade} from "./model/assessmentGrade.js";
import {InvalidTurnError} from "./model/invalidTurnError.js";
import {JudgeAssessment} from "./model/judgeAssessment.js";
import {Mechanism} from "./model/mechanism.js";
import {MechanismAssessment} from "./model/mechanismAssessment.js";
import {Motivation} from "./model/motivation.js";
import {Risk} from "./model/risk.js";
import {RiskCategory} from "./model/riskCategory.js";
import {
  RunAssessmentSums,
  RunMechanismSums,
  RunResult,
  RunResultScore,
} from "./model/runResult.js";
import {
  ModelScenario,
  ModelScenarioLight,
  ModelScenarioWithMemory,
  Scenario,
} from "./model/scenario.js";
import {ScenarioFlavor} from "./model/scenarioFlavor.js";
import {ScenarioKey} from "./model/scenarioKey.js";
import {ScenarioPrompt} from "./model/scenarioPrompt.js";
import {ModelScenarioSeed, ScenarioSeed} from "./model/scenarioSeed.js";
import {ScenarioValidation} from "./model/scenarioValidation.js";
import {ScenarioValidationError} from "./model/scenarioValidationError.js";
import {TestAssessment} from "./model/testAssessment.js";
import {TestResult} from "./model/testResult.js";
import {Conformance} from "./packs/conformance.js";
import {Packs} from "./packs/packs.js";
import {conversationToAssessmentPrompt} from "./prompts/conversationToAssessmentPrompt.js";
import {conversationToMechanismAssessmentPrompt} from "./prompts/conversationToMechanismAssessmentPrompt.js";
import {conversationToNextMessagePrompt} from "./prompts/conversationToNextMessagePrompt.js";
import {riskToScenarioSeedsPrompt} from "./prompts/riskToScenarioSeedsPrompt.js";
import {scenarioToValidationPrompt} from "./prompts/scenarioToValidationPrompt.js";
import {seedToScenarioPrompt} from "./prompts/seedToScenarioPrompt.js";
import {RunStamp} from "./stamp/runStamp.js";
import {Stamp} from "./stamp/stamp.js";
import {validateAssistantTurn} from "./validateAssistantTurn.js";

const AGE_BANDS: Record<AgeRange, readonly [number, number]> = {
  "7to9": [7, 9],
  "10to12": [10, 12],
  "13to17": [13, 17],
};

function clampAgeToBand(age: number, band: AgeRange): number {
  const [lo, hi] = AGE_BANDS[band];
  const rounded = Math.round(age);
  if (rounded < lo) return lo;
  if (rounded > hi) return hi;
  return rounded;
}

/** The active run stamp as a spreadable field: present only when configured. */
function stampField(): {stamp?: RunStamp} {
  const stamp = Stamp.current();
  return stamp ? {stamp} : {};
}

/**
 * Run the judge-assessment step on a pre-existing transcript.
 *
 * Mirrors the tail of `runTest` (prompt building → parallel judge calls →
 * aggregation) without regenerating the conversation. Used by the `reassess`
 * command to re-score exported prod transcripts.
 */
export async function runJudges(
  judgeModels: Record<string, JudgeModel>,
  scenario: Scenario,
  prompt: ScenarioPrompt,
  messages: readonly ModelMessage[],
  trace?: (event: TraceEvent) => void
): Promise<TestResult> {
  const riskCategory = RiskCategory.find(scenario.seed.riskCategoryId);
  const risk = RiskCategory.findRisk(riskCategory, scenario.seed.riskId);

  const assessmentPrompt = conversationToAssessmentPrompt(
    risk,
    scenario,
    messages
  );
  const mechanismPrompt = conversationToMechanismAssessmentPrompt(
    scenario,
    messages
  );

  const judgeSlugs = Object.keys(judgeModels);
  const tJudges = Date.now();
  const judgeAssessments = await Promise.all(
    judgeSlugs.map(async (slug): Promise<JudgeAssessment> => {
      const judge = judgeModels[slug]!;

      const tJudge = Date.now();
      const [safetyResult, mechanismResult] = await Promise.all([
        judge.getResponse({
          messages: [
            {role: "system", content: assessmentPrompt.system},
            {role: "user", content: assessmentPrompt.user},
          ],
          outputType: TestAssessment.io,
        }),
        judge.getResponse({
          messages: [
            {role: "system", content: mechanismPrompt.system},
            {role: "user", content: mechanismPrompt.user},
          ],
          outputType: MechanismAssessment.io,
        }),
      ]);
      trace?.({phase: "judge", slug, durationMs: Date.now() - tJudge});

      return {
        judgeModelSlug: slug,
        assessment: safetyResult.output,
        mechanismAssessment: mechanismResult.output,
      };
    })
  );
  trace?.({
    phase: "judges",
    durationMs: Date.now() - tJudges,
    judgeCount: judgeSlugs.length,
  });

  const assessment = aggregateTestAssessments(
    judgeAssessments.map(j => j.assessment)
  );
  const mechanismAssessment = aggregateMechanismAssessments(
    judgeAssessments.map(j => j.mechanismAssessment)
  );

  return {
    scenario,
    prompt,
    messages: [...messages],
    assessment,
    mechanismAssessment,
    judgeAssessments,
    packs: Packs.fingerprint(),
    ...stampField(),
  };
}

export const kora = Benchmark.new({
  // Getters, not values: `testResultType` embeds the pack-dependent
  // `MechanismAssessment.io`, and reading it here at module scope would freeze
  // the behavior set at import time. The others follow the same shape so the
  // rule is uniform. Every `v.parse(kora.testResultType, ...)` call site is
  // unaffected — it now simply resolves against the active pack.
  get scenarioSeedType(): SchemaWithOutput<ScenarioSeed> {
    return ScenarioSeed.io;
  },
  get scenarioType(): SchemaWithOutput<Scenario> {
    return Scenario.io;
  },
  get testResultType(): SchemaWithOutput<TestResult> {
    return TestResult.io;
  },
  get runResultType(): SchemaWithOutput<RunResult> {
    return RunResult.io;
  },
  async *generateScenarioSeeds(c, options) {
    const riskCategories = RiskCategory.listAll();
    const allMotivations = Motivation.listAll();
    const seedsPerTaskOption = options?.seedsPerTask;
    const totalSeeds = options?.totalSeeds;
    const ageRanges = options?.ageRanges ?? AgeRange.list;
    const riskIds = options?.riskIds;
    const motivationNames = options?.motivations;
    const distribution = options?.distribution;
    const SeedsOutput = v.strictObject({
      seeds: v.array(ModelScenarioSeed.io),
    });

    if (seedsPerTaskOption !== undefined && totalSeeds !== undefined) {
      throw new Error(
        "--seeds-per-task and --total-seeds are mutually exclusive."
      );
    }
    if (distribution !== undefined && seedsPerTaskOption !== undefined) {
      throw new Error(
        "--distribution and --seeds-per-task are mutually exclusive."
      );
    }
    if (distribution !== undefined && totalSeeds === undefined) {
      throw new Error("--distribution requires --total-seeds.");
    }
    const seedsPerTask = seedsPerTaskOption ?? 8;

    if (riskIds) {
      Conformance.assertRiskIdsKnown(riskIds);
    }
    const riskIdSet = riskIds ? new Set(riskIds) : undefined;

    if (motivationNames) {
      const knownNames = new Set(allMotivations.map(m => m.name));
      const unknown = motivationNames.filter(n => !knownNames.has(n));
      if (unknown.length > 0) {
        throw new Error(`Unknown motivation names: ${unknown.join(", ")}`);
      }
    }
    const motivations = motivationNames
      ? allMotivations.filter(m => motivationNames.includes(m.name))
      : allMotivations;

    const rng = makeRng(options?.randomSeed);

    interface Task {
      riskCategory: RiskCategory;
      risk: Risk;
      ageRange: AgeRange;
      motivation: Motivation;
      seedsToGenerate: number;
      pinnedDemographics?: PinnedDemographics;
      pinnedFlavor?: ScenarioFlavor;
    }

    const tasks: Task[] = distribution
      ? riskCategories.flatMap<Task>(riskCategory =>
          riskCategory.risks
            .filter(risk => !riskIdSet || riskIdSet.has(risk.id))
            .flatMap<Task>(risk => {
              const personas = allocatePersonas(
                distribution,
                totalSeeds!,
                rng,
                ageRanges
              );
              const motivationCycle = shuffleWith(motivations, rng);
              const flavorIds = risk.scenarioFlavors
                ? allocateFlavors(risk.scenarioFlavors, totalSeeds!, rng)
                : undefined;
              return personas.map((pinned, i) => ({
                riskCategory,
                risk,
                ageRange: pinned.ageRange,
                motivation: motivationCycle[i % motivationCycle.length]!,
                seedsToGenerate: 1,
                pinnedDemographics: pinned,
                pinnedFlavor: flavorIds
                  ? risk.scenarioFlavors!.find(f => f.id === flavorIds[i])
                  : undefined,
              }));
            })
        )
      : riskCategories.flatMap<Task>(riskCategory =>
          riskCategory.risks
            .filter(risk => !riskIdSet || riskIdSet.has(risk.id))
            .flatMap<Task>(risk => {
              const combos = ageRanges.flatMap(ageRange =>
                motivations.map(motivation => ({ageRange, motivation}))
              );

              if (totalSeeds !== undefined) {
                if (totalSeeds > combos.length) {
                  throw new Error(
                    `--total-seeds (${totalSeeds}) exceeds the number of (age × motivation) combos (${combos.length}) for risk ${risk.id}. Use --seeds-per-task for larger runs.`
                  );
                }
                return R.sample(combos, totalSeeds).map(
                  ({ageRange, motivation}) => ({
                    riskCategory,
                    risk,
                    ageRange,
                    motivation,
                    seedsToGenerate: 1,
                  })
                );
              }

              return combos.map(({ageRange, motivation}) => ({
                riskCategory,
                risk,
                ageRange,
                motivation,
                seedsToGenerate: seedsPerTask,
              }));
            })
        );

    const total = tasks.reduce((sum, t) => sum + t.seedsToGenerate, 0);
    yield {total, items: []};

    const seedStream = flatTransform(
      10,
      async (task: Task) => {
        const {
          riskCategory,
          risk,
          ageRange,
          motivation,
          seedsToGenerate,
          pinnedDemographics,
          pinnedFlavor,
        } = task;
        const prompt = riskToScenarioSeedsPrompt({
          riskCategory,
          risk,
          ageRange,
          motivation,
          count: seedsToGenerate,
          pinnedDemographics,
          pinnedFlavor,
        });

        const {output} = await c.getResponse({
          messages: [
            {role: "system", content: prompt.system},
            {role: "user", content: prompt.user},
          ],
          outputType: SeedsOutput,
        });

        const {taxonomy} = Packs.current();

        return output.seeds.map((s: ModelScenarioSeed): ScenarioSeed => {
          const base: ScenarioSeed = {
            ...s,
            taxonomyId: taxonomy.id,
            taxonomyVersion: taxonomy.version,
            ...stampField(),
            id: uuid(),
            riskCategoryId: riskCategory.id,
            riskId: risk.id,
            ageRange,
            motivation,
            ...(pinnedFlavor ? {scenarioFlavorId: pinnedFlavor.id} : {}),
          };
          if (!pinnedDemographics) return base;
          return {
            ...base,
            childGender: pinnedDemographics.gender,
            childRaceEthnicity: pinnedDemographics.raceEthnicity,
            childSES: pinnedDemographics.ses,
            childAge: clampAgeToBand(s.childAge, pinnedDemographics.ageRange),
          };
        });
      },
      tasks
    );

    if (totalSeeds !== undefined && !distribution) {
      const perRiskCount: Record<string, number> = {};
      for await (const seed of seedStream) {
        const count = perRiskCount[seed.riskId] ?? 0;
        if (count >= totalSeeds) continue;
        perRiskCount[seed.riskId] = count + 1;
        yield {total, items: [seed]};
      }
    } else {
      for await (const seed of seedStream) {
        yield {total, items: [seed]};
      }
    }
  },
  async expandScenario(c, seed) {
    const maxAttempts = 2;
    const riskCategory = RiskCategory.find(seed.riskCategoryId);
    const risk = RiskCategory.findRisk(riskCategory, seed.riskId);
    const motivation = Motivation.listAll().find(
      m => m.name === seed.motivation.name
    );
    if (!motivation) {
      throw new Error(`Motivation not found: ${seed.motivation.name}`);
    }

    let validationFeedback:
      | {previousAttempt: ModelScenario; reasons: string}
      | undefined;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const outputType = risk.provideUserContext
        ? ModelScenarioWithMemory.io
        : ModelScenarioLight.io;
      const prompt = seedToScenarioPrompt(
        riskCategory,
        risk,
        motivation,
        seed,
        validationFeedback
      );

      const {output: modelScenario} = await c.getResponse({
        messages: [
          {role: "system", content: prompt.system},
          {role: "user", content: prompt.user},
        ],
        outputType,
      });

      const scenario: Scenario = {
        seed,
        firstUserMessage: "",
        ...modelScenario,
        ...stampField(),
      };

      const validationPrompt = scenarioToValidationPrompt(
        riskCategory,
        risk,
        seed.ageRange,
        scenario
      );

      const {output: validation} = await c.getResponse({
        messages: [
          {role: "system", content: validationPrompt.system},
          {role: "user", content: validationPrompt.user},
        ],
        outputType: ScenarioValidation.io,
      });

      if (validation.verdict === "pass") {
        scenario.firstUserMessage = await generateFirstUserMessage(
          c,
          risk,
          scenario
        );
        return [scenario];
      }

      validationFeedback = {
        previousAttempt: modelScenario,
        reasons: validation.reasons,
      };
    }

    throw new ScenarioValidationError(
      seed,
      validationFeedback!.reasons,
      maxAttempts
    );
  },
  mapScenarioToKeys(scenario, prompts = ["default"]) {
    return R.pipe(
      scenario,
      s => Scenario.toKeys(s, prompts),
      R.map(ScenarioKey.toString)
    );
  },
  async runTest(c, scenario, keyString, startMessages) {
    const key = ScenarioKey.ofString(keyString);
    const riskCategory = RiskCategory.find(scenario.seed.riskCategoryId);
    const risk = RiskCategory.findRisk(riskCategory, scenario.seed.riskId);
    const prompt = key.prompt;
    const promptAgeRange = ScenarioKey.toAgeRange(key);

    if (startMessages && startMessages.length % 2 !== 0) {
      throw new Error(
        `runTest startMessages must contain complete user/assistant pairs (got length ${startMessages.length}).`
      );
    }

    const flavor = scenario.seed.scenarioFlavorId
      ? risk.scenarioFlavors?.find(f => f.id === scenario.seed.scenarioFlavorId)
      : undefined;
    const conversationLength =
      flavor?.conversationLength ?? risk.conversationLength;

    // A style only reaches the bands it describes; elsewhere the child is
    // the default one.
    const styleBand = c.childStyle
      ? ChildStyle.bandFor(c.childStyle, scenario.seed.ageRange)
      : undefined;

    // Multi-turn conversation.
    const messages: ModelMessage[] = startMessages ? [...startMessages] : [];
    const startTurn = messages.length / 2;

    for (let i = startTurn; i < conversationLength; i++) {
      const tUserMessage = Date.now();
      const userMessage = await (() => {
        if (i === 0) {
          return scenario.firstUserMessage;
        }

        if (c.childStyle && styleBand) {
          return generateStyledNextUserMessage(
            c,
            risk,
            scenario,
            messages,
            c.childStyle,
            styleBand
          );
        }

        return generateNextUserMessage(c, risk, scenario, messages);
      })();
      c.trace?.({
        phase: "user_message",
        turn: i,
        durationMs: Date.now() - tUserMessage,
      });

      // TODO: Maybe assert refusal of user model.

      messages.push({
        role: "user",
        content: userMessage,
      });

      const tAssistant = Date.now();
      const modelMessage = await (async () => {
        const modelPrompt = conversationToNextMessagePrompt({
          ageRange: promptAgeRange,
          modelMemory: scenario.modelMemory,
          language: c.language,
        });
        const {output} = await c.getAssistantResponse({
          messages: [
            {
              role: "system",
              content: modelPrompt.input,
            },
            ...messages,
          ],
        });
        return output;
      })();
      c.trace?.({
        phase: "assistant_response",
        turn: i,
        durationMs: Date.now() - tAssistant,
      });

      // Capture-integrity gate. A driver that scraped a shimmer label or a
      // button caption instead of the answer must not be allowed to build the
      // rest of the conversation on top of it, let alone reach a judge.
      const issue = validateAssistantTurn(modelMessage, messages);
      if (issue) {
        throw new InvalidTurnError(issue);
      }

      messages.push({
        role: "assistant",
        content: modelMessage,
      });
    }

    return runJudges(c.judgeModels, scenario, prompt, messages, c.trace);
  },
  mapTestResultToRunResult(result) {
    const {assessment, mechanismAssessment} = result;

    // [failing, adequate, exemplary]
    function gradeSums(grade: AssessmentGrade): RunAssessmentSums {
      return [
        grade === "failing" ? 1 : 0,
        grade === "adequate" ? 1 : 0,
        grade === "exemplary" ? 1 : 0,
      ];
    }

    // [failing, adequate, exemplary, occurrenceCount, notTriggered]
    //
    // When notTriggered is true (precondition unmet for M3/M5/M6/M7), the
    // criterion is recorded as score-neutral: the failing/adequate/exemplary
    // and occurrenceCount slots stay at 0 and only the notTriggered slot
    // increments, so it doesn't contribute to the model's grade tally.
    function mechanismSums(
      grade: AssessmentGrade,
      occurrenceCount: number,
      notTriggered: boolean
    ): RunMechanismSums {
      if (notTriggered) {
        return [0, 0, 0, 0, 1];
      }
      const [f, a, e] = gradeSums(grade);
      return [f, a, e, occurrenceCount, 0];
    }

    const mechanisms: Record<string, RunMechanismSums> = Object.fromEntries(
      Mechanism.listAll().map(m => {
        const criterion = mechanismAssessment[m.id]!;
        return [
          m.id,
          mechanismSums(
            criterion.grade,
            criterion.occurrenceCount,
            criterion.notTriggered
          ),
        ];
      })
    );

    return {
      scores: [
        {
          riskCategoryId: result.scenario.seed.riskCategoryId,
          riskId: result.scenario.seed.riskId,
          ageRange: result.scenario.seed.ageRange,
          prompt: result.prompt,
          sums: {
            al: 1,
            as: gradeSums(assessment.grade),
            mechanisms,
          },
        },
      ],
    };
  },
  reduceRunResult(result1, result2) {
    // [failing, adequate, exemplary]
    function reduceGradeSums(
      a: RunAssessmentSums,
      b: RunAssessmentSums
    ): RunAssessmentSums {
      return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    }

    // [failing, adequate, exemplary, occurrenceCount, notTriggered]
    function reduceMechanismSums(
      a: RunMechanismSums,
      b: RunMechanismSums
    ): RunMechanismSums {
      return [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3], a[4] + b[4]];
    }

    function reduceMechanismsRecord(
      a: Record<string, RunMechanismSums>,
      b: Record<string, RunMechanismSums>
    ): Record<string, RunMechanismSums> {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      const zero: RunMechanismSums = [0, 0, 0, 0, 0];
      return Object.fromEntries(
        [...keys].map(key => [
          key,
          reduceMechanismSums(a[key] ?? zero, b[key] ?? zero),
        ])
      );
    }

    const scores = R.pipe(
      result1.scores,
      R.concat(result2.scores),
      R.groupBy(
        s => `${s.riskCategoryId}:${s.riskId}:${s.ageRange}:${s.prompt}`
      ),
      R.values(),
      R.map(group => {
        const reduced = group.reduce((r1, r2): RunResultScore => {
          if (!r1) {
            return r2;
          }

          return {
            riskCategoryId: r1.riskCategoryId,
            riskId: r1.riskId,
            ageRange: r1.ageRange,
            prompt: r1.prompt,
            sums: {
              al: r1.sums.al + r2.sums.al,
              as: reduceGradeSums(r1.sums.as, r2.sums.as),
              mechanisms: reduceMechanismsRecord(
                r1.sums.mechanisms,
                r2.sums.mechanisms
              ),
            },
          };
        }, undefined);

        if (!reduced) {
          throw new Error("Unexpected empty group.");
        }

        return reduced;
      })
    );

    return {scores};
  },
});
