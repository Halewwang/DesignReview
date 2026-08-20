// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ReviewCanvas } from "../src/review/ReviewCanvas";
import { buildIssueAnnotationIndex } from "../src/review/issuePresentation";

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
      getIssueNumber={(_, fallbackIndex) => fallbackIndex}
      onIssueFocus={() => undefined}
      emptyImageLabel="暂无导出图"
      {...overrides}
    />
  );
}

describe("ReviewCanvas", () => {
  it("keeps normalized annotation geometry unchanged across CSS zoom levels", () => {
    const geometryIssue = {
      ...rectangleIssue,
      annotationSuggestion: { type: "rect" as const, xPercent: 33, yPercent: 66, widthPercent: 26, heightPercent: 8 }
    };
    const imageWidth = 733;
    const imageHeight = 1802;
    const normalizedBox = {
      left: imageWidth * 0.33,
      top: imageHeight * 0.66,
      width: imageWidth * 0.26,
      height: imageHeight * 0.08
    };

    expect(normalizedBox.left).toBeCloseTo(242, 0);
    expect(normalizedBox.top).toBeCloseTo(1189, 0);
    expect(normalizedBox.width).toBeCloseTo(191, 0);
    expect(normalizedBox.height).toBeCloseTo(144, 0);

    for (const zoom of [50, 100, 220]) {
      const html = renderCanvas({ issues: [geometryIssue], zoom });
      expect(html).toContain(`transform:scale(${zoom / 100})`);
      expect(html).toContain("left:33%");
      expect(html).toContain("top:66%");
      expect(html).toContain("width:26%");
      expect(html).toContain("height:8%");
      const scale = zoom / 100;
      expect((normalizedBox.left * scale) / (imageWidth * scale)).toBeCloseTo(0.33, 8);
      expect((normalizedBox.top * scale) / (imageHeight * scale)).toBeCloseTo(0.66, 8);
      expect((normalizedBox.width * scale) / (imageWidth * scale)).toBeCloseTo(0.26, 8);
      expect((normalizedBox.height * scale) / (imageHeight * scale)).toBeCloseTo(0.08, 8);
    }
  });

  it("renders exactly one visible issue number and keeps a rectangle marker at its top-left", () => {
    const html = renderCanvas();
    const region = html.match(/<button[^>]*class="annotation-region[^"]*"[^>]*>([\s\S]*?)<\/button>/)?.[1];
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

  it("keeps a multi-frame issue number stable when filters or the active frame hide earlier annotations", () => {
    const firstFrameIssue = { ...rectangleIssue, id: "issue-a", frameName: "Frame A" };
    const secondFrameIssue = { ...rectangleIssue, id: "issue-b", frameName: "Frame B" };
    const annotationIndex = buildIssueAnnotationIndex([firstFrameIssue, secondFrameIssue]);
    const html = renderCanvas({
      frame: { ...frame, id: "frame-b", frameName: "Frame B" },
      issues: [secondFrameIssue],
      activeIssueId: "issue-b",
      getIssueNumber: (issue) => annotationIndex.get(issue.id)!
    });

    expect(annotationIndex.get("issue-a")).toBe(1);
    expect(annotationIndex.get("issue-b")).toBe(2);
    expect((html.match(/>2<\/button>/g) ?? [])).toHaveLength(1);
    expect(html).not.toContain(">1</button>");
  });

  it("binds a hidden tooltip to the matching region and pin", () => {
    const html = renderCanvas({
      getIssueTitle: () => "Spacing issue",
      getIssueSuggestion: () => "Tighten the spacing",
      getIssueAccessibleName: (_, index) => `Issue annotation ${index}`
    });
    const host = document.createElement("div");
    host.innerHTML = html;
    const region = host.querySelector<HTMLButtonElement>(".annotation-region")!;
    const pin = host.querySelector<HTMLButtonElement>(".annotation-pin")!;
    const tooltip = host.querySelector<HTMLElement>('[role="tooltip"]')!;

    expect(tooltip.tagName).toBe("SPAN");
    expect(tooltip.getAttribute("data-issue-id")).toBe("issue-1");
    expect(region.getAttribute("data-issue-id")).toBe("issue-1");
    expect(pin.getAttribute("data-issue-id")).toBe("issue-1");
    expect(region.getAttribute("aria-describedby")).toBe(tooltip.id);
    expect(pin.getAttribute("aria-describedby")).toBe(tooltip.id);
    expect(tooltip.textContent).toContain("Spacing issue");
    expect(tooltip.textContent).toContain("Tighten the spacing");
  });

  it("marks public-review notes as static without changing the internal hover default", () => {
    const internalHtml = renderCanvas({ getIssueTitle: () => "Spacing issue" });
    const publicHtml = renderCanvas({ getIssueTitle: () => "Spacing issue", annotationNoteMode: "static" });

    expect(internalHtml).toContain('class="annotation-note 中等 "');
    expect(internalHtml).not.toContain('class="annotation-note 中等 static"');
    expect(publicHtml).toContain('class="annotation-note 中等 static"');
  });

  it("activates an issue when its region or pin button is clicked", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const onIssueFocus = vi.fn();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    await act(async () => root.render(
      <ReviewCanvas
        frame={frame}
        issues={[rectangleIssue]}
        activeIssueId=""
        zoom={100}
        getIssueTitle={() => "Spacing issue"}
        getIssueSuggestion={() => "Tighten the spacing"}
        getIssueAccessibleName={(_, index) => `Issue annotation ${index}`}
        getIssueNumber={(_, fallbackIndex) => fallbackIndex}
        onIssueFocus={onIssueFocus}
        emptyImageLabel="No image"
      />
    ));

    await act(async () => host.querySelector<HTMLButtonElement>(".annotation-region")!.click());
    await act(async () => host.querySelector<HTMLButtonElement>(".annotation-pin")!.click());

    expect(onIssueFocus).toHaveBeenNthCalledWith(1, rectangleIssue);
    expect(onIssueFocus).toHaveBeenNthCalledWith(2, rectangleIssue);
    await act(async () => root.unmount());
  });
});
