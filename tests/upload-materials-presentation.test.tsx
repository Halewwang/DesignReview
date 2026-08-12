/** @vitest-environment happy-dom */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveCssDeclarations } from "./css-cascade";

const stylesSource = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Runtime = typeof globalThis & {
  __emkeReviewRoot?: { unmount: () => void };
};

function contrastRatio(first: string, second: string) {
  const luminance = (color: string) => {
    const channels = color.match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const values = [luminance(first), luminance(second)].sort((left, right) => right - left);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

async function renderNewTask(uploadResponseStatus = 200) {
  localStorage.setItem("emke-session", JSON.stringify({
    token: "designer-token",
    accountId: "designer.yman",
    role: "设计师",
    name: "Yman",
    expiresAt: "2027-08-12T00:00:00.000Z"
  }));
  localStorage.setItem("emke-navigation:v1", JSON.stringify({ view: "new", activeTaskId: null }));
  localStorage.setItem("emke-language", "zh");
  localStorage.setItem("emke-theme:v1", "light");
  document.body.innerHTML = '<div id="root"></div>';
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    if (String(input) === "/api/health") {
      return new Response(JSON.stringify({ maxUploadImagesPerTask: 9 }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (String(input) === "/api/reviews/upload-images") {
      return new Response(JSON.stringify(uploadResponseStatus === 202 ? { task: { id: "created-task" } } : { error: "数据库暂时不可用，请稍后重试" }), {
        status: uploadResponseStatus,
        headers: { "Content-Type": "application/json" }
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }));

  await act(async () => { await import("../src/main"); });
  await act(async () => undefined);
}

async function uploadFiles(files: File[]) {
  const input = document.querySelector<HTMLInputElement>('.image-dropzone input[type="file"]')!;
  const transfer = new DataTransfer();
  files.forEach((file) => transfer.items.add(file));
  Object.defineProperty(input, "files", { configurable: true, value: transfer.files });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  });
}

beforeEach(() => {
  history.replaceState(null, "", "/");
});

afterEach(async () => {
  const runtime = globalThis as Runtime;
  if (runtime.__emkeReviewRoot) await act(async () => runtime.__emkeReviewRoot!.unmount());
  delete runtime.__emkeReviewRoot;
  document.head.querySelectorAll("style[data-upload-test]").forEach((element) => element.remove());
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("review material uploads", () => {
  it("offers uploaded images as the only submission method", async () => {
    await renderNewTask();

    expect(document.querySelector('.image-dropzone input[type="file"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain("Figma 链接");
    expect(document.body.textContent).not.toContain("Figma 项目链接");
    expect(document.querySelector('.figma-source-field')).toBeNull();
  });

  it("keeps the native file input keyboard-focusable and gives the dropzone a visible focus state", async () => {
    await renderNewTask();
    const input = document.querySelector<HTMLInputElement>('.image-dropzone input[type="file"]')!;
    const inputCss = resolveCssDeclarations(stylesSource, ".image-dropzone input", 390);
    const focusCss = resolveCssDeclarations(stylesSource, ".image-dropzone:focus-within", 390);

    input.focus();

    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-label")).toBe("选择 PNG / JPG / WebP 图片");
    expect(inputCss.display).not.toBe("none");
    expect(inputCss).toMatchObject({ position: "absolute", inset: "0", opacity: "0", width: "100%", height: "100%" });
    expect(focusCss["box-shadow"]).toBeTruthy();
  });

  it("renders single and multiple previews with the complete filename and an image-specific remove control", async () => {
    await renderNewTask();
    const longName = "iwEdAqNqcGcDAQTRJAQF0REsBrCspvX3bmxSMgpOqUAhmjgAB9IMbCKnCAAJomltCgAL0gC7kHg.jpg";

    await uploadFiles([new File([new Uint8Array(2_048)], longName, { type: "image/jpeg" })]);
    expect(document.querySelectorAll(".upload-preview-card")).toHaveLength(1);

    await uploadFiles([new File([new Uint8Array(4_096)], "second.png", { type: "image/png" })]);
    await uploadFiles([new File([new Uint8Array(8_192)], "third.webp", { type: "image/webp" })]);

    const cards = [...document.querySelectorAll<HTMLElement>(".upload-preview-card")];
    expect(cards).toHaveLength(3);
    expect(cards[0].querySelector("strong")?.textContent).toBe(longName);
    expect(cards[0].querySelector("strong")?.getAttribute("title")).toBe(longName);
    expect(cards[0].querySelector(".upload-preview-meta")?.textContent).toContain("2 KB");
    expect(cards[0].querySelector<HTMLButtonElement>("button")?.getAttribute("aria-label")).toContain(longName);
  });

  it("reuses one submission key when the same upload is retried after a temporary database failure", async () => {
    await renderNewTask(503);
    const title = document.querySelector<HTMLInputElement>('.basic-information input[required]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(title, "Retry-safe review");
      title.dispatchEvent(new Event("input", { bubbles: true }));
      title.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await uploadFiles([new File([new Uint8Array(2_048)], "retry.png", { type: "image/png" })]);
    const submit = document.querySelector<HTMLButtonElement>('form button[type="submit"]')!;

    await act(async () => {
      submit.click();
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 30));
    });
    await act(async () => {
      submit.click();
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 30));
    });

    const uploadCalls = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/reviews/upload-images");
    expect(uploadCalls).toHaveLength(2);
    const keys = uploadCalls.map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys[0]).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  it.each([
    ["light", "rgb(255, 255, 255)", "rgb(31, 32, 33)"],
    ["dark", "rgb(42, 43, 44)", "rgb(249, 249, 249)"]
  ])("uses the %s form surface instead of a fixed contrasting upload background", (theme, background, foreground) => {
    document.documentElement.dataset.theme = theme;
    const style = document.createElement("style");
    style.dataset.uploadTest = "true";
    style.textContent = `${stylesSource}\nhtml[data-theme="${theme}"] {
      --field-background: ${background};
      --field-foreground: ${foreground};
      --foreground: ${foreground};
      --muted: rgb(120, 121, 122);
      --border: rgb(190, 191, 192);
      --surface-secondary: rgb(238, 239, 240);
    }`;
    document.head.append(style);
    document.body.innerHTML = `
      <section class="form-section review-assets">
        <div class="form-section-content">
          <section class="image-upload-field">
            <label class="image-dropzone"><span>Choose images</span><small>Up to 9 images</small></label>
          </section>
        </div>
      </section>`;

    const dropzone = getComputedStyle(document.querySelector(".image-dropzone")!);
    expect(dropzone.backgroundColor).toBe(background);
    expect(dropzone.color).toBe(foreground);
    expect(dropzone.borderColor).toBe("rgb(190, 191, 192)");
    expect(contrastRatio(dropzone.backgroundColor, dropzone.color)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the final preview grid, metadata, thumbnail, and remove control inside narrow cards", () => {
    const section = resolveCssDeclarations(stylesSource, ".review-assets", 390);
    const sectionContent = resolveCssDeclarations(stylesSource, ".review-assets .form-section-content", 390);
    const grid = resolveCssDeclarations(stylesSource, ".upload-preview-grid", 390);
    const card = resolveCssDeclarations(stylesSource, ".upload-preview-card", 390);
    const metadata = resolveCssDeclarations(stylesSource, ".upload-preview-meta", 390);
    const thumbnail = resolveCssDeclarations(stylesSource, ".upload-preview-card .thumb", 390);
    const remove = resolveCssDeclarations(stylesSource, ".upload-preview-card .danger", 390);

    expect(section["min-width"]).toBe("0");
    expect(sectionContent["min-width"]).toBe("0");
    expect(grid["min-width"]).toBe("0");
    expect(grid.width).toBe("100%");
    expect(grid["grid-template-columns"]).toBe("repeat(auto-fit, minmax(min(100%, 170px), 1fr))");
    expect(card).toMatchObject({ "min-width": "0", width: "100%", overflow: "hidden" });
    expect(metadata).toMatchObject({ "min-width": "0", overflow: "hidden" });
    expect(thumbnail).toMatchObject({ "min-width": "0", width: "100%", overflow: "hidden" });
    expect(remove).toMatchObject({ top: "6px", right: "6px", "max-width": "calc(100% - 12px)" });
  });
});
