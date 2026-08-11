import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ReviewAuditDisclosure, ReviewIssueCard } from "../src/review/ReviewCanvas";
import { issueAccessibleName, issueLocationLabel, resolveIssueTitle } from "../src/review/issuePresentation";
import { resolveCssDeclarations } from "./css-cascade";

const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("review issue presentation", () => {
  it("hides placeholder titles that cannot be reliably summarized and keeps a localized accessible name", () => {
    expect(resolveIssueTitle({ title: "未命名问题", description: "" }, "zh")).toBeUndefined();
    expect(resolveIssueTitle({ title: "问题", description: "" }, "zh")).toBeUndefined();
    expect(resolveIssueTitle({ title: "Issue", description: "" }, "en")).toBeUndefined();
    expect(resolveIssueTitle({ title: "Untitled issue", description: "This explanation is intentionally far too long to be a useful issue heading because it contains multiple clauses without a concise stopping point and should remain body copy only" }, "en")).toBeUndefined();
    expect(issueAccessibleName(3, "zh")).toBe("问题标注 3");
    expect(issueAccessibleName(3, "en")).toBe("Issue annotation 3");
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

  it("uses a white light list surface, neutral cards, accent selection, and a dark contrast override", () => {
    const panel = resolveCssDeclarations(stylesSource, ".workspace.detail .review-list-panel", 1440);
    const card = resolveCssDeclarations(stylesSource, ".review-list-panel .issue", 1440);
    const activeCard = resolveCssDeclarations(stylesSource, ".review-list-panel .issue.active", 1440);
    const darkCard = resolveCssDeclarations(stylesSource, '[data-theme="dark"] .review-list-panel .issue', 1440);

    expect(panel.background).toBe("var(--surface)");
    expect(card.background).toBe("color-mix(in oklch, var(--surface-secondary) 28%, var(--surface))");
    expect(activeCard.background).toBe("color-mix(in oklch, var(--accent) 12%, var(--surface))");
    expect(activeCard["border-color"]).toBe("var(--accent)");
    expect(darkCard.background).toBe("color-mix(in oklch, var(--surface-secondary) 78%, black)");
  });
});
