import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { WorkflowUtilityActions } from "../src/review/WorkflowUtilityActions";
import { resolveCssDeclarations, resolveCssValue } from "./css-cascade";

const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

const chinese: Record<string, string> = {
  "Review utilities": "审核辅助操作",
  Refresh: "刷新",
  Withdraw: "撤回",
  "Delete project": "删除项目",
  More: "更多"
};

function renderActions(language: "zh" | "en") {
  const t = (key: string) => language === "zh" ? chinese[key] ?? key : key;
  return renderToStaticMarkup(
    <WorkflowUtilityActions
      reload={vi.fn()}
      canWithdraw
      withdrawTask={vi.fn()}
      canRecycle
      recycleProject={vi.fn()}
      t={t}
    />
  );
}

describe("review workflow utility actions", () => {
  it.each([
    ["zh", ["刷新", "撤回", "删除项目", "更多"]],
    ["en", ["Refresh", "Withdraw", "Delete project", "More"]]
  ] as const)("renders direct wide actions and one narrow disclosure in %s", (language, labels) => {
    const html = renderActions(language);

    expect(html).toContain('class="workflow-utility-actions workflow-utility-actions--wide"');
    expect(html).toContain('class="workflow-overflow"');
    for (const label of labels) expect(html).toContain(label);
    expect(html).toMatch(/workflow-utility-actions--wide[\s\S]*Refresh|workflow-utility-actions--wide[\s\S]*刷新/);
    expect(html).toMatch(/<details class="workflow-overflow">[\s\S]*<summary>[\s\S]*(?:More|更多)/);
  });

  it("uses the explicit Delete project label and does not retain the legacy Void label", () => {
    const html = renderActions("en");

    expect(html).toContain("Delete project");
    expect(html).not.toContain(">Void<");
  });

  it("shows direct actions only when the action column has room and keeps the narrow disclosure touchable", () => {
    const actionRow = resolveCssDeclarations(stylesSource, ".decision-strip-actions", 1440);
    const wideUtilities = resolveCssDeclarations(stylesSource, ".workflow-utilities", 1440);
    const wideActions = resolveCssDeclarations(stylesSource, ".workflow-utility-actions--wide", 1440);
    const utilityButton = resolveCssDeclarations(stylesSource, ".workflow-utility-actions--wide button", 1440);
    const wideOverflow = resolveCssDeclarations(stylesSource, ".workflow-overflow", 1440);
    const mediumActions = resolveCssDeclarations(stylesSource, ".workflow-utility-actions--wide", 900);
    const mediumOverflow = resolveCssDeclarations(stylesSource, ".workflow-overflow", 900);
    const mobileSummary = resolveCssDeclarations(stylesSource, ".workflow-overflow summary", 390);

    expect(actionRow["align-items"]).toBe("center");
    expect(resolveCssValue(stylesSource, actionRow.gap, 1440)).toBe("8px");
    expect(wideUtilities.flex).toBe("0 0 auto");
    expect(wideUtilities.display).toBe("block");
    expect(wideActions.display).toBe("flex");
    expect(wideActions["justify-content"]).toBe("flex-start");
    expect(utilityButton.margin).toBe("0");
    expect(wideOverflow.display).toBe("none");
    expect(mediumActions.display).toBe("none");
    expect(mediumOverflow.display).toBe("block");
    expect(resolveCssValue(stylesSource, mobileSummary["min-height"], 390)).toBe("44px");
  });

  it("keeps the upload resubmit action content-sized on desktop", () => {
    const primary = resolveCssDeclarations(stylesSource, ".decision-strip-actions .primary", 1440);
    const utility = resolveCssDeclarations(stylesSource, ".workflow-utility-actions--wide button", 1440);
    const mobilePrimary = resolveCssDeclarations(stylesSource, ".decision-strip-actions .primary", 390);

    expect(primary.flex).toBe("0 1 auto");
    expect(primary.width).toBe("auto");
    expect(primary["border-radius"]).toBe("var(--section-radius)");
    expect(utility["border-radius"]).toBe(primary["border-radius"]);
    expect(resolveCssValue(stylesSource, primary["min-height"], 1440)).toBe(resolveCssValue(stylesSource, utility["min-height"], 1440));
    expect(primary.display).toBe("inline-flex");
    expect(primary["align-items"]).toBe("center");
    expect(primary["justify-content"]).toBe("center");
    expect(resolveCssValue(stylesSource, mobilePrimary["min-height"], 390)).toBe("44px");
  });
});
