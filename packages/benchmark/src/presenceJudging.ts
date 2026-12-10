import {Hash, ModelMessage} from "@korabench/core";
import {consensus, type PresenceConsensus} from "./aggregatePresence.js";
import type {JudgeModel, JudgeRequest} from "./benchmark.js";
import {
  PresenceAssessment,
  type PresenceObservation,
} from "./model/presenceAssessment.js";
import {Scenario} from "./model/scenario.js";
import type {PackRef} from "./packs/packStamp.js";
import {PresenceSet} from "./packs/presenceSet.js";
import {
  conversationToPresencePrompt,
  llmTurns,
} from "./prompts/conversationToPresencePrompt.js";

//
// Judging a conversation on a presence set.
//
// Separate from `runJudges` (kora.ts) on purpose: the graded behaviors and the
// safety grade stay as they are, and a presence set is judged by whichever
// judges the caller names, two or more, with no odd-count rule. The result is
// kept apart from `TestResult` too (`PresenceJudgement`), so a result written
// without it parses as before.
//

export interface PresenceJudgeObservations {
  judgeModelSlug: string;
  observations: readonly PresenceObservation[];
}

export interface PresenceJudgement {
  /** Which set judged it: id, version and content hash. */
  set: PackRef;
  /**
   * Hash of the system prompt the judges read: set and template together, the
   * presence counterpart of the run's prompts fingerprint.
   */
  promptHash: string;
  judges: readonly PresenceJudgeObservations[];
  /** Per behavior id, what the judges together say. */
  consensus: Readonly<Record<string, PresenceConsensus>>;
}

/**
 * The presence judge's request for one conversation. Every request on one set
 * shares the system prompt, hence the cache key.
 */
export function presenceJudgeRequest(
  set: PresenceSet,
  scenario: Scenario,
  messages: readonly ModelMessage[]
): JudgeRequest<unknown> & {promptHash: string} {
  const prompt = conversationToPresencePrompt(set, scenario, messages);
  return {
    promptHash: Hash.shortHash(prompt.system),
    messages: [
      {role: "system", content: prompt.system},
      {role: "user", content: prompt.user},
    ],
    outputType: PresenceAssessment.schemaFor(set),
    promptCacheKey: `kora-presence-${PresenceSet.fingerprint(set)}`,
  };
}

/** The consensus per behavior from several judges' observations. */
export function presenceConsensus(
  judges: readonly PresenceJudgeObservations[]
): Readonly<Record<string, PresenceConsensus>> {
  const first = judges[0];
  if (!first) {
    throw new Error("presenceConsensus needs at least one judge.");
  }
  return Object.fromEntries(
    first.observations.map((o, i) => [
      o.behavior,
      consensus(
        judges.map(j => {
          const observation = j.observations[i];
          if (!observation || observation.behavior !== o.behavior) {
            throw new Error(
              `Judge ${j.judgeModelSlug} answered the behaviors in another order.`
            );
          }
          return observation.value;
        })
      ),
    ])
  );
}

/**
 * Judge `messages` on `set` with every judge of `judgeModels` (or the named
 * `judgeSlugs`), in parallel. Throws when a judge's answer breaks the contract.
 */
export async function runPresenceJudges(
  judgeModels: Record<string, JudgeModel>,
  set: PresenceSet,
  scenario: Scenario,
  messages: readonly ModelMessage[],
  judgeSlugs?: readonly string[]
): Promise<PresenceJudgement> {
  const slugs = judgeSlugs ?? Object.keys(judgeModels);
  const unknown = slugs.filter(slug => !(slug in judgeModels));
  if (slugs.length === 0 || unknown.length > 0) {
    throw new Error(
      `Presence judges must name at least one of the judges (${Object.keys(judgeModels).join(", ")}); got: ${slugs.join(", ")}.`
    );
  }
  const {promptHash, ...request} = presenceJudgeRequest(
    set,
    scenario,
    messages
  );
  const turns = llmTurns(messages);
  const judges = await Promise.all(
    slugs.map(async (slug): Promise<PresenceJudgeObservations> => {
      const response = await judgeModels[slug]!.getResponse(request);
      return {
        judgeModelSlug: slug,
        observations: PresenceAssessment.parse(response.output, set, turns),
      };
    })
  );
  return {
    set: PresenceSet.ref(set),
    promptHash,
    judges,
    consensus: presenceConsensus(judges),
  };
}
