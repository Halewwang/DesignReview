/** @vitest-environment happy-dom */
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AppShell } from "../src/AppShell";
import type { Language } from "../src/shared/i18n";
import type { Theme } from "../src/shared/theme";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
        session={{ role: "管理员", name: "QA", accessCode: "test" }}
        view="dashboard"
        onView={() => undefined}
        onLogout={() => setSessionAction("logout")}
        onSwitchRole={() => setSessionAction("switch-role")}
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

function buttonByText(host: HTMLElement, text: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent?.includes(text));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("AppShell account settings integration", () => {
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

    await act(async () => buttonByText(host, "Switch role")!.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector("output")?.textContent).toBe("switch-role");
    expect(document.activeElement).not.toBe(desktopTrigger);

    await act(async () => mobileTrigger.click());
    expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await act(async () => buttonByText(host, "Log out")!.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector("output")?.textContent).toBe("logout");
    expect(document.activeElement).not.toBe(mobileTrigger);
  });
});
