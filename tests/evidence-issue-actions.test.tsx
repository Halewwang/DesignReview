/** @vitest-environment happy-dom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EvidenceIssueComposer,
  EvidenceIssueControls,
  IssueModerationHistory
} from "../src/review/EvidenceIssueActions";
import { canMutateEvidenceIssues } from "../src/review/evidenceIssuePermissions";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const t = (key: string) => key;
const label = (value: string) => value;
const frame = { id: "frame-2", frameName: "Hero" };
const issue = {
  id: "issue-1",
  submissionRound: 2,
  title: "Logo contrast",
  type: "品牌一致性",
  severity: "中等",
  frameId: frame.id,
  frameName: frame.frameName,
  description: "Contrast is too low",
  suggestion: "Increase contrast",
  mustFix: false,
  resolutionStatus: "待解决",
  origin: "ai" as const,
  annotationSuggestion: { type: "point" as const, xPercent: 25, yPercent: 30 }
};

async function render(element: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return host;
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value");
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("evidence issue mutation permissions", () => {
  it("allows exactly the current stage owner and keeps historical rounds read-only", () => {
    expect(canMutateEvidenceIssues("部门负责人", "department_review", 2, 2)).toBe(true);
    expect(canMutateEvidenceIssues("运营", "operation_review", 2, 2)).toBe(true);
    expect(canMutateEvidenceIssues("运营", "department_review", 2, 2)).toBe(false);
    expect(canMutateEvidenceIssues("部门负责人", "operation_review", 2, 2)).toBe(false);
    expect(canMutateEvidenceIssues("设计师", "department_review", 2, 2)).toBe(false);
    expect(canMutateEvidenceIssues("管理员", "operation_review", 2, 2)).toBe(false);
    expect(canMutateEvidenceIssues("部门负责人", "department_review", 2, 1)).toBe(false);
    expect(canMutateEvidenceIssues("运营", "operation_review", 2, 1)).toBe(false);
  });

  it.each([
    ["部门负责人", "department_review"],
    ["运营", "operation_review"]
  ] as const)("renders adjustment actions in the issue list for %s", (role, status) => {
    const html = renderToStaticMarkup(
      <EvidenceIssueControls
        role={role}
        status={status}
        submissionRound={2}
        selectedRound={2}
        issue={issue}
        actions={{ addDepartmentIssue: vi.fn(), moderateIssue: vi.fn() }}
        onChanged={() => undefined}
        t={t}
        label={label}
      />
    );
    expect(html).toContain("Update issue");
    expect(html).toContain("Exclude issue");
    expect(html).not.toContain("Moderation reason");
  });

  it("does not render mutation controls for another role or a historical round", () => {
    const renderControls = (role: "设计师" | "部门负责人" | "运营" | "管理员", selectedRound: number) => renderToStaticMarkup(
      <EvidenceIssueControls
        role={role}
        status="department_review"
        submissionRound={2}
        selectedRound={selectedRound}
        issue={issue}
        actions={{ addDepartmentIssue: vi.fn(), moderateIssue: vi.fn() }}
        onChanged={() => undefined}
        t={t}
        label={label}
      />
    );
    expect(renderControls("设计师", 2)).toBe("");
    expect(renderControls("管理员", 2)).toBe("");
    expect(renderControls("部门负责人", 1)).toBe("");
  });

  it("requires a reason, submits exclusion, and refreshes without replacing list state", async () => {
    const moderateIssue = vi.fn(async () => undefined);
    const onChanged = vi.fn();
    const host = await render(
      <EvidenceIssueControls
        role="运营"
        status="operation_review"
        submissionRound={2}
        selectedRound={2}
        issue={issue}
        actions={{ addDepartmentIssue: vi.fn(), moderateIssue }}
        onChanged={onChanged}
        t={t}
        label={label}
      />
    );
    const openExclude = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Exclude issue")!;
    await act(async () => openExclude.click());
    const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
    const confirmExclude = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Exclude issue")!;
    expect(confirmExclude.disabled).toBe(true);
    await act(async () => setValue(dialog.querySelector<HTMLTextAreaElement>('[name="issue-moderation-reason"]')!, "Not relevant to this channel"));
    expect(confirmExclude.disabled).toBe(false);
    await act(async () => confirmExclude.click());
    await act(async () => undefined);
    expect(moderateIssue).toHaveBeenCalledWith("issue-1", { action: "exclude", reason: "Not relevant to this channel" });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("submits only the approved field that actually changed and leaves annotation metadata untouched", async () => {
    const moderateIssue = vi.fn(async () => undefined);
    const onChanged = vi.fn();
    const host = await render(
      <EvidenceIssueControls
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        issue={issue}
        actions={{ addDepartmentIssue: vi.fn(), moderateIssue }}
        onChanged={onChanged}
        t={t}
        label={label}
      />
    );
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Update issue")!.click());
    const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
    const textareas = dialog.querySelectorAll<HTMLTextAreaElement>("textarea");
    await act(async () => {
      setValue(dialog.querySelector<HTMLInputElement>('input[type="text"]') ?? dialog.querySelector<HTMLInputElement>("input")!, "Updated contrast");
      setValue(textareas.item(2), "Confirm the corrected point");
      dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);
    expect(moderateIssue).toHaveBeenCalledWith("issue-1", {
      action: "update",
      reason: "Confirm the corrected point",
      changes: { title: "Updated contrast" }
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("does not overwrite a concurrent untouched-field update with the editor's stale draft", async () => {
    const moderateIssue = vi.fn(async () => undefined);
    const panel = (currentIssue: React.ComponentProps<typeof EvidenceIssueControls>["issue"]) => (
      <EvidenceIssueControls
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        issue={currentIssue}
        actions={{ addDepartmentIssue: vi.fn(), moderateIssue }}
        onChanged={() => undefined}
        t={t}
        label={label}
      />
    );
    const host = await render(panel(issue));
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Update issue")!.click());
    const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
    const title = dialog.querySelector<HTMLInputElement>("input")!;
    const reason = dialog.querySelectorAll<HTMLTextAreaElement>("textarea").item(2);
    await act(async () => {
      setValue(title, "Updated title after concurrent change");
      setValue(reason, "Only change the title");
      root!.render(panel({ ...issue, severity: "严重" }));
    });
    await act(async () => dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => undefined);
    expect(moderateIssue).toHaveBeenCalledWith("issue-1", {
      action: "update",
      reason: "Only change the title",
      changes: { title: "Updated title after concurrent change" }
    });
  });

  it("focuses the modal, traps Tab, closes with Escape, and restores its trigger", async () => {
    const host = await render(
      <EvidenceIssueControls
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        issue={issue}
        actions={{ addDepartmentIssue: vi.fn(), moderateIssue: vi.fn() }}
        onChanged={() => undefined}
        t={t}
        label={label}
      />
    );
    const trigger = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Update issue")!;
    trigger.focus();
    await act(async () => trigger.click());
    const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
    expect(dialog).not.toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    const focusable = dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])');
    focusable.item(focusable.length - 1).focus();
    await act(async () => dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
    expect(document.activeElement).toBe(focusable.item(0));
    await act(async () => dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("restores an excluded issue only after a reason is entered", async () => {
    const moderateIssue = vi.fn(async () => undefined);
    const host = await render(
      <EvidenceIssueControls
        role="运营"
        status="operation_review"
        submissionRound={2}
        selectedRound={2}
        issue={{ ...issue, excluded: true }}
        actions={{ addDepartmentIssue: vi.fn(), moderateIssue }}
        onChanged={() => undefined}
        t={t}
        label={label}
      />
    );
    const openRestore = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Restore issue")!;
    await act(async () => openRestore.click());
    const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
    const restore = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Restore issue")!;
    expect(restore.disabled).toBe(true);
    await act(async () => setValue(dialog.querySelector<HTMLTextAreaElement>('[name="issue-moderation-reason"]')!, "Restore after channel review"));
    await act(async () => restore.click());
    await act(async () => undefined);
    expect(moderateIssue).toHaveBeenCalledWith("issue-1", { action: "restore", reason: "Restore after channel review" });
  });

  it("gives the exclude/restore reason modal the same Escape and focus restoration behavior", async () => {
    const host = await render(
      <EvidenceIssueControls
        role="运营"
        status="operation_review"
        submissionRound={2}
        selectedRound={2}
        issue={issue}
        actions={{ addDepartmentIssue: vi.fn(), moderateIssue: vi.fn() }}
        onChanged={() => undefined}
        t={t}
        label={label}
      />
    );
    const trigger = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Exclude issue")!;
    trigger.focus();
    await act(async () => trigger.click());
    const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    await act(async () => dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("compact evidence issue composer", () => {
  it("restores the list add trigger after the composer closes with Escape", async () => {
    function Harness() {
      const [open, setOpen] = React.useState(false);
      return <><button type="button" onClick={() => setOpen(true)}>Open composer</button>{open ? <EvidenceIssueComposer open frames={[frame]} actions={{ addDepartmentIssue: vi.fn(), moderateIssue: vi.fn() }} onChanged={() => undefined} onClose={() => setOpen(false)} t={t} label={label} /> : null}</>;
    }
    const host = await render(<Harness />);
    const trigger = host.querySelector<HTMLButtonElement>("button")!;
    trigger.focus();
    await act(async () => trigger.click());
    const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    await act(async () => dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("adds a point created from the image through the same compact dialog and refreshes once", async () => {
    const addDepartmentIssue = vi.fn(async () => undefined);
    const onChanged = vi.fn();
    const onClose = vi.fn();
    const host = await render(
      <EvidenceIssueComposer
        open
        frames={[frame]}
        initialFrameId={frame.id}
        initialAnnotation={{ type: "point", xPercent: 31.25, yPercent: 62.5 }}
        actions={{ addDepartmentIssue, moderateIssue: vi.fn() }}
        onChanged={onChanged}
        onClose={onClose}
        t={t}
        label={label}
      />
    );

    const dialog = host.querySelector<HTMLDialogElement>("dialog")!;
    expect(dialog.classList.contains("evidence-issue-dialog")).toBe(true);
    expect(dialog.querySelector('input[name="evidence-issue-x"]')?.getAttribute("value")).toBe("31.25");
    expect(dialog.querySelector('input[name="evidence-issue-y"]')?.getAttribute("value")).toBe("62.5");
    const textareas = dialog.querySelectorAll<HTMLTextAreaElement>("textarea");
    await act(async () => {
      setValue(dialog.querySelector<HTMLInputElement>('input[name="evidence-issue-title"]')!, "Manual point");
      setValue(textareas.item(0), "Point judgment");
      setValue(textareas.item(1), "Point suggestion");
      setValue(textareas.item(2), "Clicked image evidence");
      dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);

    expect(addDepartmentIssue).toHaveBeenCalledWith(expect.objectContaining({
      title: "Manual point",
      frameId: "frame-2",
      reason: "Clicked image evidence",
      annotationSuggestion: { type: "point", xPercent: 31.25, yPercent: 62.5 }
    }));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("also supports adding an issue without a canvas annotation", async () => {
    const addDepartmentIssue = vi.fn(async () => undefined);
    const host = await render(
      <EvidenceIssueComposer
        open
        frames={[frame]}
        actions={{ addDepartmentIssue, moderateIssue: vi.fn() }}
        onChanged={() => undefined}
        onClose={() => undefined}
        t={t}
        label={label}
      />
    );
    const form = host.querySelector<HTMLFormElement>("form")!;
    const textareas = form.querySelectorAll<HTMLTextAreaElement>("textarea");
    await act(async () => {
      setValue(form.querySelector<HTMLInputElement>('input[name="evidence-issue-title"]')!, "List-only issue");
      setValue(textareas.item(0), "No point judgment");
      setValue(textareas.item(1), "No point suggestion");
      setValue(textareas.item(2), "Direct list addition");
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);
    expect(addDepartmentIssue).toHaveBeenCalledWith(expect.objectContaining({
      title: "List-only issue",
      reason: "Direct list addition",
      frameId: undefined,
      annotationSuggestion: undefined
    }));
  });
});

describe("issue moderation history", () => {
  it("keeps reasons and before/after values accessible without rendering a second issue list or add form", () => {
    const html = renderToStaticMarkup(
      <IssueModerationHistory
        submissionRound={2}
        selectedRound={2}
        moderations={[{
          id: "moderation-1",
          issueId: "issue-1",
          submissionRound: 2,
          action: "update",
          reason: "Match the current channel",
          before: { severity: "轻微" },
          after: { severity: "中等" },
          actorName: "Owen",
          actorRole: "运营",
          createdAt: "2026-08-13T01:00:00.000Z"
        }]}
        t={t}
        label={label}
      />
    );
    expect(html).toContain("Match the current channel");
    expect(html).toContain("轻微");
    expect(html).toContain("中等");
    expect(html).not.toContain("department-effective-issues");
    expect(html).not.toContain("department-add-issue-form");
  });
});
