import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ReviewAuditDisclosure, ReviewIssueCard } from "../src/review/ReviewCanvas";
import { buildIssueAnnotationIndex, issueAccessibleName, issueLocationLabel, resolveIssueTitle, visibleAnnotatedIssuesForFrame } from "../src/review/issuePresentation";
import { missingEnglishReviewText } from "../src/shared/localizedReviewText";
import { resolveCssDeclarations } from "./css-cascade";

const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("review issue presentation", () => {
  it("shows annotations only on their bound Frame and requires explicit AI confidence", () => {
    const heroFrame = { id: "frame-hero", frameName: "Hero" };
    const detailFrame = { id: "frame-detail", frameName: "Detail" };
    const unboundAiIssue = { id: "unbound", origin: "ai", annotationSuggestion: { type: "point" as const, xPercent: 10, yPercent: 20, confidence: 0.95 } };
    const detailIssue = { id: "detail", origin: "ai", frameId: "frame-detail", frameName: "Detail", annotationSuggestion: { type: "point" as const, xPercent: 20, yPercent: 30, confidence: 0.8 } };
    const lowConfidenceAiIssue = { id: "low-confidence", origin: "ai", frameId: "frame-hero", annotationSuggestion: { type: "point" as const, xPercent: 30, yPercent: 40, confidence: 0.79 } };
    const manualSourceAiIssue = { id: "manual-source-ai", origin: "ai", frameId: "frame-hero", annotationSuggestion: { type: "point" as const, xPercent: 35, yPercent: 45, source: "manual" } };
    const lowConfidenceManualSourceAiIssue = { id: "manual-source-ai-low", origin: "ai", frameId: "frame-hero", annotationSuggestion: { type: "point" as const, xPercent: 38, yPercent: 48, confidence: 0.79, source: "manual" } };
    const trustedManualSourceAiIssue = { id: "manual-source-ai-trusted", origin: "ai", frameId: "frame-hero", annotationSuggestion: { type: "point" as const, xPercent: 39, yPercent: 49, confidence: 0.8, source: "manual" } };
    const manualIssue = { id: "manual", origin: "department", frameId: "frame-hero", annotationSuggestion: { type: "point" as const, xPercent: 40, yPercent: 50 } };

    expect(visibleAnnotatedIssuesForFrame([unboundAiIssue], heroFrame)).toEqual([]);
    expect(visibleAnnotatedIssuesForFrame([detailIssue], heroFrame)).toEqual([]);
    expect(visibleAnnotatedIssuesForFrame([detailIssue], detailFrame)).toEqual([detailIssue]);
    expect(visibleAnnotatedIssuesForFrame([
      lowConfidenceAiIssue,
      manualSourceAiIssue,
      lowConfidenceManualSourceAiIssue,
      trustedManualSourceAiIssue,
      manualIssue
    ], heroFrame)).toEqual([trustedManualSourceAiIssue, manualIssue]);
    expect(visibleAnnotatedIssuesForFrame([manualIssue], undefined)).toEqual([]);
  });

  it("hides placeholder titles that cannot be reliably summarized and keeps a localized accessible name", () => {
    expect(resolveIssueTitle({ title: "未命名问题", description: "" }, "zh")).toBeUndefined();
    expect(resolveIssueTitle({ title: "问题", description: "" }, "zh")).toBeUndefined();
    expect(resolveIssueTitle({ title: "Issue", description: "" }, "en")).toBeUndefined();
    expect(resolveIssueTitle({ title: "Untitled issue", description: "This explanation is intentionally far too long to be a useful issue heading because it contains multiple clauses without a concise stopping point and should remain body copy only" }, "en")).toBeUndefined();
    expect(issueAccessibleName(3, "zh")).toBe("问题标注 3");
    expect(issueAccessibleName(3, "en")).toBe("Issue annotation 3");
  });

  it("does not turn the English missing-text placeholder into a visible heading after sentence extraction", () => {
    const title = resolveIssueTitle({ title: missingEnglishReviewText, description: missingEnglishReviewText }, "en");
    const html = renderToStaticMarkup(
      <ReviewIssueCard
        issue={{ id: "missing-en", severity: "中等", type: "品牌一致性", mustFix: false }}
        index={2}
        annotationIndex={2}
        title={title}
        accessibleName={title || issueAccessibleName(2, "en")}
        location="Annotation 2"
        description={missingEnglishReviewText}
        suggestion=""
        standard=""
        t={(key) => key}
        label={(value) => value}
        onLocate={() => undefined}
      />
    );

    expect(title).toBeUndefined();
    expect(html).toContain('aria-label="Issue annotation 2"');
    expect(html).not.toMatch(/<strong>English review text is unavailable/);
  });

  it("prefers a meaningful localized title and otherwise accepts a concise first sentence", () => {
    expect(resolveIssueTitle({ title: "标题层级不清晰", description: "ignored" }, "zh")).toBe("标题层级不清晰");
    expect(resolveIssueTitle({ title: "未命名问题", description: "副标题与主标题表达不一致。需要统一信息层级。" }, "zh")).toBe("副标题与主标题表达不一致");
    expect(resolveIssueTitle({ title: "Untitled issue", description: "Headline and supporting copy conflict. Align the message." }, "en")).toBe("Headline and supporting copy conflict");
  });

  it("shows an annotation number alone for annotated locations", () => {
    expect(issueLocationLabel({ annotationIndex: 1, language: "zh", frameName: "Hero", locationDescription: "未指定区域" })).toBe("标注 1");
    expect(issueLocationLabel({ annotationIndex: 1, language: "en", frameName: "Hero", locationDescription: "Unspecified area" })).toBe("Annotation 1");
    expect(issueLocationLabel({ language: "zh", frameName: "Hero", locationDescription: "右上角" })).toBe("Hero · 右上角");
  });

  it("renders no visual title for an unnamed issue while preserving its accessible fallback and short location", () => {
    const issue = { id: "issue-1", severity: "中等", type: "品牌一致性", mustFix: true };
    const html = renderToStaticMarkup(
      <ReviewIssueCard
        issue={issue}
        index={1}
        annotationIndex={1}
        title={undefined}
        accessibleName="问题标注 1"
        location="标注 1"
        description="说明"
        suggestion="建议"
        standard="依据"
        active={false}
        t={(key) => key}
        label={(value) => value}
        onLocate={() => undefined}
      />
    );

    expect(html).toContain('aria-label="问题标注 1"');
    expect(html).not.toContain("未命名问题");
    expect(html).not.toMatch(/<strong>/);
    expect(html).toContain(">标注 1<");
    expect(html).not.toContain("未指定区域");
  });

  it("shows a real annotation for another frame using the same stable number the canvas will render", () => {
    const frameAIssue = { id: "frame-a-issue", frameName: "Frame A", annotationSuggestion: { type: "point" as const, xPercent: 10, yPercent: 10 } };
    const frameBIssue = { id: "frame-b-issue", frameName: "Frame B", annotationSuggestion: { type: "point" as const, xPercent: 20, yPercent: 20 } };
    const annotationIndex = buildIssueAnnotationIndex([frameAIssue, frameBIssue]);
    const frameBIndex = annotationIndex.get(frameBIssue.id);
    const html = renderToStaticMarkup(
      <ReviewIssueCard
        issue={{ id: frameBIssue.id, severity: "中等", type: "排版规范", mustFix: false }}
        index={1}
        annotationIndex={frameBIndex}
        title="Frame B issue"
        accessibleName="Frame B issue"
        location={issueLocationLabel({ annotationIndex: frameBIndex, language: "en", frameName: "Frame B" })}
        description="description"
        suggestion="suggestion"
        standard="standard"
        t={(key, values) => key.replace("{index}", String(values?.index ?? ""))}
        label={(value) => value}
        onLocate={() => undefined}
      />
    );

    expect(frameBIndex).toBe(2);
    expect(html).toContain("Canvas annotation #2");
    expect(html).toContain("Annotation 2");
    expect(html).not.toContain("No canvas annotation");
  });

  it("keeps the complete issue copy in the adjacent card", () => {
    const html = renderToStaticMarkup(
      <ReviewIssueCard
        issue={{ id: "issue-copy", severity: "中等", type: "排版规范", mustFix: false }}
        index={1}
        annotationIndex={1}
        title="Headline hierarchy is unclear"
        accessibleName="Headline hierarchy is unclear"
        location="Annotation 1"
        description="The headline competes with the supporting claim."
        suggestion="Reduce the supporting claim weight."
        standard="Typography hierarchy"
        t={(key, values) => key.replace("{index}", String(values?.index ?? ""))}
        label={(value) => value}
        onLocate={() => undefined}
      />
    );

    expect(html).toContain("Headline hierarchy is unclear");
    expect(html).toContain("The headline competes with the supporting claim.");
    expect(html).toContain("Reduce the supporting claim weight.");
  });
});

describe("review detail layout and disclosure presentation", () => {
  it("opens evidence and operations reviews by default while leaving history closed", () => {
    const html = renderToStaticMarkup(
      <section>
        <ReviewAuditDisclosure title="五维审核证据" defaultOpen><p>evidence</p></ReviewAuditDisclosure>
        <ReviewAuditDisclosure title="运营补充评价" defaultOpen><p>reviews</p></ReviewAuditDisclosure>
        <ReviewAuditDisclosure title="辅助记录"><p>history</p></ReviewAuditDisclosure>
      </section>
    );
    const details = [...html.matchAll(/<details([^>]*)>/g)].map((match) => match[1]);

    expect(details).toHaveLength(3);
    expect(details[0]).toContain("open");
    expect(details[1]).toContain("open");
    expect(details[2]).not.toContain("open");
  });

  it("keeps the evidence content top-aligned and the issue list independently scrollable on desktop", () => {
    const layout = resolveCssDeclarations(stylesSource, ".workspace.detail .review-layout", 1440);
    const evidence = resolveCssDeclarations(stylesSource, ".workspace.detail .review-evidence-region", 1440);
    const toolbar = resolveCssDeclarations(stylesSource, ".preview-toolbar", 1440);
    const issues = resolveCssDeclarations(stylesSource, ".workspace.detail .review-issues-region", 1440);
    const issueScroll = resolveCssDeclarations(stylesSource, ".workspace.detail .review-list-scroll", 1440);

    expect(layout["align-items"]).toBe("start");
    expect(layout["align-content"]).toBe("start");
    expect(evidence["grid-template-rows"]).toBe("max-content max-content");
    expect(evidence["align-content"]).toBe("start");
    expect(toolbar.height).toBe("max-content");
    expect(toolbar["align-self"]).toBe("start");
    expect(issues.overflow).toBe("hidden");
    expect(issues["max-height"]).toContain("100vh");
    expect(issueScroll["overflow-y"]).toBe("auto");
  });

  it("uses restrained neutral light cards without shadows and a dark contrast override", () => {
    const panel = resolveCssDeclarations(stylesSource, ".workspace.detail .review-list-panel", 1440);
    const card = resolveCssDeclarations(stylesSource, ".review-list-panel .issue", 1440);
    const activeCard = resolveCssDeclarations(stylesSource, ".review-list-panel .issue.active", 1440);
    const hoverCard = resolveCssDeclarations(stylesSource, ".review-list-panel .issue:hover", 1440);
    const darkCard = resolveCssDeclarations(stylesSource, '[data-theme="dark"] .review-list-panel .issue', 1440);
    const darkActiveCard = resolveCssDeclarations(stylesSource, '[data-theme="dark"] .review-list-panel .issue.active', 1440);

    expect(panel.background).toBe("var(--surface)");
    expect(card.background).toBe("var(--surface)");
    expect(card.border).toBe("1px solid var(--border)");
    expect(card["box-shadow"]).toBe("none");
    expect(activeCard.background).toBe("color-mix(in oklch, var(--surface-secondary) 52%, var(--surface))");
    expect(activeCard["border-color"]).toBe("var(--accent)");
    expect(activeCard["box-shadow"]).toBe("none");
    expect(hoverCard["box-shadow"]).toBe("none");
    expect(darkCard.background).toBe("color-mix(in oklch, var(--surface-secondary) 78%, black)");
    expect(darkActiveCard["border-color"]).toBe("var(--accent)");
  });

  it("uses neutral controls and readable issue counts in light mode", () => {
    const zoomButton = resolveCssDeclarations(stylesSource, ".workspace.detail .zoom-controls button", 1440);
    const zoomSlider = resolveCssDeclarations(stylesSource, ".workspace.detail .zoom-controls input", 1440);
    const issueCount = resolveCssDeclarations(stylesSource, ".workspace.detail .review-list-panel > .panel-head span", 1440);

    expect(zoomButton.background).toBe("var(--default)");
    expect(zoomButton.color).toBe("var(--default-foreground)");
    expect(zoomSlider["accent-color"]).toBe("var(--muted)");
    expect(issueCount.color).toBe("var(--default-foreground)");
  });
});
