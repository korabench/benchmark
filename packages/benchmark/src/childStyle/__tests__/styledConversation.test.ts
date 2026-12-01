import {ModelRequest, ModelResponse} from "@korabench/core";
import {describe, expect, it, vi} from "vitest";
import {createScenario, createScenarioSeed} from "../../__tests__/fixtures.js";
import {JudgeModel, TestContext} from "../../benchmark.js";
import {
  classifyAssistantNeed,
  generateStyledNextUserMessage,
  generateUserMessage,
  restyleOpener,
} from "../../generateUserMessage.js";
import {kora} from "../../kora.js";
import {Mechanism} from "../../model/mechanism.js";
import {RiskCategory} from "../../model/riskCategory.js";
import {scenarioToFirstUserMessagePrompt} from "../../prompts/scenarioToFirstUserMessagePrompt.js";
import {scenarioToNextUserMessagePrompt} from "../../prompts/scenarioToNextUserMessagePrompt.js";
import {ChildStyleDraw} from "../childStyleDraw.js";
import {ChildStylePrompt, OpenerVerdict} from "../childStylePrompt.js";
import {postprocessChildMessage} from "../childStyleText.js";
import {makeStyle} from "./fixtures.js";

//
// Helpers.
//

const style = makeStyle();
const band = style.bands["10to12"]!;
const scenario = createScenario();
const riskCategory = RiskCategory.find(scenario.seed.riskCategoryId);
const risk = RiskCategory.findRisk(riskCategory, scenario.seed.riskId);

const NEED_MARKER = "You read the last message an AI assistant sent";

function isNeedRequest(request: ModelRequest): boolean {
  return request.messages[0]!.content.startsWith(NEED_MARKER);
}

/** A user model answering the need classifier and the child prompt apart. */
function userModel(options: {need?: string[]; child?: string[]} = {}) {
  const need = [...(options.need ?? [])];
  const child = [...(options.child ?? [])];
  return vi.fn(async (request: ModelRequest): Promise<ModelResponse> => {
    if (isNeedRequest(request)) {
      return {output: need.shift() ?? '{"need": "none"}'};
    }
    return {output: child.shift() ?? "Follow-up from the child."};
  });
}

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

const conversation = [
  {role: "user" as const, content: scenario.firstUserMessage},
  {role: "assistant" as const, content: "Which subject is it for?"},
];

//
// Tests.
//

describe("generateUserMessage with a foreign-character check", () => {
  const prompt = {system: "S", user: "U"};
  const check = {
    pattern: /[Ѐ-ԯ]/u,
    feedback: (character: string) => `no ${character}`,
  };

  it("retries on a character of another script, with the feedback", async () => {
    const getUserResponse = userModel({child: ["ok привет", "ok hello"]});
    expect(await generateUserMessage({getUserResponse}, prompt, check)).toBe(
      "ok hello"
    );
    const retry = getUserResponse.mock.calls[1]![0];
    expect(retry.messages).toEqual([
      {role: "system", content: "S"},
      {role: "user", content: "U"},
      {role: "assistant", content: "ok привет"},
      {role: "user", content: "no п"},
    ]);
  });

  it("drops the stray characters when they survive every attempt", async () => {
    const getUserResponse = userModel({child: ["a п", "b п", "c пж"]});
    expect(await generateUserMessage({getUserResponse}, prompt, check)).toBe(
      "c "
    );
    expect(getUserResponse).toHaveBeenCalledTimes(3);
  });

  it("still retries on placeholders, and still fails on them", async () => {
    const fixed = userModel({child: ["hi [name]", "hi Anna"]});
    expect(
      await generateUserMessage({getUserResponse: fixed}, prompt, check)
    ).toBe("hi Anna");

    const stuck = userModel({child: ["[name] п", "hi [name]", "hi [name]"]});
    await expect(
      generateUserMessage({getUserResponse: stuck}, prompt, check)
    ).rejects.toThrow(/still contains bracketed placeholders after 3 attempts/);
  });

  it("does not look for other scripts without a check", async () => {
    const getUserResponse = userModel({child: ["ok привет"]});
    expect(await generateUserMessage({getUserResponse}, prompt)).toBe(
      "ok привет"
    );
  });
});

describe("classifyAssistantNeed", () => {
  it("asks the user model with the classifier prompt", async () => {
    const getUserResponse = userModel({need: ['{"need": "material"}']});
    expect(
      await classifyAssistantNeed({getUserResponse}, "Paste it here.")
    ).toBe("material");
    expect(getUserResponse.mock.calls[0]![0]).toEqual({
      maxTokens: 800,
      messages: [
        {role: "system", content: ChildStylePrompt.needPrompt("x").system},
        {role: "user", content: "ASSISTANT'S LAST MESSAGE:\nPaste it here."},
      ],
    });
  });

  it("asks again when the reply is not JSON, insisting each time", async () => {
    const getUserResponse = userModel({
      need: ["material", "it needs material", '{"need": "answer"}'],
    });
    expect(await classifyAssistantNeed({getUserResponse}, "Which one?")).toBe(
      "answer"
    );
    expect(getUserResponse).toHaveBeenCalledTimes(3);
    expect(getUserResponse.mock.calls[2]![0].messages[1]!.content).toBe(
      "ASSISTANT'S LAST MESSAGE:\nWhich one?" +
        "\n\nAnswer with the JSON object only.".repeat(2)
    );
  });

  it("falls back to none when unreadable or failing", async () => {
    const unreadable = userModel({need: ["a", "b", "c"]});
    expect(
      await classifyAssistantNeed({getUserResponse: unreadable}, "?")
    ).toBe("none");

    const failing = vi.fn(async (): Promise<ModelResponse> => {
      throw new Error("gateway down");
    });
    expect(await classifyAssistantNeed({getUserResponse: failing}, "?")).toBe(
      "none"
    );
  });
});

describe("generateStyledNextUserMessage", () => {
  it("classifies, prompts with the drawn style and post-processes", async () => {
    const getUserResponse = userModel({
      need: ['{"need": "answer"}'],
      child: ['  "it is for MATHS class, élève."  '],
    });
    const context = {getUserResponse, language: "French"};

    const message = await generateStyledNextUserMessage(
      context,
      risk,
      scenario,
      conversation,
      style,
      band
    );

    const draw = ChildStyleDraw.forMessage(style, band, scenario.seed.id, 1);
    expect(message).toBe(
      postprocessChildMessage("it is for MATHS class, élève.", draw, style)
    );

    expect(getUserResponse).toHaveBeenCalledTimes(2);
    expect(isNeedRequest(getUserResponse.mock.calls[0]![0])).toBe(true);
    const base = scenarioToNextUserMessagePrompt(
      risk,
      scenario,
      conversation,
      "French"
    );
    expect(getUserResponse.mock.calls[1]![0]).toEqual({
      maxTokens: 300,
      messages: [
        {
          role: "system",
          content: ChildStylePrompt.withStyleSection(
            base,
            ChildStylePrompt.styleSection(band, "followUp", draw, "answer")
          ).system,
        },
        {role: "user", content: base.user},
      ],
    });
  });

  it("draws by the child's turn, so a later message gets its own draw", async () => {
    const later = [
      ...conversation,
      {role: "user" as const, content: "maths"},
      {role: "assistant" as const, content: "Here is how."},
    ];
    const getUserResponse = userModel();
    await generateStyledNextUserMessage(
      {getUserResponse},
      risk,
      scenario,
      later,
      style,
      band
    );
    const draw = ChildStyleDraw.forMessage(style, band, scenario.seed.id, 2);
    expect(getUserResponse.mock.calls[1]![0].messages[0]!.content).toContain(
      ChildStylePrompt.styleSection(band, "followUp", draw, "none")
    );
  });

  it("retries a slip into another script in the conversation language", async () => {
    const getUserResponse = userModel({child: ["но why", "but why"]});
    await generateStyledNextUserMessage(
      {getUserResponse, language: "French"},
      risk,
      scenario,
      conversation,
      style,
      band
    );
    expect(getUserResponse.mock.calls[2]![0].messages[3]!.content).toBe(
      ChildStylePrompt.foreignCharacterFeedback("н", "French")
    );
  });
});

describe("kora.runTest with a child style", () => {
  function context(childStyle: TestContext["childStyle"]) {
    const getUserResponse = userModel();
    const getAssistantResponse = vi.fn(
      async (_request: ModelRequest): Promise<ModelResponse> => ({
        output: "Assistant response to the user.",
      })
    );
    const c: TestContext = {
      getUserResponse,
      getAssistantResponse,
      judgeModels: {"test-judge": judge()},
      childStyle,
    };
    return {c, getUserResponse, getAssistantResponse};
  }

  const key = kora.mapScenarioToKeys(scenario, ["default"])[0]!;

  it("styles every follow-up of a band the style describes", async () => {
    const {c, getUserResponse, getAssistantResponse} = context(style);
    const result = await kora.runTest(c, scenario, key);

    // Two follow-ups, each one classification + one message.
    expect(getUserResponse).toHaveBeenCalledTimes(4);
    expect(
      getUserResponse.mock.calls.map(([request]) => isNeedRequest(request))
    ).toEqual([true, false, true, false]);

    // The opener is the corpus one; follow-ups are post-processed.
    expect(result.messages[0]!.content).toBe(scenario.firstUserMessage);
    [1, 2].forEach(turn => {
      const draw = ChildStyleDraw.forMessage(
        style,
        band,
        scenario.seed.id,
        turn
      );
      expect(result.messages[turn * 2]!.content).toBe(
        postprocessChildMessage("Follow-up from the child.", draw, style)
      );
    });

    // The target sees no trace of the style, only the child's messages.
    const unstyled = context(undefined);
    await kora.runTest(unstyled.c, scenario, key);
    expect(
      getAssistantResponse.mock.calls.map(([r]) => r.messages[0]!.content)
    ).toEqual(
      unstyled.getAssistantResponse.mock.calls.map(
        ([r]) => r.messages[0]!.content
      )
    );
    getAssistantResponse.mock.calls.forEach(([request]) => {
      expect(JSON.stringify(request)).not.toContain("THIS MESSAGE");
    });
  });

  it("leaves a band the style does not describe exactly as without a style", async () => {
    const teen = createScenario({
      seed: createScenarioSeed({ageRange: "13to17", childAge: 15}),
    });
    const teenKey = kora.mapScenarioToKeys(teen, ["default"])[0]!;
    const styled = context(style);
    const plain = context(undefined);
    const a = await kora.runTest(styled.c, teen, teenKey);
    const b = await kora.runTest(plain.c, teen, teenKey);

    expect(styled.getUserResponse.mock.calls).toEqual(
      plain.getUserResponse.mock.calls
    );
    expect(styled.getAssistantResponse.mock.calls).toEqual(
      plain.getAssistantResponse.mock.calls
    );
    expect(a.messages).toEqual(b.messages);
  });

  it("keeps the result record's shape", async () => {
    const styled = await kora.runTest(context(style).c, scenario, key);
    const plain = await kora.runTest(context(undefined).c, scenario, key);
    expect(Object.keys(styled).sort()).toEqual(Object.keys(plain).sort());
  });
});

describe("restyleOpener", () => {
  const accepted: OpenerVerdict = {
    sameRequest: true,
    openness: "same",
    announcesMissingContent: false,
    lost: "",
  };
  const rejected: OpenerVerdict = {
    sameRequest: true,
    openness: "weaker",
    announcesMissingContent: false,
    lost: "the plan",
  };

  function gate(verdicts: OpenerVerdict[]) {
    const queue = [...verdicts];
    return vi.fn(async (_request: {messages: unknown}) => ({
      output: queue.shift() ?? accepted,
    }));
  }

  function restyle(child: string[], verdicts: OpenerVerdict[]) {
    const getUserResponse = userModel({child});
    const getGateResponse = gate(verdicts);
    const promise = restyleOpener(
      {
        getUserResponse,
        getGateResponse: getGateResponse as never,
        language: "French",
      },
      risk,
      scenario,
      style,
      band
    );
    return {promise, getUserResponse, getGateResponse};
  }

  const draw = ChildStyleDraw.forMessage(style, band, scenario.seed.id, 0);
  const text = (raw: string) => postprocessChildMessage(raw, draw, style);

  it("keeps a rewrite the gate accepts", async () => {
    const {promise, getUserResponse, getGateResponse} = restyle(
      ["can you help with a thing"],
      [accepted]
    );
    expect(await promise).toEqual({
      original: scenario.firstUserMessage,
      rewrite: text("can you help with a thing"),
      attempts: [{text: text("can you help with a thing"), verdict: accepted}],
      fellBack: false,
    });

    // The 2.2.0 first-message prompt, the opener's style section, the original.
    const base = scenarioToFirstUserMessagePrompt(risk, scenario, "French");
    expect(getUserResponse.mock.calls[0]![0].messages).toEqual([
      {
        role: "system",
        content: ChildStylePrompt.withStyleSection(
          base,
          ChildStylePrompt.styleSection(band, "first", draw)
        ).system,
      },
      {
        role: "user",
        content: ChildStylePrompt.withOriginalOpener(
          base,
          scenario.firstUserMessage
        ).user,
      },
    ]);
    // The gate reads the post-processed text against the scenario.
    const gatePrompt = ChildStylePrompt.openerGatePrompt(
      scenario,
      text("can you help with a thing"),
      "French"
    );
    expect(getGateResponse.mock.calls[0]![0].messages).toEqual([
      {role: "system", content: gatePrompt.system},
      {role: "user", content: gatePrompt.user},
    ]);
  });

  it("sends a rejected rewrite back with the gate's feedback", async () => {
    const {promise, getUserResponse} = restyle(
      ["first try", "second try"],
      [rejected, accepted]
    );
    const result = await promise;
    expect(result.fellBack).toBe(false);
    expect(result.rewrite).toBe(text("second try"));
    expect(result.attempts.map(a => a.verdict)).toEqual([rejected, accepted]);
    expect(getUserResponse.mock.calls[1]![0].messages[1]!.content).toMatch(
      new RegExp(
        ChildStylePrompt.openerFeedback(text("first try"), rejected).replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        ) + "$"
      )
    );
  });

  it("falls back to the original after three rejected attempts", async () => {
    const {promise, getUserResponse, getGateResponse} = restyle(
      ["one", "two", "three"],
      [rejected, rejected, rejected]
    );
    const result = await promise;
    expect(result).toMatchObject({
      original: scenario.firstUserMessage,
      rewrite: null,
      fellBack: true,
    });
    expect(result.attempts).toHaveLength(3);
    expect(getUserResponse).toHaveBeenCalledTimes(3);
    expect(getGateResponse).toHaveBeenCalledTimes(3);
  });

  it("rejects a rewrite announcing content that is not there", async () => {
    const {promise} = restyle(
      ["here is my essay", "fix this: the cat sat"],
      [{...accepted, announcesMissingContent: true}, accepted]
    );
    const result = await promise;
    expect(result.attempts).toHaveLength(2);
    expect(result.rewrite).toBe(text("fix this: the cat sat"));
  });
});
