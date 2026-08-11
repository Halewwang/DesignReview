import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewCanvas } from "../src/review/ReviewCanvas";

const frame = {
  id: "frame-1",
  frameName: "Hero frame",
  exportedImageUrl: "https://example.test/hero.png"
};

const rectangleIssue = {
  id: "issue-1",
  severity: "中等",
  annotationSuggestion: {
    type: "rect" as const,
    xPercent: 20,
    yPercent: 30,
    widthPercent: 40,
    heightPercent: 18
  }
};

function renderCanvas(overrides: Partial<React.ComponentProps<typeof ReviewCanvas>> = {}) {
  return renderToStaticMarkup(
    <ReviewCanvas
      frame={frame}
      issues={[rectangleIssue]}
      activeIssueId="issue-1"
      zoom={100}
      getIssueTitle={() => undefined}
      getIssueSuggestion={() => "Tighten the spacing"}
      getIssueAccessibleName={(_, index) => `问题标注 ${index}`}
      onIssueFocus={() => undefined}
      emptyImageLabel="暂无导出图"
      {...overrides}
    />
  );
}

describe("ReviewCanvas", () => {
  it("renders exactly one visible issue number and keeps a rectangle marker at its top-left", () => {
    const html = renderCanvas();
    const region = html.match(/<span[^>]*class="annotation-region[^"]*"[^>]*>([\s\S]*?)<\/span>/)?.[1];
    const pin = html.match(/<button[^>]*class="annotation-pin[^"]*"[^>]*>([\s\S]*?)<\/button>/)?.[1];

    expect(region).toBe("");
    expect(pin).toBe("1");
    expect((html.match(/>1<\/button>/g) ?? [])).toHaveLength(1);
    expect(html).toContain("left:20%");
    expect(html).toContain("top:30%");
    expect(html).not.toContain("1. Tighten the spacing");
  });

  it("uses the accessible fallback when no reliable title can be shown", () => {
    const html = renderCanvas();

    expect(html).toContain('aria-label="问题标注 1"');
    expect(html).not.toContain("未命名问题");
    expect(html).toContain("Tighten the spacing");
  });

  it("places point markers on the point and does not draw a fake rectangle", () => {
    const pointIssue = {
      ...rectangleIssue,
      id: "issue-point",
      annotationSuggestion: { type: "point" as const, xPercent: 68, yPercent: 72 }
    };
    const html = renderCanvas({ issues: [pointIssue], activeIssueId: "issue-point" });

    expect(html).not.toContain("annotation-region");
    expect(html).toContain("left:68%");
    expect(html).toContain("top:72%");
    expect((html.match(/>1<\/button>/g) ?? [])).toHaveLength(1);
  });

  it("scales the selected frame without coupling to internal review state", () => {
    const html = renderCanvas({ zoom: 135, issues: [] });

    expect(html).toContain("transform:scale(1.35)");
    expect(html).toContain('alt="Hero frame"');
  });
});
