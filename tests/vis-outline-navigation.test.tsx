import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VisOutlineNavigation } from "../src/VisOutlineNavigation";
import { buildVisOutline } from "../src/shared/visDisplay";

const outline = buildVisOutline([
  { id: "document", title: "EMKE Style Reference", headingLevel: 1, ruleType: "brand", content: "Overview" },
  { id: "style", title: "1. Style Essence", headingLevel: 2, ruleType: "brand", content: "Warm minimal" },
  { id: "theme", title: "Theme", headingLevel: 3, ruleType: "general", content: "Build trust" },
  { id: "color", title: "2. Color", headingLevel: 2, ruleType: "color", content: "Use teal" }
]);

const labels = {
  navigation: "VIS chapters",
  introduction: "Introduction",
  untitled: "Untitled section",
  expand: "Expand chapter",
  collapse: "Collapse chapter"
};

describe("VisOutlineNavigation", () => {
  it("renders chapter disclosures, descendant counts, indentation, and the current section", () => {
    const selectedKey = outline.chapters[1].children[0].key;
    const html = renderToStaticMarkup(
      <VisOutlineNavigation
        outline={outline}
        selectedKey={selectedKey}
        expandedChapterKeys={new Set([outline.chapters[1].key])}
        forceExpanded={false}
        labels={labels}
        onSelect={() => undefined}
        onToggle={() => undefined}
      />
    );

    expect(html).toContain('aria-label="VIS chapters"');
    expect(html).toContain('class="vis-outline-chapter"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('style="--vis-depth:1"');
    expect(html).toContain('class="vis-chapter-count">1</span>');
  });

  it("forces every matching chapter open during search", () => {
    const html = renderToStaticMarkup(
      <VisOutlineNavigation
        outline={outline}
        selectedKey=""
        expandedChapterKeys={new Set()}
        forceExpanded
        labels={labels}
        onSelect={() => undefined}
        onToggle={() => undefined}
      />
    );

    expect(html.match(/aria-expanded="true"/g)).toHaveLength(outline.chapters.length);
    expect(html).not.toContain('aria-expanded="false"');
  });
});
