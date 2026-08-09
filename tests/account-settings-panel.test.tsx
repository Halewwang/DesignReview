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
