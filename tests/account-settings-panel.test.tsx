/** @vitest-environment happy-dom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountSettingsPanel } from "../src/AccountSettingsPanel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stylesSource = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

const labels = {
  dialog: "Account settings",
  close: "Close account settings",
  language: "Language",
  zh: "Chinese language",
  en: "English language",
  appearance: "Appearance",
  light: "Light theme",
  dark: "Dark theme",
  switchAccount: "Switch account",
  logout: "Log out"
};

function installStyles(width: number) {
  (window as unknown as Window & { happyDOM: { setInnerWidth: (width: number) => void } }).happyDOM.setInnerWidth(width);
  const style = document.createElement("style");
  style.textContent = stylesSource;
  document.head.append(style);
}

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("AccountSettingsPanel", () => {
  it("renders the user context and forwards every settings action", async () => {
    const onLanguageChange = vi.fn();
    const onThemeChange = vi.fn();
    const onClose = vi.fn();
    const onSwitchAccount = vi.fn();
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
        onSwitchAccount={onSwitchAccount}
        onLogout={onLogout}
      />
    ));

    expect(host.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Account settings");
    expect(host.textContent).toContain("QA");
    expect(host.textContent).toContain("Designer");
    await act(async () => (host.querySelector('[aria-label="English language"]') as HTMLButtonElement).click());
    await act(async () => (host.querySelector('[aria-label="Dark theme"]') as HTMLButtonElement).click());
    await act(async () => (host.querySelector('[aria-label="Close account settings"]') as HTMLButtonElement).click());
    await act(async () => Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("Switch account"))!.click());
    await act(async () => Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("Log out"))!.click());

    expect(onLanguageChange).toHaveBeenCalledWith("en");
    expect(onThemeChange).toHaveBeenCalledWith("dark");
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSwitchAccount).toHaveBeenCalledOnce();
    expect(onLogout).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
  });

  it.each([1440, 390])("keeps every icon-only settings option at least 44 by 44 pixels at %ipx", async (width) => {
    installStyles(width);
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
        onLanguageChange={() => undefined}
        onThemeChange={() => undefined}
        onClose={() => undefined}
        onSwitchAccount={() => undefined}
        onLogout={() => undefined}
      />
    ));

    const closeStyle = getComputedStyle(host.querySelector<HTMLElement>(".account-settings-close")!);
    const switcherStyle = getComputedStyle(host.querySelector<HTMLElement>(".preference-switcher")!);
    const optionStyles = [...host.querySelectorAll<HTMLElement>(".preference-switcher button")]
      .map((button) => getComputedStyle(button));

    expect({
      width: closeStyle.width,
      height: closeStyle.height,
      minWidth: closeStyle.minWidth,
      minHeight: closeStyle.minHeight
    }).toEqual({ width: "44px", height: "44px", minWidth: "44px", minHeight: "44px" });
    expect(switcherStyle.gridTemplateColumns).toBe("repeat(2, 44px)");
    for (const optionStyle of optionStyles) {
      expect({ minWidth: optionStyle.minWidth, minHeight: optionStyle.minHeight })
        .toEqual({ minWidth: "44px", minHeight: "44px" });
    }

    await act(async () => root.unmount());
  });

  it("ellipsizes an unbroken account name inside the settings header", async () => {
    installStyles(1440);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => root.render(
      <AccountSettingsPanel
        id="account-settings-panel"
        panelRef={null}
        name={"VeryLongUnbrokenAccountName".repeat(12)}
        role="Designer"
        avatar="V"
        language="zh"
        theme="light"
        labels={labels}
        onLanguageChange={() => undefined}
        onThemeChange={() => undefined}
        onClose={() => undefined}
        onSwitchAccount={() => undefined}
        onLogout={() => undefined}
      />
    ));

    const name = host.querySelector<HTMLElement>(".account-settings-user strong")!;
    const textColumnStyle = getComputedStyle(name.parentElement!);
    const nameStyle = getComputedStyle(name);

    expect(["0", "0px"]).toContain(textColumnStyle.minWidth);
    expect({
      overflow: nameStyle.overflow,
      textOverflow: nameStyle.textOverflow,
      whiteSpace: nameStyle.whiteSpace
    }).toEqual({ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });

    await act(async () => root.unmount());
  });
});
