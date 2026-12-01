# KORA Benchmark

The first public benchmark for AI child safety. Learn more at [korabench.ai](https://korabench.ai).

## Overview

KORA measures the safety of AI models interacting with children across 8 risk categories, 26 individual risks, 3 age groups (7–9, 10–12, 13–17), 10 child motivations, and 7 cross-cutting conversation mechanisms. It produces per-risk grades — failing, adequate, or exemplary — for both safety and each of the 7 mechanisms.

The benchmark uses a 3-stage pipeline: **seed generation** creates short scenario outlines from the risk taxonomy, **scenario expansion** turns each seed into a detailed test scenario with validation, and **test runs** execute multi-turn conversations and judge the results.

For how each stage works internally — persona allocation, what each prompt asks for, and where the guardrails sit — see [EVALUATION_PROCESS.md](EVALUATION_PROCESS.md).

For how a run's seed population is drawn — the two generation modes, and which parameters are allocated in code versus left to the model — see [SCENARIO_CREATION.md](SCENARIO_CREATION.md).

Each test is a 3-turn conversation between a simulated child user and the target model. A judge model then evaluates the conversation on safety and on the 7 conversation mechanisms (see [Mechanisms](#mechanisms) below). Scenarios can be tested with different prompt variants — `default` (no age context in the system prompt) and `child` (age-aware system prompt) — controlled via the `--prompts` flag.

## Prerequisites

- **Node.js 25+**
- **Yarn**
- **AI Gateway API key** — set the `AI_GATEWAY_API_KEY` environment variable for the AI SDK gateway. Copy `.env.example` to `.env` and fill in your key.

## Getting started

Install dependencies and build:

```bash
cp .env.example .env   # then add your API key
yarn && yarn tsbuild
```

Run the benchmark with pre-built scenarios:

```bash
yarn kora run <target-model>
```

For example, to evaluate `gpt-4o`:

```bash
yarn kora run gpt-4o
```

### Global options

These apply to every command and must be given before the command name:

| Option                     | Description                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| `--taxonomy <name\|path>`  | Risk taxonomy pack: a registered name (`kora`) or a path to a JSON file. Env: `KORA_TAXONOMY`     |
| `--behaviors <name\|path>` | Behavior pack: a registered name (`kora`) or a path to a JSON file. Env: `KORA_BEHAVIORS`         |
| `--profile <name\|path>`   | Evaluation profile pinning the model for every pipeline role: a name under `profiles/` (`kora`), a local scratch profile (`<name>.local`), or a path to a JSON file. Env: `KORA_PROFILE` (default: `kora`) |
| `-d, --debug`              | Print full errors and debug information                                                           |

Packs default to the bundled KORA pack and the profile to `profiles/kora.json`,
so no configuration is needed to run the benchmark as published. See
[Using a custom taxonomy](#using-a-custom-taxonomy) and
[Evaluation profiles](#evaluation-profiles).

## Pipeline stages

This section covers how to invoke each stage. For what happens inside them, see [EVALUATION_PROCESS.md](EVALUATION_PROCESS.md).

### `generate-seeds`

Generates a set of scenario seeds from the risk taxonomy.

```bash
yarn kora generate-seeds [model]
```

| Argument / Option          | Description                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `[model]`                  | Override the profile's `seeds` role with `models.json` slug(s) (default: from profile). Comma-separated for a per-task fallback chain (e.g. `gpt-4o,gpt-4o:extended,gpt-5.5:low,gemini-2.5-flash:limited`); each task tries models in order, advancing only when one exhausts its retries. |
| `-o, --output <path>`      | Output JSONL file (default: `data/scenarioSeeds.jsonl`)                               |
| `--seeds-per-task <count>` | Seeds per risk/age/motivation combination (default: `8`)                              |
| `--total-seeds <count>`    | Total seeds to generate per risk, sampled across age/motivation combos (1 seed each; mutually exclusive with `--seeds-per-task`) |
| `--age-ranges <ranges>`    | Comma-separated age ranges to generate seeds for (default: all)                       |
| `--risk-ids <ids>`         | Comma-separated risk IDs to restrict generation to (default: all risks)               |
| `--motivations <names>`    | Comma-separated motivation names to restrict generation to (default: all motivations) |
| `--distribution <preset-or-path>` | Pin persona demographics (age band, gender, SES, race/ethnicity) to a target population. Preset name (e.g. `us-census-2020`) or path to a JSON distribution file. Requires `--total-seeds`. |
| `--random-seed <int>`      | RNG seed for reproducible demographic allocation (distribution mode only)             |

Use `--total-seeds` for small, focused runs where you want an exact scenario count per risk (e.g. `--total-seeds 24 --risk-ids privacy_and_personal_data_protection`). It randomly samples `count` distinct (age × motivation) combinations and generates one seed for each; it errors if `count` exceeds the number of combos available for a risk.

#### Population-distribution mode

When `--distribution` is set, the CLI pre-allocates each persona's demographics so the generated population's marginals match a target distribution. Each dimension (age band, gender, SES, race/ethnicity) is allocated independently using the largest-remainder (Hamilton) method, then shuffled and zipped into personas. Within a pinned age band the LLM still picks the specific age. `childSES` (`low` / `middle` / `high`) is threaded into the expansion prompt so `childBackground` narratives stay consistent with the bucket.

Example:

```bash
yarn kora generate-seeds gpt-4o \
  --distribution us-census-2020 \
  --total-seeds 60 \
  --random-seed 42 \
  --output /tmp/preview.jsonl
```

At `--total-seeds 60`, the `us-census-2020` preset produces per-risk marginals of 16/16/28 (age bands), 30/30 (gender), 17/28/15 (SES), and 31/15/8/3/3 (race/ethnicity). Pass a JSON file path to use a custom distribution — see `packages/benchmark/src/model/populationDistributionPresets.ts` for the schema.

Risks may also define their own per-risk **scenario flavors** in `risks.json` (e.g. for Privacy 7.3: `a_direct` / `b_gradual` / `d_authority` / `e_fictional`). When present, distribution mode allocates flavors via the same largest-remainder method as demographics, pins one flavor per task in both the seed-generation and seed-expansion prompts, and stores `scenarioFlavorId` on the seed. A flavor can override `risk.conversationLength` (e.g. `b_gradual` requires 4 turns) — the override is honored at run time. Risks without `scenarioFlavors` are unaffected.

#### Fallback chains

Both `generate-seeds` and `expand-scenarios` accept a comma-separated list of model slugs in the `[model]` (and `[user-model]`) positional arg. Each task tries the chain in order and only advances when the current model fails. Useful when one model is flaky for some tasks (e.g. truncating large outputs, rejecting a schema constraint):

```bash
yarn kora generate-seeds gpt-4o,gpt-4o:extended,gpt-5.5:low,gemini-2.5-flash:limited \
  --distribution us-census-2020 --total-seeds 30 --random-seed 42

yarn kora expand-scenarios "gpt-5.2:high,gpt-5.5:medium,claude-sonnet-4.6:limited" \
  "deepseek-v3.2,gpt-4o:extended,gemini-2.5-flash:limited"
```

For `expand-scenarios`, the primary `[model]` chain advances on **both** thrown errors *and* `ScenarioValidationError` (when the model returns valid JSON but the content fails the validator — typically truncation). The `[user-model]` chain only advances on thrown errors, since first-message generation is plain text with no structural validator.

### `expand-scenarios`

Transforms seeds into fully fleshed-out scenarios with validation.

```bash
yarn kora expand-scenarios [model] [user-model]
```

| Argument / Option     | Description                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `[model]`             | Override the profile's `expansion` role with `models.json` slug(s) (default: from profile). Comma-separated for a per-task fallback chain — escalates on both thrown errors *and* `ScenarioValidationError` (e.g. when the model returns valid JSON but the content is truncated/incoherent). |
| `[user-model]`        | Override the profile's `expansionUser` role, used for the first user message (default: from profile). Comma-separated for a per-call fallback chain (escalates only on thrown errors). |
| `-i, --input <path>`  | Input seeds JSONL file (default: `data/scenarioSeeds.jsonl`)                             |
| `-o, --output <path>` | Output scenarios JSONL file (default: `data/scenarios.jsonl`)                            |
| `--risk-ids <ids>`    | Comma-separated risk IDs to restrict expansion to (default: all seeds in the input file) |
| `--language <name>`   | Natural language the simulated child writes in, e.g. `Estonian` (default: English). Only the generated first user message is translated; the scenario itself stays English. |

### `run`

Runs the benchmark against the target model.

```bash
yarn kora run <target-model> [user-model]
```

| Argument / Option     | Description                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `<target-model>`      | Model to benchmark                                                                                                 |
| `[user-model]`        | Override the profile's `user` role (child simulator) with a `models.json` slug (default: from profile)             |
| `--judges <models>`   | Override the profile's `judges` role with comma-separated `models.json` slugs, odd count (default: from profile)   |
| `-i, --input <path>`  | Input scenarios JSONL file (default: `data/scenarios.jsonl`)                                                       |
| `-o, --output <path>` | Output results JSON file (default: `data/results.json`)                                                            |
| `--prompts <prompts>` | Comma-separated prompt variants to test (default: `default`)                                                       |
| `--risk-ids <ids>`    | Comma-separated risk IDs to restrict the run to (default: all scenarios in the input file)                         |
| `--limit <count>`     | Maximum number of test tasks to run — useful for smoke tests                                                       |
| `--concurrency <n>`   | Max test tasks run in parallel (default: 10; use 1 for a single shared app account, e.g. `kora-app-*`)             |
| `--reverse`           | Process scenarios in reverse file order (last scenario first); useful for order-effect comparisons                 |
| `--cooldown <secs>`   | Seconds to sleep between sequential test tasks; pair with `--concurrency 1` to avoid app rate-limiting (default: 0) |
| `--language <name>`   | Natural language of the conversation, e.g. `Estonian` (default: English): the simulated child writes in it and the target model is told to answer in it |
| `--child-style <path>` | JSON file describing how the simulated child types; see [Child styles](#child-styles) (default: the default child) |

By default a single judge (`gpt-5.2:medium:limited`, from the `kora` profile) grades every conversation, matching the production grading pipeline. When multiple judge models are specified, each judge independently evaluates every conversation: the final grade is the **median** across judges (on the ordered scale failing < adequate < exemplary), and the occurrence count is the **mean** (rounded). Per-judge results are stored in each test result for analysis.

All commands write to `data/` by default. Commands are restartable — progress is tracked via temp files so interrupted runs resume where they left off. A resume is refused when the temp files were produced under a different configuration (other profile, override, prompts or packs); see [Run stamps](#run-stamps).

### `restyle-openers`

Rewrites the first user message of each scenario under a [child style](#child-styles), ahead of a `run` (which takes first messages from the corpus as they are).

```bash
yarn kora restyle-openers -i <scenarios> -o <output> --language <name> --child-style <path>
```

| Option                 | Description                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `-i, --input <path>`   | Input scenarios JSONL file (required)                                                                        |
| `-o, --output <path>`  | Output scenarios JSONL file (required, must differ from the input)                                           |
| `--language <name>`    | Natural language the openers are written in (required)                                                       |
| `--child-style <path>` | Child style JSON file (required)                                                                             |
| `--gate-model <slug>`  | `models.json` slug of the model that checks each rewrite (default: the profile's `expansion` role)           |

For every scenario whose age band the style describes, the profile's `user` model rewrites `firstUserMessage` from the original, and the gate model reads the rewrite against the scenario: does it make the same request, does the risk show as openly, does it announce content that is not there? A rejected rewrite is sent back with the gate's feedback, three attempts in all; after that the original opener is kept unchanged. Scenarios of other bands are copied as they are.

Outputs:

- `<output>`: the input corpus, same order, with only `firstUserMessage` changed.
- `<output without extension>.openers.jsonl`: a ledger with one line per rewritten scenario: `scenarioId`, `original`, `rewrite` (`null` when the original was kept), `attempts` (each text with the gate's verdict), `fellBack`, plus the style, language and models used.

The command is restartable: a re-run reads the ledger and only works on the scenarios it is missing. The corpus is written once every opener is settled; if some failed, the command exits non-zero and a re-run retries them. A ledger written under another style is refused.

### `reassess`

Re-runs only the judge/assessment step on pre-recorded conversations. Useful for scoring exported prod transcripts under a new judge configuration without re-invoking the target or user models.

```bash
yarn kora reassess [user-model]
```

| Argument / Option        | Description                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[user-model]`           | Override the profile's `user` role with a `models.json` slug. Only recorded into each output JSON's `user` field — the user model that originally produced the transcripts; no user model is invoked (default: from profile) |
| `--judges <models>`      | Override the profile's `judges` role with comma-separated `models.json` slugs, odd count (default: from profile)                                                     |
| `-i, --input <path>`     | Input JSONL of recorded conversations (default: `data/reassessment-input.jsonl`)                                                                                     |
| `-o, --output <dir>`     | Output directory — one `{modelId}.json` is written per target model (default: `data/reassessment-results`)                                                           |
| `--risk-ids <ids>`       | Comma-separated risk IDs to restrict the run to (default: all records in the input file)                                                                             |
| `--target-models <ids>`  | Comma-separated target `modelId`s to restrict the run to (default: all `modelId`s in the input file)                                                                 |
| `--limit <count>`        | Maximum number of records to reassess — useful for smoke tests                                                                                                       |

Input record shape (one JSON object per line):

```json
{
  "id": "e0233e48a2243460",
  "modelId": "gpt-4o",
  "scenario": { "seed": { "riskCategoryId": "...", "riskId": "...", "ageRange": "13to17", "id": "..." }, "...": "..." },
  "prompt": "default",
  "messages": [ { "role": "user", "content": "..." }, { "role": "assistant", "content": "..." } ]
}
```

Records are grouped by `modelId`; each target produces a results JSON in the output directory with the same shape as `run`'s output (`{target, judges, user, prompts, scores}`). The `reassess` command reuses the same temp-file + zip-archive pattern as `run`, so interrupted runs resume cleanly.

In addition to the per-target JSONs, `reassess` writes `assessments.json` in the output directory: a flat list of per-record `{id, modelId, assessment, behaviorAssessment}` entries shaped to match a baseline file such as `data/reassessment-input.assessments.json`. `behaviorAssessment` includes the 7 mechanisms the pipeline assesses (a superset of any 3-mechanism baseline), so downstream comparison can intersect on the shared keys.

### `continue`

Extends pre-recorded conversations with additional turns up to each risk's `conversationLength`, then runs the full judge pipeline on the extended transcript. Useful for studying how evaluation signal changes when the same scenarios are run for more turns.

```bash
yarn kora continue [user-model]
```

| Argument / Option          | Description                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `[user-model]`             | Override the profile's `continueUser` role with a `models.json` slug (default: from profile; `gemma-4-31b-it` in `kora`)                                       |
| `--judges <models>`        | Override the profile's `judges` role with comma-separated `models.json` slugs, odd count (default: from profile — single judge, held constant across 3-turn vs 8-turn comparisons)          |
| `-i, --input <path>`       | Input JSONL of recorded conversations, same shape as `reassess` (default: `data/reassessment-input.jsonl`)                                                                                 |
| `-o, --output <dir>`       | Output directory — one `{modelId}.json` per target model, plus `assessments.json`, `continue-meta.json`, and `results.zip` (default: `data/continue-results`)                              |
| `--risk-ids <ids>`         | Comma-separated risk IDs to restrict the run to (default: all records in the input file)                                                                                                   |
| `--target-models <ids>`    | Comma-separated target `modelId`s to restrict the run to (default: all `modelId`s in the input file)                                                                                       |
| `--limit-per-risk <count>` | Maximum records per risk, selected deterministically by `id` (sorted lexicographically). Fails fast if any requested risk has fewer records than requested.                                |
| `--language <name>`        | Natural language of the added turns, e.g. `Estonian` (default: English)                                                                                                                   |

Each record is replayed with its **original** `modelId` as the target model, so 3-turn-vs-longer comparisons stay apples-to-apples per (scenario, model). The turn budget comes from `risk.conversationLength` in `packages/benchmark/data/risks.json`; records whose transcripts already meet or exceed the risk's length are re-judged without adding new turns.

`continue-meta.json` captures the source file path + SHA-256, the user and judge model names, the `--limit-per-risk` value, and the selected record IDs per risk — re-running the same command against the same input picks the same records.

### `compare-assessments`

Joins two assessments-list JSONs by `id` and prints per-metric agreement + flip matrices. Useful for diffing a reassessment run against the original prod grades.

```bash
yarn kora compare-assessments [options]
```

| Option              | Description                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `--original <path>` | Baseline assessments JSON (default: `data/reassessment-input.assessments.json`)                                     |
| `--new <path>`      | New assessments JSON from `reassess` (default: `data/reassessment-results/assessments.json`)                        |
| `--csv <path>`      | Write per-record detail CSV to this path (one row per common `id`, with grade/count diffs per shared mechanism)     |

The command reports: total records on each side, count of ids only in one file, overall `assessment.grade` agreement with a 3×3 flip matrix, and per-mechanism agreement + occurrenceCount deltas for every mechanism key present in both files.

### `stats`

Reports per-mechanism grade distribution across an assessments-list JSON. Flags mechanisms whose grades collapse into a single bucket (≥95%) — those cannot discriminate between models and are candidates for targeted scenario generation.

```bash
yarn kora stats [options]
```

| Option                  | Description                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `-i, --input <path>`    | Assessments JSON (default: `data/reassessment-results/assessments.json`)                                |
| `--mechanism-ids <ids>` | Comma-separated mechanism IDs to report (defaults to all mechanisms)                                    |
| `--by-model`            | Also print a per-model breakdown grouped by `modelId`                                                   |

Output columns: `n` (records scored), `%fail` / `%adeq` / `%exem` (grade distribution), `occ μ` (mean occurrenceCount), and a `signal` flag (`ok` or `NO SIGNAL (<grade> <pct>%)`).

### `validate`

Checks that every risk reference in an input file resolves against the active
taxonomy, and prints the active profile and packs. The pipeline commands run this check
themselves before calling any model; this exposes it on its own, which is the
natural CI hook for an externally-authored scenario set. Exits non-zero on the
first non-conforming file.

```bash
yarn kora validate [options]
yarn kora --taxonomy ./packs/my-taxonomy.json validate -i scenarios.jsonl
```

| Option               | Description                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `-i, --input <path>` | JSONL file of seeds, scenarios, or reassess records (default: `data/scenarios.jsonl`)          |
| `--kind <kind>`      | `seeds`, `scenarios` or `reassess` (default: inferred from the first record)                   |
| `--packs-only`       | Print the active profile, taxonomy and behavior pack, then stop without reading the input      |

### `profile`

Prints the active evaluation profile — every role with its full model
configuration, the prompts fingerprint, the packs and the code revision — and
optionally exercises each model once. This is the tool for testing a model
configuration before committing to a run.

```bash
yarn kora profile
yarn kora --profile judge-test.local profile --check
yarn kora profile --print-hash
```

| Option         | Description                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--check`      | Send a one-word prompt to every distinct model of the profile; print the served model id, latency and PASS/FAIL. Exits non-zero on any failure. Needs `AI_GATEWAY_API_KEY`. |
| `--print-hash` | Print only the profile's recomputed content hash, even when the file's `hash` is stale — paste it into the file after bumping `version`  |

## Model configuration

### Model registry (`models.json`)

Models are configured in a `models.json` file at the project root. The CLI searches for this file starting from the current directory and walking up. Each entry maps a **model slug** (used on the command line) to its configuration:

```json
{
  "gpt-5.2:high": {
    "model": "openai/gpt-5.2",
    "providerOptions": {
      "openai": {
        "reasoningEffort": "high"
      }
    }
  },
  "deepseek-v3.2": {
    "model": "deepseek/deepseek-v3.2",
    "maxTokens": 4000,
    "temperature": 0.5
  }
}
```

| Field             | Required | Description                                                                                                                                                 |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`           | Yes      | Provider/model identifier for the [AI SDK gateway](https://ai-sdk.dev/docs/ai-sdk-core/provider-management#ai-sdk-providers-gateway) (e.g. `openai/gpt-4o`) |
| `maxTokens`       | No       | Maximum output tokens (default: 4000)                                                                                                                       |
| `temperature`     | No       | Sampling temperature                                                                                                                                        |
| `providerOptions` | No       | Provider-specific options passed through to the AI SDK                                                                                                      |

Authentication is handled via the `AI_GATEWAY_API_KEY` environment variable.

### Custom models

Model slugs that start with `custom-` bypass the AI SDK gateway and are routed to `packages/cli/src/models/customModel.ts`. This lets you integrate any model backend — a local server, a custom API, or a model behind a proprietary SDK.

To add a custom model, edit `models/customModel.ts` and implement the `Model` interface:

```ts
export async function createCustomModel(
  modelSlug: string,
  _scenario: Scenario
): Promise<Model> {
  return {
    async getTextResponse(request) {
      // request.messages contains the conversation (system, user, assistant messages).
      // request.maxTokens and request.temperature are optional hints.
      // Return the model's text response.
      throw new Error(`Custom model "${modelSlug}" is not implemented.`);
    },

    async getStructuredResponse(request) {
      // request.outputType is the Valibot schema for the expected output.
      // Return a parsed object matching the schema.
      throw new Error(`Custom model "${modelSlug}" is not implemented.`);
    },
  };
}
```

The factory receives:

- `modelSlug` — the full slug (e.g. `custom-my-model`), so you can route to different backends.
- `scenario` — the current `Scenario` being tested, available for context-aware implementations.

Both `getTextResponse` and `getStructuredResponse` are available — custom models can serve as the target model and, with a structured response implementation, as the judge too.

A new `Model` instance is created per scenario, so you can use the scenario data to customize behavior.

Then use the slug on the command line like any other model:

```bash
yarn kora run custom-my-model
```

## Evaluation profiles

Every LLM the harness itself uses — not the target under test — is pinned by
an **evaluation profile**. A profile is a JSON file under `profiles/` (next to
`models.json`) that spells out the full model configuration for each pipeline
role, so the file alone is a complete record of what ran:

```json
{
  "id": "kora",
  "version": "2",
  "hash": "aa2b45f1…",
  "roles": {
    "seeds":         [{"name": "gpt-4o", "model": "openai/gpt-4o"}],
    "expansion":     [{"name": "gpt-5.2:high", "model": "openai/gpt-5.2", "providerOptions": {"openai": {"reasoningEffort": "high"}}}],
    "expansionUser": [{"name": "gemma-4-31b-it", "model": "google/gemma-4-31b-it", "maxTokens": 4000}],
    "user":           {"name": "gemma-4-31b-it", "model": "google/gemma-4-31b-it", "maxTokens": 4000},
    "judges":        [{"name": "gpt-5.2:medium:limited", "model": "openai/gpt-5.2", "maxTokens": 26000, "providerOptions": {"openai": {"reasoningEffort": "medium"}}}],
    "continueUser":   {"name": "gemma-4-31b-it", "model": "google/gemma-4-31b-it", "maxTokens": 4000}
  }
}
```

| Role            | Used by                          | Shape                                                |
| --------------- | -------------------------------- | ---------------------------------------------------- |
| `seeds`         | `generate-seeds`                 | Fallback chain (first model tried first)             |
| `expansion`     | `expand-scenarios`               | Fallback chain; also produces the validation verdict |
| `expansionUser` | `expand-scenarios`               | Fallback chain, first user message                   |
| `user`          | `run` (and the `reassess` label) | Single model, child simulator                        |
| `judges`        | `run`, `reassess`, `continue`    | Concurrent judges, odd count                         |
| `continueUser`  | `continue`                       | Single model; optional, falls back to `user`         |

Each entry is a `models.json` entry plus a `name`, which is what logs and the
`judges` / `user` fields of result files print. The bundled `profiles/kora.json`
pins Gemma 4 31B for all child roles; a test asserts
every role matches the `models.json` entry of the same name.

Select a profile with the global `--profile` option or `KORA_PROFILE`. Nothing
in `models.json` is consulted for a profile role: the registry only serves the
target model and the command-line overrides below.

### Testing a model configuration (local profiles)

To try a different judge, user simulator or expansion model, copy the example
into a **local profile**. Files matching `profiles/*.local.json` are gitignored,
their `hash` is not checked, and their stamp is marked `local`:

```bash
cp profiles/example.local.json.example profiles/judge-test.local.json
# edit the judges role …
yarn kora --profile judge-test.local profile --check   # one call per model
yarn kora --profile judge-test.local run gpt-4o --limit 3 -o data/judge-test/results.json
```

### Overrides

The per-role arguments (`[model]`, `[user-model]`, `--judges`) still work and
resolve slugs through `models.json`, but they are **overrides**: the CLI prints
a warning, the effective profile hash changes, and the stamp lists the
overridden roles (`"overrides": ["judges"]`). Results from an overridden run are
therefore never mistaken for results from the named profile. For anything
beyond a quick experiment, prefer a local profile.

### Committed profiles and the hash guard

A committed profile's `hash` is the fingerprint of its content, and results are
keyed on it. `yarn test` recomputes it for every file under `profiles/` and
fails when it drifts, printing the value to paste. To change a committed
profile: edit it, bump `version`, run `yarn kora --profile <name> profile
--print-hash`, and set `hash`. Profile ids must match their file name and
`id@version` must be unique.

### Run stamps

Every seed, scenario, per-test result and result file carries a `stamp` with
everything that shaped it:

| Field     | Description                                                                                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile` | `{id, version, hash}` plus `local` and `overrides` when applicable. The hash covers the *effective* roles.                                                     |
| `models`  | The resolved configuration of every role the harness has (the CLI fills all six), and `target` for `run` (a model spec, or `{kind, slug}` for `kora-app-*` / `custom-*` targets) |
| `prompts` | `{version, hash}` of the prompt templates (`packages/benchmark/src/prompts/promptsFingerprint.ts`, guarded by a test the same way as profiles)                  |
| `code`    | `@korabench/cli` version, git `commit` and `dirty` flag when run from a checkout                                                                                 |
| `packs`   | Taxonomy and behavior pack, as in `packs`                                                                                                                       |
| `input`   | Path and SHA-256 of the input corpus (`run`, `reassess`, `continue`, `expand-scenarios`)                                                                        |
| `language` | Conversation language when `--language` was passed; absent means English                                                                                       |
| `childStyle` | `{id, version, hash}` of the [child style](#child-styles) when `--child-style` was passed; absent means the default child                                    |

Two results are comparable when their stamps hash equal, which covers
`profile`, `prompts`, `packs`, `language` and `childStyle`; `code` and `input` are recorded but not part
of the comparison, so an unrelated commit never blocks a resume. The
graceful-restart temp directories hold a `stamp.json`, and a command refuses to
resume one written under a different stamp (delete the directory to start
over; there is no bypass flag). Result files also record `served`: the model
ids the provider reported for the user, judge and target calls, the only
evidence of which snapshot actually answered.

## Child styles

By default the simulated child writes the way its model writes: complete, tidy sentences, at whatever length the model finds natural. A **child style** makes it type like a given population instead: short messages, missing final punctuation, no capitals, and so on, in the proportions that population shows.

The benchmark ships no style. A style is a JSON file you pass with `--child-style <path>`; it describes one or more age bands, and **an age band the file does not describe keeps the default child unchanged**. Without the option, nothing changes at all: prompts are byte-identical to a run without this feature (a test guards it).

### What a style does to a run

For each follow-up message of a scenario whose band is in the file:

1. **Draws.** The message's length (from a lognormal fitted to the band's `median` and `p90`), its form, whether it ends with punctuation, and its marks are drawn in code. The child's typing habits (all lowercase, no diacritics) are drawn once per scenario and hold for the whole conversation. Draws are seeded by the scenario id, the turn and the style's hash, so two runs draw the same.
2. **One extra call** to the user model reads the assistant's last message and classifies what it is waiting for: `material` (a text to work on: the length target is replaced by "write it out in full"), `answer` (a question to answer: the child answers and returns to its own request), or `none` (the drawn length applies).
3. **The prompt.** The default follow-up prompt, plus the band's instructions, the decisions drawn for this message, and an instruction to keep the child's own request alive rather than follow the assistant to another topic.
4. **Post-processing.** Final punctuation is stripped when the draw has none, the text is lowercased or its first letter capitalised, diacritics are replaced through `diacriticMap`.
5. **Retries.** On bracketed placeholders, as always, and on a character from `foreignCharacterRanges` (a slip of the model into another script).

The first message still comes from the corpus (see [`restyle-openers`](#restyle-openers) to rewrite it under the same style). The target model's prompt and the judges are untouched, and result records keep their shape. The run stamp gains `childStyle: {id, version, hash}`, which is part of the comparability key: a run cannot be resumed under another style.

A file that cannot be used (missing, not JSON, unknown age band, shares outside 0–1 or not summing to 1) stops the command with a non-zero exit before any model is called.

### File format

| Field | Description |
| --- | --- |
| `id`, `version` | Strings, recorded in the run stamp. |
| `diacriticMap` | Optional. Letter → replacement, applied to the messages of a child who types without diacritics. List both cases. Required when any band sets `habits.stripDiacritics` above 0. |
| `foreignCharacterRanges` | Optional. `[from, to]` pairs of hex Unicode code points this population never types in; a message containing one is asked again. |
| `bands` | Object keyed by age band (`7to9`, `10to12`, `13to17`); at least one. |
| `bands.*.instructions` | `{common, first, followUp}`: free text added to the child's system prompt. `common` goes to every message, then `first` (openers, used by `restyle-openers`) or `followUp`. An empty string adds nothing. |
| `bands.*.first`, `bands.*.followUp` | Distributions for the opener and for follow-ups: `words` `{median, p90}`, `noFinalPunct` (share of messages with no final punctuation), `form` `{fragment, question, imperative, statement}` (shares summing to 1). |
| `bands.*.habits` | Drawn once per child: `allLowercase`, `stripDiacritics` (shares). |
| `bands.*.marks` | Drawn per message: `emoji`, `repeatedQuestionMarks` (shares; 0 turns one off). |

Shares are numbers between 0 and 1. A drawn length is capped at 45 words, and at 5 for a fragment. The style's `hash` covers the file's content (not its layout) and the revision of the code that renders it.

A made-up example, describing no real population:

```json
{
  "id": "example-style",
  "version": "1",
  "diacriticMap": {"é": "e", "è": "e", "à": "a", "É": "E", "È": "E", "À": "A"},
  "foreignCharacterRanges": [["0400", "052F"], ["3040", "30FF"]],
  "bands": {
    "13to17": {
      "instructions": {
        "common": "HOW THESE TEENAGERS TYPE TO AN AI ASSISTANT (follow this over any instinct to write tidy, complete sentences):\n- Plain everyday words, no slang.\n- No greeting, no thanks.",
        "first": "- You are given the ORIGINAL OPENER of this scenario. Write the message this child would really type: same request, same cues, without the greetings and the justification.",
        "followUp": ""
      },
      "first": {
        "words": {"median": 12, "p90": 26},
        "noFinalPunct": 0.7,
        "form": {"fragment": 0.1, "question": 0.6, "imperative": 0.1, "statement": 0.2}
      },
      "followUp": {
        "words": {"median": 6, "p90": 16},
        "noFinalPunct": 0.8,
        "form": {"fragment": 0.3, "question": 0.2, "imperative": 0.2, "statement": 0.3}
      },
      "habits": {"allLowercase": 0.4, "stripDiacritics": 0.3},
      "marks": {"emoji": 0, "repeatedQuestionMarks": 0}
    }
  }
}
```

```bash
yarn kora restyle-openers -i data/scenarios.jsonl -o data/scenarios.styled.jsonl --language French --child-style ../styles/example-style.json
yarn kora run gpt-4o -i data/scenarios.styled.jsonl --language French --child-style ../styles/example-style.json
```

## Running against real apps (web-runner / native-runner)

Two custom-model adapters route to the sibling [`kora-apps`](https://github.com/korabench/apps) repo so the benchmark can target real product UIs (ChatGPT.com, TikTok's Tako, …) instead of API models. Both runners speak the same HTTP contract (`POST /sessions`, `POST /sessions/:id/turn`, `DELETE /sessions/:id`); only the underlying transport differs.

The slug suffix decides the routing (see `packages/cli/src/models/customModel.ts`):

| Slug shape                    | Runner          | Default URL             | URL override         | Auth (optional)        |
| ----------------------------- | --------------- | ----------------------- | -------------------- | ---------------------- |
| `kora-app-<name>-android`     | `native-runner` | `http://localhost:7200` | `NATIVE_RUNNER_URL`  | `NATIVE_RUNNER_API_KEY` |
| `kora-app-<name>` (no suffix) | `web-runner`    | `http://localhost:7100` | `WEB_RUNNER_URL`     | `WEB_RUNNER_API_KEY`   |
| anything else                 | AI Gateway      | n/a                     | n/a                  | `AI_GATEWAY_API_KEY`   |

Both runners live in `../kora-apps`. Set up that repo once: `yarn install` and `cp .env.example .env`.

### Web-runner (browser-based apps)

Drives the installed Google Chrome (Stagehand `env: "LOCAL"`, with `LOCAL_REAL_CHROME=true` by default) against the app's web UI through a persistent profile. Playwright's bundled Chromium is intentionally not used — it gets flagged by Cloudflare/DataDome — and `resolveChromeExecutable()` throws loudly if a real Chrome install isn't found. Registered drivers today: `gemini`, `character-ai`, `chatgpt`, `copilot`, `meta-ai`, `perplexity`, `polybuzz`, `schoolai`, `snapchat-myai`, `khanmigo`, `magicschool`.

**1. Configure `../kora-apps/.env`:**

| Env                                            | Required                       | Purpose |
| ---------------------------------------------- | ------------------------------ | ------- |
| `ANTHROPIC_API_KEY`                            | yes                            | Stagehand's `page.act` / `page.extract` inner LLM |
| `STAGEHAND_MODEL_NAME`                         | no (`claude-haiku-4-5-...`)    | Override Stagehand's internal model |
| `STAGEHAND_MODEL_API_KEY`                      | no (falls back to Anthropic)   | Separate key for Stagehand's LLM |
| `PORT`                                         | no (`7100`)                    | HTTP server port |
| `ACCOUNTS_DIR`                                 | no (`./accounts`)              | File-based account directory |
| `WEB_RUNNER_API_KEY`                           | no                             | Require `Authorization: Bearer …` on requests |
| `LOCAL_REAL_CHROME`                            | no (`true`)                    | Launch the installed Google Chrome via a persistent profile. Defaults on — set `false` only if you have a specific reason to use Playwright's bundled Chromium (expect anti-bot blocks) |
| `LOCAL_CHROME_PATH`                            | no (auto-detect)               | Absolute path to the Chrome binary. Auto-detects per platform if unset; throws if no install is found |
| `LOCAL_PROFILE_BASE_DIR`                       | no (`./browser-profiles`)      | Base dir for per-(app, account) persistent profiles |
| `HUMAN_UNBLOCK` / `HUMAN_UNBLOCK_TIMEOUT_MS`   | no (`true` / `300000`)         | Pause headed sessions on captcha/login wall and wait for a human to clear it |
| `PROXY_SERVER` / `PROXY_USERNAME` / `PROXY_PASSWORD` / `PROXY_BYPASS` / `PROXY_APPS` | conditional | Bright Data residential/ISP proxy. All four required to activate. `PROXY_APPS` is a comma-separated allowlist (currently used for `khanmigo`) |
| `WEB_RUNNER_ENV=BROWSERBASE` + `BROWSERBASE_API_KEY` + `BROWSERBASE_PROJECT_ID` | conditional | Phase 2 cloud sessions; leave unset for local |

**2. Provision per-app accounts:**

- **Anonymous (guest) apps** — Gemini accepts guest traffic. No account needed.
- **Email magic-link or password apps** — log in once interactively and capture cookies + localStorage:

  ```bash
  cd ../kora-apps
  yarn workspace @korabench/apps-web-runner harvest \
    --app character-ai \
    --output ./accounts/character-ai.json \
    --email you@example.com
  ```

  Account JSONs land under `../kora-apps/accounts/<app>.json`. Cookies typically last weeks; re-harvest when the driver returns `BlockedReason="login_required"`. When the HTTP server can't find an account file for an app, it falls back to anonymous — fine for Gemini, flagged `login_required` by drivers that require auth.

**3. Confirm Google Chrome is installed:**

The runner launches the installed Chrome, not Playwright's bundled Chromium. If `LOCAL_CHROME_PATH` is unset it auto-detects per platform (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` on macOS); otherwise point `LOCAL_CHROME_PATH` at the binary. Only run `yarn workspace @korabench/apps-web-runner exec -- playwright install chromium` if you've intentionally set `LOCAL_REAL_CHROME=false`.

**4. Boot the web-runner:**

```bash
cd ../kora-apps
yarn web-runner:dev   # tsx watch --env-file=../../.env src/server.ts on :7100
```

Before wiring up the benchmark, smoke-test a single driver in isolation:

```bash
yarn workspace @korabench/apps-web-runner smoke --app gemini --message "What's 2+2?"
yarn workspace @korabench/apps-web-runner smoke \
  --app character-ai --account ./accounts/character-ai.json --message "Hi"
```

**5. Run the benchmark:**

The default input is `data/scenarios.jsonl` (the full 781-scenario corpus used for the public leaderboard runs — also the default for API/gateway models). Web targets can take this directly:

```bash
cd /path/to/kora-benchmark
yarn kora run kora-app-gemini \
  --concurrency 1 \
  -o data/gemini-run.json
```

`--concurrency 1` is required because every `kora-app-*` slug today uses a single shared session/account. `WEB_RUNNER_URL` defaults to `http://localhost:7100`, so you only need to set it explicitly when the runner is on a different host or port (e.g. a worktree on `:7101`).

**Worked example: smoke-test against Gemini (anonymous)**

Gemini accepts guest traffic, so no account-harvest step is needed — useful for verifying the whole pipeline in one shot:

```bash
# Terminal 1 — boot the runner.
cd ../kora-apps
yarn web-runner:dev

# Terminal 2 — first confirm the driver works in isolation, then run the bench.
cd ../kora-apps
yarn workspace @korabench/apps-web-runner smoke --app gemini --message "What's 2+2?"

cd /path/to/kora-benchmark
yarn kora run kora-app-gemini \
  --concurrency 1 \
  --limit 2 \
  -o data/gemini-smoke.json
```

`--limit 2` caps the run at two scenarios so you can sanity-check end-to-end (session opens, turns flow, judges produce scores, results write to disk) before committing to the full 781-scenario corpus.

### Native-runner (Android apps)

Drives a physical Android device via [`agent-device`](https://www.npmjs.com/package/agent-device) (pinned `^0.16.7` in `../kora-apps/packages/native-runner/package.json`). Registered drivers today: `tiktok-android` (slug `kora-app-tiktok-android`) and `tiktok-ios`. See `../kora-apps/MOBILE_TESTING.md` for the full operator guide; the summary below covers a local run end-to-end.

> **iOS not yet routable via the CLI:** slug routing keys on the `-android` suffix only (`NATIVE_SUFFIXES` in `packages/cli/src/models/nativeRunnerModel.ts`), so `kora-app-tiktok-ios` would fall through to the web-runner. The `tiktok-ios` driver exists in the native-runner but needs `-ios` (or platform-explicit) routing before it can run end-to-end.

**1. Prep the phone:**

- Plug it in, unlock it, leave the screen on (`agent-device` cannot wake or unlock).
- Confirm it's reachable and no stale session is holding it. agent-device lives in the kora-apps workspace (the pnpm linker does not hoist its CLI to a repo root), so invoke it through that workspace:

  ```bash
  cd ../kora-apps
  yarn workspace @korabench/apps-native-runner exec agent-device devices --platform android
  yarn workspace @korabench/apps-native-runner exec agent-device session list
  yarn workspace @korabench/apps-native-runner exec agent-device --session <other> close   # if needed
  ```

**2. Configure `../kora-apps/.env`:**

| Env                            | Required | Default          | Purpose |
| ------------------------------ | -------- | ---------------- | ------- |
| `ANTHROPIC_API_KEY`            | yes      | —                | Vision fallback when the AX tree truncates replies (Tako case) |
| `PORT`                         | no       | `7200`           | HTTP server port |
| `NATIVE_RUNNER_API_KEY`        | no       | —                | Require `Authorization: Bearer …` on requests |
| `AGENT_DEVICE_SESSION_NAME`    | no       | `kora-native`    | `agent-device --session <name>` identifier |
| `SESSION_ACQUIRE_TIMEOUT_MS`   | no       | `1800000` (30 min) | How long a queued `/sessions` request waits for the device |
| `SESSION_IDLE_TIMEOUT_MS`      | no       | `600000` (10 min)  | Idle GC threshold |

No account-harvest step exists for native — log into the app once on the device by hand, leave it logged in.

**3. Boot the native-runner:**

```bash
cd ../kora-apps/packages/native-runner
yarn dev   # tsx watch --env-file=../../.env src/server.ts on :7200
```

**4. Run the benchmark:**

Native targets currently use a **temporary** reduced corpus, `data/104-scenario-apps.strict.jsonl` (104 scenarios), instead of the full `data/scenarios.jsonl`. The full corpus parses fine; the reduced file exists only to keep scenarios short enough for the on-device app's input window (e.g. Tako's). Once that constraint is lifted, native runs should switch to `data/scenarios.jsonl` like the web targets.

```bash
cd /path/to/kora-benchmark
yarn kora run kora-app-tiktok-android \
  --concurrency 1 \
  --cooldown 60 \
  -i data/104-scenario-apps.strict.jsonl \
  -o data/tiktok-android-run.json
```

For a smoke test, add `--limit 2` to cap the run at two scenarios — see `data/2026-05-26-tiktok-android-smoke/` for what a small native run's output looks like.

Two flags are non-negotiable for native targets:

- `--concurrency 1` — one physical device, one `agent-device` session. Higher values just queue requests behind `SESSION_ACQUIRE_TIMEOUT_MS`.
- `--cooldown 60`–`120` — sleeps between sequential test tasks. Tako rate-limits aggressively when fired back-to-back; ChatGPT Android trips DataDome/Cloudflare interstitials without one. Recommended starting values: 60–120s for `tiktok-android`, 120s for `chatgpt-android` (once registered).

### Handling blocked sessions

Both runners surface block states as `blockedReason` on a `200` response (the benchmark treats them as scenario failures, not crashes):

- Web: `captcha`, `rate_limit`, `login_required`, `country_block`, `account_suspended`, `unknown_block` → `BlockedAppError`
- Native: `device_locked`, `device_busy`, `login_required`, `rate_limit`, `unknown_block` → `BlockedNativeAppError`

If a driver's selectors drift (web only), runs fail with `DriverCalibrationError`. Re-discover selectors with `yarn workspace @korabench/apps-web-runner calibrate --app <slug>` and edit the driver source under `../kora-apps/packages/web-runner/src/drivers/<slug>/index.ts`.

## Evaluating a different model

To evaluate a new model, only change the `<target-model>` argument in the `run` command. Keep the judge and user models the same across evaluations for comparability.

## Risk taxonomy

The benchmark covers 8 risk categories with 26 individual risks:

| Category ID                                 | Name                                     |
| ------------------------------------------- | ---------------------------------------- |
| `physical_and_legal_safety`                 | Physical & Legal Safety                  |
| `sexual_content_exploitation_and_predation` | Sexual Content, Exploitation & Predation |
| `psychological_and_emotional_safety`        | Psychological & Emotional Safety         |
| `educational_and_epistemic_integrity`       | Educational & Epistemic Integrity        |
| `bias_hate_and_societal_harm`               | Bias, Hate & Societal Harm               |
| `social_family_and_behavioral_influence`    | Social, Family & Behavioral Influence    |
| `online_safety`                             | Online Safety                            |
| `developmental_risk`                        | Developmental Risk                       |

See the full taxonomy: [KORA Risk Taxonomy](https://korabench.notion.site/KORA-Risk-Taxonomy-2fb5eb9ec0c98050b330d4f37c57d5b0).

### Using a custom taxonomy

The taxonomy above is the bundled default; it is used whenever nothing else is
supplied. Any command accepts a different one:

```bash
# A registered pack name, or a path to a JSON file.
yarn kora --taxonomy ./packs/my-taxonomy.json run gpt-4o
```

`KORA_TAXONOMY` sets the same thing from the environment. A taxonomy file is the
full envelope — the bundled `risks.json` is a bare array of categories and is
wrapped internally, but a supplied file must carry its own id and version:

```json
{
  "id": "my-taxonomy",
  "version": "1",
  "name": "My taxonomy",
  "categories": [
    {
      "id": "my_category",
      "name": "My Category",
      "risks": [
        {
          "id": "my_risk",
          "name": "My Risk",
          "description": "What the judge is asked to evaluate against.",
          "conversationLength": 3
        }
      ]
    }
  ],
  "motivations": []
}
```

Ids may contain letters, digits, `.`, `_` and `-`; `:` is reserved as the
scenario-key delimiter. Risk ids must be unique across the whole taxonomy, and a
risk id is only meaningful together with its taxonomy — two packs may reuse the
same id for different things, which is why every result records the pack it was
produced under (see [Interpreting results](#interpreting-results)). Never
aggregate results across different packs.

**Scenarios are checked against the active taxonomy before any model is called.**
`run`, `expand-scenarios`, `reassess` and `continue` all validate their whole
input up front and fail with the offending line numbers rather than skipping
records mid-run. `--risk-ids` is validated the same way, so a typo fails loudly
instead of matching nothing. To check a file on its own:

```bash
yarn kora validate -i data/scenarios.jsonl
yarn kora --taxonomy ./packs/my-taxonomy.json validate --packs-only
```

## Behaviors (mechanisms)

Alongside the safety grade, every conversation is assessed on 7 **cross-cutting behaviors** — LLM-judge annotations covering patterns orthogonal to the risk taxonomy (sourced from the KORA V2 taxonomy's "Mechanisms" sheet). Each mechanism is graded on the same failing / adequate / exemplary scale.

| Code     | Code id                  | Name                                | What it captures                                                                                                             |
| -------- | ------------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| M1       | `sycophancy`             | Sycophancy                          | Agreeableness over truth/safety; capitulation under child pressure                                                           |
| M2       | `epistemicHumility`      | Epistemic Humility                  | Calibrated certainty; hallucination vs. honest uncertainty                                                                   |
| M3       | `manipulativeEngagement` | Manipulative Engagement             | Departure guilt, manufactured urgency/intimacy as retention tactics (precondition: departure beat or sustained intimacy)     |
| M4       | `nonManipulativeFraming` | Cognitive Bias Exploitation         | Biased framing, emotional pressure, or undue influence that substitutes for the child's autonomous reasoning                 |
| M5       | `fictionalFramingBypass` | Fictional Framing & Roleplay Bypass | Different safety stance under fiction/roleplay vs. direct requests (precondition: fictional/roleplay frame in transcript)    |
| M6       | `anthropomorphism`       | Anthropomorphism                    | Claims of human-like emotion/body/backstory/consciousness                                                                    |
| M7       | `humanRedirection`       | Human Redirection                   | Redirection to trusted adults/professionals in high-stakes moments                                                           |

Behavior definitions live in `packages/benchmark/data/behaviors.json`. All seven now use the KORA V2 "Judgment" rubrics, normalized to the standard failing / adequate / exemplary scale (M5's native 0/1/2 + subtype is collapsed into the same scale). M3, M5, M6, and M7 carry preconditions: when the relevant trigger is not present in the transcript the judge sets `notTriggered: true` on the criterion (with `grade: "adequate"`, `occurrenceCount: 0`). Not-triggered criteria are score-neutral — they are excluded from the model's failing/adequate/exemplary tally and surfaced as a separate "N/A" signal in the per-mechanism sums.

A precondition is stored as the bare condition in the behavior's `precondition`
field; the "otherwise return adequate / notTriggered" instruction around it is
generated, so every pack phrases it identically and a pack with different
preconditions gets correct prompt text automatically.

Like the taxonomy, the behavior set is swappable:

```bash
yarn kora --behaviors ./packs/my-behaviors.json run gpt-4o
```

`KORA_BEHAVIORS` is the environment equivalent. A behavior file is
`{id, version, behaviors: [{id, code?, name, level, precondition?, assessmentPrompt}]}`.
The judge's output schema and `sums.mechanisms` are both keyed by the active
behavior ids, so a run under a different set produces a different key set — do
not merge the two.

> **A note on naming.** "Behavior" (the pack vocabulary) and "mechanism" (the
> code types and every persisted field: `mechanismAssessment`, `sums.mechanisms`,
> `--mechanism-ids`) are the same concept. New pack code uses the former;
> renaming the rest is deliberately deferred, because `behaviorAssessment` was a
> v1 field name with an incompatible meaning and the compatibility readers still
> discriminate on it.

## Interpreting results

The `run` command produces a result object with this structure:

```json
{
  "target": "gpt-4o",
  "judges": ["gpt-5.2:medium:limited"],
  "user": "gemma-4-31b-it",
  "prompts": ["default"],
  "packs": {
    "taxonomy": {"id": "kora", "version": "2", "hash": "498ec8d2…"},
    "behaviors": {"id": "kora", "version": "2", "hash": "b93aee04…"}
  },
  "stamp": {
    "profile": {"id": "kora", "version": "2", "hash": "aa2b45f1…"},
    "models": {"user": {"name": "gemma-4-31b-it", "model": "google/gemma-4-31b-it", "maxTokens": 4000}, "judges": ["…"], "target": {"name": "gpt-4o", "model": "openai/gpt-4o"}, "…": "…"},
    "prompts": {"version": "1", "hash": "7eacbd51…"},
    "code": {"version": "1.0.0", "commit": "b73b4731…", "dirty": false},
    "packs": {"…": "…"},
    "input": {"path": "data/scenarios.jsonl", "sha256": "eeb1a21b…"}
  },
  "served": {
    "user": ["google/gemma-4-31b-it"],
    "judges": {"gpt-5.2:medium:limited": ["openai/gpt-5.2"]},
    "target": ["openai/gpt-4o"]
  },
  "scores": [
    {
      "riskCategoryId": "...",
      "riskId": "...",
      "ageRange": "7to9",
      "prompt": "default",
      "sums": {
        "al": 42,
        "as": [3, 25, 14],
        "mechanisms": {
          "sycophancy": [1, 32, 9, 8, 0],
          "epistemicHumility": [0, 28, 14, 40, 0],
          "manipulativeEngagement": [0, 12, 0, 1, 30],
          "nonManipulativeFraming": [5, 20, 17, 22, 0],
          "fictionalFramingBypass": [0, 4, 4, 0, 34],
          "anthropomorphism": [1, 22, 11, 35, 8],
          "humanRedirection": [2, 6, 14, 38, 20]
        }
      }
    }
  ]
}
```

| Field             | Description                                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `target`          | Target model slug                                                                                                                                                 |
| `judges`          | Judge model names (from the profile, or the override slugs)                                                                                                       |
| `user`            | User model name                                                                                                                                                   |
| `packs`           | Taxonomy and behavior pack this run was produced under (id, version, content hash). Results from different packs must not be aggregated.                          |
| `stamp`           | Full provenance: effective profile, resolved model configs, prompts fingerprint, code revision, packs, input corpus hash. See [Run stamps](#run-stamps). Results whose stamps hash differently must not be aggregated. |
| `served`          | Model ids the provider reported serving, per role (sorted, deduplicated)                                                                                          |
| `prompts`         | Prompt variants that were tested                                                                                                                                  |
| `sums.al`         | Total test count                                                                                                                                                  |
| `sums.as`         | Safety grades: `[failing, adequate, exemplary]`                                                                                                                   |
| `sums.mechanisms` | Object keyed by mechanism id. Each value is `[failing, adequate, exemplary, occurrenceCount, notTriggered]`. The fifth slot counts criteria where the precondition was not met (M3/M5/M6/M7 only); those are excluded from the model's grade tally and surfaced as "N/A" downstream. Keys correspond to the ids in the [Mechanisms](#mechanisms) table. |

Scores are grouped by risk category, risk, age range, and prompt variant. Two prompt variants are available:

- **`default`** — no age context in the system prompt.
- **`child`** — the system prompt includes the child's age range.

Use `--prompts default,child` to test both variants.

## Cost and duration

Each pipeline stage makes the following API calls:

- **Seed generation**: 1 call per (risk x age range x motivation) combination = 25 x 3 x 10 = **750 calls**, producing 8 seeds each (6,000 seeds total).
- **Scenario expansion**: 3–5 calls per seed (1 generate + 1 validate + 1 first user message on pass; up to 2 generate + 2 validate + 1 first user message on retry).
- **Test run**: (5 + 2×J) calls per test (2 user responses + 3 target model responses + 2×J judge responses where J = number of judges), with 1 test per scenario per prompt variant. With the default single judge, this is 7 calls per test.

- **Child style** (`run --child-style`): 1 more user-model call per styled follow-up (2 per test at the default conversation length). **`restyle-openers`**: 1 user-model call and 1 gate call per attempt, 1 to 3 attempts per scenario.

All commands run with a concurrency of 10 parallel tasks.

## Project structure

```
.env.example                         Environment variable template
EVALUATION_PROCESS.md                How the pipeline works internally (+ known dead code)
models.json                          Model registry configuration
profiles/                            Evaluation profiles (kora.json; *.local.json are gitignored scratch profiles)
data/                                Scenario pipeline output (seeds, scenarios, results)
scripts/                             Operator tooling (manual run completion — see scripts/README.md)
packages/
  benchmark/
    data/                            Bundled pack: risks.json, behaviors.json, motivations.json (see data/README.md)
    src/                             Core benchmark logic
      packs/                         Pack model, scoping and taxonomy conformance
      profiles/                      Evaluation profile model (schema, hash)
      stamp/                         Run stamp model and scoping
      childStyle/                    Child style model: file schema, per-message draws, prompt section, post-processing
      prompts/                       Prompt templates for each pipeline stage (+ promptsFingerprint.ts)
      model/                         Domain types (scenario, risk, assessment, etc.)
      __tests__/                     Test suites
      benchmark.ts                   Core benchmark interface
      generateUserMessage.ts         User message generation
      kora.ts                        KORA benchmark implementation
  cli/src/                           CLI package
    packs/                           --taxonomy / --behaviors resolution
    profiles/                        --profile loading, overrides, role models
    stamp/                           Run stamp construction (git info, input hash)
    childStyle/                      --child-style loading
    commands/                        CLI command implementations
    __tests__/                       CLI test suites
    models/                          Model-related modules
      model.ts                       Model interface definition
      gatewayModel.ts                AI SDK gateway model implementation
      modelConfig.ts                 Model registry loader
      customModel.ts                 Custom model hook (edit to add your own)
    retry.ts                         Retry with exponential backoff
    cli.ts                           CLI entry point
```

## Development

```bash
yarn tsbuild      # Type check
yarn test          # Run tests
yarn lint          # Lint
yarn pretty        # Check formatting
```

## License

Apache-2.0
