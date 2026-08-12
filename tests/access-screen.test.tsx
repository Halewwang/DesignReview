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
  it("presents the approved EMKE wordmark while retaining an accessible page heading", async () => {
    localStorage.setItem("emke-language", "zh");
    document.body.innerHTML = '<div id="root"></div>';

    await act(async () => { await import("../src/main"); });

    const login = document.querySelector<HTMLElement>(".access-card")!;
    const wordmark = login.querySelector<HTMLImageElement>("img.access-brand-logo");
    expect(wordmark?.src).toContain("/brand/emke-wordmark.png");
    expect(wordmark?.alt).toBe("EMKE");
    expect(login.querySelector("h1")?.textContent).toContain("EMKE DESIGN REVIEW");
  });

  it("keeps preferences outside the card and exposes only language and appearance", async () => {
    localStorage.clear();
    localStorage.setItem("emke-language", "zh");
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
    expect(dialog.textContent).toContain("界面主题");
    expect(dialog.querySelector(".account-settings-user")).toBeNull();
    expect(dialog.querySelector(".avatar")).toBeNull();
    expect(dialog.textContent).not.toContain("切换身份");
    expect(dialog.textContent).not.toContain("退出登录");
  });
});
