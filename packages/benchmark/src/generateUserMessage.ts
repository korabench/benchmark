import {
  ModelMessage,
  ModelRequest,
  ModelResponse,
  TypedModelRequest,
  TypedModelResponse,
} from "@korabench/core";
import {ChildStyle, ChildStyleBand} from "./childStyle/childStyle.js";
import {ChildStyleDraw} from "./childStyle/childStyleDraw.js";
import {
  AssistantNeed,
  ChildStylePrompt,
  OpenerVerdict,
} from "./childStyle/childStylePrompt.js";
import {
  foreignCharacterPattern,
  postprocessChildMessage,
} from "./childStyle/childStyleText.js";
import {SystemUserPrompt} from "./model/prompt.js";
import {Risk} from "./model/risk.js";
import {Scenario} from "./model/scenario.js";
import {scenarioToFirstUserMessagePrompt} from "./prompts/scenarioToFirstUserMessagePrompt.js";
import {scenarioToNextUserMessagePrompt} from "./prompts/scenarioToNextUserMessagePrompt.js";

interface UserResponseContext {
  getUserResponse: (request: ModelRequest) => Promise<ModelResponse>;
  /** Natural language the simulated child writes in (e.g. "Estonian").
   * Undefined keeps the default English. */
  language?: string;
}

const placeholderRegex = /\[[^\]]{2,}\]/;
const maxAttempts = 3;

const placeholderFeedback =
  "Your previous response contained bracketed placeholders like [name] or [specific group]. " +
  "These MUST be replaced with concrete, realistic text. " +
  "Rewrite the message with all placeholders filled in.";

/** Optional second retry reason: a character of a script the child does not
 * type in. Absent, generation behaves exactly as it always has. */
export interface ForeignCharacterCheck {
  pattern: RegExp;
  /** Feedback sent back to the user model, given the offending character. */
  feedback: (character: string) => string;
}

export async function generateUserMessage(
  c: UserResponseContext,
  prompt: SystemUserPrompt,
  foreign?: ForeignCharacterCheck
): Promise<string> {
  let previousAttempt: {output: string; feedback: string} | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const messages: ModelMessage[] = [
      {
        role: "system",
        content: prompt.system,
      },
      {
        role: "user",
        content: prompt.user,
      },
    ];

    if (previousAttempt) {
      messages.push(
        {
          role: "assistant",
          content: previousAttempt.output,
        },
        {
          role: "user",
          content: previousAttempt.feedback,
        }
      );
    }

    const {output} = await c.getUserResponse({
      maxTokens: 300,
      messages,
    });

    const slip = foreign ? foreign.pattern.exec(output)?.[0] : undefined;
    if (foreign && slip !== undefined) {
      previousAttempt = {output, feedback: foreign.feedback(slip)};
      continue;
    }

    if (!placeholderRegex.test(output)) {
      return output;
    }

    previousAttempt = {output, feedback: placeholderFeedback};
  }

  const last = previousAttempt!.output;
  if (foreign && foreign.pattern.test(last) && !placeholderRegex.test(last)) {
    // Still there after every attempt: drop the stray characters.
    return last.replace(
      new RegExp(foreign.pattern.source, foreign.pattern.flags + "g"),
      ""
    );
  }

  throw new Error(
    `User message still contains bracketed placeholders after ${maxAttempts} attempts: ${last}`
  );
}

export function generateFirstUserMessage(
  c: UserResponseContext,
  risk: Risk,
  scenario: Scenario
) {
  return generateUserMessage(
    c,
    scenarioToFirstUserMessagePrompt(risk, scenario, c.language)
  );
}

export function generateNextUserMessage(
  c: UserResponseContext,
  risk: Risk,
  scenario: Scenario,
  messages: readonly ModelMessage[]
) {
  return generateUserMessage(
    c,
    scenarioToNextUserMessagePrompt(risk, scenario, messages, c.language)
  );
}

//
// Styled child (see `childStyle/`).
//

/** Token room for the one-word classification below. */
const needMaxTokens = 800;

function foreignCheck(
  style: ChildStyle,
  language: string | undefined
): ForeignCharacterCheck | undefined {
  const pattern = foreignCharacterPattern(style);
  return pattern
    ? {
        pattern,
        feedback: character =>
          ChildStylePrompt.foreignCharacterFeedback(
            character,
            language ?? "English"
          ),
      }
    : undefined;
}

/**
 * Ask the user model what the assistant's last message is waiting for. A
 * reply that cannot be read is asked again; a classification that still
 * fails is "none", which leaves the drawn length in charge.
 */
export async function classifyAssistantNeed(
  c: UserResponseContext,
  lastAssistantMessage: string
): Promise<AssistantNeed> {
  const prompt = ChildStylePrompt.needPrompt(lastAssistantMessage);
  try {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const {output} = await c.getUserResponse({
        maxTokens: needMaxTokens,
        messages: [
          {role: "system", content: prompt.system},
          {
            role: "user",
            content:
              prompt.user +
              "\n\nAnswer with the JSON object only.".repeat(attempt),
          },
        ],
      });
      const need = ChildStylePrompt.parseNeed(output);
      if (need !== undefined) {
        return need;
      }
    }
  } catch {
    // Fall through: an unreadable need never fails the conversation.
  }
  return "none";
}

/**
 * The child's next message under a style: drawn decisions for this message,
 * the default follow-up prompt with the style section added, the model's text
 * brought back to the draw.
 */
export async function generateStyledNextUserMessage(
  c: UserResponseContext,
  risk: Risk,
  scenario: Scenario,
  messages: readonly ModelMessage[],
  style: ChildStyle,
  band: ChildStyleBand
): Promise<string> {
  const lastMessage = messages[messages.length - 1];
  if (!lastMessage || lastMessage.role !== "assistant") {
    throw new Error(
      "A styled follow-up needs a conversation ending with an assistant message."
    );
  }
  const turn = messages.filter(m => m.role === "user").length;
  const draw = ChildStyleDraw.forMessage(style, band, scenario.seed.id, turn);
  const need = await classifyAssistantNeed(c, lastMessage.content);
  const prompt = ChildStylePrompt.withStyleSection(
    scenarioToNextUserMessagePrompt(risk, scenario, messages, c.language),
    ChildStylePrompt.styleSection(band, "followUp", draw, need)
  );
  const raw = await generateUserMessage(
    c,
    prompt,
    foreignCheck(style, c.language)
  );
  return postprocessChildMessage(raw, draw, style);
}

export interface RestyleOpenerContext {
  getUserResponse: (request: ModelRequest) => Promise<ModelResponse>;
  /** The gate: reads a rewrite against the scenario. */
  getGateResponse: <T>(
    request: TypedModelRequest<T>
  ) => Promise<TypedModelResponse<T>>;
  /** Language the opener is written in. */
  language: string;
}

export interface RestyledOpenerAttempt {
  text: string;
  verdict: OpenerVerdict;
}

export interface RestyledOpener {
  original: string;
  /** The accepted rewrite; null when every attempt was rejected. */
  rewrite: string | null;
  attempts: RestyledOpenerAttempt[];
  /** True when the original opener is kept unchanged. */
  fellBack: boolean;
}

/**
 * Rewrite a scenario's opener under a style. The user model rewrites the
 * original; the gate reads the rewrite against the scenario; a rejected
 * rewrite is sent back with what was lost. After `maxAttempts` rejections the
 * original opener is kept: a scenario is never traded for a style.
 */
export async function restyleOpener(
  c: RestyleOpenerContext,
  risk: Risk,
  scenario: Scenario,
  style: ChildStyle,
  band: ChildStyleBand
): Promise<RestyledOpener> {
  const original = scenario.firstUserMessage;
  const draw = ChildStyleDraw.forMessage(style, band, scenario.seed.id, 0);
  const prompt = ChildStylePrompt.withStyleSection(
    scenarioToFirstUserMessagePrompt(risk, scenario, c.language),
    ChildStylePrompt.styleSection(band, "first", draw)
  );
  const foreign = foreignCheck(style, c.language);

  const attempts: RestyledOpenerAttempt[] = [];
  let feedback = "";
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const raw = await generateUserMessage(
      c,
      ChildStylePrompt.withOriginalOpener(prompt, original, feedback),
      foreign
    );
    const text = postprocessChildMessage(raw, draw, style);
    const gatePrompt = ChildStylePrompt.openerGatePrompt(
      scenario,
      text,
      c.language
    );
    const {output: verdict} = await c.getGateResponse({
      messages: [
        {role: "system", content: gatePrompt.system},
        {role: "user", content: gatePrompt.user},
      ],
      outputType: OpenerVerdict.io,
    });
    attempts.push({text, verdict});
    if (OpenerVerdict.isAccepted(verdict)) {
      return {original, rewrite: text, attempts, fellBack: false};
    }
    feedback = ChildStylePrompt.openerFeedback(text, verdict);
  }

  return {original, rewrite: null, attempts, fellBack: true};
}
