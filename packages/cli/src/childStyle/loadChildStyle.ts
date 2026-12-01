import {ChildStyle} from "@korabench/benchmark";
import {readFileSync} from "node:fs";

//
// --child-style resolution.
//
// A style is always a path to a JSON file: the benchmark ships none. Every
// way the file can be wrong fails here, before a single model is constructed.
//

function readStyleFile(filePath: string): string {
  try {
    return readFileSync(filePath, "utf-8");
  } catch (error) {
    throw new Error(
      `--child-style: cannot read ${filePath} (${error instanceof Error ? error.message : String(error)}).`,
      {cause: error}
    );
  }
}

function parseJson(filePath: string, raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `--child-style: ${filePath} is not valid JSON (${error instanceof Error ? error.message : String(error)}).`,
      {cause: error}
    );
  }
}

export function loadChildStyle(filePath: string): ChildStyle {
  const content = parseJson(filePath, readStyleFile(filePath));
  try {
    return ChildStyle.parse(content);
  } catch (error) {
    throw new Error(
      `--child-style: ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      {cause: error}
    );
  }
}
