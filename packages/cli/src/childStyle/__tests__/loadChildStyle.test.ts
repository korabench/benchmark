import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import * as path from "node:path";
import {afterAll, describe, expect, it} from "vitest";
import {loadChildStyle} from "../loadChildStyle.js";
import {makeBand, makeStyleFile} from "./fixtures.js";

const dir = mkdtempSync(path.join(tmpdir(), "kora-child-style-"));
afterAll(() => rmSync(dir, {recursive: true, force: true}));

function write(name: string, content: string): string {
  const filePath = path.join(dir, name);
  writeFileSync(filePath, content);
  return filePath;
}

describe("loadChildStyle", () => {
  it("loads a valid file", () => {
    const style = loadChildStyle(
      write("ok.json", JSON.stringify(makeStyleFile()))
    );
    expect(style.id).toBe("example-style");
    expect(style.hash).toMatch(/^[0-9a-f]{32}$/);
  });

  it("gives the same hash however the file is laid out", () => {
    const compact = loadChildStyle(
      write("compact.json", JSON.stringify(makeStyleFile()))
    );
    const pretty = loadChildStyle(
      write("pretty.json", JSON.stringify(makeStyleFile(), null, 4))
    );
    expect(pretty.hash).toBe(compact.hash);
  });

  it("names a missing file", () => {
    const missing = path.join(dir, "missing.json");
    expect(() => loadChildStyle(missing)).toThrow(
      `--child-style: cannot read ${missing}`
    );
  });

  it("names a file that is not JSON", () => {
    const filePath = write("broken.json", "{not json");
    expect(() => loadChildStyle(filePath)).toThrow(
      `--child-style: ${filePath} is not valid JSON`
    );
  });

  it("names an unknown age band", () => {
    const filePath = write(
      "band.json",
      JSON.stringify({...makeStyleFile(), bands: {"18plus": makeBand()}})
    );
    expect(() => loadChildStyle(filePath)).toThrow(
      /--child-style: .*band\.json: Invalid child style: unknown age band "18plus"/
    );
  });

  it("names shares that do not sum to 1", () => {
    const band = makeBand();
    const filePath = write(
      "shares.json",
      JSON.stringify(
        makeStyleFile({
          bands: {
            "13to17": {
              ...band,
              first: {
                ...band.first,
                form: {
                  fragment: 0.5,
                  question: 0.5,
                  imperative: 0.5,
                  statement: 0.5,
                },
              },
            },
          },
        })
      )
    );
    expect(() => loadChildStyle(filePath)).toThrow(
      /bands\.13to17\.first\.form: The four form shares must sum to 1/
    );
  });
});
