import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VisDepthGuides } from "../src/VisDepthGuides";

describe("VisDepthGuides", () => {
  it("renders one hidden lane per depth with only the final lane terminal", () => {
    const html = renderToStaticMarkup(<VisDepthGuides depth={3} nextDepth={2} />);

    expect(html).toContain('class="vis-depth-guides"');
    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/class="vis-depth-guide(?: |")/g)).toHaveLength(3);
    expect(html.match(/\bis-terminal\b/g)).toHaveLength(1);
    expect(html).toMatch(
      /<i class="vis-depth-guide continues"><\/i><i class="vis-depth-guide continues"><\/i><i class="vis-depth-guide is-terminal"><\/i>/
    );
  });

  it("continues only lanes present in the following row", () => {
    const html = renderToStaticMarkup(<VisDepthGuides depth={4} nextDepth={2} />);

    expect(html).toContain('class="vis-depth-guide continues"');
    expect(html.match(/class="vis-depth-guide continues"/g)).toHaveLength(2);
    expect(html).toContain('class="vis-depth-guide is-terminal"');
    expect(html).not.toContain('class="vis-depth-guide is-terminal continues"');
  });

  it("continues the terminal lane when the following row has equal depth", () => {
    const html = renderToStaticMarkup(<VisDepthGuides depth={4} nextDepth={4} />);

    expect(html.match(/\bcontinues\b/g)).toHaveLength(4);
    expect(html).toContain('class="vis-depth-guide is-terminal continues"');
  });

  it("clamps malformed values to four lanes without continuations", () => {
    const html = renderToStaticMarkup(<VisDepthGuides depth={99} nextDepth={-4} />);

    expect(html.match(/class="vis-depth-guide(?: |")/g)).toHaveLength(4);
    expect(html.match(/\bis-terminal\b/g)).toHaveLength(1);
    expect(html).not.toContain("continues");
  });
});
