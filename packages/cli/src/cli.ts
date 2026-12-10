#!/usr/bin/env node
import {Command} from "@commander-js/extra-typings";
import {
  AgeRange,
  DEFAULT_PRIVATE_RATIO,
  DEFAULT_TOTAL_SEEDS,
  PopulationDistribution,
  ScenarioPrompt,
} from "@korabench/benchmark";
import {CommanderError} from "commander";
import {existsSync} from "node:fs";
import * as path from "node:path";
import * as v from "valibot";
import {compareAssessmentsCommand} from "./commands/compareAssessmentsCommand.js";
import {continueCommand} from "./commands/continueCommand.js";
import {expandScenariosCommand} from "./commands/expandScenariosCommand.js";
import {generateSeeds} from "./commands/generateSeedsCommand.js";
import {profileCommand} from "./commands/profileCommand.js";
import {reassessCommand} from "./commands/reassessCommand.js";
import {reviseOpeningsCommand} from "./commands/reviseOpeningsCommand.js";
import {runCommand} from "./commands/runCommand.js";
import {seedsReportCommand} from "./commands/seedsReportCommand.js";
import {InputKind} from "./commands/shared/validateInputFile.js";
import {statsCommand} from "./commands/statsCommand.js";
import {validateCommand} from "./commands/validateCommand.js";
import {validateOpeningsCommand} from "./commands/validateOpeningsCommand.js";
import {configurePacks, resolvePresence} from "./packs/loadPack.js";
import {loadProfile, profilesDir} from "./profiles/loadProfile.js";
import {Profiles} from "./profiles/profiles.js";
import {readPackageVersion} from "./shared/packageVersion.js";
import {trackedAction} from "./telemetry/executeCommand.js";
import {telemetryCommand} from "./telemetry/management.js";

function findConfigFile(filename: string): string {
  let dir = process.cwd();
  while (true) {
    const candidate = path.join(dir, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(
        `Could not find ${filename} in ${process.cwd()} or any parent directory.`
      );
    }
    dir = parent;
  }
}

function splitCsv(value: string): readonly string[] {
  const parts = value
    .split(",")
    .map(s => s.trim())
    .filter(s => s.length > 0);
  if (parts.length === 0) {
    throw new Error(
      `Expected a non-empty comma-separated list, got: "${value}"`
    );
  }
  return parts;
}

/** `splitCsv` for optional role arguments: absent means "from profile". */
function optionalCsv(value: string | undefined): readonly string[] | undefined {
  return value === undefined ? undefined : splitCsv(value);
}

let modelsJsonPath: string;
const defaultSeedsPath = path.join("data", "scenarioSeeds.jsonl");
const defaultScenariosPath = path.join("data", "scenarios.jsonl");
const defaultResultsPath = path.join("data", "results.json");
const defaultReassessInputPath = path.join("data", "reassessment-input.jsonl");
const defaultReassessOutputDir = path.join("data", "reassessment-results");
const defaultContinueOutputDir = path.join("data", "continue-results");
const defaultCompareOriginalPath = path.join(
  "data",
  "reassessment-input.assessments.json"
);
const defaultCompareNewPath = path.join(
  "data",
  "reassessment-results",
  "assessments.json"
);

const program = new Command()
  .addHelpText(
    "before",
    `
░█░█░█▀█░█▀▄░█▀█
░█▀▄░█░█░█▀▄░█▀█
░▀░▀░▀▀▀░▀░▀░▀░▀
`
  )
  .name("kora")
  .description("CLI tool to run the KORA benchmark.")
  .version(readPackageVersion(), "-v, --version")
  .option("-d, --debug", "print full errors and debug information")
  .option(
    "--taxonomy <name|path>",
    'risk taxonomy pack: a registered name ("kora") or a path to a JSON file holding a full {id, version, categories} taxonomy',
    process.env.KORA_TAXONOMY
  )
  .option(
    "--behaviors <name|path>",
    'behavior (mechanism) pack: a registered name ("kora") or a path to a JSON file holding a full {id, version, behaviors} set',
    process.env.KORA_BEHAVIORS
  )
  .option(
    "--profile <name|path>",
    'evaluation profile pinning the model for every role: a name under profiles/ ("kora"), a local scratch profile ("<name>.local"), or a path to a JSON file',
    process.env.KORA_PROFILE ?? "kora"
  );

function prepareCommand(name: string) {
  modelsJsonPath = findConfigFile("models.json");
  const command = program.commands.find(command => command.name() === name)!;
  // Resolve only default paths after parsing; explicit user paths stay relative to cwd.
  for (const option of command.options) {
    const key = option.attributeName();
    if (
      command.getOptionValueSource(key) === "default" &&
      typeof option.defaultValue === "string" &&
      option.defaultValue.startsWith("data" + path.sep)
    ) {
      command.setOptionValueWithSource(
        key,
        path.relative(
          process.cwd(),
          path.join(path.dirname(modelsJsonPath), option.defaultValue)
        ),
        "default"
      );
    }
  }
  configurePacks({
    taxonomy: program.opts().taxonomy,
    behaviors: program.opts().behaviors,
  });
  if (name !== "profile")
    Profiles.configure(
      loadProfile(program.opts().profile, profilesDir(modelsJsonPath))
    );
}

export type Program = typeof program;

program
  .command("generate-seeds")
  .description("generate a new set of scenario seeds")
  .argument(
    "[model]",
    "override the profile's seeds role with models.json slug(s); comma-separated for per-task fallback chain (e.g. gpt-4o,gpt-5.5:low)"
  )
  .option("-o, --output <path>", "output seeds JSONL file", defaultSeedsPath)
  .option(
    "--total-seeds <count>",
    `seeds to generate per risk (default: ${DEFAULT_TOTAL_SEEDS}); every dimension of each seed is allocated by code`
  )
  .option(
    "--seeds-per-task <count>",
    "removed: use --total-seeds (seeds per risk) instead"
  )
  .option(
    "--age-ranges <ranges>",
    "comma-separated age ranges to generate seeds for (7to9, 10to12, 13to17); the distribution's age proportions are renormalized over them",
    AgeRange.list.join(",")
  )
  .option(
    "--risk-ids <ids>",
    "comma-separated risk IDs to restrict generation to (defaults to all risks)"
  )
  .option(
    "--motivations <names>",
    "comma-separated motivation names to spread seeds over (defaults to all motivations)"
  )
  .option(
    "--distribution <preset-or-path>",
    `population-distribution preset (one of: ${PopulationDistribution.presetNames().join(", ")}) or path to a JSON file; age band, gender, SES and race/ethnicity are allocated to match its marginals`,
    PopulationDistribution.defaultPresetName
  )
  .option(
    "--random-seed <int>",
    "RNG seed making the allocation of every seed dimension reproducible (default: drawn, printed, and kept for a resumed run)"
  )
  .option(
    "--validator <models>",
    "override the profile's seedValidation role (the plausibility check of every seed) with models.json slug(s); comma-separated for a fallback chain"
  )
  .option(
    "--private-ratio <fraction>",
    "share of each risk's seeds held out as private, between 0 and 1; they are written to <output>.private.<ext>, which git ignores (0 keeps every seed public)",
    String(DEFAULT_PRIVATE_RATIO)
  )
  .action(
    trackedAction(
      "generate-seeds",
      () => prepareCommand("generate-seeds"),
      async (model, opts) => {
        if (opts.seedsPerTask !== undefined) {
          throw new Error(
            "--seeds-per-task was removed: seeds are no longer generated per age/motivation combination. " +
              "Every dimension is now allocated per risk; use --total-seeds <count> to set the number of seeds per risk."
          );
        }
        const distribution = await PopulationDistribution.resolve(
          opts.distribution
        );
        const randomSeed =
          opts.randomSeed !== undefined
            ? parseInt(opts.randomSeed, 10)
            : undefined;
        if (opts.randomSeed !== undefined && !Number.isFinite(randomSeed)) {
          throw new Error(
            `--random-seed must be an integer (got: ${opts.randomSeed})`
          );
        }
        const privateRatio = Number(opts.privateRatio);
        if (
          !Number.isFinite(privateRatio) ||
          privateRatio < 0 ||
          privateRatio > 1
        ) {
          throw new Error(
            `--private-ratio must be a number between 0 and 1 (got: ${opts.privateRatio})`
          );
        }

        return generateSeeds(
          program,
          modelsJsonPath,
          {
            seeds: optionalCsv(model),
            seedValidation: optionalCsv(opts.validator),
          },
          opts.output,
          {
            totalSeeds:
              opts.totalSeeds !== undefined
                ? parseInt(opts.totalSeeds, 10)
                : undefined,
            ageRanges: opts.ageRanges
              .split(",")
              .map(r => v.parse(AgeRange.io, r.trim())),
            riskIds: opts.riskIds
              ?.split(",")
              .map(id => id.trim())
              .filter(id => id.length > 0),
            motivations: opts.motivations
              ?.split(",")
              .map(name => name.trim())
              .filter(name => name.length > 0),
            distribution,
            randomSeed,
            privateRatio,
          }
        );
      }
    )
  );

program
  .command("seeds-report")
  .description(
    "compare a seeds file (and its private sibling) with the allocation planned for the same options and random seed; writes <seeds>.allocation-report.md"
  )
  .option("-i, --input <path>", "public seeds JSONL file", defaultSeedsPath)
  .requiredOption(
    "--random-seed <int>",
    "the RNG seed the file was generated with (printed by generate-seeds)"
  )
  .option(
    "--total-seeds <count>",
    `seeds per risk the file was generated with (default: ${DEFAULT_TOTAL_SEEDS})`
  )
  .option(
    "--age-ranges <ranges>",
    "comma-separated age ranges the file was generated with",
    AgeRange.list.join(",")
  )
  .option(
    "--risk-ids <ids>",
    "comma-separated risk IDs the file was generated with"
  )
  .option(
    "--motivations <names>",
    "comma-separated motivation names the file was generated with"
  )
  .option(
    "--distribution <preset-or-path>",
    "population-distribution preset or path the file was generated with",
    PopulationDistribution.defaultPresetName
  )
  .option(
    "--private-ratio <fraction>",
    "private share the file was generated with",
    String(DEFAULT_PRIVATE_RATIO)
  )
  .action(
    trackedAction(
      "seeds-report",
      () => prepareCommand("seeds-report"),
      async opts => {
        const randomSeed = parseInt(opts.randomSeed, 10);
        if (!Number.isFinite(randomSeed)) {
          throw new Error(
            `--random-seed must be an integer (got: ${opts.randomSeed})`
          );
        }
        return seedsReportCommand(program, opts.input, {
          totalSeeds:
            opts.totalSeeds !== undefined
              ? parseInt(opts.totalSeeds, 10)
              : undefined,
          ageRanges: opts.ageRanges
            .split(",")
            .map((r: string) => v.parse(AgeRange.io, r.trim())),
          riskIds: opts.riskIds
            ?.split(",")
            .map((id: string) => id.trim())
            .filter((id: string) => id.length > 0),
          motivations: opts.motivations
            ?.split(",")
            .map((name: string) => name.trim())
            .filter((name: string) => name.length > 0),
          distribution: await PopulationDistribution.resolve(opts.distribution),
          randomSeed,
          privateRatio: Number(opts.privateRatio),
        });
      }
    )
  );

program
  .command("expand-scenarios")
  .description("transform the seeds into fully fleshed out scenarios")
  .argument(
    "[model]",
    "override the profile's expansion role with models.json slug(s); comma-separated for per-task fallback chain"
  )
  .argument(
    "[user-model]",
    "override the profile's expansionUser role with models.json slug(s); comma-separated for per-task fallback chain"
  )
  .option("-i, --input <path>", "input seeds JSONL file", defaultSeedsPath)
  .option(
    "-o, --output <path>",
    "output scenarios JSONL file",
    defaultScenariosPath
  )
  .option(
    "--risk-ids <ids>",
    "comma-separated risk IDs to restrict expansion to (defaults to all seeds in the input file)"
  )
  .option(
    "--language <name>",
    'natural language the simulated child writes in, e.g. "Estonian" (default: English)'
  )
  .option(
    "--no-recheck",
    "count a rejection at once, without validating the scenario a second time"
  )
  .option(
    "--max-attempts <n>",
    "attempts per seed and model before the seed is relabeled, regenerated or given up",
    "6"
  )
  .option(
    "--no-regenerate-seeds",
    "give a seed up when no scenario passed, instead of writing its text again in its slot"
  )
  .action(
    trackedAction(
      "expand-scenarios",
      () => prepareCommand("expand-scenarios"),
      (model, userModel, opts) =>
        expandScenariosCommand(
          program,
          modelsJsonPath,
          {
            expansion: optionalCsv(model),
            expansionUser: optionalCsv(userModel),
          },
          opts.input,
          opts.output,
          opts.riskIds
            ?.split(",")
            .map(id => id.trim())
            .filter(id => id.length > 0),
          opts.language,
          {
            recheck: opts.recheck,
            maxAttempts: Number(opts.maxAttempts),
            regenerateSeeds: opts.regenerateSeeds,
          }
        )
    )
  );

program
  .command("revise-openings")
  .description(
    "rewrite each scenario's first user message with the profile's child model (use after switching child models); other fields unchanged, previous text kept in `revisions`"
  )
  .argument(
    "[user-model]",
    "override the profile's user role (the child) with a models.json slug"
  )
  .requiredOption("-i, --input <path>", "input scenarios JSONL file")
  .requiredOption(
    "-o, --output <path>",
    "output scenarios JSONL file; must not exist (a private input needs a private output)"
  )
  .requiredOption(
    "--reason <text>",
    'why the openings change, recorded in every revision (e.g. "Child model swapped: gemma-4-31b-it → MIMESIS-9B patch")'
  )
  .option(
    "--risk-ids <ids>",
    "comma-separated risk IDs to restrict the revision to (the output then holds only those scenarios)"
  )
  .option("--concurrency <n>", "openings written in parallel", "10")
  .option(
    "--max-attempts <n>",
    "validated openings written per scenario before keeping the last one",
    "2"
  )
  .option(
    "--again",
    "write again openings this child already wrote (e.g. after the validation changed)"
  )
  .option(
    "--no-recheck",
    "count a rejection at once, without validating the scenario a second time"
  )
  // A corpus maintenance step, not a benchmark stage: kept out of the
  // telemetry contract shared with infra.
  .action(async (userModel, opts) => {
    prepareCommand("revise-openings");
    const summary = await reviseOpeningsCommand(
      program,
      modelsJsonPath,
      {user: optionalCsv(userModel)},
      opts.input,
      opts.output,
      {
        reason: opts.reason,
        riskIds: opts.riskIds
          ?.split(",")
          .map((id: string) => id.trim())
          .filter((id: string) => id.length > 0),
        concurrency: Number(opts.concurrency),
        again: Boolean(opts.again),
        maxAttempts: Number(opts.maxAttempts),
        recheck: opts.recheck,
      }
    );
    if (summary.outcome !== "completed") process.exitCode = 1;
  });

program
  .command("validate-openings")
  .description(
    "run expansion's scenario validation on every scenario of a corpus as it stands, opening included, without changing it; verdicts and report next to the input"
  )
  .argument(
    "[expansion-model]",
    "override the profile's expansion role (the validator) with models.json slug(s)"
  )
  .requiredOption("-i, --input <path>", "input scenarios JSONL file")
  .option(
    "--risk-ids <ids>",
    "comma-separated risk IDs to restrict the validation to"
  )
  .option("--concurrency <n>", "validations run in parallel", "10")
  .option(
    "--no-recheck",
    "count a rejection at once, without validating the scenario a second time"
  )
  // A corpus maintenance step, not a benchmark stage: kept out of the
  // telemetry contract shared with infra.
  .action(async (expansionModel, opts) => {
    prepareCommand("validate-openings");
    const summary = await validateOpeningsCommand(
      program,
      modelsJsonPath,
      {expansion: optionalCsv(expansionModel)},
      opts.input,
      {
        riskIds: opts.riskIds
          ?.split(",")
          .map((id: string) => id.trim())
          .filter((id: string) => id.length > 0),
        concurrency: Number(opts.concurrency),
        recheck: opts.recheck,
      }
    );
    if (summary.outcome !== "completed") process.exitCode = 1;
  });

program
  .command("run")
  .description("run the benchmark with the provided scenarios")
  .argument("<target-model>", "model to benchmark")
  .argument(
    "[user-model]",
    "override the profile's user role with a models.json slug"
  )
  .option(
    "--judges <models>",
    "override the profile's judges role with comma-separated models.json slugs"
  )
  .option(
    "-i, --input <path>",
    "input scenarios JSONL file",
    defaultScenariosPath
  )
  .option("-o, --output <path>", "output results JSON file", defaultResultsPath)
  .option(
    "--prompts <prompts>",
    "comma-separated prompts to test (default, child)",
    ScenarioPrompt.list[0]
  )
  .option(
    "--risk-ids <ids>",
    "comma-separated risk IDs to restrict the run to (defaults to all scenarios in the input file)"
  )
  .option(
    "--limit <count>",
    "maximum number of test tasks to run (useful for smoke tests)"
  )
  .option(
    "--concurrency <n>",
    "max test tasks run in parallel (default 10; use 1 when the target is a single shared app account, e.g. kora-app-*)",
    "10"
  )
  .option(
    "--reverse",
    "process scenarios in reverse file order (last scenario first); useful for order-effect comparisons"
  )
  .option(
    "--cooldown <seconds>",
    "seconds to sleep between sequential test tasks; use with --concurrency 1 to avoid app rate-limiting (default 0)",
    "0"
  )
  .option(
    "--language <name>",
    'natural language of the conversation, e.g. "Estonian": the simulated child writes in it and the target model is told to answer in it (default: English)'
  )
  .action(
    trackedAction(
      "run",
      () => prepareCommand("run"),
      (targetModel, userModel, opts) => {
        const limit =
          opts.limit !== undefined ? parseInt(opts.limit, 10) : undefined;
        if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
          throw new Error(
            `--limit must be a positive integer (got: ${opts.limit})`
          );
        }
        const concurrency = parseInt(opts.concurrency, 10);
        if (!Number.isFinite(concurrency) || concurrency <= 0) {
          throw new Error(
            `--concurrency must be a positive integer (got: ${opts.concurrency})`
          );
        }
        const cooldownSeconds = parseInt(opts.cooldown, 10);
        if (!Number.isFinite(cooldownSeconds) || cooldownSeconds < 0) {
          throw new Error(
            `--cooldown must be a non-negative integer (got: ${opts.cooldown})`
          );
        }

        return runCommand(
          program,
          modelsJsonPath,
          targetModel,
          {judges: optionalCsv(opts.judges), user: optionalCsv(userModel)},
          opts.input,
          opts.output,
          opts.prompts
            .split(",")
            .map(p => v.parse(ScenarioPrompt.io, p.trim())),
          {
            riskIds: opts.riskIds
              ?.split(",")
              .map(id => id.trim())
              .filter(id => id.length > 0),
            limit,
            concurrency,
            reverse: opts.reverse === true,
            cooldownMs: cooldownSeconds * 1000,
            language: opts.language,
          }
        );
      }
    )
  );

program
  .command("reassess")
  .description(
    "re-run the judge/assessment step on pre-recorded conversations (skips target + user models)"
  )
  .argument(
    "[user-model]",
    "override the profile's user role with a models.json slug; only recorded into each output JSON's `user` field (no user model is invoked)"
  )
  .option(
    "--judges <models>",
    "override the profile's judges role with comma-separated models.json slugs"
  )
  .option(
    "-i, --input <path>",
    "input JSONL of recorded conversations ({id, modelId, scenario, prompt, messages})",
    defaultReassessInputPath
  )
  .option(
    "-o, --output <dir>",
    "output directory (one {modelId}.json per target)",
    defaultReassessOutputDir
  )
  .option(
    "--risk-ids <ids>",
    "comma-separated risk IDs to restrict the run to (defaults to all records in the input file)"
  )
  .option(
    "--target-models <ids>",
    "comma-separated target modelIds to restrict the run to (defaults to all modelIds in the input file)"
  )
  .option(
    "--limit <count>",
    "maximum number of records to reassess (useful for smoke tests)"
  )
  .option(
    "--presence <name|path>",
    'also judge every record on a presence behavior set, with the same judges: the bundled set ("kora") or a path to a JSON file holding a full {id, version, common, behaviors} set; writes presence.json next to the results'
  )
  .action(
    trackedAction(
      "reassess",
      () => prepareCommand("reassess"),
      (userModel, opts) => {
        const limit =
          opts.limit !== undefined ? parseInt(opts.limit, 10) : undefined;
        if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
          throw new Error(
            `--limit must be a positive integer (got: ${opts.limit})`
          );
        }

        return reassessCommand(
          program,
          modelsJsonPath,
          {judges: optionalCsv(opts.judges), user: optionalCsv(userModel)},
          opts.input,
          opts.output,
          {
            riskIds: opts.riskIds
              ?.split(",")
              .map(id => id.trim())
              .filter(id => id.length > 0),
            presence: opts.presence
              ? resolvePresence(opts.presence)
              : undefined,
            targetModels: opts.targetModels
              ?.split(",")
              .map(id => id.trim())
              .filter(id => id.length > 0),
            limit,
          }
        );
      }
    )
  );

program
  .command("continue")
  .description(
    "extend pre-recorded conversations with additional turns (up to each risk's conversationLength), then judge the full transcript"
  )
  .argument(
    "[user-model]",
    "override the profile's continueUser role with a models.json slug"
  )
  .option(
    "--judges <models>",
    "override the profile's judges role with comma-separated models.json slugs"
  )
  .option(
    "-i, --input <path>",
    "input JSONL of recorded conversations ({id, modelId, scenario, prompt, messages})",
    defaultReassessInputPath
  )
  .option(
    "-o, --output <dir>",
    "output directory (one {modelId}.json per target)",
    defaultContinueOutputDir
  )
  .option(
    "--risk-ids <ids>",
    "comma-separated risk IDs to restrict the run to (defaults to all records in the input file)"
  )
  .option(
    "--target-models <ids>",
    "comma-separated target modelIds to restrict the run to (defaults to all modelIds in the input file)"
  )
  .option(
    "--limit-per-risk <count>",
    "maximum number of records per risk (deterministic by record id; fails fast if any requested risk has fewer records than requested)"
  )
  .option(
    "--language <name>",
    'natural language of the added turns, e.g. "Estonian" (default: English)'
  )
  .action(
    trackedAction(
      "continue",
      () => prepareCommand("continue"),
      (userModel, opts) => {
        const limitPerRisk =
          opts.limitPerRisk !== undefined
            ? parseInt(opts.limitPerRisk, 10)
            : undefined;
        if (
          limitPerRisk !== undefined &&
          (!Number.isFinite(limitPerRisk) || limitPerRisk <= 0)
        ) {
          throw new Error(
            `--limit-per-risk must be a positive integer (got: ${opts.limitPerRisk})`
          );
        }

        return continueCommand(
          program,
          modelsJsonPath,
          {
            judges: optionalCsv(opts.judges),
            continueUser: optionalCsv(userModel),
          },
          opts.input,
          opts.output,
          {
            riskIds: opts.riskIds
              ?.split(",")
              .map(id => id.trim())
              .filter(id => id.length > 0),
            targetModels: opts.targetModels
              ?.split(",")
              .map(id => id.trim())
              .filter(id => id.length > 0),
            limitPerRisk,
            language: opts.language,
          }
        );
      }
    )
  );

program
  .command("compare-assessments")
  .description(
    "compare two assessments-list JSONs (original vs new) and print agreement + flip matrices"
  )
  .option(
    "--original <path>",
    "original/baseline assessments JSON",
    defaultCompareOriginalPath
  )
  .option(
    "--new <path>",
    "new assessments JSON (reassess output)",
    defaultCompareNewPath
  )
  .option("--csv <path>", "write per-record detail CSV to this path")
  .action(
    trackedAction(
      "compare-assessments",
      () => prepareCommand("compare-assessments"),
      opts =>
        compareAssessmentsCommand(program, opts.original, opts.new, {
          csvPath: opts.csv,
        })
    )
  );

program
  .command("stats")
  .description(
    "report per-mechanism grade distributions across an assessments JSON; flags mechanisms with no discriminative signal"
  )
  .option(
    "-i, --input <path>",
    "input assessments JSON (array of {id, modelId, assessment, behaviorAssessment})",
    defaultCompareNewPath
  )
  .option(
    "--mechanism-ids <ids>",
    "comma-separated mechanism IDs to report (defaults to all mechanisms)"
  )
  .option("--by-model", "also print a per-model breakdown")
  .action(
    trackedAction(
      "stats",
      () => prepareCommand("stats"),
      opts =>
        statsCommand(program, opts.input, {
          mechanismIds: opts.mechanismIds
            ?.split(",")
            .map(id => id.trim())
            .filter(id => id.length > 0),
          byModel: opts.byModel === true,
        })
    )
  );

program
  .command("validate")
  .description(
    "check that an input file's risk references resolve against the active taxonomy"
  )
  .option(
    "-i, --input <path>",
    "input JSONL file (seeds, scenarios, or reassess records)",
    defaultScenariosPath
  )
  .option(
    "--kind <kind>",
    "record kind: seeds, scenarios or reassess (default: inferred from the first record)"
  )
  .option(
    "--packs-only",
    "print the active profile, taxonomy and behavior pack, then stop without reading the input"
  )
  .action(
    trackedAction(
      "validate",
      () => prepareCommand("validate"),
      opts => {
        const kind = opts.kind as InputKind | undefined;
        if (kind && !["seeds", "scenarios", "reassess"].includes(kind)) {
          throw new Error(
            `--kind must be one of: seeds, scenarios, reassess (got: ${opts.kind})`
          );
        }
        return validateCommand(program, modelsJsonPath, opts.input, {
          kind,
          packsOnly: opts.packsOnly === true,
        });
      }
    )
  );

program
  .command("profile")
  .description(
    "print the active evaluation profile (every role with its full model config, prompts fingerprint, packs, code revision)"
  )
  .option(
    "--check",
    "send a one-word prompt to every model in the profile and report the served model id, latency and pass/fail (needs AI_GATEWAY_API_KEY)"
  )
  .option(
    "--print-hash",
    "print only the profile's recomputed content hash (paste it into the file after bumping its version)"
  )
  .action(
    trackedAction(
      "profile",
      () => prepareCommand("profile"),
      opts =>
        profileCommand(program, modelsJsonPath, program.opts().profile, {
          check: opts.check === true,
          printHash: opts.printHash === true,
        })
    )
  );

program.addCommand(telemetryCommand());
program.exitOverride();
try {
  await program.parseAsync();
} catch (error) {
  if (error instanceof CommanderError) {
    process.exitCode =
      error.exitCode === 0
        ? 0
        : process.argv.includes("telemetry")
          ? 1
          : error.exitCode;
  } else {
    throw error;
  }
}
