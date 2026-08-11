import { describe, expect, it } from "vitest";
import {
  buildVisOutline,
  countVisOutlineNodes,
  filterVisOutline,
  filterVisSections,
  findVisOutlineNode,
  hasVisOutlineNodes,
  resolveVisExpandedChapterKeys,
  type VisDisplaySection
} from "../src/shared/visDisplay";

const sections: VisDisplaySection[] = [
  { id: "document", title: "EMKE Style Reference", headingLevel: 1, ruleType: "brand", content: "Document overview" },
  { id: "preface", title: "Preface", headingLevel: 3, ruleType: "general", content: "How to use this source" },
  { id: "style", title: "1. Style Essence", headingLevel: 2, ruleType: "brand", content: "Warm minimal" },
  { id: "detail", title: "Theme", headingLevel: 3, ruleType: "brand", content: "Build daily trust" },
  { id: "detail", title: "Evidence", headingLevel: 5, ruleType: "general", content: "Show functional proof" },
  { id: "position", title: "2. Brand Positioning", headingLevel: 2, ruleType: "brand", content: "Rational value" },
  { id: "mission", title: "Mission", headingLevel: 3, ruleType: "general", content: "Accessible quality" }
];

describe("VIS display", () => {
  it("searches title, type, and content case-insensitively", () => {
    expect(filterVisSections(sections, "BRAND POSITIONING").map((section) => section.id)).toEqual(["position"]);
    expect(filterVisSections(sections, "functional proof").map((section) => section.title)).toEqual(["Evidence"]);
    expect(filterVisSections(sections, "GENERAL").map((section) => section.title)).toEqual(["Preface", "Evidence", "Mission"]);
    expect(filterVisSections(sections, "")).toEqual(sections);
  });

  it("keeps H1 and pre-H2 sections as document context before numbered H2 chapters", () => {
    const outline = buildVisOutline(sections);

    expect(outline.documentContext.map((node) => [node.section.title, node.depth])).toEqual([
      ["EMKE Style Reference", 0],
      ["Preface", 1]
    ]);
    expect(outline.chapters.map((chapter) => chapter.root?.section.title)).toEqual([
      "1. Style Essence",
      "2. Brand Positioning"
    ]);
    expect(outline.chapters[0].children.map((node) => [node.section.title, node.depth])).toEqual([
      ["Theme", 1],
      ["Evidence", 3]
    ]);
    expect(outline.chapters[1].children.map((node) => [node.section.title, node.depth])).toEqual([["Mission", 1]]);
    expect(countVisOutlineNodes(outline)).toBe(sections.length);
  });

  it("keeps client display keys unique when source identifiers repeat", () => {
    const outline = buildVisOutline(sections);
    const keys = [
      ...outline.documentContext,
      ...outline.chapters.flatMap((chapter) => [chapter.root, ...chapter.children]
      .filter((node): node is NonNullable<typeof node> => Boolean(node))
      )
    ].map((node) => node.key);

    expect(new Set(keys).size).toBe(sections.length);
    expect(keys.filter((key) => key.startsWith("detail:"))).toHaveLength(2);
  });

  it("keeps pre-chapter sections inside an introduction group", () => {
    const outline = buildVisOutline([
      { id: "preface", title: "Preface", headingLevel: 3, content: "Read first" },
      { id: "color", title: "1. Color", headingLevel: 2, content: "Use teal" }
    ]);

    expect(outline.documentContext.map((node) => node.section.title)).toEqual(["Preface"]);
    expect(outline.chapters).toHaveLength(1);
    expect(outline.chapters[0].root?.section.title).toBe("1. Color");
  });

  it("keeps H1 document context searchable and selectable without creating a chapter", () => {
    const outline = buildVisOutline(sections);
    const filtered = filterVisOutline(outline, "style reference");

    expect(filtered.documentContext.map((node) => node.section.title)).toEqual(["EMKE Style Reference"]);
    expect(filtered.chapters).toEqual([]);
    expect(countVisOutlineNodes(filtered)).toBe(1);
    expect(findVisOutlineNode(filtered, filtered.documentContext[0].key)).toEqual({
      node: filtered.documentContext[0],
      chapter: undefined
    });
    expect(hasVisOutlineNodes(filtered)).toBe(true);
    expect(hasVisOutlineNodes(filterVisOutline(outline, "not present"))).toBe(false);
  });

  it("filters matching sections without losing their chapter context", () => {
    const outline = buildVisOutline(sections);
    const filtered = filterVisOutline(outline, "functional proof");

    expect(filtered.chapters).toHaveLength(1);
    expect(filtered.chapters[0].root?.section.title).toBe("1. Style Essence");
    expect(filtered.chapters[0].children.map((node) => node.section.title)).toEqual(["Evidence"]);
    expect(countVisOutlineNodes(filtered)).toBe(1);

    const match = findVisOutlineNode(filtered, filtered.chapters[0].children[0].key);
    expect(match?.chapter?.root?.section.title).toBe("1. Style Essence");
    expect(match?.node.section.title).toBe("Evidence");
  });

  it("counts a matching chapter root without treating context as another result", () => {
    const filtered = filterVisOutline(buildVisOutline(sections), "brand positioning");

    expect(filtered.chapters.map((chapter) => chapter.root?.section.title)).toEqual(["2. Brand Positioning"]);
    expect(filtered.chapters[0].children).toEqual([]);
    expect(countVisOutlineNodes(filtered)).toBe(1);
  });

  it("restores the complete outline when search is cleared", () => {
    const outline = buildVisOutline(sections);

    expect(filterVisOutline(outline, "  ")).toBe(outline);
  });

  it("seeds the same chapter key for a new document identity without reopening it after that document is collapsed", () => {
    const chapterKey = "chapter:style:0";
    const collapsedDocumentA = {
      documentIdentity: "document-a",
      expandedChapterKeys: new Set<string>()
    };

    expect([...resolveVisExpandedChapterKeys(collapsedDocumentA, "document-a", chapterKey)]).toEqual([]);
    expect([...resolveVisExpandedChapterKeys(collapsedDocumentA, "document-b", chapterKey)]).toEqual([chapterKey]);

    const collapsedDocumentB = {
      documentIdentity: "document-b",
      expandedChapterKeys: new Set<string>()
    };
    expect([...resolveVisExpandedChapterKeys(collapsedDocumentB, "document-b", chapterKey)]).toEqual([]);
  });
});
