/** @vitest-environment happy-dom */
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useAccountSettingsOverlay } from "../src/useAccountSettingsOverlay";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type RectFixture = Pick<DOMRect, "left" | "right" | "bottom" | "width" | "height">;

let geometry: { trigger: RectFixture; panel: RectFixture } | null = null;
const initialInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
const initialInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");

function useFixtureGeometry(element: HTMLElement, target: "trigger" | "panel") {
  element.getBoundingClientRect = () => geometry![target] as DOMRect;
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

function Harness() {
  const [open, setOpen] = useState(false);
  const overlay = useAccountSettingsOverlay(open, setOpen);
  return (
    <div>
      <button
        ref={(element) => {
          if (element && geometry) useFixtureGeometry(element, "trigger");
        }}
        type="button"
        aria-expanded={open}
        onClick={(event) => overlay.toggleFrom(event.currentTarget)}
      >
        Account
      </button>
      {open ? (
        <section
          ref={(element) => {
            overlay.panelRef.current = element;
            if (element && geometry) useFixtureGeometry(element, "panel");
          }}
          role="dialog"
        >
          <button type="button">Language</button>
          <button type="button" onClick={() => overlay.close()}>Close</button>
          <button type="button" onClick={() => overlay.close({ restoreFocus: false })}>
            Close without restoring focus
          </button>
        </section>
      ) : null}
    </div>
  );
}

const responsiveGeometry = {
  desktop: { left: 40, right: 100, bottom: 700, width: 60, height: 44 },
  mobile: { left: 330, right: 374, bottom: 56, width: 44, height: 44 },
  panel: { left: 0, right: 200, bottom: 160, width: 200, height: 160 }
} satisfies Record<"desktop" | "mobile" | "panel", RectFixture>;

function installResponsiveTriggerStyles() {
  const style = document.createElement("style");
  style.textContent = `
    .desktop-trigger-shell { display: block; }
    .mobile-trigger-shell { display: none; }
    @media (max-width: 760px) {
      .desktop-trigger-shell { display: none; }
      .mobile-trigger-shell { display: block; }
    }
  `;
  document.head.append(style);
}

function ResponsiveHarness() {
  const [open, setOpen] = useState(false);
  const overlay = useAccountSettingsOverlay(open, setOpen);
  return (
    <div>
      <div className="desktop-trigger-shell">
        <button
          ref={(element) => {
            overlay.desktopTriggerRef(element);
            if (element) element.getBoundingClientRect = () => responsiveGeometry.desktop as DOMRect;
          }}
          type="button"
          aria-label="Desktop account"
          onClick={(event) => overlay.toggleFrom(event.currentTarget)}
        >
          Desktop account
        </button>
      </div>
      <div className="mobile-trigger-shell">
        <button
          ref={(element) => {
            overlay.mobileTriggerRef(element);
            if (element) element.getBoundingClientRect = () => responsiveGeometry.mobile as DOMRect;
          }}
          type="button"
          aria-label="Mobile account"
          onClick={(event) => overlay.toggleFrom(event.currentTarget)}
        >
          Mobile account
        </button>
      </div>
      {open ? (
        <section
          ref={(element) => {
            overlay.panelRef.current = element;
            if (element) element.getBoundingClientRect = () => responsiveGeometry.panel as DOMRect;
          }}
          role="dialog"
        >
          <button type="button">Language</button>
        </section>
      ) : null}
    </div>
  );
}

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
  geometry = null;
  if (initialInnerWidth) Object.defineProperty(window, "innerWidth", initialInnerWidth);
  else delete (window as Window & { innerWidth?: number }).innerWidth;
  if (initialInnerHeight) Object.defineProperty(window, "innerHeight", initialInnerHeight);
  else delete (window as Window & { innerHeight?: number }).innerHeight;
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

  it("does not close from its unmarked trigger", async () => {
    const { host, root } = await renderHarness();
    const trigger = host.querySelector("button")!;
    await act(async () => trigger.click());

    expect(trigger.hasAttribute("data-account-settings-trigger")).toBe(false);
    await act(async () => trigger.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => root.unmount());
  });

  it("does not restore focus when close opts out", async () => {
    const { host, root } = await renderHarness();
    const trigger = host.querySelector("button")!;
    await act(async () => trigger.click());
    const closeWithoutFocus = [...host.querySelectorAll('[role="dialog"] button')]
      .find((button) => button.textContent === "Close without restoring focus")!;
    closeWithoutFocus.focus();

    await act(async () => closeWithoutFocus.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).not.toBe(trigger);
    await act(async () => root.unmount());
  });

  it("positions initially and repositions on resize and capture scroll", async () => {
    setViewport(1000, 800);
    geometry = {
      trigger: { left: 100, right: 160, bottom: 60, width: 60, height: 20 },
      panel: { left: 0, right: 200, bottom: 160, width: 200, height: 160 },
    };
    const { host, root } = await renderHarness();
    const trigger = host.querySelector("button")!;
    await act(async () => trigger.click());
    const panel = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(panel.style.getPropertyValue("--account-settings-left")).toBe("172px");
    expect(panel.style.getPropertyValue("--account-settings-top")).toBe("12px");

    geometry = {
      trigger: { left: 900, right: 960, bottom: 500, width: 60, height: 20 },
      panel: { left: 0, right: 200, bottom: 160, width: 200, height: 160 },
    };
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(panel.style.getPropertyValue("--account-settings-left")).toBe("688px");
    expect(panel.style.getPropertyValue("--account-settings-top")).toBe("340px");

    geometry = {
      trigger: { left: 300, right: 360, bottom: 780, width: 60, height: 20 },
      panel: { left: 0, right: 200, bottom: 160, width: 200, height: 160 },
    };
    const scroller = document.createElement("div");
    document.body.append(scroller);
    await act(async () => scroller.dispatchEvent(new Event("scroll")));
    expect(panel.style.getPropertyValue("--account-settings-left")).toBe("372px");
    expect(panel.style.getPropertyValue("--account-settings-top")).toBe("620px");
    await act(async () => root.unmount());
  });

  it("switches positioning, trigger containment, and focus restoration to the visible trigger across the mobile breakpoint", async () => {
    (window as Window & { happyDOM: { setInnerWidth: (width: number) => void } }).happyDOM.setInnerWidth(1000);
    setViewport(1000, 800);
    installResponsiveTriggerStyles();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<ResponsiveHarness />));

    const desktopTrigger = host.querySelector<HTMLButtonElement>('[aria-label="Desktop account"]')!;
    const mobileTrigger = host.querySelector<HTMLButtonElement>('[aria-label="Mobile account"]')!;
    await act(async () => desktopTrigger.click());
    const panel = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(panel.style.getPropertyValue("--account-settings-left")).toBe("112px");

    (window as Window & { happyDOM: { setInnerWidth: (width: number) => void } }).happyDOM.setInnerWidth(390);
    setViewport(390, 800);
    document.head.replaceChildren();
    installResponsiveTriggerStyles();
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(panel.style.getPropertyValue("--account-settings-left")).toBe("118px");

    await act(async () => mobileTrigger.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(mobileTrigger);
    await act(async () => root.unmount());
  });
});
