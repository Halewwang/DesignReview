import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveCssDeclarations, resolveCssValue } from "./css-cascade";

const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("browser comment visual contracts", () => {
  it("uses one corner radius for workflow and department issue actions", () => {
    for (const viewportWidth of [390, 2454]) {
      const workflow = resolveCssDeclarations(stylesSource, ".workflow-action-buttons button", viewportWidth);
      const department = resolveCssDeclarations(stylesSource, ".department-issue-actions button", viewportWidth);

      expect(workflow["border-radius"]).toBe("10px");
      expect(department["border-radius"]).toBe(workflow["border-radius"]);
      expect(resolveCssValue(stylesSource, workflow["min-height"], viewportWidth)).toBe(viewportWidth <= 560 ? "44px" : "36px");
      expect(resolveCssValue(stylesSource, department["min-height"], viewportWidth)).toBe(viewportWidth <= 560 ? "44px" : "36px");
    }
  });

  it("keeps the must-fix checkbox compact and aligned with its label", () => {
    const field = resolveCssDeclarations(stylesSource, ".department-issue-fields .checkbox-field", 2454);
    const checkbox = resolveCssDeclarations(stylesSource, '.department-issue-fields .checkbox-field input[type="checkbox"]', 2454);

    expect(field.display).toBe("inline-flex");
    expect(field["align-items"]).toBe("center");
    expect(resolveCssValue(stylesSource, field["min-height"], 2454)).toBe("36px");
    expect(checkbox.width).toBe("18px");
    expect(checkbox.height).toBe("18px");
    expect(checkbox["min-height"]).toBe("18px");
    expect(checkbox.padding).toBe("0");
  });

  it("shows issue text only while its matching region or pin is hovered or focused", () => {
    const note = resolveCssDeclarations(stylesSource, ".annotation-note", 2454);
    const staticNote = resolveCssDeclarations(stylesSource, ".annotation-note.static", 2454);
    const regionHover = resolveCssDeclarations(stylesSource, ".annotation-region:hover ~ .annotation-note", 2454);
    const regionFocus = resolveCssDeclarations(stylesSource, ".annotation-region:focus-visible ~ .annotation-note", 2454);
    const pinHover = resolveCssDeclarations(stylesSource, ".annotation-pin:hover ~ .annotation-note", 2454);
    const pinFocus = resolveCssDeclarations(stylesSource, ".annotation-pin:focus-visible ~ .annotation-note", 2454);

    expect(note.opacity).toBe("0");
    expect(note.visibility).toBe("hidden");
    expect(note["pointer-events"]).toBe("none");
    expect(staticNote.opacity).toBe("1");
    expect(staticNote.visibility).toBe("visible");
    for (const visibleState of [regionHover, regionFocus, pinHover, pinFocus]) {
      expect(visibleState.opacity).toBe("1");
      expect(visibleState.visibility).toBe("visible");
    }
  });
});
