import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const mainSource = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("approved UI refresh contracts", () => {
  it("hides system settings from ordinary roles and renders a mobile app bar", () => {
    const shell = mainSource.slice(mainSource.indexOf("function Shell"), mainSource.indexOf("function LanguageSwitcher"));
    expect(shell).toContain('session.role === "管理员"');
    expect(shell).toContain('className="mobile-app-bar"');
    expect(shell).toContain('aria-label={t("Account and language")}');
  });

  it("defines the approved type and spacing tokens", () => {
    expect(stylesSource).toContain("--type-page: 24px");
    expect(stylesSource).toContain("--type-body: 14px");
    expect(stylesSource).toContain("--type-meta: 12px");
    expect(stylesSource).toContain("--space-6: 24px");
    expect(stylesSource).toMatch(/\.mobile-app-bar\s*\{/);
  });

  it("keeps the mobile app bar solid and gives account controls full tap targets", () => {
    const mobileBar = stylesSource.slice(stylesSource.lastIndexOf(".mobile-app-bar {"), stylesSource.lastIndexOf(".mobile-brand,"));
    const mobileAccount = stylesSource.slice(stylesSource.lastIndexOf(".mobile-account .language-switcher"), stylesSource.lastIndexOf(".app-main {"));

    expect(mobileBar).toContain("background: var(--surface)");
    expect(mobileBar).not.toContain("backdrop-filter");
    expect(mobileAccount).toMatch(/\.mobile-account \.language-switcher button\s*\{[\s\S]*?min-height:\s*40px/);
    expect(mobileAccount).toMatch(/\.mobile-account > button\s*\{[\s\S]*?width:\s*40px;[\s\S]*?height:\s*40px/);
    expect(mobileAccount).toMatch(/\.mobile-account \.avatar\s*\{[\s\S]*?width:\s*40px;[\s\S]*?height:\s*40px/);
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
    const mediumBreakpoint = stylesSource.lastIndexOf("@media (max-width: 1180px)");
    const mediumLayout = stylesSource.slice(mediumBreakpoint, stylesSource.indexOf("@media (max-width: 1280px)", mediumBreakpoint));

    expect(ledger).not.toContain('<button className="task-ledger-row" role="row"');
    expect(ledger).toContain('className="task-ledger-action"');
    expect(ledger).toContain('className="lane-empty task-ledger-empty" role="row"');
    expect(ledger).toContain('role="cell" aria-colspan={columns.length}');
    expect(ledgerStyles).toContain("overflow-x: auto");
    expect(mediumLayout).toContain(".task-ledger-header { display: none; }");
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

  it("gives an administrator in needs revision exactly one primary decision", () => {
    const detail = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function ReviewFlowRail"));
    const primaryAction = detail.slice(detail.indexOf("const primaryAction"), detail.indexOf("const secondaryAction"));

    expect(primaryAction).toMatch(/const primaryAction = canAdminApprove \? <button className="primary admin-approve-action"/);
    expect(primaryAction).toContain(": recoveryAction;");
    expect((primaryAction.match(/className="primary/g) ?? [])).toHaveLength(1);
    expect(detail).toContain('secondaryAction={secondaryAction}');
  });

  it("links issue checklist actions to matching canvas annotations", () => {
    const detail = mainSource.slice(mainSource.indexOf("function ReviewDetail"), mainSource.indexOf("function ReviewFlowRail"));
    const issueCard = mainSource.slice(mainSource.indexOf("function IssueCard"), mainSource.indexOf("function displayIssueTitle"));
    const annotationBox = mainSource.slice(mainSource.indexOf("function AnnotationBox"), mainSource.indexOf("function VisPage"));

    expect(detail).toContain("<IssueCard issue={issue}");
    expect(detail).toContain("onLocate={() => locateIssue(issue)}");
    expect(issueCard).toContain('t("Locate on canvas")');
    expect(issueCard).not.toMatch(/<article[^>]*(?:tabIndex|onClick|onFocus)=/);
    expect(issueCard).toMatch(/<button className="issue-select"[^>]*onClick=\{onLocate\}>[\s\S]*?<\/button>\s*<button className="issue-locate"[^>]*onClick=\{onLocate\}>/);
    expect(annotationBox).toContain("data-issue-id={issue.id}");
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
    const disclosure = detail.slice(detail.indexOf("function AuditDisclosure"), detail.indexOf("function WorkflowOverflowMenu"));
    const mobileReview = stylesSource.slice(stylesSource.lastIndexOf("@media (max-width: 760px)"));
    const narrowMobileReview = stylesSource.slice(stylesSource.lastIndexOf("@media (max-width: 380px)"));

    expect(detail).toContain("function AuditDisclosure");
    expect(detail).toContain('className="review-issues-region"');
    expect(detail).toContain('className="review-evidence-region"');
    expect(detail).toContain('className="review-audit-region"');
    expect(disclosure).toContain('<details className="audit-disclosure" open={defaultOpen}>');
    expect(disclosure).toContain("<summary>");
    expect(stylesSource).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.review-issues-region[\s\S]*?order:\s*2/);
    expect(stylesSource).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.review-evidence-region[\s\S]*?order:\s*3/);
    expect(stylesSource).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.review-audit-region[\s\S]*?order:\s*4/);
    expect(mobileReview).toMatch(/\.decision-strip-actions\s*\{[\s\S]*?position:\s*fixed/);
    expect(mobileReview).toMatch(/\.decision-strip-actions\s*\{[\s\S]*?env\(safe-area-inset-bottom\)/);
    expect(mobileReview).toMatch(/\.workspace\.detail\s*\{[\s\S]*?padding-bottom:\s*calc\(/);
    expect(narrowMobileReview).toMatch(/\.decision-strip-actions\s*\{[\s\S]*?grid-template-columns:\s*1fr/);
    expect(narrowMobileReview).toMatch(/\.decision-strip-actions \.primary\s*\{[\s\S]*?white-space:\s*normal/);
    expect(narrowMobileReview).toMatch(/\.decision-strip-actions \.primary\s*\{[\s\S]*?min-width:\s*0/);
    expect(narrowMobileReview).toMatch(/\.workflow-overflow summary\s*\{[\s\S]*?min-height:\s*calc\(var\(--control-height\) \+ var\(--space-2\)\)/);
  });

  it("keeps the five-stage workflow compact and horizontal on mobile", () => {
    const mobileReview = stylesSource.slice(stylesSource.lastIndexOf("@media (max-width: 760px)"));
    const mobileRail = mobileReview.slice(mobileReview.indexOf(".review-flow-rail {"), mobileReview.indexOf(".review-flow-step {"));

    expect(mobileReview).toMatch(/\.review-flow-rail\s*\{[\s\S]*?grid-template-columns:\s*repeat\(5, minmax\(0, 1fr\)\)/);
    expect(mobileReview).toMatch(/\.review-flow-step\s*\{[\s\S]*?min-height:\s*72px/);
    expect(mobileReview).toMatch(/\.review-flow-step strong\s*\{[\s\S]*?white-space:\s*normal/);
    expect(mobileRail).not.toContain("grid-template-columns: 1fr");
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

  it("uses live feedback for asynchronous task creation and review errors", () => {
    expect(mainSource).toContain('role="alert"');
    expect(mainSource).toContain('aria-live="polite"');
    expect(mainSource).toContain("aria-busy");
  });
});
