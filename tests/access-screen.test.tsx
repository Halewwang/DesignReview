/** @vitest-environment happy-dom */
import { act } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type RootHandle = { unmount: () => void };
const stylesSource = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

function parseCssColor(value: string): [number, number, number] | null {
  const hex = value.match(/^#([\da-f]{6})$/i)?.[1];
  if (hex) {
    return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)) as [number, number, number];
  }

  const rgb = value.match(/^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/i);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

function contrastRatio(first: [number, number, number], second: [number, number, number]): number {
  const luminance = ([red, green, blue]: [number, number, number]) => {
    const linear = (channel: number) => {
      const normalized = channel / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
  };
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

afterEach(async () => {
  const runtime = globalThis as typeof globalThis & { __emkeReviewRoot?: RootHandle };
  if (runtime.__emkeReviewRoot) await act(async () => runtime.__emkeReviewRoot!.unmount());
  delete runtime.__emkeReviewRoot;
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-theme");
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("login screen preferences integration", () => {
  it("shows the generic login failure in the selected interface language", async () => {
    localStorage.setItem("emke-language", "en");
    document.body.innerHTML = '<div id="root"></div>';
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ error: "账号或访问码错误" }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    )));

    await act(async () => { await import("../src/main"); });
    const card = document.querySelector<HTMLFormElement>(".access-card")!;
    const accountInput = card.querySelector<HTMLInputElement>('input[name="accountId"]')!;
    const codeInput = card.querySelector<HTMLInputElement>('input[name="accessCode"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(accountInput, "disabled.browser");
      accountInput.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(codeInput, "browser-access-code");
      codeInput.dispatchEvent(new Event("input", { bubbles: true }));
      card.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(card.textContent).toContain("Invalid account or access code");
    expect(card.textContent).not.toContain("账号或访问码错误");
  });

  it("shows only account ID and access code and keeps the server-returned identity", async () => {
    localStorage.setItem("emke-language", "zh");
    document.body.innerHTML = '<div id="root"></div>';
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) === "/api/access") {
        expect(JSON.parse(String(init?.body))).toEqual({ accountId: "designer.hale", accessCode: "trusted-code" });
        return new Response(JSON.stringify({ session: {
          token: "trusted-token",
          accountId: "designer.hale",
          role: "设计师",
          name: "Hale from server",
          expiresAt: "2027-08-12T00:00:00.000Z"
        } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => { await import("../src/main"); });
    const card = document.querySelector<HTMLFormElement>(".access-card")!;
    const inputs = [...card.querySelectorAll<HTMLInputElement>("input")];
    expect(inputs).toHaveLength(2);
    expect(card.querySelector("select")).toBeNull();
    expect(card.textContent).toContain("账户 ID");
    expect(card.textContent).toContain("访问口令");
    expect(card.textContent).not.toContain("当前身份");
    expect(card.textContent).not.toContain("姓名");

    const accountInput = card.querySelector<HTMLInputElement>('input[name="accountId"]')!;
    const codeInput = card.querySelector<HTMLInputElement>('input[name="accessCode"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(accountInput, "designer.hale");
      accountInput.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(codeInput, "trusted-code");
      codeInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      card.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      card.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/access")).toHaveLength(1);
    expect(document.body.textContent).toContain("Hale from server");
    expect(JSON.parse(localStorage.getItem("emke-session")!)).toEqual({
      token: "trusted-token",
      accountId: "designer.hale",
      role: "设计师",
      name: "Hale from server",
      expiresAt: "2027-08-12T00:00:00.000Z"
    });
  });

  it.each(["切换账户", "退出登录"])("clears the current account before %s cleanup completes", async (action) => {
    localStorage.setItem("emke-language", "zh");
    localStorage.setItem("emke-session", JSON.stringify({
      token: "old-token",
      accountId: "designer.old",
      role: "设计师",
      name: "Old account",
      expiresAt: "2027-08-12T00:00:00.000Z"
    }));
    document.body.innerHTML = '<div id="root"></div>';
    let resolveLogout!: (response: Response) => void;
    const pendingLogout = new Promise<Response>((resolve) => { resolveLogout = resolve; });
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      if (String(input) === "/api/session" && init?.method === "DELETE") return pendingLogout;
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } }));
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => { await import("../src/main"); await Promise.resolve(); });
    await act(async () => document.querySelector<HTMLButtonElement>(".sidebar-account-trigger")!.click());
    const actionButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes(action))!;
    await act(async () => actionButton.click());

    expect(document.querySelector(".access-card")).not.toBeNull();
    expect(localStorage.getItem("emke-session")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/api/session", expect.objectContaining({
      method: "DELETE",
      headers: { Authorization: "Bearer old-token" },
      keepalive: true
    }));
    resolveLogout(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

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

  it("keeps the desktop wordmark complete and visually restrained", async () => {
    (window as unknown as Window & { happyDOM: { setInnerWidth: (width: number) => void } }).happyDOM.setInnerWidth(1440);
    const style = document.createElement("style");
    style.textContent = stylesSource;
    document.head.append(style);
    document.body.innerHTML = '<div id="root"></div>';

    await act(async () => { await import("../src/main"); });

    const wordmark = document.querySelector<HTMLImageElement>(".access-brand-logo")!;
    const wordmarkStyle = getComputedStyle(wordmark);
    expect({ width: wordmarkStyle.getPropertyValue("width"), height: wordmarkStyle.height, objectFit: wordmarkStyle.objectFit }).toEqual({
      width: "196px", height: "auto", objectFit: "contain"
    });
  });

  it("keeps the mobile wordmark complete at a smaller fixed width", async () => {
    (window as unknown as Window & { happyDOM: { setInnerWidth: (width: number) => void } }).happyDOM.setInnerWidth(390);
    const style = document.createElement("style");
    style.textContent = stylesSource;
    document.head.append(style);
    document.body.innerHTML = '<div id="root"></div>';

    await act(async () => { await import("../src/main"); });

    const wordmark = document.querySelector<HTMLImageElement>(".access-brand-logo")!;
    const wordmarkStyle = getComputedStyle(wordmark);
    expect({ width: wordmarkStyle.getPropertyValue("width"), height: wordmarkStyle.height, objectFit: wordmarkStyle.objectFit }).toEqual({
      width: "168px", height: "auto", objectFit: "contain"
    });
  });

  it("gives the unchanged black wordmark at least 4.5:1 contrast in the final dark-theme cascade", async () => {
    localStorage.setItem("emke-theme:v1", "dark");
    const style = document.createElement("style");
    style.textContent = stylesSource;
    document.head.append(style);
    document.body.innerHTML = '<div id="root"></div>';

    await act(async () => { await import("../src/main"); });

    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    const support = document.querySelector<HTMLElement>(".access-brand-logo-support");
    expect(support).not.toBeNull();
    if (!support) return;

    const supportStyle = getComputedStyle(support);
    const supportColor = parseCssColor(supportStyle.backgroundColor);
    expect(supportColor).toEqual([235, 235, 235]);
    expect(contrastRatio([15, 15, 15], supportColor!)).toBeGreaterThanOrEqual(4.5);
    expect({
      maxWidth: supportStyle.maxWidth,
      padding: supportStyle.padding,
      borderRadius: supportStyle.borderRadius
    }).toEqual({ maxWidth: "100%", padding: "10px 14px", borderRadius: "14px" });

    const wordmark = support.querySelector<HTMLImageElement>(".access-brand-logo")!;
    expect(wordmark.src).toContain("/brand/emke-wordmark.png");
    expect(["", "none"]).toContain(getComputedStyle(wordmark).filter);
  });

  it("keeps the wordmark support transparent in the final light-theme cascade", async () => {
    localStorage.setItem("emke-theme:v1", "light");
    const style = document.createElement("style");
    style.textContent = stylesSource;
    document.head.append(style);
    document.body.innerHTML = '<div id="root"></div>';

    await act(async () => { await import("../src/main"); });

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    const support = document.querySelector<HTMLElement>(".access-brand-logo-support");
    expect(support).not.toBeNull();
    if (!support) return;

    expect(["", "transparent", "rgba(0, 0, 0, 0)"]).toContain(getComputedStyle(support).backgroundColor);
    const wordmark = support.querySelector<HTMLImageElement>(".access-brand-logo")!;
    expect(wordmark.src).toContain("/brand/emke-wordmark.png");
    expect(["", "none"]).toContain(getComputedStyle(wordmark).filter);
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
    expect(dialog.textContent).not.toContain("切换账户");
    expect(dialog.textContent).not.toContain("退出登录");
  });
});
