# VIS Outline and Preference Controls Refinement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refine the VIS outline into a guided document tree without a blue selection rail, and make language and theme controls use consistent icon-button styling.

**Architecture:** Keep the existing VIS outline data model and state flow unchanged. Extract a pure language-control renderer for behavior-level tests, share one preference-switcher style contract with the existing theme control, and express VIS depth through CSS guide rails driven by the existing `--vis-depth` property.

**Tech Stack:** React 19, TypeScript, Vite, Vitest, server-side React markup tests, CSS cascade contract tests, Lucide icons, in-app Browser QA.

## Global Constraints

- Keep light mode as the default and retain explicit light/dark selection with persisted preference.
- Keep language state, language persistence, VIS parsing, VIS search, chapter expansion, and selected-section behavior unchanged.
- Language icons are exactly `中` and `A`; theme icons remain Sun and Moon.
- Selected VIS rows must not use a left blue border, inset blue shadow, or indentation change.
- Do not change the main sidebar width, API routes, storage keys, or review workflow information architecture.
- Preserve 40px desktop control size and at least 44px mobile tap height.

---

### Task 1: Unified Language and Theme Icon Controls

**Files:**
- Create: `src/LanguageSwitcherControl.tsx`
- Create: `tests/language-switcher.test.tsx`
- Modify: `src/ThemeSwitcher.tsx`
- Modify: `src/main.tsx:160-175, 701-709`
- Modify: `src/styles.css:5809-5870`
- Modify: `tests/theme-switcher.test.tsx`
- Modify: `tests/ui-refresh.test.ts:340-370`

**Interfaces:**
- Consumes: `Language = "zh" | "en"` from `src/shared/i18n.ts`.
- Produces: `LanguageSwitcherControl({ language, labels, onLanguageChange })`, where `labels` is `{ group: string; zh: string; en: string }`.
- Produces: shared CSS contract `.preference-switcher` for both language and theme controls.

- [ ] **Step 1: Write the failing language-control and shared-style tests**

Create `tests/language-switcher.test.tsx`:

```tsx
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LanguageSwitcherControl } from "../src/LanguageSwitcherControl";

describe("LanguageSwitcherControl", () => {
  it("renders compact language glyphs with explicit accessible names", () => {
    const html = renderToStaticMarkup(
      <LanguageSwitcherControl
        language="zh"
        labels={{ group: "Language", zh: "Chinese language", en: "English language" }}
        onLanguageChange={() => undefined}
      />
    );

    expect(html).toContain('class="preference-switcher language-switcher"');
    expect(html).toContain('aria-label="Chinese language" aria-pressed="true"');
    expect(html).toContain('aria-label="English language" aria-pressed="false"');
    expect(html).toContain('<span aria-hidden="true">中</span>');
    expect(html).toContain('<span aria-hidden="true">A</span>');
    expect(html).not.toContain(">中文<");
    expect(html).not.toContain(">EN<");
  });
});
```

Extend `tests/theme-switcher.test.tsx`:

```tsx
expect(html).toContain('class="preference-switcher theme-switcher"');
```

Extend the semantic-theme test in `tests/ui-refresh.test.ts`:

```ts
const sidebarPreferences = resolveCssDeclarations(stylesSource, ".sidebar-preferences", 1440);
const preferenceSwitcher = resolveCssDeclarations(stylesSource, ".preference-switcher", 1440);
const preferenceButton = resolveCssDeclarations(stylesSource, ".preference-switcher button", 1440);
const selectedPreference = resolveCssDeclarations(stylesSource, ".preference-switcher button.active", 1440);

expect(sidebarPreferences["grid-template-columns"]).toBe("1fr");
expect(preferenceSwitcher["grid-template-columns"]).toBe("repeat(2, 40px)");
expect(preferenceButton["min-width"]).toBe("40px");
expect(preferenceButton["min-height"]).toBe("40px");
expect(selectedPreference.background).toBe("var(--foreground)");
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run:

```bash
npm test -- tests/language-switcher.test.tsx tests/theme-switcher.test.tsx tests/ui-refresh.test.ts
```

Expected: FAIL because `LanguageSwitcherControl.tsx` does not exist, `ThemeSwitcher` lacks the shared class, and the sidebar still uses two unequal columns.

- [ ] **Step 3: Implement the pure language control and shared preference classes**

Create `src/LanguageSwitcherControl.tsx`:

```tsx
import React from "react";
import type { Language } from "./shared/i18n";

type LanguageSwitcherLabels = {
  group: string;
  zh: string;
  en: string;
};

export function LanguageSwitcherControl({
  language,
  labels,
  onLanguageChange
}: {
  language: Language;
  labels: LanguageSwitcherLabels;
  onLanguageChange: (language: Language) => void;
}) {
  return (
    <div className="preference-switcher language-switcher" aria-label={labels.group}>
      <button type="button" className={language === "zh" ? "active" : ""} aria-label={labels.zh} aria-pressed={language === "zh"} onClick={() => onLanguageChange("zh")}>
        <span aria-hidden="true">中</span>
      </button>
      <button type="button" className={language === "en" ? "active" : ""} aria-label={labels.en} aria-pressed={language === "en"} onClick={() => onLanguageChange("en")}>
        <span aria-hidden="true">A</span>
      </button>
    </div>
  );
}
```

Update `ThemeSwitcher.tsx`:

```tsx
<div className="preference-switcher theme-switcher" aria-label={labels.group}>
```

Import the control in `main.tsx`, add Chinese translations, and keep the context wrapper:

```tsx
import { LanguageSwitcherControl } from "./LanguageSwitcherControl";

"Language": "界面语言",
"Chinese language": "中文界面",
"English language": "英文界面",

function LanguageSwitcher() {
  const { language, setLanguage, t } = useI18n();
  return (
    <LanguageSwitcherControl
      language={language}
      labels={{ group: t("Language"), zh: t("Chinese language"), en: t("English language") }}
      onLanguageChange={setLanguage}
    />
  );
}
```

Replace the final preference CSS with one shared contract:

```css
.sidebar-preferences {
  display: grid;
  grid-template-columns: 1fr;
  justify-items: start;
  gap: var(--space-2);
}

.preference-switcher {
  display: grid;
  grid-template-columns: repeat(2, 40px);
  gap: 4px;
  width: max-content;
  padding: 4px;
  background: var(--surface-secondary);
  border: 1px solid var(--border);
  border-radius: calc(var(--radius) + .5rem);
}

.preference-switcher button {
  min-width: 40px;
  min-height: 40px;
  display: inline-grid;
  place-items: center;
  padding: 0;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: calc(var(--field-radius) - 5px);
}

.preference-switcher button:hover {
  color: var(--foreground);
  background: var(--interactive-hover);
}

.preference-switcher button.active {
  color: var(--background);
  background: var(--foreground);
}

.language-switcher button span {
  font-size: 15px;
  font-weight: 760;
  line-height: 1;
}
```

Keep mobile buttons at a 44px tap height:

```css
@media (max-width: 760px) {
  .mobile-account .preference-switcher {
    grid-template-columns: repeat(2, 40px);
    padding: 2px;
  }

  .preference-switcher button {
    min-height: 44px;
  }
}
```

- [ ] **Step 4: Run focused tests and verify GREEN**

Run:

```bash
npm test -- tests/language-switcher.test.tsx tests/theme-switcher.test.tsx tests/ui-refresh.test.ts
```

Expected: all focused test files pass.

- [ ] **Step 5: Commit the preference-control change**

```bash
git add src/LanguageSwitcherControl.tsx src/ThemeSwitcher.tsx src/main.tsx src/styles.css tests/language-switcher.test.tsx tests/theme-switcher.test.tsx tests/ui-refresh.test.ts
git commit -m "Refine language and theme preference controls"
```

---

### Task 2: Guided VIS Document Tree

**Files:**
- Modify: `src/styles.css:5914-6055`
- Modify: `tests/ui-refresh.test.ts:370-395`

**Interfaces:**
- Consumes: `--vis-depth: number` already emitted by `VisOutlineNavigation`.
- Produces: a continuous chapter section rail, depth-aware connector offsets, and a border-based selected state without an accent rail.

- [ ] **Step 1: Write the failing VIS hierarchy style test**

Extend the VIS hierarchy test in `tests/ui-refresh.test.ts`:

```ts
const chapterSections = resolveCssDeclarations(stylesSource, ".vis-chapter-sections", 1440);
const chapterRail = resolveCssDeclarations(stylesSource, ".vis-chapter-sections::before", 1440);
const sectionConnector = resolveCssDeclarations(stylesSource, ".vis-outline-section::before", 1440);

expect(chapterSections.position).toBe("relative");
expect(chapterRail.content).toBe('""');
expect(chapterRail.width).toBe("1px");
expect(section.position).toBe("relative");
expect(section["padding-left"]).toContain("(var(--vis-depth) - 1) * 10px");
expect(sectionConnector.content).toBe('""');
expect(selectedSection.background).toBe("var(--interactive-selected)");
expect(selectedSection["border-color"]).toBe("var(--border)");
expect(selectedSection["box-shadow"]).toBe("none");
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
npm test -- tests/ui-refresh.test.ts
```

Expected: FAIL because the current section container has no guide rail and the selected row still uses `inset 3px 0 0 var(--accent)`.

- [ ] **Step 3: Implement the continuous guide rail and neutral selection**

Replace the final VIS child-section rules in `src/styles.css`:

```css
.vis-chapter-sections {
  position: relative;
  display: grid;
  gap: 2px;
  padding: var(--space-2) var(--space-1) var(--space-2) 24px;
  border-top: 1px solid var(--separator);
}

.vis-chapter-sections::before {
  content: "";
  position: absolute;
  top: var(--space-2);
  bottom: var(--space-2);
  left: 14px;
  width: 1px;
  background: var(--separator);
}

.vis-chapter-sections:empty {
  display: none;
}

.vis-chapter-sections:empty::before {
  content: none;
}

.vis-outline-section {
  position: relative;
  width: 100%;
  min-height: 44px;
  display: grid;
  gap: 2px;
  padding: var(--space-2) var(--space-3) var(--space-2) calc(var(--space-3) + (var(--vis-depth) - 1) * 10px);
  color: var(--foreground);
  text-align: left;
  white-space: normal;
  background: transparent;
  border: 1px solid transparent;
  border-radius: calc(var(--section-radius) - var(--space-1));
}

.vis-outline-section::before {
  content: "";
  position: absolute;
  top: 50%;
  left: calc(-10px + (var(--vis-depth) - 1) * 10px);
  width: 10px;
  height: 1px;
  background: var(--separator);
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

.vis-outline-section[aria-current="true"] strong {
  font-weight: 760;
}
```

- [ ] **Step 4: Run the focused test and verify GREEN**

Run:

```bash
npm test -- tests/ui-refresh.test.ts
```

Expected: the VIS hierarchy style contract passes.

- [ ] **Step 5: Commit the VIS tree refinement**

```bash
git add src/styles.css tests/ui-refresh.test.ts
git commit -m "Refine VIS outline hierarchy styling"
```

---

### Task 3: Full Regression and Rendered Acceptance

**Files:**
- Verify only; modify earlier task files only if a check exposes a regression.

**Interfaces:**
- Consumes: completed preference-control and VIS-tree changes.
- Produces: automated, build, static-health, and rendered acceptance evidence.

- [ ] **Step 1: Run the full automated suite**

```bash
npm test
```

Expected: all test files and tests pass with zero failures.

- [ ] **Step 2: Run the production build**

```bash
npm run build
```

Expected: Vite exits successfully and writes the production bundle.

- [ ] **Step 3: Run changed-scope React Doctor**

```bash
npx -y react-doctor@latest . --verbose --diff
```

Expected: no new bug, accessibility, or performance diagnostics from this refinement; compare any remaining findings with the existing branch baseline.

- [ ] **Step 4: Verify desktop light and dark VIS in the in-app Browser**

Flow under test:

```text
http://localhost:5173/ -> sign in as Designer -> open VIS source -> expand a chapter -> select a nested section -> switch light/dark -> selected section remains readable without a blue left rail
```

Check:

- URL and title identify EMKE Design Review.
- The outline renders meaningful chapter and child content.
- Child depth uses guide rails and short connectors.
- Selected rows use neutral background and border only.
- Theme selection updates `document.documentElement.dataset.theme`.
- Browser error/warn logs contain no relevant application diagnostics.

- [ ] **Step 5: Verify sidebar and narrow viewport controls**

Flow under test:

```text
desktop sidebar -> choose 中/A -> choose Sun/Moon -> reload -> controls remain uncompressed and preferences persist
```

Then set a narrow viewport and confirm:

- Both preference groups retain equal button dimensions.
- The outline and sidebar/header have no horizontal overflow.
- Buttons keep at least 44px mobile tap height.

- [ ] **Step 6: Inspect the final diff and commit any verification-driven correction**

```bash
git diff --check
git status --short --branch
git diff --stat main...HEAD
```

Expected: no whitespace errors and no unintended files.
