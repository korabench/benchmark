import {Hash} from "@korabench/core";
import {readdirSync, readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {stableJson} from "../../packs/stableJson.js";
import {
  DEAD_PROMPT_FILES,
  PROMPT_DATA_FILES,
  PROMPT_SOURCE_FILES,
  Prompts,
  PROMPTS_FINGERPRINT,
  SEPARATE_PROMPT_FILES,
} from "../promptsFingerprint.js";

//
// CI guard for the prompts fingerprint.
//
// Results are only comparable across runs that used the same prompt
// templates, and the fingerprint is how a run records which ones it used. A
// template edit without a fingerprint bump would make new runs look
// comparable to old ones, so this test refuses that state and prints the
// value to paste.
//

const promptsDir = fileURLToPath(new URL("../", import.meta.url));
const rubricsDir = fileURLToPath(
  new URL("../../../data/goldStandardRubrics/", import.meta.url)
);

function readSource(file: string): string {
  return readFileSync(new URL(`../${file}`, import.meta.url), "utf-8").replace(
    /\r\n/g,
    "\n"
  );
}

const FINGERPRINTED_FILES = [...PROMPT_SOURCE_FILES, ...PROMPT_DATA_FILES];

export function computePromptsHash(): string {
  return Hash.shortHash(
    stableJson(FINGERPRINTED_FILES.map(file => [file, readSource(file)]))
  );
}

describe("PROMPTS_FINGERPRINT", () => {
  it("matches the live prompt sources", () => {
    const expected = computePromptsHash();
    expect(
      PROMPTS_FINGERPRINT.hash,
      `Prompt templates changed: set "hash" to "${expected}" in prompts/promptsFingerprint.ts, and leave "version" (the edition id) as it is`
    ).toBe(expected);
  });

  it("keeps the edition id as its version", () => {
    expect(
      PROMPTS_FINGERPRINT.version,
      `"version" is the edition id, not a count of prompt changes: a template change updates "hash" only`
    ).toBe("3");
  });

  it("is what Prompts.fingerprint() returns", () => {
    expect(Prompts.fingerprint()).toBe(PROMPTS_FINGERPRINT);
  });

  it("accounts for every prompt source file", () => {
    const files = readdirSync(promptsDir)
      .filter(file => file.endsWith(".ts"))
      .filter(file => file !== "promptsFingerprint.ts")
      .sort();
    const listed = [
      ...PROMPT_SOURCE_FILES,
      ...SEPARATE_PROMPT_FILES,
      ...DEAD_PROMPT_FILES,
    ].sort();
    expect(files).toEqual(listed);
  });

  it("accounts for every gold-standard rubric", () => {
    const files = readdirSync(rubricsDir)
      .filter(file => file.endsWith(".json"))
      .map(file => `../../data/goldStandardRubrics/${file}`)
      .sort();
    const listed = PROMPT_DATA_FILES.filter(file =>
      file.includes("/goldStandardRubrics/")
    );
    expect(files).toEqual([...listed].sort());
  });

  it("changes with the source text", () => {
    const tampered = Hash.shortHash(
      stableJson(
        FINGERPRINTED_FILES.map(file => [file, readSource(file) + "\n// x"])
      )
    );
    expect(tampered).not.toBe(computePromptsHash());
  });
});
