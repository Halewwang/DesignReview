/** @vitest-environment happy-dom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AppShell } from "../src/AppShell";
import type { Language } from "../src/shared/i18n";
import type { Theme } from "../src/shared/theme";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stylesSource = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

let root: Root | null = null;

function Harness() {
  const [language, setLanguage] = useState<Language>("zh");
  const [theme, setTheme] = useState<Theme>("light");
  const [sessionAction, setSessionAction] = useState("none");

  return (
    <>
      <AppShell
        theme={theme}
        onThemeChange={setTheme}
        language={language}
        onLanguageChange={setLanguage}
        session={{ token: "token", accountId: "admin.qa", role: "管理员", name: "QA", expiresAt: "2027-08-12T00:00:00.000Z" }}
        view="dashboard"
        onView={() => undefined}
        onLogout={() => setSessionAction("logout")}
        onSwitchAccount={() => setSessionAction("switch-account")}
        translate={(key) => key}
        label={(value) => value === "管理员" ? "Administrator" : value}
      >
        <main>Workspace</main>
      </AppShell>
      <output aria-label="session action">{sessionAction}</output>
    </>
  );
}

async function renderHarness() {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness />));
  return host;
}

async function renderNavigationShell(role: "设计师" | "部门负责人" | "运营" | "管理员") {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <AppShell
      theme="light"
      onThemeChange={() => undefined}
      language="en"
      onLanguageChange={() => undefined}
      session={{ token: "token", accountId: "qa", role, name: "QA", expiresAt: "2027-08-12T00:00:00.000Z" }}
      view="dashboard"
      onView={() => undefined}
      onLogout={() => undefined}
      onSwitchAccount={() => undefined}
      translate={(key) => key}
      label={(value) => value}
    >
      <main>Workspace</main>
    </AppShell>
  ));
  return host;
}

function buttonByText(host: HTMLElement, text: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent?.includes(text));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("AppShell account settings integration", () => {
  it.each([
    ["设计师", true],
    ["部门负责人", true],
    ["管理员", true],
    ["运营", false]
  ] as const)("shows Recycle Bin only to %s when eligibility is %s", async (role, expected) => {
    const host = await renderNavigationShell(role);
    const recycleBin = buttonByText(host, "Recycle Bin");
    expect(Boolean(recycleBin)).toBe(expected);
  });

  it("uses the approved decorative emblem on both responsive brand controls", async () => {
    const shell = await renderHarness();
    const mobileBrand = shell.querySelector<HTMLButtonElement>(".mobile-brand")!;
    const emblems = shell.querySelectorAll<HTMLImageElement>("img.brand-logo--emblem");

    expect(emblems).toHaveLength(2);
    expect([...emblems].every((image) => image.src.includes("/brand/emke-emblem.jpg"))).toBe(true);
    expect([...emblems].every((image) => image.alt === "")).toBe(true);
    expect(mobileBrand.getAttribute("aria-label")).toBe("EMKE Review");
  });

  it("keeps the desktop emblem inside its 48 pixel circular brand mark with stable source-art breathing room", async () => {
    const style = document.createElement("style");
    style.textContent = stylesSource;
    document.head.append(style);
    const shell = await renderHarness();
    const mark = shell.querySelector<HTMLElement>(".sidebar-brand .brand-mark")!;
    const emblem = mark.querySelector<HTMLImageElement>(".brand-logo--emblem")!;
    const markStyle = getComputedStyle(mark);
    const emblemStyle = getComputedStyle(emblem);

    expect({
      width: markStyle.width,
      height: markStyle.height,
      overflow: markStyle.overflow,
      borderRadius: markStyle.borderRadius,
      position: markStyle.position
    }).toEqual({ width: "48px", height: "48px", overflow: "hidden", borderRadius: "999px", position: "relative" });
    expect({
      width: emblemStyle.width,
      height: emblemStyle.height,
      aspectRatio: emblemStyle.aspectRatio,
      maxWidth: emblemStyle.maxWidth,
      borderRadius: emblemStyle.borderRadius,
      clipPath: emblemStyle.clipPath,
      position: emblemStyle.position,
      top: emblemStyle.top,
      left: emblemStyle.left,
      transform: emblemStyle.transform
    }).toEqual({
      width: "125%",
      height: "auto",
      aspectRatio: "1 / 1",
      maxWidth: "none",
      borderRadius: "50%",
      clipPath: "circle(50%)",
      position: "absolute",
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)"
    });
  });

  it("keeps the mobile emblem inside its 32 pixel circular brand mark", async () => {
    (window as unknown as Window & { happyDOM: { setInnerWidth: (width: number) => void } }).happyDOM.setInnerWidth(390);
    const style = document.createElement("style");
    style.textContent = stylesSource;
    document.head.append(style);
    const shell = await renderHarness();
    const mark = shell.querySelector<HTMLElement>(".mobile-brand .brand-mark")!;
    const emblem = mark.querySelector<HTMLImageElement>(".brand-logo--emblem")!;
    const markStyle = getComputedStyle(mark);
    const emblemStyle = getComputedStyle(emblem);

    expect({
      width: markStyle.width,
      height: markStyle.height,
      overflow: markStyle.overflow,
      borderRadius: markStyle.borderRadius,
      position: markStyle.position
    }).toEqual({ width: "32px", height: "32px", overflow: "hidden", borderRadius: "999px", position: "relative" });
    expect({
      width: emblemStyle.width,
      height: emblemStyle.height,
      aspectRatio: emblemStyle.aspectRatio,
      borderRadius: emblemStyle.borderRadius,
      clipPath: emblemStyle.clipPath,
      position: emblemStyle.position,
      top: emblemStyle.top,
      left: emblemStyle.left,
      transform: emblemStyle.transform
    }).toEqual({
      width: "125%",
      height: "auto",
      aspectRatio: "1 / 1",
      borderRadius: "50%",
      clipPath: "circle(50%)",
      position: "absolute",
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)"
    });
  });

  it("keeps the mobile brand control at 44 pixels while centering the 32 pixel emblem", async () => {
    (window as unknown as Window & { happyDOM: { setInnerWidth: (width: number) => void } }).happyDOM.setInnerWidth(390);
    const style = document.createElement("style");
    style.textContent = stylesSource;
    document.head.append(style);
    const shell = await renderHarness();
    const mobileBrand = shell.querySelector<HTMLButtonElement>(".mobile-brand")!;
    const mark = mobileBrand.querySelector<HTMLElement>(".brand-mark")!;
    const mobileBrandStyle = getComputedStyle(mobileBrand);
    const markStyle = getComputedStyle(mark);

    expect(mobileBrand.getAttribute("aria-label")).toBe("EMKE Review");
    expect({
      width: mobileBrandStyle.width,
      height: mobileBrandStyle.height,
      minWidth: mobileBrandStyle.minWidth,
      minHeight: mobileBrandStyle.minHeight,
      justifyContent: mobileBrandStyle.justifyContent
    }).toEqual({ width: "44px", height: "44px", minWidth: "44px", minHeight: "44px", justifyContent: "center" });
    expect({ width: markStyle.width, height: markStyle.height }).toEqual({ width: "32px", height: "32px" });
  });

  it("shares one panel across responsive triggers and keeps preference and session behavior distinct", async () => {
    const host = await renderHarness();
    const desktopTrigger = host.querySelector<HTMLButtonElement>(".sidebar-account-trigger")!;
    const mobileTrigger = host.querySelector<HTMLButtonElement>(".mobile-account-trigger")!;

    expect(desktopTrigger).not.toBeNull();
    expect(mobileTrigger).not.toBeNull();
    expect(desktopTrigger.textContent).toContain("QA");
    expect(desktopTrigger.textContent).toContain("Administrator");
    expect(mobileTrigger.textContent).toBe("Q");
    expect(desktopTrigger.hasAttribute("data-account-settings-trigger")).toBe(false);
    expect(mobileTrigger.hasAttribute("data-account-settings-trigger")).toBe(false);
    expect(buttonByText(host, "Settings")).toBeDefined();

    await act(async () => desktopTrigger.click());
    expect(desktopTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(mobileTrigger.getAttribute("aria-expanded")).toBe("true");

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="English language"]')!.click());
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="English language"]')?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Dark theme"]')!.click());
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Dark theme"]')?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => buttonByText(host, "Switch account")!.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector("output")?.textContent).toBe("switch-account");
    expect(document.activeElement).not.toBe(desktopTrigger);

    await act(async () => mobileTrigger.click());
    expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await act(async () => buttonByText(host, "Log out")!.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector("output")?.textContent).toBe("logout");
    expect(document.activeElement).not.toBe(mobileTrigger);
  });

  it("keeps the real mobile account trigger 44 by 44 pixels and centers its avatar", async () => {
    (window as unknown as Window & { happyDOM: { setInnerWidth: (width: number) => void } }).happyDOM.setInnerWidth(390);
    const style = document.createElement("style");
    style.textContent = stylesSource;
    document.head.append(style);
    const host = await renderHarness();
    const trigger = host.querySelector<HTMLButtonElement>(".mobile-account-trigger")!;
    const triggerStyle = getComputedStyle(trigger);

    expect({
      width: triggerStyle.width,
      height: triggerStyle.height,
      minWidth: triggerStyle.minWidth,
      minHeight: triggerStyle.minHeight,
      display: triggerStyle.display,
      placeItems: triggerStyle.placeItems
    }).toEqual({
      width: "44px",
      height: "44px",
      minWidth: "44px",
      minHeight: "44px",
      display: "inline-grid",
      placeItems: "center"
    });
  });
});
