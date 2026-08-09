# VIS Depth Guides Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the fixed left VIS rail with row-level guide lanes whose vertical segments and terminal elbows move with H3-H6 depth.

**Architecture:** Add a pure `VisDepthGuides` renderer that receives the current and next row depths, then emits one decorative lane per hierarchy level. `VisOutlineNavigation` supplies sequential depth context; CSS turns the lanes into continuing vertical rails and terminal elbows without changing the outline data model or button semantics.

**Tech Stack:** React 19 server rendering, TypeScript 5.8, Vitest 4, semantic CSS variables.

## Global Constraints

- Remove the fixed `.vis-chapter-sections::before` rail completely.
- Render one guide lane per node depth, clamped to the current VIS depth range `1-4` for H3-H6.
- A lane continues through the row when the next node remains at or below that lane; otherwise it stops at the row midpoint.
- The final lane for each row draws the horizontal elbow toward the title.
- Guide markup is `aria-hidden` and does not alter the button accessible name.
- Selection keeps `box-shadow: none`; no blue left rail or blue guide is introduced.
- Search-forced expansion, manual expansion, current selection, document context, and outline parsing remain unchanged.
- Long titles retain two-line wrapping and the directory must not gain horizontal scrolling at `390px`.
- Light and dark themes use `var(--separator)` for guide color.

---

## File Structure

- Create `src/VisDepthGuides.tsx`: clamps depth and renders decorative continuing/terminal guide lanes.
- Create `tests/vis-depth-guides.test.tsx`: verifies lane count, continuation, terminal class, and hidden semantics.
- Modify `src/VisOutlineNavigation.tsx:1-3,92-110`: supply current/next depth and wrap rule/title copy separately from guide markup.
- Modify `tests/vis-outline-navigation.test.tsx:7-43`: verify integrated H3-H6 guide groups.
- Modify `src/styles.css:6064-6148`: remove the fixed rail and style depth lanes, row grid, content, hover, and selection.
- Modify `tests/ui-refresh.test.ts:405-432`: assert the final CSS cascade for dynamic guide lanes.

### Task 1: Pure depth-guide renderer

**Files:**
- Create: `src/VisDepthGuides.tsx`
- Create: `tests/vis-depth-guides.test.tsx`

**Interfaces:**
- Consumes: `depth: number` and `nextDepth: number` from sequential VIS outline nodes.
- Produces: `VisDepthGuides({ depth, nextDepth })`, a hidden `.vis-depth-guides` container with `.vis-depth-guide`, `.is-terminal`, and `.continues` state classes.

- [ ] **Step 1: Write the failing renderer tests**

Create `tests/vis-depth-guides.test.tsx`:

```tsx
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VisDepthGuides } from "../src/VisDepthGuides";

describe("VisDepthGuides", () => {
  it("renders one hidden lane per depth with only the last lane terminal", () => {
    const html = renderToStaticMarkup(<VisDepthGuides depth={3} nextDepth={2} />);
    expect(html).toContain('class="vis-depth-guides"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('data-guide-count="3"');
    expect(html.match(/class="vis-depth-guide(?: |")/g)).toHaveLength(3);
    expect(html.match(/is-terminal/g)).toHaveLength(1);
  });

  it("continues only lanes that are present in the following row", () => {
    const html = renderToStaticMarkup(<VisDepthGuides depth={4} nextDepth={2} />);
    expect(html).toContain('data-guide-depth="1" class="vis-depth-guide continues"');
    expect(html).toContain('data-guide-depth="2" class="vis-depth-guide continues"');
    expect(html).toContain('data-guide-depth="3" class="vis-depth-guide"');
    expect(html).toContain('data-guide-depth="4" class="vis-depth-guide is-terminal"');
  });

  it("clamps malformed values to the H3-H6 guide range", () => {
    const html = renderToStaticMarkup(<VisDepthGuides depth={99} nextDepth={-4} />);
    expect(html).toContain('data-guide-count="4"');
    expect(html.match(/class="vis-depth-guide(?: |")/g)).toHaveLength(4);
    expect(html).not.toContain("continues");
  });
});
```

- [ ] **Step 2: Run the tests to verify RED**

Run:

```bash
npx vitest run tests/vis-depth-guides.test.tsx
```

Expected: FAIL because `../src/VisDepthGuides` does not exist.

- [ ] **Step 3: Implement the renderer**

Create `src/VisDepthGuides.tsx`:

```tsx
import React from "react";

function normalizedDepth(value: number, minimum: number) {
  if (!Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.min(4, Math.round(value)));
}

export function VisDepthGuides({ depth, nextDepth }: { depth: number; nextDepth: number }) {
  const guideCount = normalizedDepth(depth, 1);
  const followingDepth = normalizedDepth(nextDepth, 0);
  return (
    <span className="vis-depth-guides" aria-hidden="true" data-guide-count={guideCount}>
      {Array.from({ length: guideCount }, (_, index) => {
        const guideDepth = index + 1;
        const classes = [
          "vis-depth-guide",
          guideDepth === guideCount ? "is-terminal" : "",
          followingDepth >= guideDepth ? "continues" : ""
        ].filter(Boolean).join(" ");
        return <i data-guide-depth={guideDepth} className={classes} key={guideDepth} />;
      })}
    </span>
  );
}
```

- [ ] **Step 4: Run the renderer tests to verify GREEN**

Run:

```bash
npx vitest run tests/vis-depth-guides.test.tsx
```

Expected: 3 tests PASS.

- [ ] **Step 5: Commit the renderer**

```bash
git add src/VisDepthGuides.tsx tests/vis-depth-guides.test.tsx
git commit -m "Add VIS depth guide renderer"
```

### Task 2: Outline integration and hierarchy styling

**Files:**
- Modify: `src/VisOutlineNavigation.tsx:1-3,92-110`
- Modify: `tests/vis-outline-navigation.test.tsx:7-43`
- Modify: `src/styles.css:6064-6148`
- Modify: `tests/ui-refresh.test.ts:405-432`

**Interfaces:**
- Consumes: `VisDepthGuides`, `chapter.children[index + 1]?.depth`, existing node selection callbacks and outline depth values.
- Produces: `.vis-outline-section` rows with a hidden guide grid and a `.vis-outline-copy` content column.

- [ ] **Step 1: Extend the navigation fixture and write failing integration expectations**

Extend the first chapter in `tests/vis-outline-navigation.test.tsx`:

```tsx
const outline = buildVisOutline([
  { id: "document", title: "EMKE Style Reference", headingLevel: 1, ruleType: "brand", content: "Overview" },
  { id: "style", title: "1. Style Essence", headingLevel: 2, ruleType: "brand", content: "Warm minimal" },
  { id: "theme", title: "Theme", headingLevel: 3, ruleType: "general", content: "Build trust" },
  { id: "palette", title: "Palette", headingLevel: 4, ruleType: "color", content: "Warm neutral" },
  { id: "token", title: "Token", headingLevel: 6, ruleType: "token", content: "Sand 50" },
  { id: "voice", title: "Voice", headingLevel: 3, ruleType: "brand", content: "Plain language" },
  { id: "color", title: "2. Color", headingLevel: 2, ruleType: "color", content: "Use teal" }
]);
```

Add this test:

```tsx
it("renders guide groups that follow each H3-H6 row depth", () => {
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

  expect(html.match(/class="vis-depth-guides"/g)).toHaveLength(4);
  expect(html).toContain('data-guide-count="1"');
  expect(html).toContain('data-guide-count="2"');
  expect(html).toContain('data-guide-count="4"');
  expect(html.match(/class="vis-outline-copy"/g)).toHaveLength(4);
  expect(html.match(/aria-hidden="true" data-guide-count=/g)).toHaveLength(4);
});
```

Update the earlier descendant count assertion from `1` to `4`.

- [ ] **Step 2: Replace the old CSS contract with failing depth-guide assertions**

In `tests/ui-refresh.test.ts`, update the VIS hierarchy test:

```ts
const chapterRail = resolveCssDeclarations(stylesSource, ".vis-chapter-sections::before", 1440);
const section = resolveCssDeclarations(stylesSource, ".vis-outline-section", 1440);
const guideGroup = resolveCssDeclarations(stylesSource, ".vis-depth-guides", 1440);
const guide = resolveCssDeclarations(stylesSource, ".vis-depth-guide::before", 1440);
const continuedGuide = resolveCssDeclarations(stylesSource, ".vis-depth-guide.continues::before", 1440);
const terminalElbow = resolveCssDeclarations(stylesSource, ".vis-depth-guide.is-terminal::after", 1440);
const copy = resolveCssDeclarations(stylesSource, ".vis-outline-copy", 1440);
```

Replace the old fixed-rail and `::before` connector expectations with:

```ts
expect(chapterRail.content).toBeUndefined();
expect(section["grid-template-columns"]).toBe("max-content minmax(0, 1fr)");
expect(section["min-height"]).toBe("44px");
expect(guideGroup["grid-auto-columns"]).toBe("10px");
expect(guide.content).toBe('""');
expect(guide.bottom).toBe("50%");
expect(continuedGuide.bottom).toBe("-2px");
expect(terminalElbow.content).toBe('""');
expect(copy["min-width"]).toBe("0");
expect(section["white-space"]).toBe("normal");
expect(selectedSection["box-shadow"]).toBe("none");
```

- [ ] **Step 3: Run the integration contracts to verify RED**

Run:

```bash
npx vitest run tests/vis-outline-navigation.test.tsx tests/ui-refresh.test.ts
```

Expected: FAIL because the outline rows do not render guide groups and CSS still uses the fixed rail.

- [ ] **Step 4: Integrate `VisDepthGuides` into the outline rows**

Add to `src/VisOutlineNavigation.tsx`:

```tsx
import { VisDepthGuides } from "./VisDepthGuides";
```

Replace the child map with an indexed map:

```tsx
{chapter.children.map((node, nodeIndex) => {
  const nextDepth = chapter.children[nodeIndex + 1]?.depth ?? 0;
  return (
    <button
      type="button"
      className="vis-outline-section"
      style={{ "--vis-depth": node.depth } as CSSProperties}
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
```

Do not change document-context rendering or the H2 chapter header.

- [ ] **Step 5: Replace the fixed rail with row-level lane styles**

Replace the final VIS child rules in `src/styles.css` with:

```css
.vis-chapter-sections {
  position: relative;
  display: grid;
  gap: 0;
  padding: var(--space-2) var(--space-1);
  border-top: 1px solid var(--separator);
}

.vis-chapter-sections:empty { display: none; }
.vis-chapter-sections[hidden] { display: none; }

.vis-outline-section {
  position: relative;
  width: 100%;
  min-height: 44px;
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: stretch;
  gap: var(--space-2);
  padding: 0 var(--space-3) 0 var(--space-2);
  color: var(--foreground);
  text-align: left;
  white-space: normal;
  background: transparent;
  border: 1px solid transparent;
  border-radius: calc(var(--section-radius) - var(--space-1));
}

.vis-depth-guides {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 10px;
  align-self: stretch;
}

.vis-depth-guide {
  position: relative;
  width: 10px;
  min-height: 100%;
}

.vis-depth-guide::before {
  content: "";
  position: absolute;
  top: -2px;
  bottom: 50%;
  left: 4px;
  width: 1px;
  background: var(--separator);
}

.vis-depth-guide.continues::before { bottom: -2px; }

.vis-depth-guide.is-terminal::after {
  content: "";
  position: absolute;
  top: 50%;
  left: 4px;
  width: 6px;
  height: 1px;
  background: var(--separator);
}

.vis-outline-copy {
  min-width: 0;
  display: grid;
  align-content: center;
  gap: 2px;
  padding: var(--space-2) 0;
}

.vis-outline-section:hover {
  background: var(--interactive-hover);
  border-color: color-mix(in oklch, var(--border) 72%, transparent);
}

.vis-outline-section[aria-current="true"] {
  background: var(--interactive-selected);
  border-color: var(--border);
  box-shadow: none;
}

.vis-outline-section[aria-current="true"] strong { font-weight: 760; }

.vis-outline-copy > span {
  color: var(--muted);
  font-size: var(--type-meta);
  line-height: 1.25;
  text-transform: uppercase;
}

.vis-outline-copy strong {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: var(--type-label);
  line-height: var(--line-ui);
}
```

Delete `.vis-chapter-sections::before`, `.vis-chapter-sections:empty::before`, and `.vis-outline-section::before` so no fixed or pseudo-element left rail survives the cascade.

- [ ] **Step 6: Run focused tests to verify GREEN**

Run:

```bash
npx vitest run tests/vis-depth-guides.test.tsx tests/vis-outline-navigation.test.tsx tests/vis-display.test.ts tests/ui-refresh.test.ts
```

Expected: all focused tests PASS; outline parsing/search tests remain unchanged.

- [ ] **Step 7: Commit the integrated guide system**

```bash
git add src/VisOutlineNavigation.tsx src/styles.css tests/vis-outline-navigation.test.tsx tests/ui-refresh.test.ts
git commit -m "Render VIS rails by hierarchy depth"
```

### Task 3: Full verification and VIS browser acceptance

**Files:**
- Verify: all files changed in Tasks 1-2

**Interfaces:**
- Consumes: completed per-row guide renderer and styles.
- Produces: automated, build, React Doctor, and browser evidence for H3-H6 depth, selection, search, themes, and narrow layouts.

- [ ] **Step 1: Run the complete automated suite**

```bash
npm test
```

Expected: all test files PASS.

- [ ] **Step 2: Run the production build**

```bash
npm run build
```

Expected: Vite completes successfully with no TypeScript or CSS build error.

- [ ] **Step 3: Run React Doctor**

```bash
npx -y react-doctor@latest . --verbose
```

Expected: no new finding points to `VisDepthGuides.tsx` or `VisOutlineNavigation.tsx`; pre-existing findings are recorded separately.

- [ ] **Step 4: Verify desktop VIS hierarchy in the in-app Browser at `1440×900`**

Open `http://localhost:5173/`, enter the VIS source page, expand chapters containing H3-H6 content, and confirm:

1. The old fixed left rail is absent.
2. H3 renders one lane, H4 two lanes, H5 three lanes, and H6 four lanes.
3. Vertical segments continue through following descendants and stop when the next row climbs above that depth.
4. Every row’s final lane has a short elbow toward its title.
5. Selected rows retain neutral background/border styling with no blue left edge.
6. Search results and chapter expansion still reveal the correct rows.
7. Repeat in light and dark themes; console has zero new error or warning entries.

- [ ] **Step 5: Verify narrow VIS hierarchy in the in-app Browser at `390×844`**

Confirm the directory has no horizontal overflow, H6 titles retain readable width and two-line wrapping, guide lanes do not overlap text, and selection remains visible without a blue edge.

- [ ] **Step 6: Confirm a clean implementation state**

Run:

```bash
git status --short
```

Expected: no uncommitted files remain from the VIS depth-guide implementation.
