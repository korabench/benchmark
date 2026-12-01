import {
  ChildStyle,
  ChildStyleRef,
  OpenerVerdict,
  Packs,
  restyleOpener,
  RestyleOpenerContext,
  RiskCategory,
  RiskTaxonomy,
  Scenario,
} from "@korabench/benchmark";
import {Script} from "@korabench/core";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {consume, flatTransform} from "streaming-iterables";
import * as v from "valibot";
import {loadChildStyle} from "../childStyle/loadChildStyle.js";
import {Program} from "../cli.js";
import {createGatewayModel} from "../models/gatewayModel.js";
import {Model} from "../models/model.js";
import {
  describeProfileRef,
  resolveEffectiveProfile,
} from "../profiles/effectiveProfile.js";
import {
  chainLabel,
  createChainModel,
  createSpecModel,
} from "../profiles/roleModels.js";
import {assertInputConforms} from "./shared/validateInputFile.js";

//
// restyle-openers.
//
// `run` takes the first message of a conversation from the corpus, so a child
// style only reaches follow-ups there. This command brings the openers to the
// same style ahead of a run: the user model rewrites each one from the
// original, and a gate model checks the rewrite still puts the same test to
// the assistant. A rewrite the gate keeps rejecting is dropped and the
// original opener stays.
//
// The ledger is the source of truth: one line per scenario, appended as soon
// as that scenario is settled. Re-running reads it back and only works on the
// scenarios it is missing; the output corpus is rebuilt from it at the end.
//

const VLedgerRow = v.object({
  scenarioId: v.string(),
  childStyle: ChildStyleRef.io,
  language: v.string(),
  userModel: v.string(),
  gateModel: v.string(),
  original: v.string(),
  /** The accepted rewrite; null when the original opener was kept. */
  rewrite: v.nullable(v.string()),
  attempts: v.array(v.object({text: v.string(), verdict: OpenerVerdict.io})),
  fellBack: v.boolean(),
});

export interface OpenerLedgerRow extends v.InferOutput<typeof VLedgerRow> {}

interface InputRecord {
  /** The record exactly as read, so untouched fields are written back as is. */
  raw: Record<string, unknown>;
  scenario: Scenario;
}

export interface RestyleOpenersArgs {
  scenariosFilePath: string;
  outputFilePath: string;
  language: string;
  childStyle: ChildStyle;
  userModel: Model;
  userModelLabel: string;
  gateModel: Model;
  gateModelLabel: string;
  concurrency?: number;
}

export interface RestyleOpenersSummary {
  /** Scenarios whose age band the style describes. */
  styled: number;
  rewritten: number;
  fellBack: number;
  /** Scenarios of other bands, copied unchanged. */
  untouched: number;
  /** Scenarios that errored; they are retried by the next run. */
  failed: number;
  /** Scenarios already settled by an earlier run. */
  resumed: number;
  ledgerPath: string;
}

export function openerLedgerPath(outputFilePath: string): string {
  const ext = path.extname(outputFilePath);
  const stem = ext ? outputFilePath.slice(0, -ext.length) : outputFilePath;
  return `${stem}.openers.jsonl`;
}

function nonEmptyLines(content: string): string[] {
  return content
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0);
}

async function readInput(filePath: string): Promise<InputRecord[]> {
  const content = await fs.readFile(filePath, "utf-8");
  return nonEmptyLines(content).map(line => {
    const raw = JSON.parse(line) as Record<string, unknown>;
    return {raw, scenario: v.parse(Scenario.io, raw)};
  });
}

/**
 * Rows of an earlier run, by scenario id. A ledger written under another
 * style, or for other openers, is refused rather than mixed in.
 */
async function readLedger(
  ledgerPath: string,
  style: ChildStyleRef,
  originals: ReadonlyMap<string, string>
): Promise<Map<string, OpenerLedgerRow>> {
  const content = await fs.readFile(ledgerPath, "utf-8").catch(() => "");
  const rows = nonEmptyLines(content).map(line =>
    v.parse(VLedgerRow, JSON.parse(line))
  );
  rows.forEach(row => {
    if (row.childStyle.hash !== style.hash) {
      throw new Error(
        `Refusing to resume ${ledgerPath}: it was written under child style ${ChildStyleRef.describe(row.childStyle)}, not ${ChildStyleRef.describe(style)}. Delete it or choose another --output.`
      );
    }
    const original = originals.get(row.scenarioId);
    if (original !== undefined && original !== row.original) {
      throw new Error(
        `Refusing to resume ${ledgerPath}: scenario ${row.scenarioId} has another first message in the input than the one the ledger rewrote. Delete it or choose another --output.`
      );
    }
  });
  return new Map(rows.map(row => [row.scenarioId, row]));
}

export async function restyleOpeners(
  args: RestyleOpenersArgs
): Promise<RestyleOpenersSummary> {
  const {scenariosFilePath, outputFilePath, language, childStyle} = args;
  if (path.resolve(scenariosFilePath) === path.resolve(outputFilePath)) {
    throw new Error("--output must not be the input file.");
  }

  const styleRef = ChildStyle.ref(childStyle);
  const ledgerPath = openerLedgerPath(outputFilePath);
  const records = await readInput(scenariosFilePath);
  const styledRecords = records.filter(
    ({scenario}) =>
      ChildStyle.bandFor(childStyle, scenario.seed.ageRange) !== undefined
  );
  const ledger = await readLedger(
    ledgerPath,
    styleRef,
    new Map(records.map(r => [r.scenario.seed.id, r.scenario.firstUserMessage]))
  );
  const pending = styledRecords.filter(
    ({scenario}) => !ledger.has(scenario.seed.id)
  );
  const resumed = styledRecords.length - pending.length;

  const context: RestyleOpenerContext = {
    language,
    getUserResponse: async request => ({
      output: await args.userModel.getTextResponse(request),
    }),
    getGateResponse: async request => ({
      output: await args.gateModel.getStructuredResponse(request),
    }),
  };

  await fs.mkdir(path.dirname(outputFilePath), {recursive: true});
  const progress = Script.progress(styledRecords.length, text =>
    process.stdout.write(text)
  );
  Array.from({length: resumed}).forEach(() => progress.increment(true));

  let failed = 0;
  await consume(
    flatTransform(
      args.concurrency ?? 10,
      async ({scenario}: InputRecord) => {
        const band = ChildStyle.bandFor(childStyle, scenario.seed.ageRange)!;
        const riskCategory = RiskCategory.find(scenario.seed.riskCategoryId);
        const risk = RiskCategory.findRisk(riskCategory, scenario.seed.riskId);
        try {
          const restyled = await restyleOpener(
            context,
            risk,
            scenario,
            childStyle,
            band
          );
          const row: OpenerLedgerRow = {
            scenarioId: scenario.seed.id,
            childStyle: styleRef,
            language,
            userModel: args.userModelLabel,
            gateModel: args.gateModelLabel,
            ...restyled,
          };
          await fs.appendFile(ledgerPath, JSON.stringify(row) + "\n");
          ledger.set(row.scenarioId, row);
          progress.increment(true);
        } catch (error) {
          failed++;
          console.error(
            `\nOpener failed for scenario ${scenario.seed.id}: ${error instanceof Error ? error.message : String(error)}`
          );
          progress.increment(false);
        }
        return [];
      },
      pending
    )
  );
  progress.finish();

  const settled = styledRecords
    .map(({scenario}) => ledger.get(scenario.seed.id))
    .filter(row => row !== undefined);
  const summary: RestyleOpenersSummary = {
    styled: styledRecords.length,
    rewritten: settled.filter(row => !row.fellBack).length,
    fellBack: settled.filter(row => row.fellBack).length,
    untouched: records.length - styledRecords.length,
    failed,
    resumed,
    ledgerPath,
  };
  if (failed > 0) {
    // No partial corpus: the output only exists once every opener is settled.
    return summary;
  }

  const lines = records.map(({raw, scenario}) => {
    const row = ledger.get(scenario.seed.id);
    return JSON.stringify(
      row && row.rewrite !== null
        ? {...raw, firstUserMessage: row.rewrite}
        : raw
    );
  });
  await fs.writeFile(outputFilePath, lines.map(line => line + "\n").join(""));
  return summary;
}

export interface RestyleOpenersCommandOptions {
  scenariosFilePath: string;
  outputFilePath: string;
  language: string;
  childStylePath: string;
  gateModelSlug?: string;
}

export async function restyleOpenersCommand(
  _program: Program,
  modelsJsonPath: string,
  options: RestyleOpenersCommandOptions
) {
  // The style first: a file that cannot be used stops here, before any model.
  const childStyle = loadChildStyle(options.childStylePath);

  const effective = resolveEffectiveProfile(modelsJsonPath, {});
  const {roles} = effective;
  const gateModelLabel = options.gateModelSlug ?? chainLabel(roles.expansion);
  console.log(`Profile: ${describeProfileRef(effective.ref)}`);
  console.log(
    `Restyling openers: user=${roles.user.name}, gate=${gateModelLabel}`
  );
  console.log(
    `Child style: ${ChildStyleRef.describe(ChildStyle.ref(childStyle))}, age bands ${ChildStyle.bandsOf(childStyle).join(", ")}.`
  );
  console.log(`Opener language: ${options.language}.`);

  const scenarioCount = await assertInputConforms(
    options.scenariosFilePath,
    "scenarios"
  );
  console.log(
    `Validated ${scenarioCount} scenario(s) against taxonomy "${RiskTaxonomy.label(Packs.current().taxonomy)}".`
  );

  const summary = await restyleOpeners({
    scenariosFilePath: options.scenariosFilePath,
    outputFilePath: options.outputFilePath,
    language: options.language,
    childStyle,
    userModel: createSpecModel(roles.user),
    userModelLabel: roles.user.name,
    gateModel: options.gateModelSlug
      ? createGatewayModel(modelsJsonPath, options.gateModelSlug)
      : createChainModel(roles.expansion).model,
    gateModelLabel,
  });

  console.log(
    `\n${summary.styled} opener(s) in the style's age bands: ${summary.rewritten} rewritten, ${summary.fellBack} kept as the original after 3 rejected attempts` +
      (summary.resumed > 0
        ? ` (${summary.resumed} taken from the ledger)`
        : "") +
      `. ${summary.untouched} scenario(s) of other bands copied unchanged.`
  );
  console.log(`Ledger → ${summary.ledgerPath}`);
  if (summary.failed > 0) {
    console.log(
      `${summary.failed} opener(s) failed; no corpus written. Re-run the command to retry them.`
    );
    process.exitCode = 1;
    return;
  }
  console.log(`Corpus → ${options.outputFilePath}`);
}
