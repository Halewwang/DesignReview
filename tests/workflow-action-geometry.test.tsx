import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { WorkflowActionPanel } from "../src/review/WorkflowActionPanel";
import { resolveCssDeclarations, resolveCssValue } from "./css-cascade";

const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const actions = {
  workflowAction: vi.fn(async () => undefined),
  appendOperationReview: vi.fn(async () => undefined)
};

function renderPanel(role: "部门负责人" | "运营", status: "department_review" | "operation_review") {
  return renderToStaticMarkup(
    <WorkflowActionPanel
      role={role}
      status={status}
      submissionRound={1}
      selectedRound={1}
      actions={actions}
      onChanged={() => undefined}
      t={(key) => key}
    />
  );
}

describe("workflow action geometry", () => {
  it("covers every direct department and operations workflow button with the shared shape", () => {
    const department = renderPanel("部门负责人", "department_review");
    const operations = renderPanel("运营", "operation_review");

    expect(department).toContain('data-action="submit-department"');
    expect(department).toContain("Submit to operations");
    expect(department).toContain('data-action="return-designer"');
    expect(department).toContain("Return to designer");
    expect(operations).toContain('data-action="submit-operations"');
    expect(operations).toContain('data-action="request-department"');

    for (const viewport of [1440, 390]) {
      const button = resolveCssDeclarations(stylesSource, ".workflow-action-buttons button", viewport);
      expect(resolveCssValue(stylesSource, button["border-radius"] ?? "", viewport)).toBe("10px");
      expect(Number.parseFloat(resolveCssValue(stylesSource, button["min-height"] ?? "0", viewport))).toBeGreaterThanOrEqual(36);
    }
  });
});
