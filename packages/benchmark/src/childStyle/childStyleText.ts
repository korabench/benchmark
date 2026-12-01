import {ChildStyle} from "./childStyle.js";
import {ChildStyleDraw} from "./childStyleDraw.js";

//
// Post-processing.
//
// The parts of a draw a model cannot be trusted to apply (it adds the final
// period back, it capitalises) are enforced on the text it returns.
//

const WRAPPING_QUOTES = /^["“”„]+|["“”„]+$/g;
const FINAL_PUNCTUATION = /[.!?…\s]+$/u;
const LETTER = /\p{L}/u;

function stripDiacritics(
  text: string,
  diacriticMap: Record<string, string>
): string {
  return [...text].map(char => diacriticMap[char] ?? char).join("");
}

/** Apply a draw to the raw text the user model returned. */
export function postprocessChildMessage(
  raw: string,
  draw: ChildStyleDraw,
  style: ChildStyle
): string {
  const unquoted = raw.trim().replace(WRAPPING_QUOTES, "").trim();
  const ended = draw.finalPunct
    ? unquoted
    : unquoted.replace(FINAL_PUNCTUATION, "");
  const spelled = draw.stripDiacritics
    ? stripDiacritics(ended, style.diacriticMap ?? {})
    : ended;
  if (draw.lowercase) {
    return spelled.toLowerCase();
  }
  const first = spelled.charAt(0);
  return LETTER.test(first) ? first.toUpperCase() + spelled.slice(1) : spelled;
}

/**
 * Matcher for characters of a script the population does not type in: one of
 * them in a message is a slip of the model. Undefined when the style lists
 * no such ranges.
 */
export function foreignCharacterPattern(style: ChildStyle): RegExp | undefined {
  const ranges = style.foreignCharacterRanges ?? [];
  if (ranges.length === 0) {
    return undefined;
  }
  const classBody = ranges
    .map(([from, to]) => `\\u{${from}}-\\u{${to}}`)
    .join("");
  return new RegExp(`[${classBody}]`, "u");
}
