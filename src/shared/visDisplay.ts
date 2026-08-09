export type VisDisplaySection = {
  id: string;
  title?: string;
  headingLevel?: number;
  ruleType?: string;
  content?: string;
};

export type VisOutlineNode<T extends VisDisplaySection = VisDisplaySection> = {
  key: string;
  section: T;
  depth: number;
};

export type VisOutlineChapter<T extends VisDisplaySection = VisDisplaySection> = {
  key: string;
  root?: VisOutlineNode<T>;
  children: VisOutlineNode<T>[];
};

export type VisOutline<T extends VisDisplaySection = VisDisplaySection> = {
  documentContext: VisOutlineNode<T>[];
  chapters: VisOutlineChapter<T>[];
  matchedNodeKeys: ReadonlySet<string>;
};

export type VisChapterDisclosureState = {
  documentIdentity: string;
  expandedChapterKeys: ReadonlySet<string>;
};

export function resolveVisExpandedChapterKeys(
  state: VisChapterDisclosureState,
  documentIdentity: string,
  initialChapterKey?: string
): ReadonlySet<string> {
  if (state.documentIdentity === documentIdentity) return state.expandedChapterKeys;
  return initialChapterKey ? new Set([initialChapterKey]) : new Set();
}

function normalizedHeadingLevel(section: VisDisplaySection): number {
  const level = Number(section.headingLevel);
  if (!Number.isFinite(level)) return 2;
  return Math.max(1, Math.min(6, Math.round(level)));
}

function nodeKey(section: VisDisplaySection, index: number): string {
  return `${section.id || "section"}:${index}`;
}

function createChapter<T extends VisDisplaySection>(root: VisOutlineNode<T> | undefined, index: number): VisOutlineChapter<T> {
  return {
    key: root ? `chapter:${root.key}` : `chapter:introduction:${index}`,
    root,
    children: []
  };
}

function sectionMatches(section: VisDisplaySection, needle: string): boolean {
  return [section.title, section.ruleType, section.content]
    .some((value) => String(value ?? "").toLocaleLowerCase().includes(needle));
}

export function filterVisSections<T extends VisDisplaySection>(sections: T[], query: string): T[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return sections;
  return sections.filter((section) => sectionMatches(section, needle));
}

export function buildVisOutline<T extends VisDisplaySection>(sections: T[]): VisOutline<T> {
  const documentContext: VisOutlineNode<T>[] = [];
  const chapters: VisOutlineChapter<T>[] = [];
  const matchedNodeKeys = new Set<string>();
  let currentChapter: VisOutlineChapter<T> | undefined;

  sections.forEach((section, index) => {
    const headingLevel = normalizedHeadingLevel(section);
    const node: VisOutlineNode<T> = {
      key: nodeKey(section, index),
      section,
      depth: headingLevel <= 2 ? 0 : Math.max(1, Math.min(4, headingLevel - 2))
    };
    matchedNodeKeys.add(node.key);

    if (headingLevel === 1) {
      documentContext.push(node);
      return;
    }

    if (headingLevel === 2) {
      currentChapter = createChapter(node, index);
      chapters.push(currentChapter);
      return;
    }

    if (!currentChapter) {
      documentContext.push(node);
      return;
    }
    currentChapter.children.push(node);
  });

  return { documentContext, chapters, matchedNodeKeys };
}

export function filterVisOutline<T extends VisDisplaySection>(outline: VisOutline<T>, query: string): VisOutline<T> {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return outline;

  const matchedNodeKeys = new Set<string>();
  const documentContext = outline.documentContext.filter((node) => sectionMatches(node.section, needle));
  documentContext.forEach((node) => matchedNodeKeys.add(node.key));
  const chapters = outline.chapters.flatMap((chapter) => {
    const rootMatches = Boolean(chapter.root && sectionMatches(chapter.root.section, needle));
    const children = chapter.children.filter((node) => sectionMatches(node.section, needle));
    if (!rootMatches && children.length === 0) return [];

    if (rootMatches && chapter.root) matchedNodeKeys.add(chapter.root.key);
    children.forEach((node) => matchedNodeKeys.add(node.key));
    return [{ ...chapter, children }];
  });

  return { documentContext, chapters, matchedNodeKeys };
}

export function countVisOutlineNodes<T extends VisDisplaySection>(outline: VisOutline<T>): number {
  return outline.matchedNodeKeys.size;
}

export function hasVisOutlineNodes<T extends VisDisplaySection>(outline: VisOutline<T>): boolean {
  return outline.matchedNodeKeys.size > 0;
}

export function findVisOutlineNode<T extends VisDisplaySection>(
  outline: VisOutline<T>,
  key: string
): { node: VisOutlineNode<T>; chapter: VisOutlineChapter<T> | undefined } | undefined {
  const contextNode = outline.documentContext.find((node) => node.key === key);
  if (contextNode) return { node: contextNode, chapter: undefined };
  for (const chapter of outline.chapters) {
    if (chapter.root?.key === key) return { node: chapter.root, chapter };
    const child = chapter.children.find((node) => node.key === key);
    if (child) return { node: child, chapter };
  }
  return undefined;
}
