# Login Preferences Popover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the login screen's language and light/dark controls into a lower-left gear popover while preserving preference persistence and the authenticated account-settings experience.

**Architecture:** Add a dedicated unauthenticated `AccessPreferences` controller and `AccessPreferencesPanel` view. They reuse `LanguageSwitcherControl`, `ThemeSwitcher`, and the existing anchored overlay hook, while `AccessScreen` obtains language from `useI18n` and keeps theme state wired through its current props. Existing account settings remain unchanged.

**Tech Stack:** React 19, TypeScript 5.8, Lucide React, CSS custom properties, Vitest 4, Happy DOM, Vite 8

## Global Constraints

- The login popover contains only Language and Appearance controls.
- Do not render user identity, role switching, logout, or other authenticated actions in the login popover.
- Remove the current controls from the login card without leaving an empty row or spacer.
- Use a fixed lower-left gear trigger with a minimum 44-by-44-pixel target and safe-area offsets.
- Reuse the existing overlay behaviors: first-control focus, outside-pointer dismissal, Escape dismissal, position clamping, and trigger-focus restoration.
- Keep language and theme changes immediate and persisted through the existing application state and local-storage effects.
- Preserve `AccountSettingsPanel` and authenticated account-settings behavior.
- Do not change authentication, roles, sessions, database code, or API behavior.

---

## File map

- Create `src/AccessPreferencesPanel.tsx`: presentational unauthenticated preferences dialog with localized header, language row, appearance row, and close action.
- Create `src/AccessPreferences.tsx`: fixed gear trigger, open state, backdrop, anchored-overlay lifecycle, and panel composition.
- Modify `src/main.tsx`: localized copy, `AccessScreen` integration, and removal of the old in-card controls/helper.
- Modify `src/styles.css`: fixed trigger, login-panel title, safe-area spacing, and removal of obsolete `.access-language` rules.
- Create `tests/access-preferences.test.tsx`: component behavior, scope, focus, dismissal, and callback coverage.
- Create `tests/access-screen.test.tsx`: real `App` login rendering and preference-placement integration behavior.
- Modify `tests/ui-refresh.test.ts`: final responsive CSS contracts.

### Task 1: Build the reusable login preferences surface

**Files:**
- Create: `src/AccessPreferencesPanel.tsx`
- Create: `src/AccessPreferences.tsx`
- Test: `tests/access-preferences.test.tsx`

**Interfaces:**
- Consumes: `Language`, `Theme`, `LanguageSwitcherControl`, `ThemeSwitcher`, and `useAccountSettingsOverlay(open, onOpenChange)`.
- Produces: `AccessPreferencesLabels`, `AccessPreferencesPanel`, and `AccessPreferences`.
- `AccessPreferences` props: `{ language: Language; theme: Theme; labels: AccessPreferencesLabels; onLanguageChange(language: Language): void; onThemeChange(theme: Theme): void }`.

- [ ] **Step 1: Write the failing component tests**

Create `tests/access-preferences.test.tsx` with an interactive harness:

```tsx
/** @vitest-environment happy-dom */
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessPreferences } from "../src/AccessPreferences";
import type { Language } from "../src/shared/i18n";
import type { Theme } from "../src/shared/theme";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const labels = {
  dialog: "Preferences",
  open: "Open preferences",
  close: "Close preferences",
  language: "Language",
  zh: "Chinese language",
  en: "English language",
  appearance: "Appearance",
  light: "Light theme",
  dark: "Dark theme"
};

let root: Root | null = null;

function Harness({ onLanguage = vi.fn(), onTheme = vi.fn() }: {
  onLanguage?: (language: Language) => void;
  onTheme?: (theme: Theme) => void;
}) {
  const [language, setLanguage] = useState<Language>("zh");
  const [theme, setTheme] = useState<Theme>("light");
  return (
    <AccessPreferences
      language={language}
      theme={theme}
      labels={labels}
      onLanguageChange={(next) => { setLanguage(next); onLanguage(next); }}
      onThemeChange={(next) => { setTheme(next); onTheme(next); }}
    />
  );
}

async function renderHarness(props: Parameters<typeof Harness>[0] = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness {...props} />));
  return host;
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("AccessPreferences", () => {
  it("opens a login-only preferences panel and forwards both preference changes", async () => {
    const onLanguage = vi.fn();
    const onTheme = vi.fn();
    const host = await renderHarness({ onLanguage, onTheme });
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Open preferences"]')!;

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe("Preferences");
    expect(dialog.classList.contains("account-settings-panel")).toBe(true);
    expect(dialog.classList.contains("access-preferences-panel")).toBe(true);
    expect(dialog.textContent).toContain("Language");
    expect(dialog.textContent).toContain("Appearance");
    expect(dialog.textContent).not.toContain("Switch role");
    expect(dialog.textContent).not.toContain("Log out");

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="English language"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Dark theme"]')!.click());

    expect(onLanguage).toHaveBeenCalledWith("en");
    expect(onTheme).toHaveBeenCalledWith("dark");
    expect(host.querySelector('[aria-label="English language"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector('[aria-label="Dark theme"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("closes with Escape and restores focus to the gear trigger", async () => {
    const host = await renderHarness();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Open preferences"]')!;
    await act(async () => trigger.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close preferences");

    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes from the close button and an outside pointer event", async () => {
    const host = await renderHarness();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Open preferences"]')!;
    await act(async () => trigger.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close preferences"]')!.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => trigger.click());
    await act(async () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});
```

- [ ] **Step 2: Run the new test to verify it fails**

Run:

```bash
npx vitest run tests/access-preferences.test.tsx --reporter=verbose
```

Expected: FAIL because `../src/AccessPreferences` does not exist.

- [ ] **Step 3: Implement the presentational panel**

Create `src/AccessPreferencesPanel.tsx`:

```tsx
import React, { type Ref } from "react";
import X from "lucide-react/dist/esm/icons/x.mjs";
import { LanguageSwitcherControl } from "./LanguageSwitcherControl";
import { ThemeSwitcher } from "./ThemeSwitcher";
import type { Language } from "./shared/i18n";
import type { Theme } from "./shared/theme";

export type AccessPreferencesLabels = {
  dialog: string;
  open: string;
  close: string;
  language: string;
  zh: string;
  en: string;
  appearance: string;
  light: string;
  dark: string;
};

export function AccessPreferencesPanel({
  id, panelRef, language, theme, labels, onLanguageChange, onThemeChange, onClose
}: {
  id: string;
  panelRef: Ref<HTMLElement>;
  language: Language;
  theme: Theme;
  labels: AccessPreferencesLabels;
  onLanguageChange: (language: Language) => void;
  onThemeChange: (theme: Theme) => void;
  onClose: () => void;
}) {
  return (
    <section className="account-settings-panel access-preferences-panel" id={id} ref={panelRef} role="dialog" aria-label={labels.dialog}>
      <header className="account-settings-header">
        <strong className="access-preferences-title">{labels.dialog}</strong>
        <button className="account-settings-close" type="button" aria-label={labels.close} onClick={onClose}>
          <X aria-hidden="true" size={16} />
        </button>
      </header>
      <div className="account-settings-preference">
        <span>{labels.language}</span>
        <LanguageSwitcherControl
          language={language}
          labels={{ group: labels.language, zh: labels.zh, en: labels.en }}
          onLanguageChange={onLanguageChange}
        />
      </div>
      <div className="account-settings-preference">
        <span>{labels.appearance}</span>
        <ThemeSwitcher
          theme={theme}
          labels={{ group: labels.appearance, light: labels.light, dark: labels.dark }}
          onThemeChange={onThemeChange}
        />
      </div>
    </section>
  );
}
```

- [ ] **Step 4: Implement the trigger and overlay controller**

Create `src/AccessPreferences.tsx`:

```tsx
import React, { useState } from "react";
import Settings from "lucide-react/dist/esm/icons/settings.mjs";
import { AccessPreferencesPanel, type AccessPreferencesLabels } from "./AccessPreferencesPanel";
import type { Language } from "./shared/i18n";
import type { Theme } from "./shared/theme";
import { useAccountSettingsOverlay } from "./useAccountSettingsOverlay";

export function AccessPreferences({ language, theme, labels, onLanguageChange, onThemeChange }: {
  language: Language;
  theme: Theme;
  labels: AccessPreferencesLabels;
  onLanguageChange: (language: Language) => void;
  onThemeChange: (theme: Theme) => void;
}) {
  const [open, setOpen] = useState(false);
  const overlay = useAccountSettingsOverlay(open, setOpen);
  const panelId = "access-preferences-panel";

  return (
    <>
      <button
        ref={overlay.desktopTriggerRef}
        className="access-preferences-trigger"
        type="button"
        aria-label={labels.open}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={(event) => overlay.toggleFrom(event.currentTarget)}
      >
        <Settings aria-hidden="true" size={18} />
      </button>
      {open ? (
        <>
          <div className="account-settings-backdrop" aria-hidden="true" />
          <AccessPreferencesPanel
            id={panelId}
            panelRef={overlay.panelRef}
            language={language}
            theme={theme}
            labels={labels}
            onLanguageChange={onLanguageChange}
            onThemeChange={onThemeChange}
            onClose={() => overlay.close()}
          />
        </>
      ) : null}
    </>
  );
}
```

- [ ] **Step 5: Run the component and existing overlay tests**

Run:

```bash
npx vitest run tests/access-preferences.test.tsx tests/account-settings-overlay.test.tsx tests/account-settings-panel.test.tsx --reporter=verbose
```

Expected: all tests PASS; authenticated panel tests remain unchanged.

- [ ] **Step 6: Commit the component slice**

```bash
git add src/AccessPreferences.tsx src/AccessPreferencesPanel.tsx tests/access-preferences.test.tsx
git commit -m "Add login preferences popover"
```

### Task 2: Integrate preferences into the login screen

**Files:**
- Modify: `src/main.tsx:1-40`
- Modify: `src/main.tsx:80-170` localized UI copy
- Modify: `src/main.tsx:598-680` login screen and obsolete helper
- Create: `tests/access-screen.test.tsx`

**Interfaces:**
- Consumes: `AccessPreferences` from Task 1 and the existing `useI18n()` context.
- Produces: one `AccessPreferences` instance as a direct child of `.access-page`, outside `.access-card`.

- [ ] **Step 1: Write the failing real-App integration test**

Create `tests/access-screen.test.tsx`. The production change this test catches is moving either switcher back into the card, omitting the fixed trigger, or exposing authenticated actions before login:

```tsx
/** @vitest-environment happy-dom */
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type RootHandle = { unmount: () => void };

afterEach(async () => {
  const runtime = globalThis as typeof globalThis & { __emkeReviewRoot?: RootHandle };
  if (runtime.__emkeReviewRoot) await act(async () => runtime.__emkeReviewRoot!.unmount());
  delete runtime.__emkeReviewRoot;
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-theme");
  document.body.replaceChildren();
  vi.resetModules();
});

describe("login screen preferences integration", () => {
  it("keeps preferences outside the card and exposes only language and appearance", async () => {
    localStorage.clear();
    document.body.innerHTML = '<div id="root"></div>';

    await act(async () => { await import("../src/main"); });

    const card = document.querySelector<HTMLElement>(".access-card")!;
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="打开偏好设置"]')!;
    expect(card.querySelector(".preference-switcher")).toBeNull();
    expect(card.contains(trigger)).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await act(async () => trigger.click());

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-label")).toBe("偏好设置");
    expect(dialog.textContent).toContain("语言");
    expect(dialog.textContent).toContain("外观");
    expect(dialog.textContent).not.toContain("切换身份");
    expect(dialog.textContent).not.toContain("退出登录");
  });
});
```

- [ ] **Step 2: Run the integration contract to verify it fails**

Run:

```bash
npx vitest run tests/access-screen.test.tsx --reporter=verbose
```

Expected: FAIL because the login card still contains the switchers and no lower-left preferences trigger exists.

- [ ] **Step 3: Add the localized labels and component import**

In `src/main.tsx`, import the new controller:

```tsx
import { AccessPreferences } from "./AccessPreferences";
```

Remove the now-unused `LanguageSwitcherControl` import. Add these entries to `uiCopy.zh` beside the existing account-settings copy:

```ts
"Preferences": "偏好设置",
"Open preferences": "打开偏好设置",
"Close preferences": "关闭偏好设置",
```

- [ ] **Step 4: Move the controls outside the form**

Change the start of `AccessScreen` to obtain the existing language state:

```tsx
function AccessScreen({ theme, onThemeChange, onEnter }: { theme: Theme; onThemeChange: (theme: Theme) => void; onEnter: (session: Session) => void }) {
  const { t, label, language, setLanguage } = useI18n();
```

Render this as the first child of `<main className="access-page">`, before the form:

```tsx
<AccessPreferences
  language={language}
  theme={theme}
  labels={{
    dialog: t("Preferences"),
    open: t("Open preferences"),
    close: t("Close preferences"),
    language: t("Language"),
    zh: t("Chinese language"),
    en: t("English language"),
    appearance: t("Appearance"),
    light: t("Light theme"),
    dark: t("Dark theme")
  }}
  onLanguageChange={setLanguage}
  onThemeChange={onThemeChange}
/>
```

Delete the `.access-language` block from inside `<form className="access-card">`. Delete the now-unused local `LanguageSwitcher()` function.

- [ ] **Step 5: Run integration, switcher, and session tests**

Run:

```bash
npx vitest run tests/access-screen.test.tsx tests/access-preferences.test.tsx tests/language-switcher.test.tsx tests/theme-switcher.test.tsx tests/theme.test.ts tests/i18n.test.ts tests/session.test.ts --reporter=verbose
```

Expected: all tests PASS; session tests confirm no authentication behavior changed.

- [ ] **Step 6: Commit the login integration**

```bash
git add src/main.tsx tests/access-screen.test.tsx
git commit -m "Move login preferences outside access card"
```

### Task 3: Add fixed, safe-area-aware styling

**Files:**
- Modify: `src/styles.css:393-400`
- Modify: `src/styles.css:5754-5955`
- Modify: `tests/ui-refresh.test.ts:20-80`

**Interfaces:**
- Consumes: `.access-preferences-trigger`, `.access-preferences-panel`, `.access-preferences-title`, and the existing `.account-settings-*` classes.
- Produces: a lower-left 44-by-44-pixel trigger on desktop and mobile plus the existing responsive bottom-sheet behavior.

- [ ] **Step 1: Write the failing responsive CSS contract**

Add this test to `tests/ui-refresh.test.ts`:

```ts
it("keeps login preferences fixed at the safe lower-left edge with accessible targets", () => {
  const desktopTrigger = resolveCssDeclarations(stylesSource, ".access-preferences-trigger", 1440);
  const mobileTrigger = resolveCssDeclarations(stylesSource, ".access-preferences-trigger", 390);
  const mobilePage = resolveCssDeclarations(stylesSource, ".access-page", 390);
  const sharedPanel = resolveCssDeclarations(stylesSource, ".account-settings-panel", 1440);
  const longLabel = resolveCssDeclarations(stylesSource, ".access-preferences-panel .account-settings-preference > span", 1440);

  expect(desktopTrigger.position).toBe("fixed");
  expect(desktopTrigger.left).toContain("env(safe-area-inset-left");
  expect(desktopTrigger.bottom).toContain("env(safe-area-inset-bottom");
  expect(resolveCssValue(stylesSource, desktopTrigger.width, 1440)).toBe("44px");
  expect(resolveCssValue(stylesSource, desktopTrigger.height, 1440)).toBe("44px");
  expect(resolveCssValue(stylesSource, desktopTrigger["min-width"], 1440)).toBe("44px");
  expect(resolveCssValue(stylesSource, desktopTrigger["min-height"], 1440)).toBe("44px");
  expect(mobileTrigger.left).toContain("env(safe-area-inset-left");
  expect(mobileTrigger.bottom).toContain("env(safe-area-inset-bottom");
  expect(mobilePage["padding-bottom"]).toContain("env(safe-area-inset-bottom");
  expect(sharedPanel.position).toBe("fixed");
  expect(["0", "0px"]).toContain(longLabel["min-width"]);
  expect(longLabel["overflow-wrap"]).toBe("anywhere");
});
```

- [ ] **Step 2: Run the CSS contract to verify it fails**

Run:

```bash
npx vitest run tests/ui-refresh.test.ts --reporter=verbose
```

Expected: FAIL because `.access-preferences-trigger` has no declarations.

- [ ] **Step 3: Remove obsolete login-switcher styles**

Delete both existing `.access-language` rule groups, including the old fixed-width `.access-language .language-switcher` override. Do not remove `.preference-switcher`, `.language-switcher`, or `.theme-switcher` because both settings panels still consume them.

- [ ] **Step 4: Add final trigger and panel styles**

Add these rules beside the account-settings overlay styles in `src/styles.css`:

```css
.access-preferences-trigger {
  position: fixed;
  left: calc(var(--space-4) + env(safe-area-inset-left, 0px));
  bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
  z-index: 40;
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  display: inline-grid;
  place-items: center;
  padding: 0;
  color: var(--muted);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  box-shadow: 0 10px 30px var(--shadow-color);
}

.access-preferences-trigger:hover,
.access-preferences-trigger[aria-expanded="true"] {
  color: var(--foreground);
  background: var(--interactive-hover);
}

.access-preferences-title {
  color: var(--foreground);
  font-size: var(--type-section);
  line-height: var(--line-section);
}

.access-preferences-panel .account-settings-preference > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
```

Inside the existing `@media (max-width: 760px)` block add:

```css
.access-page {
  padding-bottom: calc(88px + env(safe-area-inset-bottom, 0px));
}

.access-preferences-trigger {
  left: calc(var(--space-3) + env(safe-area-inset-left, 0px));
  bottom: calc(var(--space-3) + env(safe-area-inset-bottom, 0px));
}
```

The panel already carries `account-settings-panel`, so retain the existing mobile bottom-sheet rules without duplicating them.

- [ ] **Step 5: Run the targeted visual-contract tests**

Run:

```bash
npx vitest run tests/ui-refresh.test.ts tests/access-preferences.test.tsx tests/account-settings-panel.test.tsx tests/app-shell.test.tsx --reporter=verbose
```

Expected: all tests PASS at the 1440-pixel and 390-pixel contracts; authenticated settings still pass.

- [ ] **Step 6: Commit the responsive styling**

```bash
git add src/styles.css tests/ui-refresh.test.ts
git commit -m "Style lower-left login preferences trigger"
```

### Task 4: Verify the complete change

**Files:**
- Verify: `src/AccessPreferences.tsx`
- Verify: `src/AccessPreferencesPanel.tsx`
- Verify: `src/main.tsx`
- Verify: `src/styles.css`
- Verify: `tests/access-preferences.test.tsx`
- Verify: `tests/access-screen.test.tsx`
- Verify: `tests/ui-refresh.test.ts`

**Interfaces:**
- Consumes: the completed login-preferences feature from Tasks 1-3.
- Produces: build, test, code-health, and visual evidence suitable for completion review.

- [ ] **Step 1: Run whitespace and focused regressions**

```bash
git diff --check
npx vitest run tests/access-screen.test.tsx tests/access-preferences.test.tsx tests/account-settings-overlay.test.tsx tests/account-settings-panel.test.tsx tests/app-shell.test.tsx tests/language-switcher.test.tsx tests/theme-switcher.test.tsx tests/theme.test.ts tests/i18n.test.ts tests/ui-refresh.test.ts tests/session.test.ts --reporter=verbose
```

Expected: no whitespace errors and all focused tests PASS.

- [ ] **Step 2: Run the complete automated suite**

```bash
npm test
npm run build
npx -y react-doctor@latest . --verbose
```

Expected: full Vitest suite PASS, Vite production build succeeds, and React Doctor reports no new problems in changed files.

- [ ] **Step 3: Run desktop visual acceptance at 1440 by 900**

Start the frontend with `npm run dev:web`. Open the local Vite URL at a 1440-by-900 viewport and verify:

1. The login card starts with the title and contains no top preference controls or empty row.
2. One gear button is visible at the lower-left viewport edge and does not overlap the card.
3. The popover opens above/right of the gear and contains only Preferences, Language, and Appearance.
4. Chinese/English and Light/Dark changes apply immediately while the panel stays open.
5. Close button, outside click, and Escape dismiss the panel; keyboard focus returns to the gear.

- [ ] **Step 4: Run mobile visual acceptance at 390 by 844**

At a 390-by-844 viewport verify:

1. The gear respects the lower-left safe-area spacing and remains 44 by 44 pixels.
2. The login content has enough bottom clearance that the fixed trigger does not cover the submit action.
3. Opening settings shows the existing dimmed-backdrop bottom sheet with no horizontal clipping.
4. Both switchers remain fully visible, centered, and touchable in light and dark themes.
5. Reloading retains the chosen language and theme.

- [ ] **Step 5: Review the final diff and commit any verification-only correction**

Run:

```bash
git status --short
git diff --stat origin/main...HEAD
git diff --check origin/main...HEAD
```

Expected: only the planned source, CSS, test, spec, and plan files differ. If visual verification required a correction, rerun Steps 1-4 and commit only that correction with a specific message before completion review.
