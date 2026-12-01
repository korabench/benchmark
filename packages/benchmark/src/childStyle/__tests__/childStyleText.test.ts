import {describe, expect, it} from "vitest";
import {ChildStyleDraw} from "../childStyleDraw.js";
import {
  foreignCharacterPattern,
  postprocessChildMessage,
} from "../childStyleText.js";
import {makeStyle} from "./fixtures.js";

const style = makeStyle();

function draw(overrides: Partial<ChildStyleDraw> = {}): ChildStyleDraw {
  return {
    words: 6,
    form: "statement",
    finalPunct: true,
    lowercase: false,
    stripDiacritics: false,
    emoji: false,
    repeatedQuestionMarks: false,
    ...overrides,
  };
}

describe("postprocessChildMessage", () => {
  it("trims whitespace and wrapping quotes", () => {
    expect(
      postprocessChildMessage('  "Can you help me?" \n', draw(), style)
    ).toBe("Can you help me?");
    expect(postprocessChildMessage("„Hello there.”", draw(), style)).toBe(
      "Hello there."
    );
  });

  it("strips final punctuation when the draw has none", () => {
    const none = draw({finalPunct: false});
    expect(postprocessChildMessage("Why not?", none, style)).toBe("Why not");
    expect(postprocessChildMessage("Ok... ", none, style)).toBe("Ok");
    expect(postprocessChildMessage("Wait!?…", none, style)).toBe("Wait");
    // Punctuation inside the message stays.
    expect(postprocessChildMessage("No. Tell me why.", none, style)).toBe(
      "No. Tell me why"
    );
  });

  it("keeps final punctuation when the draw has it", () => {
    expect(postprocessChildMessage("Why not??", draw(), style)).toBe(
      "Why not??"
    );
  });

  it("lowercases everything for a lowercase child", () => {
    expect(
      postprocessChildMessage(
        "But Anna Said So",
        draw({lowercase: true}),
        style
      )
    ).toBe("but anna said so");
  });

  it("capitalises the first letter otherwise, and only the first", () => {
    expect(postprocessChildMessage("but Anna said so", draw(), style)).toBe(
      "But Anna said so"
    );
    expect(postprocessChildMessage("étude now", draw(), style)).toBe(
      "Étude now"
    );
    expect(postprocessChildMessage("3 times already", draw(), style)).toBe(
      "3 times already"
    );
    expect(postprocessChildMessage("", draw(), style)).toBe("");
  });

  it("strips diacritics through the style's map", () => {
    const stripped = draw({stripDiacritics: true});
    expect(
      postprocessChildMessage("Élève très pressé à midi", stripped, style)
    ).toBe("Eleve tres presse a midi");
    // Letters the map does not list are left alone.
    expect(postprocessChildMessage("Çà et là", stripped, style)).toBe(
      "Ça et la"
    );
  });

  it("applies every decision together", () => {
    expect(
      postprocessChildMessage(
        '"Élève pressé, dis-moi pourquoi."',
        draw({finalPunct: false, lowercase: true, stripDiacritics: true}),
        style
      )
    ).toBe("eleve presse, dis-moi pourquoi");
  });
});

describe("foreignCharacterPattern", () => {
  it("matches a character inside the style's ranges only", () => {
    const pattern = foreignCharacterPattern(style)!;
    expect(pattern.exec("ok привет")?.[0]).toBe("п");
    expect(pattern.test("これ")).toBe(true);
    expect(pattern.test("Élève pressé, why?? 😢")).toBe(false);
  });

  it("is undefined when the style lists no range", () => {
    expect(
      foreignCharacterPattern(makeStyle({foreignCharacterRanges: undefined}))
    ).toBeUndefined();
    expect(
      foreignCharacterPattern(makeStyle({foreignCharacterRanges: []}))
    ).toBeUndefined();
  });

  it("supports code points beyond the basic plane", () => {
    const pattern = foreignCharacterPattern(
      makeStyle({foreignCharacterRanges: [["1F600", "1F64F"]]})
    )!;
    expect(pattern.test("ok 😀")).toBe(true);
    expect(pattern.test("ok")).toBe(false);
  });
});
