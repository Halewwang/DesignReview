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
    expect(dialog.textContent).not.toContain("Switch account");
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
