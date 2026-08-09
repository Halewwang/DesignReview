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
