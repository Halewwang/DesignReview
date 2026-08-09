import React, { type CSSProperties } from "react";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.mjs";
import { VisDepthGuides } from "./VisDepthGuides";
import type { VisDisplaySection, VisOutline } from "./shared/visDisplay";

type VisOutlineLabels = {
  navigation: string;
  introduction: string;
  untitled: string;
  expand: string;
  collapse: string;
};

export function VisOutlineNavigation({
  outline,
  selectedKey,
  expandedChapterKeys,
  forceExpanded,
  labels,
  onSelect,
  onToggle
}: {
  outline: VisOutline<VisDisplaySection>;
  selectedKey: string;
  expandedChapterKeys: ReadonlySet<string>;
  forceExpanded: boolean;
  labels: VisOutlineLabels;
  onSelect: (nodeKey: string, chapterKey?: string) => void;
  onToggle: (chapterKey: string) => void;
}) {
  return (
    <nav className="vis-outline" aria-label={labels.navigation}>
      {outline.documentContext.length > 0 && (
        <section className="vis-outline-context">
          <header className="vis-context-heading">{labels.introduction}</header>
          {outline.documentContext.map((node) => (
            <button
              type="button"
              className="vis-context-select"
              style={{ "--vis-depth": node.depth } as CSSProperties}
              aria-current={selectedKey === node.key ? "true" : undefined}
              onClick={() => onSelect(node.key)}
              key={node.key}
            >
              <span>{node.section.ruleType || "general"}</span>
              <strong>{node.section.title || labels.untitled}</strong>
            </button>
          ))}
        </section>
      )}
      {outline.chapters.map((chapter, chapterIndex) => {
        const hasDescendants = chapter.children.length > 0;
        const selectedRoot = chapter.root?.key === selectedKey;
        const selectedChild = chapter.children.some((node) => node.key === selectedKey);
        const chapterExpanded = forceExpanded || expandedChapterKeys.has(chapter.key) || selectedRoot || selectedChild;
        const regionId = `vis-chapter-${chapter.key}`;
        const chapterTitle = chapter.root?.section.title || labels.introduction;

        return (
          <section className="vis-outline-chapter" key={chapter.key}>
            <header className="vis-chapter-heading">
              {chapter.root ? (
                <button
                  type="button"
                  className="vis-chapter-select"
                  aria-current={selectedKey === chapter.root.key ? "true" : undefined}
                  onClick={() => onSelect(chapter.root!.key, chapter.key)}
                >
                  <span className="vis-chapter-index">{String(chapterIndex + 1).padStart(2, "0")}</span>
                  <strong>{chapterTitle}</strong>
                  <span className="vis-chapter-count">{chapter.children.length}</span>
                </button>
              ) : (
                <div className="vis-chapter-select vis-chapter-placeholder">
                  <span className="vis-chapter-index">{String(chapterIndex + 1).padStart(2, "0")}</span>
                  <strong>{chapterTitle}</strong>
                  <span className="vis-chapter-count">{chapter.children.length}</span>
                </div>
              )}
              {hasDescendants ? (
                <button
                  type="button"
                  className="vis-chapter-toggle"
                  aria-label={chapterExpanded ? labels.collapse : labels.expand}
                  aria-expanded={chapterExpanded}
                  aria-controls={regionId}
                  onClick={() => onToggle(chapter.key)}
                >
                  <ChevronDown aria-hidden="true" size={16} />
                </button>
              ) : <span className="vis-chapter-toggle-spacer" aria-hidden="true" />}
            </header>
            {hasDescendants && (
              <div className="vis-chapter-sections" id={regionId} hidden={!chapterExpanded}>
                {chapter.children.map((node, nodeIndex) => {
                  const nextDepth = chapter.children[nodeIndex + 1]?.depth ?? 0;

                  return (
                    <button
                      type="button"
                      className="vis-outline-section"
                      aria-current={selectedKey === node.key ? "true" : undefined}
                      onClick={() => onSelect(node.key, chapter.key)}
                      key={node.key}
                    >
                      <VisDepthGuides depth={node.depth} nextDepth={nextDepth} />
                      <span className="vis-outline-copy">
                        <span>{node.section.ruleType || "general"}</span>
                        <strong>{node.section.title || labels.untitled}</strong>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </nav>
  );
}
