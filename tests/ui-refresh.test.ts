import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canManageReviewTask } from "../src/shared/reviewFlow";
import { resolveCssDeclarations, resolveCssValue } from "./css-cascade";

const mainSource = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("approved UI refresh contracts", () => {
  it("keeps the mobile back action at an accessible tap size", () => {
    const mobileBack = resolveCssDeclarations(stylesSource, ".mobile-back", 390);

    expect(resolveCssValue(stylesSource, mobileBack["min-height"], 390)).toBe("44px");
    expect(resolveCssValue(stylesSource, mobileBack["min-width"], 390)).toBe("44px");
  });

  it("keeps login preferences fixed at the safe lower-left edge with accessible targets", () => {
    const desktopTrigger = resolveCssDeclarations(stylesSource, ".access-preferences-trigger", 1440);
    const mobileTrigger = resolveCssDeclarations(stylesSource, ".access-preferences-trigger", 390);
    const mobilePage = resolveCssDeclarations(stylesSource, ".access-page", 390);
    const sharedPanel = resolveCssDeclarations(stylesSource, ".account-settings-panel", 1440);
    const longLabel = resolveCssDeclarations(stylesSource, ".access-preferences-panel .account-settings-preference > span", 1440);

    expect(desktopTrigger.position).toBe("fixed");
    expect(desktopTrigger.left).toContain("env(safe-area-inset-left");
    expect(desktopTrigger.bottom).toContain("env(safe-area-inset-bottom");
    expect(resolveCssValue(stylesSource, desktopTrigger.width, 1440)).toBe("44px");
    expect(resolveCssValue(stylesSource, desktopTrigger.height, 1440)).toBe("44px");
    expect(resolveCssValue(stylesSource, desktopTrigger["min-width"], 1440)).toBe("44px");
    expect(resolveCssValue(stylesSource, desktopTrigger["min-height"], 1440)).toBe("44px");
    expect(mobileTrigger.left).toContain("env(safe-area-inset-left");
    expect(mobileTrigger.bottom).toContain("env(safe-area-inset-bottom");
    expect(mobilePage["padding-bottom"]).toContain("env(safe-area-inset-bottom");
    expect(sharedPanel.position).toBe("fixed");
    expect(["0", "0px"]).toContain(longLabel["min-width"]);
    expect(longLabel["overflow-wrap"]).toBe("anywhere");
  });

  it("keeps shared settings close controls legible in both themes", () => {
    const closeControl = resolveCssDeclarations(stylesSource, ".account-settings-close", 1440);

    expect(closeControl.color).toBe("var(--foreground)");
  });

  it("defines the approved type and spacing tokens", () => {
    expect(stylesSource).toContain("--type-page: 24px");
    expect(stylesSource).toContain("--type-body: 14px");
    expect(stylesSource).toContain("--type-meta: 12px");
    expect(stylesSource).toContain("--space-6: 24px");
    expect(stylesSource).toMatch(/\.mobile-app-bar\s*\{/);
  });

  it("uses an anchored desktop panel and a safe mobile bottom drawer", () => {
    const mobileBar = stylesSource.slice(stylesSource.lastIndexOf(".mobile-app-bar {"), stylesSource.lastIndexOf(".mobile-brand,"));
    const desktopPanel = resolveCssDeclarations(stylesSource, ".account-settings-panel", 1440);
    const mobilePanel = resolveCssDeclarations(stylesSource, ".account-settings-panel", 390);
    const mobileTrigger = resolveCssDeclarations(stylesSource, ".mobile-account-trigger", 390);
    const mobileBackdrop = resolveCssDeclarations(stylesSource, ".account-settings-backdrop", 390);
    const actions = resolveCssDeclarations(stylesSource, ".account-settings-actions", 1440);

    expect(mobileBar).toContain("background: var(--surface)");
    expect(mobileBar).not.toContain("backdrop-filter");
    expect(desktopPanel.position).toBe("fixed");
    expect(desktopPanel.left).toBe("var(--account-settings-left)");
    expect(desktopPanel.top).toBe("var(--account-settings-top)");
    expect(mobilePanel.left).toBe("var(--space-3)");
    expect(mobilePanel.right).toBe("var(--space-3)");
    expect(mobilePanel.bottom).toContain("env(safe-area-inset-bottom)");
    expect(mobileTrigger["min-width"]).toBe("44px");
    expect(mobileTrigger["min-height"]).toBe("44px");
    expect(mobileBackdrop.background).toContain("rgba");
    expect(actions["border-top"]).toBe("1px solid var(--separator)");
  });

  it("uses the default-light danger text token for the transparent logout action", () => {
    const actionButton = resolveCssDeclarations(stylesSource, ".account-settings-actions button", 1440);
    const logout = resolveCssDeclarations(stylesSource, ".account-settings-actions .account-settings-logout", 1440);
    const lightTokens = resolveCssDeclarations(stylesSource, ":root", 1440);
    const resolvedLogoutColor = resolveCssValue(stylesSource, logout.color, 1440);

    expect(actionButton.background).toBe("transparent");
    expect(resolvedLogoutColor).toBe(lightTokens["--danger"]);
    expect(resolvedLogoutColor).not.toBe(lightTokens["--danger-foreground"]);
  });

  it("uses the approved page and section scale for dashboard headings", () => {
    expect(stylesSource).toMatch(/\.dashboard-hero h1\s*\{[\s\S]*?font-size:\s*var\(--type-page\) !important;[\s\S]*?line-height:\s*var\(--line-page\) !important;/);
    expect(stylesSource).toMatch(/\.command-topline h2\s*\{[\s\S]*?font-size:\s*var\(--type-section\);[\s\S]*?line-height:\s*var\(--line-section\);/);
  });

  it("uses one dominant task queue, compact secondary groups, and a ledger", () => {
    expect(mainSource).toContain("function StatusSummary");
    expect(mainSource).toContain("function CompactTaskGroup");
    expect(mainSource).toContain("function TaskLedger");
    expect(mainSource).toContain('className="dashboard-primary-grid"');
    expect(mainSource).not.toContain('className="command-metrics"');
  });

  it("lets the priority queue grow from its task rows instead of reserving empty height", () => {
    const finalPriorityStart = stylesSource.lastIndexOf(".priority-panel {");
    const finalPriorityStyles = stylesSource.slice(finalPriorityStart, stylesSource.indexOf(".reference-panel {", finalPriorityStart));

    expect(finalPriorityStyles).toContain("min-height: 0");
    expect(finalPriorityStyles).not.toContain("min-height: 350px");
  });

  it("keeps ledger actions as native buttons and prevents a mid-width clipped ledger", () => {
    const ledger = mainSource.slice(mainSource.indexOf("function TaskLedger"), mainSource.indexOf("function TaskFilterBar"));
    const ledgerStyles = stylesSource.slice(stylesSource.indexOf(".task-ledger {"), stylesSource.indexOf("/* Option C: decision-first review detail */"));
    const mediumLedgerHeader = resolveCssDeclarations(stylesSource, ".task-ledger-header", 900);

    expect(ledger).not.toContain('<button className="task-ledger-row" role="row"');
    expect(ledger).toContain('className="task-ledger-action"');
    expect(ledger).toContain('className="lane-empty task-ledger-empty" role="row"');
    expect(ledger).toContain('role="cell" aria-colspan={columns.length}');
    expect(ledgerStyles).toContain("overflow-x: auto");
    expect(mediumLedgerHeader.display).toBe("none");
  });

  it("uses the approved spacing and type tokens in the status summary", () => {
    const statusSummary = stylesSource.slice(stylesSource.indexOf(".status-summary-item {"), stylesSource.indexOf(".status-summary-item--live"));

    expect(statusSummary).toContain("padding: var(--space-3) var(--space-4)");
    expect(statusSummary).toContain("font-size: var(--type-section)");
    expect(statusSummary).not.toContain("14px");
    expect(statusSummary).not.toContain("20px");
  });

  it("renders the approved three-section task form and a disabled reason", () => {
    const task = mainSource.slice(mainSource.indexOf("function NewTask"), mainSource.indexOf("function FrameSelection"));
    expect(task).toContain('className="form-section basic-information"');
    expect(task).toContain('className="form-section review-assets"');
    expect(task).toContain('className="submission-summary"');
    expect(task).toContain('aria-describedby="new-task-submit-reason"');
  });

  it("provides recoverable field-level Figma validation and a distinct clear-all upload action", () => {
    const task = mainSource.slice(mainSource.indexOf("function NewTask"), mainSource.indexOf("function FrameSelection"));

    expect(task).toContain('id="figma-url-help"');
    expect(task).toContain('id="figma-url-error"');
    expect(task).toContain('aria-describedby={figmaFieldError ? "figma-url-help figma-url-error" : "figma-url-help"}');
    expect(task).toContain('aria-invalid={Boolean(figmaFieldError)}');
    expect(task).toMatch(/value=\{form\.figmaUrl\}[\s\S]*?setForm\(\{ \.\.\.form, figmaUrl: event\.target\.value \}\)/);
    expect(task).toMatch(/className="ghost upload-clear-all"[\s\S]*?onClick=\{clearAllImages\}/);
    expect(task).toContain('t("Clear all")');
  });

  it("resolves the final responsive cascade to approved type and action colors", () => {
    const mobileWorkflowLabel = resolveCssDeclarations(stylesSource, ".review-flow-step strong", 390);
    const mobileWorkflowState = resolveCssDeclarations(stylesSource, ".review-flow-step em", 390);
    const detailTitle = resolveCssDeclarations(stylesSource, ".workspace.detail h2", 1440);
    const detailHeading = resolveCssDeclarations(stylesSource, ".workspace.detail h3", 1440);
    const desktopWorkflowLabel = resolveCssDeclarations(stylesSource, ".review-flow-step strong", 1440);
    const desktopWorkflowState = resolveCssDeclarations(stylesSource, ".review-flow-step em", 1440);
    const statusChip = resolveCssDeclarations(stylesSource, ".status", 1440);
    const scoreChip = resolveCssDeclarations(stylesSource, ".score-chip", 1440);
    const detailMetadata = resolveCssDeclarations(stylesSource, ".detail-meta-grid", 1440);
    const detailMetadataItem = resolveCssDeclarations(stylesSource, ".detail-meta-grid span", 1440);
    const desktopWidths = [961, 1024, 1180, 1280, 1440];
    const responsiveWidths = [760, 900, 1180];
    const selectedControl = resolveCssDeclarations(stylesSource, ".choice-group button.active", 1440);

    for (const width of desktopWidths) {
      const title = resolveCssDeclarations(stylesSource, ".task-page-title h2", width);
      const primary = resolveCssDeclarations(stylesSource, ".primary", width);
      expect(resolveCssValue(stylesSource, title["font-size"], width)).toBe("24px");
      expect(resolveCssValue(stylesSource, title["line-height"], width)).toBe("32px");
      expect(resolveCssValue(stylesSource, primary.background, width)).toBe("#0d66ff");
      expect(resolveCssValue(stylesSource, primary.color, width)).toBe("#ffffff");
    }
    for (const workflowText of [mobileWorkflowLabel, mobileWorkflowState]) {
      expect(resolveCssValue(stylesSource, workflowText["font-size"], 390)).toBe("12px");
      expect(resolveCssValue(stylesSource, workflowText["line-height"], 390)).toBe("18px");
    }
    expect(resolveCssValue(stylesSource, detailTitle["font-size"], 1440)).toBe("24px");
    expect(resolveCssValue(stylesSource, detailTitle["line-height"], 1440)).toBe("32px");
    expect(resolveCssValue(stylesSource, detailHeading["font-size"], 1440)).toBe("15px");
    expect(resolveCssValue(stylesSource, detailHeading["line-height"], 1440)).toBe("22px");
    for (const metadata of [desktopWorkflowLabel, desktopWorkflowState, statusChip, scoreChip]) {
      expect(resolveCssValue(stylesSource, metadata["font-size"], 1440)).toBe("12px");
      expect(resolveCssValue(stylesSource, metadata["line-height"], 1440)).toBe("18px");
    }
    for (const metadata of [detailMetadata, detailMetadataItem]) {
      expect(resolveCssValue(stylesSource, metadata["line-height"], 1440)).toBe("18px");
    }
    for (const width of responsiveWidths) {
      const responsiveLedgerLabel = resolveCssDeclarations(stylesSource, ".task-ledger-row [data-label]::before", width);
      expect(resolveCssValue(stylesSource, responsiveLedgerLabel["font-size"], width)).toBe("12px");
      expect(resolveCssValue(stylesSource, responsiveLedgerLabel["line-height"], width)).toBe("18px");
    }
    expect(resolveCssValue(stylesSource, selectedControl.background, 1440)).toBe("#f5f5f5");
  });

  it("keeps active dashboard and review spacing on the approved scale", () => {
    const scale = new Set(["4px", "8px", "12px", "16px", "24px", "32px"]);
    const selectors = [
      [".dashboard-primary-grid", "gap"],
      [".decision-strip", "gap"],
      [".review-flow-step", "padding"],
      [".workspace.detail .review-layout", "gap"],
      [".score-panel", "padding"]
    ] as const;

    for (const [selector, property] of selectors) {
      const declarations = resolveCssDeclarations(stylesSource, selector, 1440);
      expect(scale.has(resolveCssValue(stylesSource, declarations[property], 1440))).toBe(true);
    }
  });

  it("keeps final new-task spacing and controls on the approved tokens", () => {
    const finalTaskStylesStart = stylesSource.lastIndexOf(".task-workspace .choice-field legend {");
    const finalTaskStyles = stylesSource.slice(finalTaskStylesStart, stylesSource.indexOf("@media (max-width: 1180px)", finalTaskStylesStart));

    expect(finalTaskStyles).toContain("margin-bottom: var(--space-2) !important");
    expect(finalTaskStyles).toContain("background: var(--field-background) !important");
    expect(finalTaskStyles).toContain("border-color: var(--border) !important");
    expect(finalTaskStyles).toContain("min-height: 44px !important");
    expect(finalTaskStyles).toContain("gap: var(--space-2) !important");
    expect(finalTaskStyles).toContain("padding: var(--space-8) !important");
  });

  it("uses a compact desktop task grid while preserving full-width summary and tap targets", () => {
    const desktopTaskStart = stylesSource.indexOf("@media (min-width: 961px)");
    const desktopTaskStyles = stylesSource.slice(desktopTaskStart, stylesSource.indexOf("@media (max-width: 1180px)", desktopTaskStart));

    expect(desktopTaskStyles).toMatch(/\.task-workspace \.form-panel\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
    expect(desktopTaskStyles).toContain("padding: var(--space-4) !important");
    expect(desktopTaskStyles).toMatch(/\.task-workspace \.form-section\.submission-summary[\s\S]*?grid-column:\s*1 \/ -1/);
    expect(desktopTaskStyles).toMatch(/\.task-workspace \.submission-details\s*\{[\s\S]*?grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/);
    expect(desktopTaskStyles).toMatch(/\.task-workspace \.form-submit \.primary\s*\{[\s\S]*?min-height:\s*44px/);
    expect(stylesSource).toMatch(/@media \(max-width: 680px\)[\s\S]*?\.submission-details\s*\{[\s\S]*?grid-template-columns:\s*1fr/);
  });

  it("places the decision strip before evidence and isolates destructive actions", () => {
    const detail = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function ReviewFlowRail"));
    expect(detail).toContain("function DecisionStrip");
    expect(detail.indexOf("<DecisionStrip")).toBeLessThan(detail.indexOf('className="review-layout"'));
    expect(detail).toContain('className="workflow-overflow"');
    expect(detail).toMatch(/workflow-overflow[\s\S]*?withdrawTask[\s\S]*?deleteTask/);
  });

  it("aligns the decision actions, canvas toolbar, and issue panel to one desktop grid", () => {
    const decision = resolveCssDeclarations(stylesSource, ".decision-strip", 1440);
    const actions = resolveCssDeclarations(stylesSource, ".decision-strip-actions", 1440);
    const primary = resolveCssDeclarations(stylesSource, ".decision-strip-actions .primary", 1440);
    const layout = resolveCssDeclarations(stylesSource, ".workspace.detail .review-layout", 1440);
    const toolbar = resolveCssDeclarations(stylesSource, ".preview-toolbar", 1440);
    const issues = resolveCssDeclarations(stylesSource, ".workspace.detail .review-issues-region", 1440);
    const issuePanel = resolveCssDeclarations(stylesSource, ".workspace.detail .review-list-panel", 1440);
    const issueScroll = resolveCssDeclarations(stylesSource, ".workspace.detail .review-list-scroll", 1440);
    const imageStage = resolveCssDeclarations(stylesSource, ".image-stage", 1440);

    expect(decision["grid-template-columns"]).toBe("minmax(0, 7fr) minmax(0, 5fr)");
    expect(decision["grid-template-columns"]).toBe(layout["grid-template-columns"]);
    expect(resolveCssValue(stylesSource, decision["column-gap"], 1440)).toBe("16px");
    expect(resolveCssValue(stylesSource, decision["margin-bottom"], 1440)).toBe("16px");
    expect(actions.width).toBe("100%");
    expect(primary.flex).toBe("1 1 auto");

    expect(resolveCssValue(stylesSource, toolbar.padding, 1440)).toBe(resolveCssValue(stylesSource, decision.padding, 1440));
    expect(toolbar["margin-bottom"]).toBe("0");
    expect(toolbar.background).toBe(decision.background);
    expect(toolbar.border).toBe("1px solid var(--border)");
    expect(toolbar["border-radius"]).toBe("var(--section-radius)");
    expect(issuePanel.background).toBe("var(--surface)");
    expect(issuePanel["border-radius"]).toBe(toolbar["border-radius"]);
    expect(imageStage["border-radius"]).toBe(toolbar["border-radius"]);

    expect(layout["align-items"]).toBe("start");
    expect(layout["align-content"]).toBe("start");
    expect(issues["align-self"]).toBe("start");
    expect(issues.overflow).toBe("hidden");
    expect(issuePanel["max-height"]).toContain("100vh");
    expect(issueScroll["overflow-y"]).toBe("auto");
  });

  it("centers every decision summary label inside its pill", () => {
    const summaryPill = resolveCssDeclarations(stylesSource, ".decision-strip-summary > span:not(.status)", 1440);

    expect(summaryPill["align-items"]).toBe("center");
    expect(summaryPill["justify-content"]).toBe("center");
    expect(resolveCssValue(stylesSource, summaryPill["line-height"], 1440)).toBe("18px");
    expect(resolveCssValue(stylesSource, summaryPill["min-height"], 1440)).toBe("32px");
  });

  it("keeps administrator detail access read-only without a business decision", () => {
    const detail = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function ReviewFlowRail"));
    const primaryAction = detail.slice(detail.indexOf("const primaryAction"), detail.indexOf("const secondaryAction"));

    expect(canManageReviewTask({ role: "设计师", ownsTask: true, selectedRound: 2, submissionRound: 2 })).toBe(true);
    expect(canManageReviewTask({ role: "管理员", ownsTask: true, selectedRound: 2, submissionRound: 2 })).toBe(false);
    expect(canManageReviewTask({ role: "设计师", ownsTask: true, selectedRound: 1, submissionRound: 2 })).toBe(false);
    expect(detail).not.toContain("canAdminApprove");
    expect(detail).not.toContain("admin-approve-action");
    expect(primaryAction).toContain("const primaryAction = recoveryAction;");
    expect(detail).toContain('secondaryAction={secondaryAction}');
  });

  it("links issue checklist actions to matching canvas annotations", () => {
    const detail = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function ReviewFlowRail"));
    const issueCard = mainSource.slice(mainSource.indexOf("function IssueCard"), mainSource.indexOf("function displayIssueTitle"));

    expect(detail).toContain("<IssueCard issue={issue}");
    expect(detail).toContain("onLocate={() => locateIssue(issue)}");
    expect(issueCard).toContain("<ReviewIssueCard");
    expect(issueCard).toContain("onLocate={onLocate}");
    expect(detail).toContain("<ReviewCanvas");
    expect(detail).toContain("onIssueFocus={(issue) => setActiveIssueId(issue.id)}");
  });

  it("uses design tokens for issue details and reliably right-aligns locate", () => {
    const issueDetails = stylesSource.slice(stylesSource.indexOf(".issue-details {"), stylesSource.indexOf(".issue-locate {"));
    const issueLocate = stylesSource.slice(stylesSource.indexOf(".issue-locate {"), stylesSource.indexOf(".issue-locate:hover"));

    expect(issueDetails).toContain("gap: var(--space-2)");
    expect(issueDetails).toContain("color: var(--muted)");
    expect(issueDetails).toContain("font-size: var(--type-meta)");
    expect(issueDetails).toContain("color: var(--color-silver-mist)");
    expect(issueDetails).toContain("font-size: var(--type-label)");
    expect(issueDetails).toContain("line-height: var(--line-ui)");
    expect(issueDetails).toContain("color: var(--foreground)");
    expect(issueDetails).not.toMatch(/(?:gap|grid-template-columns|color|font-size|line-height):\s*(?:8px|64px 1fr|10px|#666|12px|#ccc|13px|#fff|1\.35)/);
    expect(issueLocate).toContain("display: flex");
    expect(issueLocate).toContain("width: fit-content");
    expect(issueLocate).toContain("margin: var(--space-3) 0 0 auto");
  });

  it("groups secondary review evidence into accessible audit disclosures", () => {
    const detail = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function ReviewFlowRail"));
    const mobileDecisionActions = resolveCssDeclarations(stylesSource, ".decision-strip-actions", 390);
    const mobileWorkspace = resolveCssDeclarations(stylesSource, ".workspace.detail", 390);
    const narrowDecisionActions = resolveCssDeclarations(stylesSource, ".decision-strip-actions", 380);
    const narrowPrimary = resolveCssDeclarations(stylesSource, ".decision-strip-actions .primary", 380);
    const narrowOverflow = resolveCssDeclarations(stylesSource, ".workflow-overflow summary", 380);

    expect(detail).toContain('className="review-issues-region"');
    expect(detail).toContain('className="review-evidence-region"');
    expect(detail).toContain('className="review-audit-region"');
    expect(detail).toContain("<ReviewAuditDisclosure");
    expect(detail).toContain('title={t("Dimension evidence")}');
    expect(detail).toContain('title={t("Operations supplemental reviews")}');
    expect(stylesSource).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.review-issues-region[\s\S]*?order:\s*2/);
    expect(stylesSource).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.review-evidence-region[\s\S]*?order:\s*3/);
    expect(stylesSource).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.review-audit-region[\s\S]*?order:\s*4/);
    expect(mobileDecisionActions.position).toBe("fixed");
    expect(mobileDecisionActions.inset).toContain("env(safe-area-inset-bottom)");
    expect(mobileWorkspace["padding-bottom"]).toContain("calc(");
    expect(narrowDecisionActions["grid-template-columns"]).toBe("1fr");
    expect(narrowPrimary["white-space"]).toBe("normal");
    expect(narrowPrimary["min-width"]).toBe("0");
    expect(narrowOverflow["min-height"]).toBe("calc(var(--control-height) + var(--space-2))");
  });

  it("keeps the six-stage workflow legible and horizontally available on mobile", () => {
    const mobileRail = resolveCssDeclarations(stylesSource, ".review-flow-rail", 390);
    const mobileStep = resolveCssDeclarations(stylesSource, ".review-flow-step", 390);
    const mobileLabel = resolveCssDeclarations(stylesSource, ".review-flow-step strong", 390);

    expect(mobileRail["grid-template-columns"]).toBe("repeat(6, minmax(112px, 1fr))");
    expect(mobileRail["overflow-x"]).toBe("auto");
    expect(mobileStep["min-height"]).toBe("96px");
    expect(mobileLabel["white-space"]).toBe("normal");
    expect(mobileRail["grid-template-columns"]).not.toBe("1fr");
  });

  it("uses native disclosure semantics for ordinary overflow buttons", () => {
    const overflow = mainSource.slice(mainSource.indexOf("function WorkflowOverflowMenu"), mainSource.indexOf("function DecisionStrip"));

    expect(overflow).toContain('className="workflow-overflow-panel"');
    expect(overflow).not.toContain('role="menu"');
  });

  it("provides global focus and reduced-motion behavior", () => {
    expect(stylesSource).toMatch(/:focus-visible\s*\{/);
    expect(stylesSource).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(stylesSource).toMatch(/min-height:\s*44px/);
  });

  it("routes application surfaces and theme controls through semantic theme tokens", () => {
    const body = resolveCssDeclarations(stylesSource, "body", 1440);
    const shell = resolveCssDeclarations(stylesSource, ".app-shell", 1440);
    const sidebar = resolveCssDeclarations(stylesSource, ".sidebar", 1440);
    const accessPage = resolveCssDeclarations(stylesSource, ".access-page", 1440);
    const accessCard = resolveCssDeclarations(stylesSource, ".access-card", 1440);
    const panel = resolveCssDeclarations(stylesSource, ".panel", 1440);
    const input = resolveCssDeclarations(stylesSource, "input", 1440);
    const preferenceSwitcher = resolveCssDeclarations(stylesSource, ".preference-switcher", 1440);
    const preferenceButton = resolveCssDeclarations(stylesSource, ".preference-switcher button", 1440);
    const selectedPreference = resolveCssDeclarations(stylesSource, ".preference-switcher button.active", 1440);
    const mobilePreferenceButton = resolveCssDeclarations(stylesSource, ".preference-switcher button", 390);

    expect(body.background).toBe("var(--color-app-canvas)");
    expect(shell.background).toBe("var(--color-app-canvas)");
    expect(sidebar.background).toBe("var(--color-sidebar)");
    expect(sidebar["border-right"]).toBe("1px solid var(--separator)");
    expect(accessPage.background).toBe("var(--color-app-canvas)");
    expect(accessCard.background).toBe("var(--surface)");
    expect(panel.background).toContain("var(--surface)");
    expect(input.background).toBe("var(--field-background)");
    expect(input.color).toBe("var(--field-foreground)");
    expect(preferenceSwitcher["grid-template-columns"]).toBe("repeat(2, 44px)");
    expect(preferenceButton["min-width"]).toBe("44px");
    expect(preferenceButton["min-height"]).toBe("44px");
    expect(selectedPreference.background).toBe("var(--foreground)");
    expect(selectedPreference.color).toBe("var(--background)");
    expect(mobilePreferenceButton["min-width"]).toBe("44px");
    expect(mobilePreferenceButton["min-height"]).toBe("44px");
  });

  it("keeps the VIS hierarchy scannable and height-bounded on desktop and mobile", () => {
    const desktopOutline = resolveCssDeclarations(stylesSource, ".vis-outline-scroll", 1440);
    const mobileOutline = resolveCssDeclarations(stylesSource, ".vis-outline-scroll", 390);
    const chapterSelect = resolveCssDeclarations(stylesSource, ".vis-chapter-select", 1440);
    const chapterSections = resolveCssDeclarations(stylesSource, ".vis-chapter-sections", 1440);
    const chapterRail = resolveCssDeclarations(stylesSource, ".vis-chapter-sections::before", 1440);
    const section = resolveCssDeclarations(stylesSource, ".vis-section-nav .vis-outline-section", 1440);
    const oldSectionConnector = resolveCssDeclarations(stylesSource, ".vis-outline-section::before", 1440);
    const guideGroup = resolveCssDeclarations(stylesSource, ".vis-depth-guides", 1440);
    const guide = resolveCssDeclarations(stylesSource, ".vis-depth-guide::before", 1440);
    const continuedGuide = resolveCssDeclarations(stylesSource, ".vis-depth-guide.continues::before", 1440);
    const terminalElbow = resolveCssDeclarations(stylesSource, ".vis-depth-guide.is-terminal::after", 1440);
    const copy = resolveCssDeclarations(stylesSource, ".vis-section-nav .vis-outline-copy", 1440);
    const copyTitle = resolveCssDeclarations(stylesSource, ".vis-section-nav .vis-outline-copy strong", 1440);
    const hoverSection = resolveCssDeclarations(stylesSource, ".vis-section-nav .vis-outline-section:hover", 1440);
    const selectedSection = resolveCssDeclarations(stylesSource, '.vis-section-nav .vis-outline-section[aria-current="true"]', 1440);
    const detailBody = resolveCssDeclarations(stylesSource, ".vis-section-detail p:not(.meta)", 1440);

    expect(desktopOutline["max-height"]).toBe("540px");
    expect(desktopOutline["overflow-y"]).toBe("auto");
    expect(mobileOutline["max-height"]).toBe("360px");
    expect(chapterSelect["min-height"]).toBe("48px");
    expect(chapterSections.position).toBe("relative");
    expect(chapterRail.content).toBeUndefined();
    expect(section.position).toBe("relative");
    expect(section["grid-template-columns"]).toBe("max-content minmax(0, 1fr)");
    expect(section["min-height"]).toBe("44px");
    expect(oldSectionConnector.content).toBeUndefined();
    expect(guideGroup["grid-auto-columns"]).toBe("10px");
    expect(guide.content).toBe('\"\"');
    expect(guide.bottom).toBe("50%");
    expect(continuedGuide.bottom).toBe("-2px");
    expect(terminalElbow.content).toBe('\"\"');
    expect(copy["min-width"]).toBe("0");
    expect(copyTitle["white-space"]).toBe("normal");
    expect(hoverSection.background).toBe("var(--interactive-hover)");
    expect(section["white-space"]).toBe("normal");
    expect(selectedSection.background).toBe("var(--interactive-selected)");
    expect(selectedSection["border-color"]).toBe("var(--border)");
    expect(selectedSection["box-shadow"]).toBe("none");
    expect(detailBody["max-width"]).toBe("80ch");
  });

  it("uses live feedback for asynchronous task creation and review errors", () => {
    expect(mainSource).toContain('role="alert"');
    expect(mainSource).toContain('aria-live="polite"');
    expect(mainSource).toContain("aria-busy");
  });
});
