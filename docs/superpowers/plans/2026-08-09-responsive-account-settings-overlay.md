# Responsive Account Settings Overlay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the scattered sidebar and mobile preference/session controls with one account trigger that opens an anchored desktop popover or a mobile bottom drawer.

**Architecture:** Add a focused `AccountSettingsPanel` presentational component and a `useAccountSettingsOverlay` hook for open/close, focus restoration, outside dismissal, Escape handling, and viewport-safe desktop positioning. `Shell` remains the integration boundary for session callbacks and responsive triggers; existing language/theme controls and persistence paths are reused unchanged.

**Tech Stack:** React 19, TypeScript 5.8, Vitest 4, happy-dom test environment, Lucide React icons, CSS media queries.

## Global Constraints

- Desktop sidebar and mobile app bar must each expose only one account settings trigger; language and theme controls must not remain flattened in either location.
- Desktop uses a viewport-safe anchored popover; viewports at or below `760px` use a bottom drawer with a backdrop and safe-area padding.
- The panel order is user summary, language, theme, divider, switch role, log out.
- Language and theme selection keeps the panel open; switch role and log out close it without restoring focus to a trigger that is leaving the session.
- The administrator-only product “Settings” navigation remains outside the account panel.
- Existing `LanguageSwitcherControl`, `ThemeSwitcher`, `onThemeChange`, `onSwitchRole`, `onLogout`, i18n state, and storage keys remain unchanged.
- No runtime overlay dependency is added.
- All trigger touch targets are at least `44px` in the mobile layout.
- Light and dark themes use semantic color variables already defined in `styles.css`.

---

## File Structure

- Create `src/useAccountSettingsOverlay.ts`: owns dismissal, focus, trigger memory, and desktop popover positioning.
- Create `src/AccountSettingsPanel.tsx`: renders the pure account/settings content and forwards existing preference callbacks.
- Create `tests/account-settings-overlay.test.tsx`: exercises focus, Escape, outside click, and focus restoration in happy-dom.
- Create `tests/account-settings-panel.test.tsx`: exercises rendered semantics and every panel callback.
- Modify `src/main.tsx:1-24,152-178,646-714`: add copy, connect overlay state, replace flattened controls, and preserve admin navigation.
- Modify `src/styles.css:5796-5862`: replace sidebar/mobile preference layout with account trigger, popover, and drawer styles.
- Modify `tests/ui-refresh.test.ts:8-64,360-403`: replace obsolete flattened-control assertions with responsive overlay contracts.
- Modify `package.json` and `package-lock.json`: add `happy-dom` as a development-only DOM test environment.

### Task 1: Dismissible, viewport-safe overlay controller

**Files:**
- Create: `src/useAccountSettingsOverlay.ts`
- Create: `tests/account-settings-overlay.test.tsx`
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Consumes: React `useCallback`, `useEffect`, `useRef`; browser `keydown`, `pointerdown`, `resize`, and capture-phase `scroll` events.
- Produces: `useAccountSettingsOverlay(open: boolean, onOpenChange: (open: boolean) => void)` returning `panelRef`, `openFrom(trigger)`, `toggleFrom(trigger)`, and `close({ restoreFocus?: boolean })`.

- [ ] **Step 1: Add the development-only DOM test environment**

Run:

```bash
npm install --save-dev happy-dom@^18.0.1
```

Expected: `package.json` contains `"happy-dom": "^18.0.1"` under `devDependencies`, and `package-lock.json` records the exact resolved version without changing runtime dependencies.

- [ ] **Step 2: Write the failing overlay-controller test**

Create `tests/account-settings-overlay.test.tsx`:

```tsx
/** @vitest-environment happy-dom */
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useAccountSettingsOverlay } from "../src/useAccountSettingsOverlay";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
  const [open, setOpen] = useState(false);
  const overlay = useAccountSettingsOverlay(open, setOpen);
  return (
    <div>
      <button
        data-account-settings-trigger
        type="button"
        aria-expanded={open}
        onClick={(event) => overlay.toggleFrom(event.currentTarget)}
      >
        Account
      </button>
      {open ? (
        <section ref={overlay.panelRef} role="dialog">
          <button type="button">Language</button>
          <button type="button" onClick={() => overlay.close()}>Close</button>
        </section>
      ) : null}
    </div>
  );
}

afterEach(() => {
  document.body.replaceChildren();
});

async function renderHarness() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Harness />));
  return { host, root };
}

describe("useAccountSettingsOverlay", () => {
  it("focuses the panel, closes on Escape, and restores the trigger", async () => {
    const { host, root } = await renderHarness();
    const trigger = host.querySelector("button")!;
    await act(async () => trigger.click());
    expect(document.activeElement?.textContent).toBe("Language");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await act(async () => root.unmount());
  });

  it("ignores internal pointer events and closes on an outside pointer event", async () => {
    const { host, root } = await renderHarness();
    await act(async () => host.querySelector("button")!.click());
    const panel = host.querySelector('[role="dialog"]')!;

    await act(async () => panel.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    await act(async () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => root.unmount());
  });
});
```

- [ ] **Step 3: Run the test to verify RED**

Run:

```bash
npx vitest run tests/account-settings-overlay.test.tsx
```

Expected: FAIL because `../src/useAccountSettingsOverlay` does not exist.

- [ ] **Step 4: Implement the minimal overlay controller**

Create `src/useAccountSettingsOverlay.ts`:

```ts
import { useCallback, useEffect, useRef } from "react";

type CloseOptions = { restoreFocus?: boolean };

export function useAccountSettingsOverlay(open: boolean, onOpenChange: (open: boolean) => void) {
  const panelRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(true);
  const wasOpenRef = useRef(false);

  const close = useCallback((options: CloseOptions = {}) => {
    restoreFocusRef.current = options.restoreFocus ?? true;
    onOpenChange(false);
  }, [onOpenChange]);

  const openFrom = useCallback((trigger: HTMLButtonElement) => {
    triggerRef.current = trigger;
    restoreFocusRef.current = true;
    onOpenChange(true);
  }, [onOpenChange]);

  const toggleFrom = useCallback((trigger: HTMLButtonElement) => {
    triggerRef.current = trigger;
    if (open) close();
    else openFrom(trigger);
  }, [close, open, openFrom]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!panel || !trigger) return;

    const updatePosition = () => {
      const triggerRect = trigger.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const gap = 12;
      const margin = 12;
      const preferredLeft = triggerRect.right + gap;
      const fallbackLeft = triggerRect.left - panelRect.width - gap;
      const left = preferredLeft + panelRect.width <= window.innerWidth - margin
        ? preferredLeft
        : Math.max(margin, fallbackLeft);
      const top = Math.min(
        Math.max(margin, triggerRect.bottom - panelRect.height),
        Math.max(margin, window.innerHeight - panelRect.height - margin)
      );
      panel.style.setProperty("--account-settings-left", `${Math.round(left)}px`);
      panel.style.setProperty("--account-settings-top", `${Math.round(top)}px`);
    };

    panel.querySelector<HTMLElement>(
      "button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"
    )?.focus();
    updatePosition();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onPointerDown = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (panel.contains(target) || target.closest("[data-account-settings-trigger]")) return;
      close();
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [close, open]);

  useEffect(() => {
    if (wasOpenRef.current && !open && restoreFocusRef.current) triggerRef.current?.focus();
    wasOpenRef.current = open;
  }, [open]);

  return { panelRef, openFrom, toggleFrom, close };
}
```

- [ ] **Step 5: Run the focused test to verify GREEN**

Run:

```bash
npx vitest run tests/account-settings-overlay.test.tsx
```

Expected: 2 tests PASS with no `act(...)` warnings.

- [ ] **Step 6: Commit the overlay controller**

```bash
git add package.json package-lock.json src/useAccountSettingsOverlay.ts tests/account-settings-overlay.test.tsx
git commit -m "Add accessible account overlay controller"
```

### Task 2: Pure account settings panel

**Files:**
- Create: `src/AccountSettingsPanel.tsx`
- Create: `tests/account-settings-panel.test.tsx`

**Interfaces:**
- Consumes: `Language`, `Theme`, `LanguageSwitcherControl`, `ThemeSwitcher`, and callbacks supplied by `Shell`.
- Produces: `AccountSettingsPanel(props)` with `panelRef: React.Ref<HTMLElement>`, stable `id`, dialog label, user summary, two preference groups, and three action callbacks.

- [ ] **Step 1: Write the failing panel test**

Create `tests/account-settings-panel.test.tsx`:

```tsx
/** @vitest-environment happy-dom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountSettingsPanel } from "../src/AccountSettingsPanel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const labels = {
  dialog: "Account settings",
  close: "Close account settings",
  language: "Language",
  zh: "Chinese language",
  en: "English language",
  appearance: "Appearance",
  light: "Light theme",
  dark: "Dark theme",
  switchRole: "Switch role",
  logout: "Log out"
};

afterEach(() => document.body.replaceChildren());

describe("AccountSettingsPanel", () => {
  it("renders the user context and forwards every settings action", async () => {
    const onLanguageChange = vi.fn();
    const onThemeChange = vi.fn();
    const onClose = vi.fn();
    const onSwitchRole = vi.fn();
    const onLogout = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => root.render(
      <AccountSettingsPanel
        id="account-settings-panel"
        panelRef={null}
        name="QA"
        role="Designer"
        avatar="Q"
        language="zh"
        theme="light"
        labels={labels}
        onLanguageChange={onLanguageChange}
        onThemeChange={onThemeChange}
        onClose={onClose}
        onSwitchRole={onSwitchRole}
        onLogout={onLogout}
      />
    ));

    expect(host.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Account settings");
    expect(host.textContent).toContain("QA");
    expect(host.textContent).toContain("Designer");
    await act(async () => (host.querySelector('[aria-label="English language"]') as HTMLButtonElement).click());
    await act(async () => (host.querySelector('[aria-label="Dark theme"]') as HTMLButtonElement).click());
    await act(async () => (host.querySelector('[aria-label="Close account settings"]') as HTMLButtonElement).click());
    await act(async () => Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("Switch role"))!.click());
    await act(async () => Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("Log out"))!.click());

    expect(onLanguageChange).toHaveBeenCalledWith("en");
    expect(onThemeChange).toHaveBeenCalledWith("dark");
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSwitchRole).toHaveBeenCalledOnce();
    expect(onLogout).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
  });
});
```

- [ ] **Step 2: Run the panel test to verify RED**

Run:

```bash
npx vitest run tests/account-settings-panel.test.tsx
```

Expected: FAIL because `../src/AccountSettingsPanel` does not exist.

- [ ] **Step 3: Implement the panel**

Create `src/AccountSettingsPanel.tsx` with these exact public types and structure:

```tsx
import React, { type Ref } from "react";
import LogOut from "lucide-react/dist/esm/icons/log-out.mjs";
import RefreshCcw from "lucide-react/dist/esm/icons/refresh-ccw.mjs";
import X from "lucide-react/dist/esm/icons/x.mjs";
import { LanguageSwitcherControl } from "./LanguageSwitcherControl";
import { ThemeSwitcher } from "./ThemeSwitcher";
import type { Language } from "./shared/i18n";
import type { Theme } from "./shared/theme";

export type AccountSettingsLabels = {
  dialog: string;
  close: string;
  language: string;
  zh: string;
  en: string;
  appearance: string;
  light: string;
  dark: string;
  switchRole: string;
  logout: string;
};

export function AccountSettingsPanel({
  id, panelRef, name, role, avatar, language, theme, labels,
  onLanguageChange, onThemeChange, onClose, onSwitchRole, onLogout
}: {
  id: string;
  panelRef: Ref<HTMLElement>;
  name: string;
  role: string;
  avatar: string;
  language: Language;
  theme: Theme;
  labels: AccountSettingsLabels;
  onLanguageChange: (language: Language) => void;
  onThemeChange: (theme: Theme) => void;
  onClose: () => void;
  onSwitchRole: () => void;
  onLogout: () => void;
}) {
  return (
    <section className="account-settings-panel" id={id} ref={panelRef} role="dialog" aria-label={labels.dialog}>
      <header className="account-settings-header">
        <div className="account-settings-user">
          <span className="avatar" aria-hidden="true">{avatar}</span>
          <span><strong>{name}</strong><small>{role}</small></span>
        </div>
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
      <div className="account-settings-actions">
        <button type="button" onClick={onSwitchRole}><RefreshCcw aria-hidden="true" size={16} />{labels.switchRole}</button>
        <button className="account-settings-logout" type="button" onClick={onLogout}><LogOut aria-hidden="true" size={16} />{labels.logout}</button>
      </div>
    </section>
  );
}
```

- [ ] **Step 4: Run the panel test to verify GREEN**

Run:

```bash
npx vitest run tests/account-settings-panel.test.tsx
```

Expected: 1 test PASS and all five callbacks are observed.

- [ ] **Step 5: Commit the panel**

```bash
git add src/AccountSettingsPanel.tsx tests/account-settings-panel.test.tsx
git commit -m "Add account settings panel"
```

### Task 3: Shell integration and responsive styling

**Files:**
- Modify: `src/main.tsx:1-24,152-178,646-714`
- Modify: `src/styles.css:5796-5862`
- Modify: `tests/ui-refresh.test.ts:8-64,360-403`

**Interfaces:**
- Consumes: `AccountSettingsPanel`, `useAccountSettingsOverlay`, the existing `Session`, `Theme`, `useI18n()`, and `Shell` callbacks.
- Produces: one desktop `.sidebar-account-trigger`, one mobile `.mobile-account-trigger`, one conditional `.account-settings-panel`, and responsive CSS at the `760px` breakpoint.

- [ ] **Step 1: Replace obsolete shell and CSS expectations with failing overlay expectations**

Update `tests/ui-refresh.test.ts` so the shell contract asserts:

```ts
it("consolidates account preferences and session actions behind one responsive trigger", () => {
  const shell = mainSource.slice(mainSource.indexOf("function Shell"), mainSource.indexOf("function LanguageSwitcher"));
  expect(shell).toContain('className="sidebar-account-trigger"');
  expect(shell).toContain('className="mobile-account-trigger"');
  expect(shell).toContain("<AccountSettingsPanel");
  expect(shell).not.toContain('className="sidebar-preferences"');
  expect(shell).not.toContain('className="sidebar-session-actions"');
  expect(shell).toContain('session.role === "管理员"');
});

it("uses an anchored desktop panel and a safe mobile bottom drawer", () => {
  const desktopPanel = resolveCssDeclarations(stylesSource, ".account-settings-panel", 1440);
  const mobilePanel = resolveCssDeclarations(stylesSource, ".account-settings-panel", 390);
  const mobileTrigger = resolveCssDeclarations(stylesSource, ".mobile-account-trigger", 390);
  const mobileBackdrop = resolveCssDeclarations(stylesSource, ".account-settings-backdrop", 390);

  expect(desktopPanel.position).toBe("fixed");
  expect(desktopPanel.left).toBe("var(--account-settings-left)");
  expect(desktopPanel.top).toBe("var(--account-settings-top)");
  expect(mobilePanel.left).toBe("var(--space-3)");
  expect(mobilePanel.right).toBe("var(--space-3)");
  expect(mobilePanel.bottom).toContain("env(safe-area-inset-bottom)");
  expect(mobileTrigger["min-width"]).toBe("44px");
  expect(mobileTrigger["min-height"]).toBe("44px");
  expect(mobileBackdrop.background).toContain("rgba");
});
```

Delete `resolvePreferenceGroupDeclarations` and assertions that expect `.sidebar-preferences` or language/theme controls directly inside `.mobile-account`.

- [ ] **Step 2: Run the UI contract to verify RED**

Run:

```bash
npx vitest run tests/ui-refresh.test.ts
```

Expected: FAIL because account triggers, panel integration, and responsive styles do not exist.

- [ ] **Step 3: Integrate the overlay into `Shell`**

Add imports:

```tsx
import { AccountSettingsPanel } from "./AccountSettingsPanel";
import { useAccountSettingsOverlay } from "./useAccountSettingsOverlay";
```

Add these Chinese translations to `uiCopy.zh`:

```ts
"Account settings": "账户设置",
"Close account settings": "关闭账户设置",
```

At the beginning of `Shell`, connect state and existing callbacks:

```tsx
const { t, label, language, setLanguage } = useI18n();
const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
const accountSettings = useAccountSettingsOverlay(accountSettingsOpen, setAccountSettingsOpen);
const accountPanelId = "account-settings-panel";
const triggerAccountSettings = (event: React.MouseEvent<HTMLButtonElement>) => {
  accountSettings.toggleFrom(event.currentTarget);
};
const switchRoleFromSettings = () => {
  accountSettings.close({ restoreFocus: false });
  onSwitchRole();
};
const logoutFromSettings = () => {
  accountSettings.close({ restoreFocus: false });
  onLogout();
};
```

Replace `.mobile-account` contents with:

```tsx
<div className="mobile-account">
  <button
    className="mobile-account-trigger"
    data-account-settings-trigger
    type="button"
    aria-label={t("Account settings")}
    aria-expanded={accountSettingsOpen}
    aria-controls={accountPanelId}
    onClick={triggerAccountSettings}
  >
    <span className="avatar" aria-hidden="true">{avatarText(session.name)}</span>
  </button>
</div>
```

Keep the administrator Settings link, then replace `.sidebar-preferences`, `.sidebar-user`, and `.sidebar-session-actions` with:

```tsx
<button
  className="sidebar-account-trigger"
  data-account-settings-trigger
  type="button"
  aria-label={t("Account settings")}
  aria-expanded={accountSettingsOpen}
  aria-controls={accountPanelId}
  onClick={triggerAccountSettings}
>
  <span className="avatar" aria-hidden="true">{avatarText(session.name)}</span>
  <span><strong>{session.name}</strong><small>{label(session.role)}</small></span>
  <Settings aria-hidden="true" size={16} />
</button>
```

Render the shared panel once, after `</aside>` and before `.app-main`:

```tsx
{accountSettingsOpen ? (
  <>
    <div className="account-settings-backdrop" onPointerDown={() => accountSettings.close()} />
    <AccountSettingsPanel
      id={accountPanelId}
      panelRef={accountSettings.panelRef}
      name={session.name}
      role={label(session.role)}
      avatar={avatarText(session.name)}
      language={language}
      theme={theme}
      labels={{
        dialog: t("Account settings"),
        close: t("Close account settings"),
        language: t("Language"),
        zh: t("Chinese language"),
        en: t("English language"),
        appearance: t("Appearance"),
        light: t("Light theme"),
        dark: t("Dark theme"),
        switchRole: t("Switch role"),
        logout: t("Log out")
      }}
      onLanguageChange={setLanguage}
      onThemeChange={onThemeChange}
      onClose={() => accountSettings.close()}
      onSwitchRole={switchRoleFromSettings}
      onLogout={logoutFromSettings}
    />
  </>
) : null}
```

The backdrop pointer handler is redundant on desktop but required for the mobile visual layer; the document-level outside handler remains the universal dismissal path.

- [ ] **Step 4: Add desktop popover and mobile drawer styles**

Replace the final `.sidebar-preferences` and `.mobile-account .preference-switcher` rules with:

```css
.sidebar-account-trigger {
  width: 100%;
  min-height: 58px;
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) 20px;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2);
  color: var(--foreground);
  text-align: left;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--section-radius);
}

.sidebar-account-trigger:hover,
.sidebar-account-trigger[aria-expanded="true"] {
  background: var(--interactive-hover);
  border-color: var(--border);
}

.sidebar-account-trigger > span:nth-child(2) { min-width: 0; }
.sidebar-account-trigger strong,
.sidebar-account-trigger small {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-account-trigger small { color: var(--muted); }
.sidebar-account-trigger > svg { color: var(--muted); }

.account-settings-backdrop {
  position: fixed;
  inset: 0;
  z-index: 39;
  background: transparent;
}

.account-settings-panel {
  position: fixed;
  left: var(--account-settings-left);
  top: var(--account-settings-top);
  z-index: 40;
  width: min(292px, calc(100vw - 24px));
  display: grid;
  gap: var(--space-3);
  padding: var(--space-3);
  color: var(--foreground);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--section-radius);
  box-shadow: 0 18px 50px var(--shadow-color);
}

.account-settings-header,
.account-settings-user,
.account-settings-preference,
.account-settings-actions button {
  display: flex;
  align-items: center;
}

.account-settings-header { justify-content: space-between; gap: var(--space-3); }
.account-settings-user { min-width: 0; gap: var(--space-2); }
.account-settings-user strong,
.account-settings-user small { display: block; }
.account-settings-user small { color: var(--muted); }
.account-settings-close { width: 40px; min-height: 40px; padding: 0; border: 0; border-radius: 999px; background: transparent; }
.account-settings-close:hover { background: var(--interactive-hover); }
.account-settings-preference { justify-content: space-between; gap: var(--space-3); }
.account-settings-preference > span { color: var(--muted); font-size: var(--type-label); }
.account-settings-actions { display: grid; gap: var(--space-1); padding-top: var(--space-2); border-top: 1px solid var(--separator); }
.account-settings-actions button { min-height: 44px; gap: var(--space-2); padding: 0 var(--space-3); color: var(--foreground); background: transparent; border: 0; border-radius: var(--field-radius); }
.account-settings-actions button:hover { background: var(--interactive-hover); }
.account-settings-actions .account-settings-logout { color: var(--danger-foreground, #c2413a); }
```

Inside the existing `@media (max-width: 760px)` block add:

```css
.mobile-account-trigger {
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  display: inline-grid;
  place-items: center;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 999px;
}

.mobile-account-trigger[aria-expanded="true"] { background: var(--interactive-hover); }
.mobile-account-trigger .avatar { width: 40px; height: 40px; }
.account-settings-backdrop { background: rgba(0, 0, 0, .34); }
.account-settings-panel {
  left: var(--space-3);
  right: var(--space-3);
  top: auto;
  bottom: calc(var(--space-3) + env(safe-area-inset-bottom));
  width: auto;
  max-height: calc(100dvh - 88px);
  overflow-y: auto;
  border-radius: calc(var(--section-radius) + var(--space-1));
}
.account-settings-close { width: 44px; min-height: 44px; }
```

- [ ] **Step 5: Run focused tests and fix only contract mismatches**

Run:

```bash
npx vitest run tests/account-settings-overlay.test.tsx tests/account-settings-panel.test.tsx tests/ui-refresh.test.ts tests/language-switcher.test.tsx tests/theme-switcher.test.tsx
```

Expected: all focused tests PASS; the existing language/theme component tests continue to prove selection semantics.

- [ ] **Step 6: Commit the Shell integration**

```bash
git add src/main.tsx src/styles.css tests/ui-refresh.test.ts
git commit -m "Integrate responsive account settings overlay"
```

### Task 4: Full verification and responsive browser acceptance

**Files:**
- Verify: all files changed in Tasks 1-3

**Interfaces:**
- Consumes: completed responsive account settings overlay.
- Produces: automated, build, React Doctor, and real-browser evidence for desktop/light, desktop/dark, and mobile drawer behavior.

- [ ] **Step 1: Run the complete automated suite**

```bash
npm test
```

Expected: all test files PASS; no new warning is printed by the account overlay tests.

- [ ] **Step 2: Run the production build**

```bash
npm run build
```

Expected: Vite completes successfully and writes `dist/` without TypeScript or module-resolution errors.

- [ ] **Step 3: Run React Doctor**

```bash
npx -y react-doctor@latest . --verbose
```

Expected: no new finding points to `AccountSettingsPanel.tsx`, `useAccountSettingsOverlay.ts`, or the modified `Shell`; pre-existing findings are recorded separately and not silently claimed as fixed.

- [ ] **Step 4: Verify desktop behavior in the in-app Browser at `1440×900`**

Open `http://localhost:5173/`, sign in with the existing QA session, and confirm:

1. Sidebar footer contains only the administrator Settings navigation when applicable and one account trigger.
2. Opening the trigger shows the panel beside it and fully inside the viewport.
3. Language and theme switch immediately and keep the panel open.
4. `Escape` and an outside click close the panel and restore focus to the trigger.
5. Switch role and log out each close the panel and enter the existing session flow.
6. Repeat the visual check in light and dark themes.
7. Browser console has zero new error or warning entries.

- [ ] **Step 5: Verify the bottom drawer in the in-app Browser at `390×844`**

Confirm:

1. The top bar shows one 44px account trigger and no flattened language/theme controls.
2. The trigger opens a bottom drawer with visible backdrop and safe spacing from viewport edges.
3. The drawer has no horizontal overflow and every action has a complete touch target.
4. Close button, backdrop, and `Escape` close the drawer.
5. Language/theme persistence remains correct after refresh.
6. Browser console has zero new error or warning entries.

- [ ] **Step 6: Confirm a clean implementation state**

Run:

```bash
git status --short
```

Expected: no uncommitted files remain from the account settings implementation.
