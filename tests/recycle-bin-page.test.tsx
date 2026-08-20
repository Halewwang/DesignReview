/** @vitest-environment happy-dom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeleteProjectDialog } from "../src/recycle-bin/DeleteProjectDialog";
import { RecycleBinPage } from "../src/recycle-bin/RecycleBinPage";
import { createRecycleBinApi, type RecycleBinItem, type RecycleBinRequest } from "../src/recycle-bin/recycleBinApi";
import { formatRecycleDateTime, remainingRecycleTime } from "../src/recycle-bin/recycleBinPresentation";
import { canAccessRecycleBin, normalizeStoredReviewNavigation } from "../src/shared/reviewFlow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = (key: string, values?: Record<string, string | number>) => Object.entries(values ?? {}).reduce((copy, [name, value]) => copy.replaceAll(`{${name}}`, String(value)), key);
const label = (value: string) => value;
const zhTime = (key: string, values?: Record<string, string | number>) => t(({
  "{days} days {hours} hours remaining": "剩余 {days} 天 {hours} 小时",
  "{hours} hours {minutes} minutes remaining": "剩余 {hours} 小时 {minutes} 分钟",
  "{minutes} minutes {seconds} seconds remaining": "剩余 {minutes} 分钟 {seconds} 秒",
  "{seconds} seconds remaining": "剩余 {seconds} 秒",
  "Expired, awaiting cleanup": "已到期，等待清理"
} as Record<string, string>)[key] ?? key, values);
const item: RecycleBinItem = {
  id: "project-17",
  title: "Mirror page",
  deletedAt: "2026-08-13T10:00:00.000Z",
  purgeAfter: "2026-08-20T10:00:00.000Z",
  deletedByName: "Yman",
  deletedByRole: "设计师",
  previousStatus: "department_review",
  updatedAt: "2026-08-13T10:00:00.000Z"
};

let root: Root | null = null;

async function render(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

function setValue(control: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")?.set;
  setter?.call(control, value);
  control.dispatchEvent(new Event("input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("recycle-bin API client", () => {
  it("keeps recycle-bin navigation role-scoped even when a stale browser stores that view", () => {
    expect(canAccessRecycleBin("设计师")).toBe(true);
    expect(canAccessRecycleBin("部门负责人")).toBe(true);
    expect(canAccessRecycleBin("管理员")).toBe(true);
    expect(canAccessRecycleBin("运营")).toBe(false);
    expect(normalizeStoredReviewNavigation({ view: "recycle-bin", activeTaskId: "project-17" }, "运营")).toEqual({ view: "dashboard", activeTaskId: null });
  });

  it("uses the distinct recycle and restore endpoints with the current version", async () => {
    const request = vi.fn(async () => [item]) as unknown as RecycleBinRequest;
    const api = createRecycleBinApi(request);

    await api.list();
    await api.recycle("project-17", { reason: "duplicate submission", expectedUpdatedAt: item.updatedAt });
    await api.restore(item);

    expect(request).toHaveBeenNthCalledWith(1, "/api/recycle-bin");
    expect(request).toHaveBeenNthCalledWith(2, "/api/reviews/project-17/recycle", {
      method: "POST",
      body: { reason: "duplicate submission", expectedUpdatedAt: item.updatedAt }
    });
    expect(request).toHaveBeenNthCalledWith(3, "/api/recycle-bin/project-17/restore", {
      method: "POST",
      body: { expectedUpdatedAt: item.updatedAt }
    });
  });
});

describe("Recycle Bin time presentation", () => {
  it("uses translation keys and values for day, hour, minute, and expiry boundaries", () => {
    expect(remainingRecycleTime("2026-08-20T10:00:00.000Z", Date.parse("2026-08-19T10:00:00.000Z"))).toEqual({ key: "{days} days {hours} hours remaining", values: { days: 1, hours: 0 }, expired: false });
    expect(remainingRecycleTime("2026-08-20T10:00:00.000Z", Date.parse("2026-08-20T08:30:00.000Z"))).toEqual({ key: "{hours} hours {minutes} minutes remaining", values: { hours: 1, minutes: 30 }, expired: false });
    expect(remainingRecycleTime("2026-08-20T10:00:00.000Z", Date.parse("2026-08-20T09:59:20.000Z"))).toEqual({ key: "{minutes} minutes {seconds} seconds remaining", values: { minutes: 0, seconds: 40 }, expired: false });
    expect(remainingRecycleTime("2026-08-20T10:00:00.000Z", Date.parse("2026-08-20T10:00:00.000Z"))).toEqual({ key: "Expired, awaiting cleanup", values: undefined, expired: true });
  });

  it("formats deadlines according to the selected interface language", () => {
    expect(formatRecycleDateTime("2026-08-20T10:00:00.000Z", "zh")).toContain("年");
    expect(formatRecycleDateTime("2026-08-20T10:00:00.000Z", "en")).not.toContain("年");
  });
});

describe("DeleteProjectDialog", () => {
  it("requires a reason, makes the all-round warning explicit, sends the observed version, and restores focus on Escape", async () => {
    const onDelete = vi.fn(async () => undefined);
    function Harness() {
      const [open, setOpen] = React.useState(false);
      return <><button type="button" onClick={() => setOpen(true)}>Delete project</button>{open ? <DeleteProjectDialog task={{ id: "project-17", title: "Mirror page", updatedAt: item.updatedAt, submissionRound: 3 }} onDelete={onDelete} onClose={() => setOpen(false)} t={t} /> : null}</>;
    }
    const host = await render(<Harness />);
    const trigger = host.querySelector<HTMLButtonElement>("button")!;
    trigger.focus();
    await act(async () => trigger.click());

    const dialog = host.querySelector<HTMLDialogElement>('dialog[aria-label="Delete project"]')!;
    expect(dialog.textContent).toContain("All 3 review rounds will move to the Recycle Bin");
    const submit = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Delete project")!;
    expect(submit.disabled).toBe(true);

    await act(async () => setValue(dialog.querySelector<HTMLTextAreaElement>('textarea[name="delete-project-reason"]')!, "duplicate entry"));
    expect(submit.disabled).toBe(false);
    await act(async () => dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => trigger.click());
    const reopenedDialog = host.querySelector<HTMLDialogElement>('dialog[aria-label="Delete project"]')!;
    const reopenedSubmit = [...reopenedDialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Delete project")!;
    await act(async () => setValue(reopenedDialog.querySelector<HTMLTextAreaElement>('textarea[name="delete-project-reason"]')!, "duplicate entry"));
    await act(async () => reopenedSubmit.click());
    await act(async () => undefined);
    expect(onDelete).toHaveBeenCalledWith({ reason: "duplicate entry", expectedUpdatedAt: item.updatedAt });
    expect(host.querySelector("dialog")).toBeNull();
  });
});

describe("RecycleBinPage", () => {
  it("shows the server-owned deletion details, the live presentation-only countdown, and restores with the row version", async () => {
    const restore = vi.fn(async () => undefined);
    const host = await render(
      <RecycleBinPage
        items={[item]}
        loading={false}
        error=""
        role="设计师"
        language="en"
        now={() => Date.parse("2026-08-19T10:00:00.000Z")}
        onRefresh={vi.fn()}
        onRestore={restore}
        t={t}
        label={label}
      />
    );

    expect(host.textContent).toContain("Mirror page");
    expect(host.textContent).toContain("Deleted by Yman");
    expect(host.textContent).toContain("Previous stage");
    expect(host.textContent).toContain("department_review");
    expect(host.textContent).toContain("1 days 0 hours remaining");
    const restoreButton = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Restore project")!;
    await act(async () => restoreButton.click());
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent === "Restore project").at(-1)!.click());
    await act(async () => undefined);
    expect(restore).toHaveBeenCalledWith(item);
  });

  it("retains a stale row and exposes Refresh after a restore conflict", async () => {
    const conflict = Object.assign(new Error("Version changed"), { status: 409 });
    const onRefresh = vi.fn();
    const host = await render(
      <RecycleBinPage
        items={[item]}
        loading={false}
        error=""
        role="部门负责人"
        language="en"
        onRefresh={onRefresh}
        onRestore={vi.fn(async () => { throw conflict; })}
        t={t}
        label={label}
      />
    );

    const restoreButton = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Restore project")!;
    await act(async () => restoreButton.click());
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent === "Restore project").at(-1)!.click());
    await act(async () => undefined);
    expect(host.textContent).toContain("This project changed. Refresh and try again.");
    expect(host.textContent).toContain("Mirror page");
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Refresh")!.click());
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("covers loading, error, empty, and expired states without granting the browser authority over expiry", async () => {
    const loading = await render(<RecycleBinPage items={[]} loading error="" role="管理员" language="en" onRefresh={vi.fn()} onRestore={vi.fn()} t={t} label={label} />);
    expect(loading.textContent).toContain("Loading Recycle Bin...");
    await act(async () => root!.unmount());
    root = null;

    const failed = await render(<RecycleBinPage items={[]} loading={false} error="Network unavailable" role="管理员" language="en" onRefresh={vi.fn()} onRestore={vi.fn()} t={t} label={label} />);
    expect(failed.querySelector('[role="alert"]')?.textContent).toContain("Network unavailable");
    await act(async () => root!.unmount());
    root = null;

    const empty = await render(<RecycleBinPage items={[]} loading={false} error="" role="管理员" language="en" onRefresh={vi.fn()} onRestore={vi.fn()} t={t} label={label} />);
    expect(empty.textContent).toContain("No projects in the Recycle Bin");
    await act(async () => root!.unmount());
    root = null;

    expect(remainingRecycleTime("2026-08-13T10:00:00.000Z", Date.parse("2026-08-13T10:00:00.000Z"))).toEqual({ key: "Expired, awaiting cleanup", values: undefined, expired: true });
  });

  it("renders a Chinese countdown from the same server deadline", async () => {
    const host = await render(<RecycleBinPage items={[item]} loading={false} error="" role="设计师" language="zh" now={() => Date.parse("2026-08-19T10:00:00.000Z")} onRefresh={vi.fn()} onRestore={vi.fn()} t={zhTime} label={label} />);

    expect(host.textContent).toContain("剩余 1 天 0 小时");
    expect(host.textContent).toContain("年");
  });
});
