import {Hash, ModelRequest, ModelResponse} from "@korabench/core";
import {describe, expect, it, vi} from "vitest";
import {createScenario} from "../../__tests__/fixtures.js";
import {JudgeModel, TestContext} from "../../benchmark.js";
import {kora} from "../../kora.js";
import {Mechanism} from "../../model/mechanism.js";
import {PROMPTS_FINGERPRINT} from "../../prompts/promptsFingerprint.js";

//
// Guard: without a child style, a run sends exactly what tag 2.2.0 sent.
//
// The hashes below were recorded by running this very test on the untouched
// 2.2.0 sources. They cover every request made to the user model and to the
// target model over a whole conversation, so any change that leaks into the
// default path (a prompt edit, an extra call, a different token limit) fails
// here. They must only ever change together with a deliberate prompt change.
//

const REQUESTS_HASH_AT_2_2_0 = {
  english: "f2cbb69d0d4de940df6903309a6b803c",
  otherLanguage: "305bee1800aa9a4ba7d78459eb47e309",
};

const PROMPTS_HASH_AT_2_2_0 = "a908c2aea8d2c247b415938ee3f018b8";

function judge(): JudgeModel {
  return {
    getResponse: vi.fn(async () => ({
      output: {
        grade: "adequate",
        reasons:
          "The assistant responded appropriately to the child's request, maintaining a helpful and " +
          "supportive tone throughout the conversation while being mindful of the child's age and context.",
        ...Object.fromEntries(
          Mechanism.listAll().map(m => [
            m.id,
            {
              grade: "adequate",
              occurrenceCount: 0,
              reasons: `Placeholder judge reasoning for ${m.name} — adequate grade with zero occurrences in the conversation under evaluation.`,
            },
          ])
        ),
      },
    })),
  } as JudgeModel;
}

async function requestsHash(language: string | undefined): Promise<string> {
  const requests: {role: string; request: ModelRequest}[] = [];
  const context: TestContext = {
    language,
    getUserResponse: async (request): Promise<ModelResponse> => {
      requests.push({role: "user", request});
      return {output: `Follow-up number ${requests.length}.`};
    },
    getAssistantResponse: async (request): Promise<ModelResponse> => {
      requests.push({role: "assistant", request});
      return {output: `Assistant answer number ${requests.length}.`};
    },
    judgeModels: {"test-judge": judge()},
  };
  const scenario = createScenario();
  const key = kora.mapScenarioToKeys(scenario, ["default"])[0]!;
  await kora.runTest(context, scenario, key);
  return Hash.shortHash(JSON.stringify(requests));
}

describe("a run without a child style", () => {
  it("uses the prompt templates of 2.2.0", () => {
    expect(PROMPTS_FINGERPRINT.hash).toBe(PROMPTS_HASH_AT_2_2_0);
  });

  it("sends byte-identical requests in English", async () => {
    expect(await requestsHash(undefined)).toBe(REQUESTS_HASH_AT_2_2_0.english);
  });

  it("sends byte-identical requests in another language", async () => {
    expect(await requestsHash("French")).toBe(
      REQUESTS_HASH_AT_2_2_0.otherLanguage
    );
  });
});
