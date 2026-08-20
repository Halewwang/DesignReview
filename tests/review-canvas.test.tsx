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
    const region = html.match(/<span[^>]*class="annotation-region[^"]*"[^>]*>([\s\S]*?)<\/span>/)?.[1];
    const pin = html.match(/<button[^>]*class="annotation-pin[^"]*"[^>]*>([\s\S]*?)<\/button>/)?.[1];

    expect(region).toBe("");
    expect(pin).toBe("1");
    expect((html.match(/>1<\/button>/g) ?? [])).toHaveLength(1);
    expect(html).toContain("left:20%");
    expect(html).toContain("top:30%");
    expect(html).not.toContain("1. Tighten the spacing");
  });

  it("keeps issue title and suggestion outside the image while exposing a generic marker name", () => {
    const html = renderCanvas();
    const host = document.createElement("div");
    host.innerHTML = html;
    const imageFrame = host.querySelector(".image-frame");
    const marker = host.querySelector<HTMLButtonElement>(".annotation-pin");

    expect(imageFrame?.textContent).not.toContain("Spacing issue");
    expect(imageFrame?.textContent).not.toContain("Tighten the spacing");
    expect(marker?.getAttribute("aria-label")).toBe("Issue annotation 1");
    expect(marker?.getAttribute("title")).toBe("Issue annotation 1");
    expect(marker?.tagName).toBe("BUTTON");
    expect(marker?.tabIndex).toBe(0);
  });

  it("retains an excluded annotation as a subdued, locatable marker", () => {
    const html = renderCanvas({ issues: [{ ...rectangleIssue, excluded: true }] });
    const host = document.createElement("div");
    host.innerHTML = html;
    const marker = host.querySelector<HTMLButtonElement>(".annotation-pin.excluded");
    const region = host.querySelector(".annotation-region.excluded");

    expect(marker).toBeTruthy();
    expect(region).toBeTruthy();
    expect(marker?.getAttribute("data-issue-id")).toBe("issue-1");
    expect(marker?.getAttribute("aria-label")).toBe("Issue annotation 1 (excluded)");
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

  it("activates rectangle and point issues from their numbered marker buttons", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const onIssueFocus = vi.fn();
    const pointIssue = {
      ...rectangleIssue,
      id: "issue-point",
      annotationSuggestion: { type: "point" as const, xPercent: 68, yPercent: 72 }
    };
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    await act(async () => root.render(
      <ReviewCanvas
        frame={frame}
        issues={[rectangleIssue, pointIssue]}
        activeIssueId=""
        zoom={100}
        getIssueNumber={(_, fallbackIndex) => fallbackIndex}
        onIssueFocus={onIssueFocus}
        emptyImageLabel="No image"
      />
    ));

    expect(host.querySelector(".annotation-note")).toBeNull();
    const markers = host.querySelectorAll<HTMLButtonElement>(".annotation-pin");
    expect(markers).toHaveLength(2);
    await act(async () => markers[0].click());
    await act(async () => markers[1].click());

    expect(onIssueFocus).toHaveBeenNthCalledWith(1, rectangleIssue);
    expect(onIssueFocus).toHaveBeenNthCalledWith(2, pointIssue);
    await act(async () => root.unmount());
  });

  it("creates a normalized point from the actual displayed image box at every zoom level", async () => {
    for (const geometry of [
      { left: 100, top: 50, width: 800, height: 400, clientX: 300, clientY: 150 },
      { left: 100, top: 50, width: 1600, height: 800, clientX: 500, clientY: 250 }
    ]) {
      const host = document.createElement("div");
      const root = createRoot(host);
      const onImagePointCreate = vi.fn();
      await act(async () => root.render(
        <ReviewCanvas
          frame={frame}
          issues={[]}
          zoom={geometry.width === 800 ? 100 : 200}
          getIssueNumber={(_, fallbackIndex) => fallbackIndex}
          onImagePointCreate={onImagePointCreate}
          emptyImageLabel="No image"
        />
      ));
      const image = host.querySelector<HTMLImageElement>(".image-frame img")!;
      const createTarget = host.querySelector<HTMLButtonElement>(".annotation-create-target")!;
      image.getBoundingClientRect = () => ({
        x: geometry.left,
        y: geometry.top,
        left: geometry.left,
        top: geometry.top,
        right: geometry.left + geometry.width,
        bottom: geometry.top + geometry.height,
        width: geometry.width,
        height: geometry.height,
        toJSON: () => ({})
      });
      await act(async () => createTarget.dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        detail: 1,
        clientX: geometry.clientX,
        clientY: geometry.clientY
      })));

      expect(onImagePointCreate).toHaveBeenCalledWith({ xPercent: 25, yPercent: 25 });
      await act(async () => root.unmount());
    }
  });

  it("creates a centered point from keyboard activation without stealing marker interaction", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const onImagePointCreate = vi.fn();
    const onIssueFocus = vi.fn();
    const pointIssue = {
      ...rectangleIssue,
      id: "issue-point",
      annotationSuggestion: { type: "point" as const, xPercent: 68, yPercent: 72 }
    };
    await act(async () => root.render(
      <ReviewCanvas
        frame={frame}
        issues={[pointIssue]}
        zoom={175}
        getIssueNumber={(_, fallbackIndex) => fallbackIndex}
        onIssueFocus={onIssueFocus}
        onImagePointCreate={onImagePointCreate}
        emptyImageLabel="No image"
      />
    ));
    const image = host.querySelector<HTMLImageElement>(".image-frame img")!;
    const createTarget = host.querySelector<HTMLButtonElement>(".annotation-create-target")!;
    const marker = host.querySelector<HTMLButtonElement>(".annotation-pin")!;
    image.getBoundingClientRect = () => ({
      x: 100,
      y: 50,
      left: 100,
      top: 50,
      right: 1500,
      bottom: 750,
      width: 1400,
      height: 700,
      toJSON: () => ({})
    });

    await act(async () => createTarget.click());
    expect(onImagePointCreate).toHaveBeenCalledWith({ xPercent: 50, yPercent: 50 });
    await act(async () => marker.click());
    expect(onIssueFocus).toHaveBeenCalledWith(pointIssue);
    expect(onImagePointCreate).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
  });
});
