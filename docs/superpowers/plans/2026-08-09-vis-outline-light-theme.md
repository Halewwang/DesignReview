# VIS Outline and Light Theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the flat VIS section list with a searchable Markdown hierarchy and make a persistent white interface the application default while retaining dark mode.

**Architecture:** Add pure theme-preference and VIS-outline helpers under `src/shared`, then connect them to the existing `App`, `Shell`, and `VisPage` components in `src/main.tsx`. Keep the application as the current Vite + React SPA, use root theme attributes plus semantic CSS variables, and preserve every API, permission, VIS parsing, and AI-review contract.

**Tech Stack:** React 19, TypeScript 5.8, Vite 8, Vitest 4, CSS custom properties, Lucide React icons, browser-based visual QA

## Global Constraints

- Default to `light` when no valid theme preference exists; retain `dark` as an explicit persistent choice.
- Do not use operating-system theme preference as the default.
- Do not add routes, backend state, dependencies, VIS categories, or a second Markdown source of truth.
- Preserve source order, source content, `headingLevel`, role permissions, bilingual behavior, API contracts, and AI-source semantics.
- Use semantic buttons, `aria-expanded`, `aria-controls`, selected/current state, visible focus, and existing reduced-motion behavior.
- Keep unrelated dirty files in `server/db.ts`, `server/index.ts`, and `tests/api-storage.test.ts` untouched.

---

## File Structure

- Create `src/shared/theme.ts`: theme type, normalization, safe storage read/write, and root-element synchronization.
- Create `tests/theme.test.ts`: theme default, invalid value, persistence, storage failure, and root synchronization tests.
- Modify `src/shared/visDisplay.ts`: typed outline construction, filtering, matching count, and node lookup.
- Modify `tests/vis-display.test.ts`: hierarchy, introduction, skipped levels, duplicate IDs, search context, and node lookup tests.
- Modify `src/main.tsx`: theme state/control wiring, translated labels, hierarchical VIS navigation, breadcrumbs, and expansion behavior.
- Modify `src/styles.css`: semantic light/dark tokens, theme control styling, full light-interface compatibility, and responsive VIS outline styling.
- Modify `tests/ui-refresh.test.ts`: structural contracts for theme controls, root theme wiring, and VIS outline accessibility.
- Modify `tests/operations-ui.test.ts`: preserve administrator-only mutation controls while updating the read-only VIS navigation contract.

---

### Task 1: Theme Preference Contract

**Files:**
- Create: `src/shared/theme.ts`
- Create: `tests/theme.test.ts`

**Interfaces:**
- Produces: `Theme = "light" | "dark"`
- Produces: `themeStorageKey = "emke-theme:v1"`
- Produces: `normalizeStoredTheme(value: unknown): Theme`
- Produces: `readStoredTheme(storage: Pick<Storage, "getItem">): Theme`
- Produces: `persistTheme(storage: Pick<Storage, "setItem">, theme: Theme): void`
- Produces: `applyTheme(root: Pick<HTMLElement, "classList" | "setAttribute">, theme: Theme): void`

- [ ] **Step 1: Write failing theme tests**

```ts
import { describe, expect, it, vi } from "vitest";
import { applyTheme, normalizeStoredTheme, persistTheme, readStoredTheme, themeStorageKey } from "../src/shared/theme";

describe("theme preference", () => {
  it("defaults invalid or missing values to light", () => {
    expect(normalizeStoredTheme(undefined)).toBe("light");
    expect(normalizeStoredTheme("system")).toBe("light");
    expect(normalizeStoredTheme("dark")).toBe("dark");
  });

  it("reads and persists the explicit theme safely", () => {
    const getItem = vi.fn(() => "dark");
    const setItem = vi.fn();
    expect(readStoredTheme({ getItem })).toBe("dark");
    persistTheme({ setItem }, "light");
    expect(setItem).toHaveBeenCalledWith(themeStorageKey, "light");
  });

  it("falls back to light when storage access throws", () => {
    expect(readStoredTheme({ getItem: () => { throw new Error("denied"); } })).toBe("light");
    expect(() => persistTheme({ setItem: () => { throw new Error("denied"); } }, "dark")).not.toThrow();
  });

  it("replaces root theme classes and data attribute", () => {
    const classes = new Set(["dark"]);
    const root = {
      classList: {
        add: (value: string) => classes.add(value),
        remove: (...values: string[]) => values.forEach((value) => classes.delete(value))
      },
      setAttribute: vi.fn()
    };
    applyTheme(root as never, "light");
    expect([...classes]).toEqual(["light"]);
    expect(root.setAttribute).toHaveBeenCalledWith("data-theme", "light");
  });
});
```

- [ ] **Step 2: Run the theme test to verify RED**

Run: `npm test -- tests/theme.test.ts`

Expected: FAIL because `src/shared/theme.ts` does not exist.

- [ ] **Step 3: Implement the minimal theme helper**

```ts
export type Theme = "light" | "dark";
export const themeStorageKey = "emke-theme:v1";

export function normalizeStoredTheme(value: unknown): Theme {
  return value === "dark" ? "dark" : "light";
}

export function readStoredTheme(storage: Pick<Storage, "getItem">): Theme {
  try { return normalizeStoredTheme(storage.getItem(themeStorageKey)); }
  catch { return "light"; }
}

export function persistTheme(storage: Pick<Storage, "setItem">, theme: Theme) {
  try { storage.setItem(themeStorageKey, theme); } catch { /* preference remains in memory */ }
}

export function applyTheme(root: Pick<HTMLElement, "classList" | "setAttribute">, theme: Theme) {
  root.classList.remove("light", "dark");
  root.classList.add(theme);
  root.setAttribute("data-theme", theme);
}
```

- [ ] **Step 4: Run the focused test to verify GREEN**

Run: `npm test -- tests/theme.test.ts`

Expected: 4 tests pass.

- [ ] **Step 5: Commit the theme contract**

```bash
git add src/shared/theme.ts tests/theme.test.ts
git commit -m "Add persistent theme preference contract"
```

---

### Task 2: Application Theme State and Controls

**Files:**
- Modify: `src/main.tsx`
- Modify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: `Theme`, `readStoredTheme`, `persistTheme`, and `applyTheme` from Task 1.
- Produces: `ThemeSwitcher({ theme, onThemeChange }: { theme: Theme; onThemeChange: (theme: Theme) => void })`.
- Changes: `AccessScreen` and `Shell` receive `theme` and `onThemeChange` props.

- [ ] **Step 1: Add failing structural tests**

Add a test that requires:

```ts
expect(mainSource).toContain('const [theme, setTheme] = useState<Theme>(() => readStoredTheme(localStorage));');
expect(mainSource).toContain("applyTheme(document.documentElement, theme);");
expect(mainSource).toContain("persistTheme(localStorage, theme);");
expect(mainSource).toContain("function ThemeSwitcher");
expect(mainSource).toMatch(/function AccessScreen[\s\S]*?<ThemeSwitcher theme=\{theme\}/);
expect(shell).toContain("<ThemeSwitcher theme={theme} onThemeChange={onThemeChange} />");
expect(mainSource).toContain('aria-label={t("Appearance")}');
expect(mainSource).toContain('aria-pressed={theme === "light"}');
expect(mainSource).toContain('aria-pressed={theme === "dark"}');
```

- [ ] **Step 2: Run the structural test to verify RED**

Run: `npm test -- tests/ui-refresh.test.ts`

Expected: FAIL because the app still forces the root to dark and has no `ThemeSwitcher`.

- [ ] **Step 3: Wire theme state through the application shell**

In `App`:

```tsx
const [theme, setTheme] = useState<Theme>(() => readStoredTheme(localStorage));

useEffect(() => {
  applyTheme(document.documentElement, theme);
  persistTheme(localStorage, theme);
}, [theme]);
```

Remove the existing mount effect that unconditionally adds `dark`. Pass `theme` and `setTheme` into `AccessScreen` and `Shell`.

Add `Sun` and `Moon` imports from the existing Lucide ESM package and implement:

```tsx
function ThemeSwitcher({ theme, onThemeChange }: { theme: Theme; onThemeChange: (theme: Theme) => void }) {
  const { t } = useI18n();
  return (
    <div className="theme-switcher" aria-label={t("Appearance")}>
      <button type="button" aria-label={t("Light theme")} aria-pressed={theme === "light"} className={theme === "light" ? "active" : ""} onClick={() => onThemeChange("light")}><Sun size={15} /></button>
      <button type="button" aria-label={t("Dark theme")} aria-pressed={theme === "dark"} className={theme === "dark" ? "active" : ""} onClick={() => onThemeChange("dark")}><Moon size={15} /></button>
    </div>
  );
}
```

Add Chinese translations for `Appearance`, `Light theme`, and `Dark theme`. Place the control beside `LanguageSwitcher` in the login card, desktop sidebar footer, and mobile account area.

- [ ] **Step 4: Run focused theme and structural tests**

Run: `npm test -- tests/theme.test.ts tests/ui-refresh.test.ts`

Expected: both files pass.

- [ ] **Step 5: Commit application theme wiring**

```bash
git add src/main.tsx tests/ui-refresh.test.ts
git commit -m "Add accessible light and dark theme controls"
```

---

### Task 3: Application-Wide Light Theme Styling

**Files:**
- Modify: `src/styles.css`
- Modify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: root `.light`, `.dark`, and `[data-theme]` attributes from Task 2.
- Produces: semantic tokens for canvas, sidebar, surfaces, fields, text, borders, interactive states, image overlays, and code surfaces.

- [ ] **Step 1: Add failing CSS contract tests**

Require light tokens and theme-neutral shared surfaces:

```ts
expect(stylesSource).toMatch(/:root,[\s\S]*?--background:\s*oklch\(97\.02%/);
expect(stylesSource).toContain("background: var(--color-app-canvas)");
expect(stylesSource).toMatch(/\.access-page\s*\{[\s\S]*?background:\s*var\(--color-app-canvas\)/);
expect(stylesSource).toMatch(/\.access-card\s*\{[\s\S]*?background:\s*var\(--surface\)/);
expect(stylesSource).toMatch(/\.upload-box textarea\s*\{[\s\S]*?background:\s*var\(--field-background\)/);
expect(stylesSource).toMatch(/\.file-picker\s*\{[\s\S]*?background:\s*var\(--surface-secondary\)/);
expect(stylesSource).toMatch(/\.theme-switcher button\.active\s*\{[\s\S]*?background:\s*var\(--foreground\)/);
```

Also assert that final shared rules for `body`, `.app-shell`, `.sidebar`, `.panel`, inputs, task surfaces, settings, VIS, disclosures, and logs use semantic variables rather than unconditional `#000`, `#050505`, `#101012`, `#fff`, or `rgba(255,255,255,...)` backgrounds/borders.

- [ ] **Step 2: Run CSS tests to verify RED**

Run: `npm test -- tests/ui-refresh.test.ts`

Expected: FAIL on body, access screen, editor, and control surfaces that are still hard-coded for dark mode.

- [ ] **Step 3: Normalize light and dark tokens**

Keep the existing light variables as the default root contract. Add or normalize tokens needed by shared components, including:

```css
:root,
.light,
[data-theme="light"] {
  color-scheme: light;
  --canvas-strong: #f7f7f5;
  --surface-inverse: #171717;
  --surface-inverse-foreground: #ffffff;
  --interactive-hover: color-mix(in oklch, var(--foreground) 7%, transparent);
  --interactive-selected: color-mix(in oklch, var(--accent) 18%, var(--surface));
  --shadow-color: rgb(35 24 21 / 8%);
}

.dark,
[data-theme="dark"] {
  --canvas-strong: #050505;
  --surface-inverse: #f7f7f7;
  --surface-inverse-foreground: #080808;
  --interactive-hover: color-mix(in oklch, var(--foreground) 10%, transparent);
  --interactive-selected: color-mix(in oklch, var(--accent) 18%, var(--surface));
  --shadow-color: rgb(0 0 0 / 28%);
}
```

Refactor the effective cascade for the application shell and visible pages to semantic variables. Retain theme-scoped hard colors only for artwork overlays, semantic annotations, and deliberate inverse controls.

Style `.theme-switcher` as the same compact segmented-control family as `.language-switcher`, with 40-pixel desktop controls and 44-pixel mobile targets.

- [ ] **Step 4: Run CSS contracts and production build**

Run: `npm test -- tests/ui-refresh.test.ts && npm run build`

Expected: tests pass and Vite exits 0.

- [ ] **Step 5: Commit light-theme presentation**

```bash
git add src/styles.css tests/ui-refresh.test.ts
git commit -m "Add application-wide light theme styles"
```

---

### Task 4: VIS Outline Model

**Files:**
- Modify: `src/shared/visDisplay.ts`
- Modify: `tests/vis-display.test.ts`

**Interfaces:**
- Extends: `VisDisplaySection` with `headingLevel?: number`.
- Produces: `VisOutlineNode<T>`, `VisOutlineChapter<T>`, and `VisOutline<T>`.
- Produces: `buildVisOutline<T extends VisDisplaySection>(sections: T[]): VisOutline<T>`.
- Produces: `filterVisOutline<T>(outline: VisOutline<T>, query: string): VisOutline<T>`.
- Produces: `countVisOutlineNodes<T>(outline: VisOutline<T>): number`.
- Produces: `findVisOutlineNode<T>(outline: VisOutline<T>, key: string): { node: VisOutlineNode<T>; chapter: VisOutlineChapter<T> } | undefined`.

- [ ] **Step 1: Replace the simple fixture with failing hierarchy tests**

Use a fixture containing H1, H2, H3, a skipped H5, a second H2, and duplicate IDs. Assert:

```ts
const outline = buildVisOutline(sections);
expect(outline.chapters.map((chapter) => chapter.root?.section.title)).toEqual([
  "EMKE Style Reference",
  "1. Style Essence",
  "2. Brand Positioning"
]);
expect(outline.chapters[1].children.map((node) => [node.section.title, node.depth])).toEqual([
  ["Theme", 1],
  ["Evidence", 3]
]);
expect(new Set(outline.chapters.flatMap((chapter) => [chapter.root, ...chapter.children].filter(Boolean).map((node) => node!.key)).size).toBe(sections.length);
```

Add tests that introduction content before the first H2 remains visible, filtering by a child preserves the parent chapter context, filtering by body text returns one match, clearing the query restores the complete outline, and duplicate source IDs produce distinct display keys.

- [ ] **Step 2: Run VIS helper tests to verify RED**

Run: `npm test -- tests/vis-display.test.ts`

Expected: FAIL because outline exports do not exist and `headingLevel` is not represented.

- [ ] **Step 3: Implement outline construction and filtering**

Use source index to create stable unique keys:

```ts
function displayKey(section: VisDisplaySection, index: number) {
  return `${section.id || "section"}:${index}`;
}
```

Build one document/introduction chapter from H1 or pre-H2 sections, then start a new chapter for each H2. Store H3-H6 entries under the current chapter with `depth = Math.max(1, Math.min(4, headingLevel - 2))`. Filtering keeps chapter root context whenever the root or a descendant matches, while `countVisOutlineNodes` counts actual matching sections rather than synthetic context.

- [ ] **Step 4: Run VIS helper tests to verify GREEN**

Run: `npm test -- tests/vis-display.test.ts`

Expected: all VIS display tests pass.

- [ ] **Step 5: Commit the outline model**

```bash
git add src/shared/visDisplay.ts tests/vis-display.test.ts
git commit -m "Build hierarchical VIS outline model"
```

---

### Task 5: Hierarchical VIS Reader Interface

**Files:**
- Modify: `src/main.tsx`
- Modify: `src/styles.css`
- Modify: `tests/operations-ui.test.ts`
- Modify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: `buildVisOutline`, `filterVisOutline`, `countVisOutlineNodes`, and `findVisOutlineNode` from Task 4.
- Changes: `VisPage` selection state from source `id` to stable display node `key`.
- Produces: chapter disclosure rows, section rows, result count, and selected-section breadcrumb.

- [ ] **Step 1: Add failing VIS interface contracts**

Require the updated `VisPage` source to contain:

```ts
expect(visComponentSource).toContain("const outline = useMemo(() => buildVisOutline(sections), [sections]);");
expect(visComponentSource).toContain("const filteredOutline = useMemo(() => filterVisOutline(outline, query), [outline, query]);");
expect(visComponentSource).toContain('className="vis-outline-chapter"');
expect(visComponentSource).toContain('aria-expanded={chapterExpanded}');
expect(visComponentSource).toContain('aria-controls={`vis-chapter-${chapter.key}`}');
expect(visComponentSource).toContain('className="vis-outline-section"');
expect(visComponentSource).toContain('aria-current={selectedNode?.key === node.key ? "true" : undefined}');
expect(visComponentSource).toContain('className="vis-search-count"');
expect(visComponentSource).toContain('className="vis-breadcrumb"');
```

Preserve the existing administrator mutation branch and full-source disclosure assertions.

- [ ] **Step 2: Run focused UI tests to verify RED**

Run: `npm test -- tests/operations-ui.test.ts tests/ui-refresh.test.ts`

Expected: FAIL because `VisPage` still maps a flat `filteredSections` list.

- [ ] **Step 3: Implement outline selection, expansion, and search**

In `VisPage`:

```tsx
const outline = useMemo(() => buildVisOutline(sections), [sections]);
const filteredOutline = useMemo(() => filterVisOutline(outline, query), [outline, query]);
const [selectedSectionKey, setSelectedSectionKey] = useState("");
const [expandedChapterKeys, setExpandedChapterKeys] = useState<Set<string>>(() => new Set());
```

Derive the selected node from the full outline so a no-result search never clears the reading region. When sections first load, select the first real node and expand its chapter. While `query.trim()` is non-empty, render every matching chapter as expanded; when the query clears, use the stored expansion set.

Render chapter rows with a select action for the chapter's root section and a separate disclosure button. Render descendants with `style={{ "--vis-depth": node.depth } as React.CSSProperties }`. Show `countVisOutlineNodes(filteredOutline)` beside the search label. Render the breadcrumb as file name, chapter title, and selected section title without duplicating equal adjacent labels.

- [ ] **Step 4: Style the hierarchical reader**

Replace the flat `.vis-section-nav button` rules with:

- sticky `.vis-search` and `.vis-search-count`;
- bordered `.vis-outline-chapter` groups;
- `.vis-chapter-heading`, `.vis-chapter-select`, and `.vis-chapter-toggle` controls;
- multi-line `.vis-outline-section` titles with indentation driven by `--vis-depth`;
- selected and hover states that remain legible in both themes;
- a bounded 540-pixel desktop outline scroller;
- a bounded 360-pixel mobile outline followed by the reading region;
- readable `.vis-breadcrumb` and a selected-section content width of approximately 80 characters.

- [ ] **Step 5: Run focused and full tests**

Run: `npm test -- tests/vis-display.test.ts tests/operations-ui.test.ts tests/ui-refresh.test.ts`

Expected: focused tests pass.

Run: `npm test`

Expected: full Vitest suite passes with zero failures.

- [ ] **Step 6: Commit the VIS interface**

```bash
git add src/main.tsx src/styles.css tests/vis-display.test.ts tests/operations-ui.test.ts tests/ui-refresh.test.ts
git commit -m "Replace flat VIS list with chapter outline"
```

---

### Task 6: React, Build, and Rendered QA Gate

**Files:**
- Modify only if verification finds a defect: `src/main.tsx`, `src/styles.css`, or the relevant test file.

**Interfaces:**
- Consumes the completed theme and outline behavior from Tasks 1-5.
- Produces fresh automated, build, React-health, and rendered interaction evidence.

- [ ] **Step 1: Run final automated verification**

Run:

```bash
npm test
npm run build
npx -y react-doctor@latest . --verbose --diff
git diff --check
```

Expected: tests and build exit 0, React Doctor does not report a score regression caused by changed React files, and `git diff --check` is empty.

- [ ] **Step 2: Start the application and define the target flow**

Target flow: `login -> switch light/dark -> refresh -> open VIS -> expand chapter -> select nested section -> search -> clear search -> inspect selected rule`.

Run the existing development command on an available local port and keep it running for browser checks.

- [ ] **Step 3: Verify desktop light mode**

At approximately 1440 × 1000, verify page identity, meaningful DOM, no framework overlay, no relevant console warnings/errors, and capture screenshots for the login screen, dashboard, VIS outline, selected nested rule, and filtered results.

- [ ] **Step 4: Verify persistence and dark compatibility**

Switch to dark, refresh, and verify the dark selection persists. Switch back to light, refresh, and verify light persists. Confirm the login screen, dashboard shell, VIS reader, form fields, panels, disclosures, statuses, and focus states have readable contrast in both modes.

- [ ] **Step 5: Verify mobile behavior**

At approximately 390 × 844, verify the theme switch is reachable in the top bar, all controls meet practical touch targets, the VIS navigation is height-bounded, chapters expand without horizontal overflow, and selected content remains reachable below the outline.

- [ ] **Step 6: Fix only observed P0-P2 defects and repeat the same evidence loop**

For each defect, add or strengthen a failing automated test when the behavior is deterministic, verify RED, implement the smallest fix, verify GREEN, then rerun the exact browser interaction that exposed it.

- [ ] **Step 7: Record final branch state**

Run:

```bash
git status --short
git log --oneline --decorate -6
git diff main...HEAD --stat
```

Expected: only the planned frontend, shared helper, and test files differ from `main`; unrelated original-worktree changes are absent.
