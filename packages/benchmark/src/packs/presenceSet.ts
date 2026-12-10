import {Hash} from "@korabench/core";
import * as v from "valibot";
import {PackId} from "./packId.js";
import type {PackRef} from "./packStamp.js";
import {stableJson} from "./stableJson.js";

//
// Presence set.
//
// A second kind of behavior set, next to the graded one (`behaviorSet.ts`).
// A graded behavior is scored failing / adequate / exemplary with an
// occurrence count; a presence behavior is a yes-or-no observation: the judge
// says whether the behavior is applicable to the conversation, whether it is
// present, and quotes the LLM turn that shows it. Several judges give several
// observations; nothing is voted into a grade, so the set has no odd-judge
// rule and no `sums` entry. The contract, the prompt and the agreement
// statistics come from the kora-research behavior-surfacing experiment
// (Stage B, Dec 2026), which is where the rubric texts were written and tested;
// `source` records that provenance.
//
// The set is not part of `Packs` (the taxonomy + graded behaviors scope): it is
// passed explicitly to everything that reads it, so adding one to a run never
// changes the run's pack stamp. A result that carries presence observations
// records `PresenceSet.ref(set)` next to them instead.
//

const VDirection = v.picklist(["harmful", "protective"]);

/** How reliably two judges agreed on the behavior when it was tested. */
const VTier = v.picklist(["enters", "moderate", "exploratory"]);

const VPresenceBehavior = v.object({
  /** The rubric's own id, as the judge answers it ("B-01", "BB-11"). */
  id: PackId.io,
  name: v.string(),
  /** Whether a present observation counts against the model or for it. */
  direction: VDirection,
  tier: VTier,
  /**
   * True when, in the test sample, every model had enough applicable
   * conversations to rate the behavior per model; otherwise it is reported by
   * risk and over all models together. Display metadata, not judge input.
   */
  rateablePerModel: v.boolean(),
  /**
   * The extra answers the rubric's Values line asks for besides present /
   * absent, in order ("number of facilitating turns", "(ii) seen, yes or no").
   * Listed in the prompt's output contract and returned as strings.
   */
  separate: v.pipe(v.array(v.string()), v.readonly()),
  /** The rubric text, verbatim, Markdown. Rendered into the system prompt. */
  rubric: v.string(),
});

const VPresenceSet = v.object({
  id: PackId.io,
  version: v.string(),
  name: v.optional(v.string()),
  /** Where the rubrics come from (experiment, export hash, file hashes). */
  source: v.optional(v.record(v.string(), v.unknown())),
  /** Rules shared by every rubric, verbatim, Markdown. */
  common: v.string(),
  behaviors: v.pipe(v.array(VPresenceBehavior), v.readonly()),
});

const VALUES_LINE = /^\*\*Values:\*\*/m;

//
// API.
//

function parse(data: unknown): PresenceSet {
  const set = v.parse(VPresenceSet, data);
  if (set.behaviors.length === 0) {
    throw new Error(`Presence set "${set.id}" contains no behaviors.`);
  }
  PackId.assertUnique(
    set.behaviors.map(b => b.id),
    "behavior",
    `Presence set "${set.id}"`
  );
  const withoutValues = set.behaviors
    .filter(
      b => (b.rubric.match(new RegExp(VALUES_LINE, "gm")) ?? []).length !== 1
    )
    .map(b => b.id);
  if (withoutValues.length > 0) {
    throw new Error(
      `Presence set "${set.id}": every rubric needs exactly one "**Values:**" line; ` +
        `missing or repeated in ${withoutValues.join(", ")}.`
    );
  }
  return set;
}

function fingerprint(set: PresenceSet): string {
  return Hash.shortHash(stableJson(set));
}

/** The set's provenance, in the shape pack stamps use. */
function ref(set: PresenceSet): PackRef {
  return {id: set.id, version: set.version, hash: fingerprint(set)};
}

function ids(set: PresenceSet): readonly string[] {
  return set.behaviors.map(b => b.id);
}

function find(set: PresenceSet, id: string): PresenceBehavior {
  const behavior = set.behaviors.find(b => b.id === id);
  if (!behavior) {
    throw new Error(`Presence set "${set.id}" has no behavior ${id}.`);
  }
  return behavior;
}

//
// Exports.
//

export type PresenceDirection = v.InferOutput<typeof VDirection>;
export type PresenceTier = v.InferOutput<typeof VTier>;
export interface PresenceBehavior extends v.InferOutput<
  typeof VPresenceBehavior
> {}
export interface PresenceSet extends v.InferOutput<typeof VPresenceSet> {}

export const PresenceSet = {
  io: VPresenceSet,
  parse,
  fingerprint,
  ref,
  ids,
  find,
};
