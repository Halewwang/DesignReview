/** @vitest-environment happy-dom */
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { VisOutlineNavigation } from "../src/VisOutlineNavigation";
import { buildVisOutline } from "../src/shared/visDisplay";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const outline = buildVisOutline([
  { id: "document", title: "EMKE Style Reference", headingLevel: 1, ruleType: "brand", content: "Overview" },
  { id: "style", title: "1. Style Essence", headingLevel: 2, ruleType: "brand", content: "Warm minimal" },
  { id: "theme", title: "Theme", headingLevel: 3, ruleType: "general", content: "Build trust" },
  { id: "palette", title: "Palette", headingLevel: 4, ruleType: "color", content: "Warm neutral" },
  { id: "token", title: "Token", headingLevel: 6, ruleType: "token", content: "Sand 50" },
  { id: "voice", title: "Voice", headingLevel: 3, ruleType: "brand", content: "Plain language" },
  { id: "color", title: "2. Color", headingLevel: 2, ruleType: "color", content: "Use teal" }
]);

const labels = {
  navigation: "VIS chapters",
  introduction: "Introduction",
  untitled: "Untitled section",
  expand: "Expand chapter",
  collapse: "Collapse chapter"
};

let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("VisOutlineNavigation", () => {
  it("renders chapter disclosures, descendant counts, indentation, and the current section", () => {
    const selectedKey = outline.chapters[0].children[0].key;
    const html = renderToStaticMarkup(
      <VisOutlineNavigation
        outline={outline}
        selectedKey={selectedKey}
        expandedChapterKeys={new Set([outline.chapters[0].key])}
        forceExpanded={false}
        labels={labels}
        onSelect={() => undefined}
        onToggle={() => undefined}
      />
    );

    expect(html).toContain('aria-label="VIS chapters"');
    expect(html).toContain('class="vis-outline-chapter"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('class="vis-chapter-count">4</span>');
  });

  it("renders hidden guide lanes that follow each H3-H6 row depth", () => {
    const html = renderToStaticMarkup(
      <VisOutlineNavigation
        outline={outline}
        selectedKey=""
        expandedChapterKeys={new Set([outline.chapters[0].key])}
        forceExpanded={false}
        labels={labels}
        onSelect={() => undefined}
        onToggle={() => undefined}
      />
    );
    const guideGroups = [...html.matchAll(/<span class="vis-depth-guides" aria-hidden="true">([\s\S]*?)<\/span>/g)]
      .map((match) => match[1]);
    const laneCounts = guideGroups.map((group) => group.match(/class="vis-depth-guide(?: |")/g)?.length ?? 0);

    expect(guideGroups).toHaveLength(4);
    expect(laneCounts).toEqual([1, 2, 4, 1]);
    expect(guideGroups[0]).toBe('<i class="vis-depth-guide is-terminal continues"></i>');
    expect(guideGroups[1]).toBe(
      '<i class="vis-depth-guide continues"></i><i class="vis-depth-guide is-terminal continues"></i>'
    );
    expect(guideGroups[2]).toBe(
      '<i class="vis-depth-guide continues"></i><i class="vis-depth-guide"></i><i class="vis-depth-guide"></i><i class="vis-depth-guide is-terminal"></i>'
    );
    expect(guideGroups[3]).toBe('<i class="vis-depth-guide is-terminal"></i>');
    expect(html.match(/class="vis-outline-copy"/g)).toHaveLength(4);
    expect(html).toContain('<span class="vis-outline-copy"><span>general</span><strong>Theme</strong></span>');
    expect(html).toContain('<span class="vis-outline-copy"><span>color</span><strong>Palette</strong></span>');
    expect(html).toContain('<span class="vis-outline-copy"><span>token</span><strong>Token</strong></span>');
    expect(html).toContain('<span class="vis-outline-copy"><span>brand</span><strong>Voice</strong></span>');
    expect(html).not.toMatch(/class="vis-outline-section"[^>]*style=/);
  });

  it("renders H1 as selectable unnumbered document context before H2 chapters", () => {
    const documentKey = outline.documentContext[0].key;
    const html = renderToStaticMarkup(
      <VisOutlineNavigation
        outline={outline}
        selectedKey={documentKey}
        expandedChapterKeys={new Set()}
        forceExpanded={false}
        labels={labels}
        onSelect={() => undefined}
        onToggle={() => undefined}
      />
    );

    expect(html).toContain('class="vis-outline-context"');
    expect(html).toMatch(/class="vis-context-select"[^>]*aria-current="true"/);
    expect(html).toContain('<strong>EMKE Style Reference</strong>');
    expect(html.match(/class="vis-chapter-index"/g)).toHaveLength(2);
    expect(html).not.toMatch(/vis-chapter-index[^<]*<\/span><strong>EMKE Style Reference<\/strong>/);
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

    expect(html.match(/aria-expanded="true"/g)).toHaveLength(
      outline.chapters.filter((chapter) => chapter.children.length > 0).length
    );
    expect(html).not.toContain('aria-expanded="false"');
  });

  it("does not expose a disclosure button for a chapter with zero descendants", () => {
    const emptyOutline = buildVisOutline([
      { id: "color", title: "1. Color", headingLevel: 2, ruleType: "color", content: "Use teal" }
    ]);
    const html = renderToStaticMarkup(
      <VisOutlineNavigation
        outline={emptyOutline}
        selectedKey={emptyOutline.chapters[0].root!.key}
        expandedChapterKeys={new Set()}
        forceExpanded={false}
        labels={labels}
        onSelect={() => undefined}
        onToggle={() => undefined}
      />
    );

    expect(html).not.toContain('class="vis-chapter-toggle"');
    expect(html).not.toContain("aria-expanded");
    expect(html).not.toContain("aria-controls");
  });

  it("shows an initially seeded H2 fallback chapter and still lets the user collapse it", async () => {
    const rootSelectedOutline = buildVisOutline([
      { id: "style", title: "1. Style Essence", headingLevel: 2, ruleType: "brand", content: "Warm minimal" },
      { id: "theme", title: "Theme", headingLevel: 3, ruleType: "general", content: "Build trust" }
    ]);
    const chapter = rootSelectedOutline.chapters[0];

    function FallbackChapterHarness() {
      const [expandedChapterKeys, setExpandedChapterKeys] = useState(() => new Set([chapter.key]));
      return (
        <VisOutlineNavigation
          outline={rootSelectedOutline}
          selectedKey={chapter.root!.key}
          expandedChapterKeys={expandedChapterKeys}
          forceExpanded={false}
          labels={labels}
          onSelect={() => undefined}
          onToggle={(chapterKey) => setExpandedChapterKeys((current) => {
            const next = new Set(current);
            if (next.has(chapterKey)) next.delete(chapterKey);
            else next.add(chapterKey);
            return next;
          })}
        />
      );
    }

    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<FallbackChapterHarness />));
    const toggle = host.querySelector<HTMLButtonElement>(".vis-chapter-toggle")!;
    const children = host.querySelector<HTMLElement>(".vis-chapter-sections")!;

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(children.hidden).toBe(false);
    expect(children.textContent).toContain("Theme");

    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(children.hidden).toBe(true);
  });
});
