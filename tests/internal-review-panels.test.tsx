/** @vitest-environment happy-dom */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { act } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DepartmentReviewPanel } from "../src/review/DepartmentReviewPanel";
import { FinalSharePanel } from "../src/review/FinalSharePanel";
import { buildFinalShareMessage, resolveFinalShareUrl, selectRoundShare } from "../src/review/finalSharePresentation";
import { createInternalReviewActions } from "../src/review/internalReviewApi";
import { CurrentRoundBusinessActions, WorkflowActionPanel } from "../src/review/WorkflowActionPanel";
import { dashboardCommandCenter, filterReviewFramesByRound, reviewRoundNavigation, reviewTimelineLabelKeys, selectReviewRoundData } from "../src/shared/reviewFlow";
import type { ClientRole, ReviewStatus } from "../src/shared/reviewContracts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

const interpolate = (key: string, values?: Record<string, string | number>) => Object.entries(values ?? {})
  .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), key);

const issue = {
  id: "issue-ai-1",
  submissionRound: 2,
  title: "Logo contrast",
  type: "品牌一致性",
  severity: "中等",
  frameId: "frame-2",
  frameName: "Hero",
  description: "Logo contrast is too low",
  suggestion: "Increase contrast",
  mustFix: false,
  resolutionStatus: "待解决",
  origin: "ai" as const,
  annotationSuggestion: { type: "point" as const, xPercent: 25, yPercent: 30 },
  createdAt: "2026-05-13T01:20:13.000Z"
};

const noOpActions = {
  addDepartmentIssue: vi.fn(async () => undefined),
  moderateIssue: vi.fn(async () => undefined),
  appendOperationReview: vi.fn(async () => undefined),
  workflowAction: vi.fn(async () => undefined),
  getFinalShare: vi.fn(async () => ({ share: { id: "share-1", publicId: "public-1", submissionRound: 2, status: "active" as const, createdAt: "2026-05-13T01:20:13.000Z", expiresAt: "2026-05-20T01:20:13.000Z" }, relativeUrl: "/final-review/public-1#signature" })),
  regenerateFinalShare: vi.fn(async () => undefined),
  revokeFinalShare: vi.fn(async () => undefined),
  renewFinalShare: vi.fn(async () => undefined)
};

function workflowMarkup(role: ClientRole, status: ReviewStatus, selectedRound = 2, openReturn?: Parameters<typeof WorkflowActionPanel>[0]["openReturn"]) {
  return renderToStaticMarkup(
    <WorkflowActionPanel
      role={role}
      status={status}
      submissionRound={2}
      selectedRound={selectedRound}
      openReturn={openReturn}
      actions={noOpActions}
      onChanged={() => undefined}
      t={interpolate}
    />
  );
}

async function render(element: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return host;
}

type WorkflowOpenReturn = NonNullable<Parameters<typeof WorkflowActionPanel>[0]["openReturn"]>;

async function workflowDraftHarness(initialOpenReturn?: WorkflowOpenReturn) {
  const panel = (openReturn?: WorkflowOpenReturn) => (
    <WorkflowActionPanel
      role="运营"
      status="operation_review"
      submissionRound={2}
      selectedRound={2}
      openReturn={openReturn}
      actions={noOpActions}
      onChanged={() => undefined}
      t={interpolate}
    />
  );
  const host = await render(panel(initialOpenReturn));
  return {
    host,
    rerender: async (openReturn?: WorkflowOpenReturn) => {
      await act(async () => root!.render(panel(openReturn)));
    },
    enter: async (value: string) => {
      await act(async () => {
        setValue(host.querySelector<HTMLInputElement>('[name="operation-focus"]')!, `${value} focus`);
        setValue(host.querySelector<HTMLTextAreaElement>('[name="operation-comment"]')!, `${value} comment`);
        const reason = host.querySelector<HTMLTextAreaElement>(".workflow-reason-field textarea");
        if (reason) setValue(reason, `${value} reason`);
      });
    },
    expectEmpty: () => {
      expect(host.querySelector<HTMLInputElement>('[name="operation-focus"]')?.value).toBe("");
      expect(host.querySelector<HTMLTextAreaElement>('[name="operation-comment"]')?.value).toBe("");
      expect(host.querySelector<HTMLTextAreaElement>(".workflow-reason-field textarea")?.value ?? "").toBe("");
    }
  };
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
  for (const action of Object.values(noOpActions)) action.mockClear();
});

describe("internal staged-review role controls", () => {
  it("uses server-owned account login and gives each returned role its stage-first queue", () => {
    const mainSource = readFileSync(resolve(process.cwd(), "src/main.tsx"), "utf8");
    expect(mainSource).toContain('name="accountId"');
    expect(mainSource).toContain('name="accessCode"');
    expect(mainSource).not.toContain('<option value="设计师">');

    const tasks = [
      { id: "own-final", status: "final_review", submitterId: "hale", submitterName: "Hale" },
      { id: "department", status: "department_review", submitterName: "Other" },
      { id: "operations", status: "operation_review", submitterName: "Other" }
    ];
    const user = { currentUserId: "hale", currentUserName: "Hale" };
    expect(dashboardCommandCenter(tasks, user, "设计师").primaryAction.map((task) => task.id)).toEqual(["own-final"]);
    expect(dashboardCommandCenter(tasks, user, "部门负责人").primaryAction.map((task) => task.id)).toEqual(["department"]);
    expect(dashboardCommandCenter(tasks, user, "运营").primaryAction.map((task) => task.id)).toEqual(["operations"]);
    expect(dashboardCommandCenter(tasks, user, "管理员").primaryAction).toEqual([]);
  });

  it("shows department issue creation, update, exclusion, restoration, and raw AI evidence only as mutable department work", () => {
    const department = renderToStaticMarkup(
      <DepartmentReviewPanel
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        frames={[{ id: "frame-2", frameName: "Hero" }]}
        baseIssues={[issue]}
        effectiveIssues={[{ ...issue, excluded: false }]}
        issueModerations={[]}
        aiResult={{ rawAiResponse: { verdict: "revise" } }}
        actions={noOpActions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );
    expect(department).toContain("Add department issue");
    expect(department).toContain("Update issue");
    expect(department).toContain("Exclude issue");
    expect(department).toContain("Raw AI evidence");

    const excluded = renderToStaticMarkup(
      <DepartmentReviewPanel
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        frames={[]}
        baseIssues={[issue]}
        effectiveIssues={[{ ...issue, excluded: true }]}
        issueModerations={[]}
        aiResult={{ rawAiResponse: { verdict: "revise" } }}
        actions={noOpActions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );
    expect(excluded).toContain("Restore issue");

    const administrator = renderToStaticMarkup(
      <DepartmentReviewPanel
        role="管理员"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        frames={[]}
        baseIssues={[issue]}
        effectiveIssues={[{ ...issue, excluded: false }]}
        issueModerations={[]}
        aiResult={{ rawAiResponse: { verdict: "revise" } }}
        actions={noOpActions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );
    expect(administrator).toContain("Raw AI evidence");
    expect(administrator).not.toContain("Add department issue");
    expect(administrator).not.toContain("Update issue");
    expect(administrator).not.toContain("Exclude issue");
  });

  it("submits department creation, exclusion, and approved-field updates through the panel callbacks", async () => {
    const addDepartmentIssue = vi.fn(async () => undefined);
    const moderateIssue = vi.fn(async () => undefined);
    const host = await render(
      <DepartmentReviewPanel
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        frames={[{ id: "frame-2", frameName: "Hero" }]}
        baseIssues={[issue]}
        effectiveIssues={[{ ...issue, excluded: false }]}
        issueModerations={[]}
        aiResult={{ rawAiResponse: { verdict: "revise" } }}
        actions={{ ...noOpActions, addDepartmentIssue, moderateIssue }}
        onChanged={() => undefined}
        t={interpolate}
      />
    );

    const issueRow = host.querySelector<HTMLElement>(".department-issue-row")!;
    await act(async () => setValue(issueRow.querySelector<HTMLInputElement>("input")!, "Not relevant to this channel"));
    await act(async () => [...issueRow.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Exclude issue")!.click());
    await act(async () => undefined);
    expect(moderateIssue).toHaveBeenNthCalledWith(1, "issue-ai-1", { action: "exclude", reason: "Not relevant to this channel" });

    await act(async () => [...issueRow.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Update issue")!.click());
    const editForm = host.querySelector<HTMLFormElement>(".department-issue-edit-form")!;
    expect(editForm.querySelector<HTMLOptionElement>('option[value="none"]')?.disabled).toBe(true);
    await act(async () => {
      setValue(editForm.querySelector<HTMLInputElement>('[name="department-title"]')!, "Updated logo contrast");
      setValue(editForm.querySelectorAll<HTMLTextAreaElement>("textarea").item(2), "Clarified the issue scope");
      editForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);
    expect(moderateIssue).toHaveBeenNthCalledWith(2, "issue-ai-1", expect.objectContaining({
      action: "update",
      reason: "Clarified the issue scope",
      changes: expect.objectContaining({ title: "Updated logo contrast" })
    }));

    const addForm = host.querySelector<HTMLFormElement>(".department-add-issue-form")!;
    const addTextareas = addForm.querySelectorAll<HTMLTextAreaElement>("textarea");
    await act(async () => {
      setValue(addForm.querySelector<HTMLInputElement>('[name="department-title"]')!, "Missing product proof");
      setValue(addTextareas.item(0), "The benefit has no proof");
      setValue(addTextareas.item(1), "Add a verified specification");
      setValue(addTextareas.item(2), "Department review finding");
      addForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);
    expect(addDepartmentIssue).toHaveBeenCalledWith(expect.objectContaining({
      title: "Missing product proof",
      description: "The benefit has no proof",
      suggestion: "Add a verified specification",
      reason: "Department review finding"
    }));
  });

  it("keeps department-authored findings out of the original AI evidence list", async () => {
    const departmentIssue = {
      ...issue,
      id: "issue-department-1",
      title: "Manual department finding",
      origin: "department" as const
    };
    const host = await render(
      <DepartmentReviewPanel
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        frames={[]}
        baseIssues={[issue, departmentIssue]}
        effectiveIssues={[issue, departmentIssue]}
        issueModerations={[]}
        aiResult={{ rawAiResponse: { verdict: "revise" } }}
        actions={noOpActions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );

    expect(host.querySelector(".raw-ai-evidence")?.textContent).toContain("Logo contrast");
    expect(host.querySelector(".raw-ai-evidence")?.textContent).not.toContain("Manual department finding");
    expect(host.querySelector(".department-effective-issues")?.textContent).toContain("Manual department finding");
  });

  it("hides placeholder department titles while preserving an accessible fallback", () => {
    const unnamed = { ...issue, title: "Untitled issue", description: "" };
    const html = renderToStaticMarkup(
      <DepartmentReviewPanel
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        frames={[]}
        baseIssues={[unnamed]}
        effectiveIssues={[unnamed]}
        issueModerations={[]}
        actions={noOpActions}
        onChanged={() => undefined}
        language="en"
        t={interpolate}
      />
    );

    expect(html).not.toContain("Untitled issue");
    expect(html).toContain('aria-label="Issue annotation 1"');
  });

  it("resets an open department editor after stage permissions are lost", async () => {
    const panelProps = {
      role: "部门负责人" as const,
      submissionRound: 2,
      selectedRound: 2,
      frames: [{ id: "frame-2", frameName: "Hero" }],
      baseIssues: [issue],
      effectiveIssues: [issue],
      issueModerations: [],
      actions: noOpActions,
      onChanged: () => undefined,
      t: interpolate
    };
    const host = await render(<DepartmentReviewPanel {...panelProps} status="department_review" />);
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Update issue")!.click());
    expect(host.querySelector(".department-issue-edit-form")).not.toBeNull();

    await act(async () => root!.render(<DepartmentReviewPanel {...panelProps} status="operation_review" />));
    expect(host.querySelector(".department-issue-edit-form")).toBeNull();
    await act(async () => root!.render(<DepartmentReviewPanel {...panelProps} status="department_review" />));
    expect(host.querySelector(".department-issue-edit-form")).toBeNull();
  });

  it("renders each moderation reason together with its before and after values", () => {
    const html = renderToStaticMarkup(
      <DepartmentReviewPanel
        role="管理员"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        frames={[]}
        baseIssues={[issue]}
        effectiveIssues={[issue]}
        issueModerations={[{
          id: "moderation-1",
          issueId: issue.id,
          submissionRound: 2,
          action: "update",
          reason: "Match the current channel",
          before: { severity: "轻微", mustFix: false },
          after: { severity: "中等", mustFix: true },
          actorName: "Mina",
          createdAt: "2026-05-13T03:00:00.000Z"
        }]}
        actions={noOpActions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );

    expect(html).toContain("Match the current channel");
    expect(html).toContain("轻微");
    expect(html).toContain("中等");
    expect(html).toContain("false");
    expect(html).toContain("true");
    expect(html).toContain("→");
  });

  it("rejects empty or non-finite annotation coordinates before calling the department action", async () => {
    const addDepartmentIssue = vi.fn(async () => undefined);
    const host = await render(
      <DepartmentReviewPanel
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        frames={[{ id: "frame-2", frameName: "Hero" }]}
        baseIssues={[]}
        effectiveIssues={[]}
        issueModerations={[]}
        actions={{ ...noOpActions, addDepartmentIssue }}
        onChanged={() => undefined}
        t={interpolate}
      />
    );
    const form = host.querySelector<HTMLFormElement>(".department-add-issue-form")!;
    const selects = form.querySelectorAll<HTMLSelectElement>("select");
    await act(async () => {
      setValue(form.querySelector<HTMLInputElement>('[name="department-title"]')!, "Coordinate check");
      setValue(form.querySelectorAll<HTMLTextAreaElement>("textarea").item(0), "Description");
      setValue(form.querySelectorAll<HTMLTextAreaElement>("textarea").item(1), "Suggestion");
      setValue(form.querySelectorAll<HTMLTextAreaElement>("textarea").item(2), "Reason");
      setValue(selects.item(2), "frame-2");
      setValue(selects.item(3), "point");
    });
    const coordinateInputs = form.querySelectorAll<HTMLInputElement>('input[type="number"]');
    expect(coordinateInputs).toHaveLength(2);
    expect([...coordinateInputs].every((input) => input.required)).toBe(true);
    await act(async () => {
      setValue(coordinateInputs.item(0), "");
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);

    expect(addDepartmentIssue).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Annotation coordinates must be valid");
  });

  it("offers the exact department and operations transitions without an administrator bypass", () => {
    const department = workflowMarkup("部门负责人", "department_review");
    expect(department).toContain("Submit to operations");
    expect(department).toContain("Return to designer");
    expect(department).not.toContain("Submit to final review");

    const operations = workflowMarkup("运营", "operation_review");
    expect(operations).toContain("Submit to final review");
    expect(operations).toContain("Request department supplement");
    expect(operations).toContain("Return to designer");
    expect(operations).toContain("Submit supplemental review");

    const finalSupplement = workflowMarkup("运营", "operation_review", 2, {
      id: "return-1",
      kind: "review_supplement",
      fromStage: "final_review",
      targetStage: "operation_review",
      resumeStage: "final_review",
      reason: "Add channel context",
      status: "open"
    });
    expect(finalSupplement).toContain("Complete operations supplement");
    expect(finalSupplement).not.toContain("Submit to final review");
    expect(finalSupplement).not.toContain("Request department supplement");

    const administrator = workflowMarkup("管理员", "operation_review");
    expect(administrator).toContain("Business actions are read-only for administrators");
    expect(administrator).not.toContain("Submit to final review");
    expect(administrator).not.toContain("Return to designer");
  });

  it("blocks both stage owners from advancing while active must-fix issues remain", () => {
    const department = renderToStaticMarkup(
      <WorkflowActionPanel role="部门负责人" status="department_review" submissionRound={2} selectedRound={2} hasMustFix actions={noOpActions} onChanged={() => undefined} t={interpolate} />
    );
    const operations = renderToStaticMarkup(
      <WorkflowActionPanel role="运营" status="operation_review" submissionRound={2} selectedRound={2} hasMustFix actions={noOpActions} onChanged={() => undefined} t={interpolate} />
    );
    expect(department).toMatch(/data-action="submit-department"[^>]*disabled/);
    expect(operations).toMatch(/data-action="submit-operations"[^>]*disabled/);
    expect(operations).toContain("Resolve or return all must-fix issues before submitting");
  });

  it("blocks an operations supplement from returning to final review while an active must-fix issue remains", () => {
    const html = renderToStaticMarkup(
      <WorkflowActionPanel
        role="运营"
        status="operation_review"
        submissionRound={2}
        selectedRound={2}
        openReturn={{
          id: "return-final-supplement",
          kind: "review_supplement",
          fromStage: "final_review",
          targetStage: "operation_review",
          resumeStage: "final_review",
          reason: "Add channel context",
          status: "open"
        }}
        hasMustFix
        actions={noOpActions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );

    expect(html).toMatch(/data-action="complete-operations-supplement"[^>]*disabled/);
    expect(html).toContain("Resolve or return all must-fix issues before submitting");
  });

  it("allows an operations supplement to resume final review once no active must-fix issue remains", () => {
    const html = renderToStaticMarkup(
      <WorkflowActionPanel
        role="运营"
        status="operation_review"
        submissionRound={2}
        selectedRound={2}
        openReturn={{
          id: "return-final-supplement",
          kind: "review_supplement",
          fromStage: "final_review",
          targetStage: "operation_review",
          resumeStage: "final_review",
          reason: "Add channel context",
          status: "open"
        }}
        hasMustFix={false}
        actions={noOpActions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );

    expect(html).toMatch(/data-action="complete-operations-supplement"(?![^>]*disabled)/);
    expect(html).not.toContain("Resolve or return all must-fix issues before submitting");
  });

  it.each(["设计师", "部门负责人", "运营", "管理员"] as const)("keeps historical rounds read-only for %s", (role) => {
    const html = workflowMarkup(role, role === "部门负责人" ? "department_review" : "operation_review", 1);
    expect(html).toContain("Historical rounds are read-only");
    expect(html).not.toContain("Submit to operations");
    expect(html).not.toContain("Submit to final review");
    expect(html).not.toContain("Submit supplemental review");
    expect(html).not.toContain("Return to designer");
  });

  it("renders a V2 needs-revision task viewed at V1 without any business action", () => {
    const historical = renderToStaticMarkup(
      <>
        <CurrentRoundBusinessActions submissionRound={2} selectedRound={1}>
          <button>Resubmit</button><button>Withdraw</button><button>Void</button><button>Edit task name</button>
        </CurrentRoundBusinessActions>
        <WorkflowActionPanel role="部门负责人" status="needs_revision" submissionRound={2} selectedRound={1} actions={noOpActions} onChanged={() => undefined} t={interpolate} />
        <DepartmentReviewPanel role="部门负责人" status="needs_revision" submissionRound={2} selectedRound={1} frames={[]} baseIssues={[issue]} effectiveIssues={[issue]} issueModerations={[]} actions={noOpActions} onChanged={() => undefined} t={interpolate} />
        <FinalSharePanel role="设计师" isOwner taskStatus="needs_revision" submissionRound={2} selectedRound={1} taskTitle="OLM13" designer="Hale" submittedAt="2026-05-13T01:20:13.000Z" initialShare={{ id: "share-v1", publicId: "public-v1", submissionRound: 1, status: "expired", createdAt: "2026-05-01T01:20:13.000Z", expiresAt: "2026-05-08T01:20:13.000Z" }} actions={noOpActions} language="en" t={interpolate} onChanged={() => undefined} />
      </>
    );

    for (const action of ["Resubmit", "Withdraw", "Void", "Edit task name", "Submit to operations", "Submit to final review", "Copy link", "Renew expired link"]) {
      expect(historical).not.toContain(`>${action}<`);
    }
    expect(historical).toContain("Historical rounds are read-only");
  });

  it("clears frame-specific UI state and filters mixed frames to the selected round", () => {
    const filters = { frameName: "V2 Hero", type: "品牌一致性", severity: "中等", resolutionStatus: "待解决", mustFixOnly: true };
    expect(reviewRoundNavigation(1, filters)).toEqual({
      selectedRound: 1,
      activeFrameId: "",
      activeIssueId: "",
      issueFilters: { ...filters, frameName: "" }
    });
    expect(filterReviewFramesByRound([
      { id: "v1", submissionRound: 1 },
      { id: "v2", submissionRound: 2 }
    ], 1)).toEqual([{ id: "v1", submissionRound: 1 }]);
  });

  it("labels the second workflow stage as AI pre-review in both languages", () => {
    const mainSource = readFileSync(resolve(process.cwd(), "src/main.tsx"), "utf8");
    expect(reviewTimelineLabelKeys.ai_review).toBe("AI pre-review");
    expect(mainSource).toContain('"AI pre-review": "AI 初审"');
    expect(mainSource).not.toContain('"AI analysis": "AI 分析"');
  });

  it("keeps submission-only historical rounds available even when they have no result or issue", () => {
    expect(selectReviewRoundData({
      selectedRound: "latest",
      taskSubmissionRound: 3,
      availableRounds: [1, 2, 3],
      results: [],
      issues: []
    })).toMatchObject({ rounds: [1, 2, 3], currentRound: 3 });
  });

  it("allows operations to append more than one immutable review before advancing", async () => {
    const appendOperationReview = vi.fn(async () => undefined);
    const actions = { ...noOpActions, appendOperationReview };
    const host = await render(
      <WorkflowActionPanel
        role="运营"
        status="operation_review"
        submissionRound={2}
        selectedRound={2}
        actions={actions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );
    const focus = host.querySelector<HTMLInputElement>('[name="operation-focus"]')!;
    const comment = host.querySelector<HTMLTextAreaElement>('[name="operation-comment"]')!;
    const form = host.querySelector<HTMLFormElement>(".workflow-operation-review-form")!;

    await act(async () => {
      setValue(focus, "  Conversion  ");
      setValue(comment, "  Strengthen CTA  ");
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);
    await act(async () => {
      setValue(comment, "Add channel proof");
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);

    expect(appendOperationReview).toHaveBeenNthCalledWith(1, { focus: "Conversion", comment: "Strengthen CTA" });
    expect(appendOperationReview).toHaveBeenNthCalledWith(2, { focus: "", comment: "Add channel proof" });
  });

  it("discards unsubmitted workflow drafts when the role, stage, round, or read-only boundary changes", async () => {
    const renderPanel = async ({
      role = "运营",
      status = "operation_review",
      submissionRound = 2,
      selectedRound = submissionRound
    }: {
      role?: ClientRole;
      status?: ReviewStatus;
      submissionRound?: number;
      selectedRound?: number;
    } = {}) => {
      await act(async () => root!.render(
        <WorkflowActionPanel
          role={role}
          status={status}
          submissionRound={submissionRound}
          selectedRound={selectedRound}
          actions={noOpActions}
          onChanged={() => undefined}
          t={interpolate}
        />
      ));
    };
    const host = await render(
      <WorkflowActionPanel
        role="运营"
        status="operation_review"
        submissionRound={2}
        selectedRound={2}
        actions={noOpActions}
        onChanged={() => undefined}
        t={interpolate}
      />
    );
    const enterDraft = async (value: string) => {
      await act(async () => {
        setValue(host.querySelector<HTMLInputElement>('[name="operation-focus"]')!, `${value} focus`);
        setValue(host.querySelector<HTMLTextAreaElement>('[name="operation-comment"]')!, `${value} comment`);
        setValue(host.querySelector<HTMLTextAreaElement>(".workflow-reason-field textarea")!, `${value} reason`);
      });
    };
    const expectDraftsEmpty = () => {
      expect(host.querySelector<HTMLInputElement>('[name="operation-focus"]')?.value).toBe("");
      expect(host.querySelector<HTMLTextAreaElement>('[name="operation-comment"]')?.value).toBe("");
      expect(host.querySelector<HTMLTextAreaElement>(".workflow-reason-field textarea")?.value).toBe("");
    };

    await enterDraft("historical");
    await renderPanel({ selectedRound: 1 });
    expect(host.textContent).toContain("Historical rounds are read-only");
    await renderPanel();
    expectDraftsEmpty();

    await enterDraft("role");
    await renderPanel({ role: "管理员" });
    await renderPanel();
    expectDraftsEmpty();

    await enterDraft("stage");
    await renderPanel({ status: "final_review" });
    await renderPanel();
    expectDraftsEmpty();

    await enterDraft("round");
    await renderPanel({ submissionRound: 3, selectedRound: 3 });
    expectDraftsEmpty();
  });

  it("discards normal-review drafts when an operations supplement opens", async () => {
    const harness = await workflowDraftHarness();
    await harness.enter("normal");
    await harness.rerender({
      id: "return-shared",
      kind: "review_supplement",
      fromStage: "final_review",
      targetStage: "operation_review",
      resumeStage: "final_review",
      reason: "Add channel evidence",
      status: "open"
    });
    harness.expectEmpty();
  });

  it("discards supplement drafts when any open-return context field changes", async () => {
    const first: WorkflowOpenReturn = {
      id: "return-shared",
      kind: "review_supplement",
      fromStage: "final_review",
      targetStage: "operation_review",
      resumeStage: "final_review",
      reason: "Add channel evidence",
      status: "open"
    };
    const harness = await workflowDraftHarness(first);
    await harness.enter("first supplement");
    await harness.rerender({
      ...first,
      fromStage: "department_review",
      resumeStage: "operation_review",
      reason: "The supplement scope changed"
    });
    harness.expectEmpty();
  });

  it("discards supplement drafts when the open return is cleared", async () => {
    const harness = await workflowDraftHarness({
      id: "return-shared",
      kind: "review_supplement",
      fromStage: "final_review",
      targetStage: "operation_review",
      resumeStage: "final_review",
      reason: "Add channel evidence",
      status: "open"
    });
    await harness.enter("supplement");
    await harness.rerender();
    harness.expectEmpty();
  });

  it("dispatches department advancement and design return through the workflow action callback", async () => {
    const workflowAction = vi.fn(async () => undefined);
    const host = await render(
      <WorkflowActionPanel
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        actions={{ ...noOpActions, workflowAction }}
        onChanged={() => undefined}
        t={interpolate}
      />
    );

    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="submit-department"]')!.click());
    await act(async () => undefined);
    const reason = host.querySelector<HTMLTextAreaElement>(".workflow-reason-field textarea")!;
    await act(async () => setValue(reason, "The CTA is still unclear"));
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="return-designer"]')!.click());
    await act(async () => undefined);

    expect(workflowAction).toHaveBeenNthCalledWith(1, "submit_department", undefined);
    expect(workflowAction).toHaveBeenNthCalledWith(2, "request_design_revision", "The CTA is still unclear");
  });

  it("preserves the return reason and reports the server error after a failed workflow action", async () => {
    const workflowAction = vi.fn(async () => { throw new Error("Stage changed"); });
    const host = await render(
      <WorkflowActionPanel
        role="部门负责人"
        status="department_review"
        submissionRound={2}
        selectedRound={2}
        actions={{ ...noOpActions, workflowAction }}
        onChanged={() => undefined}
        t={interpolate}
      />
    );
    const reason = host.querySelector<HTMLTextAreaElement>(".workflow-reason-field textarea")!;
    await act(async () => setValue(reason, "Keep this reason"));
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="return-designer"]')!.click());
    await act(async () => undefined);

    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Stage changed");
    expect(reason.value).toBe("Keep this reason");
    expect(host.querySelector(".workflow-action-panel")?.getAttribute("aria-busy")).toBe("false");
  });
});

describe("internal review action requests", () => {
  it("centralizes the approved endpoints and always binds the loaded submission round", async () => {
    const calls: Array<{ path: string; options?: { method?: string; body?: unknown } }> = [];
    const actions = createInternalReviewActions("task/with space", 3, async (path, options) => {
      calls.push({ path, options });
      return {} as never;
    });

    await actions.addDepartmentIssue({
      title: "Title",
      type: "品牌一致性",
      severity: "中等",
      description: "Description",
      suggestion: "Suggestion",
      mustFix: false,
      reason: "Department finding"
    });
    await actions.moderateIssue("issue/1", { action: "exclude", reason: "Not relevant" });
    await actions.appendOperationReview({ focus: "Conversion", comment: "Add proof" });
    await actions.workflowAction("request_design_revision", "Needs revision");
    await actions.getFinalShare();
    await actions.regenerateFinalShare();
    await actions.revokeFinalShare("Shared in error");
    await actions.renewFinalShare("Reviewer needs more time");

    expect(calls).toEqual([
      { path: "/api/reviews/task%2Fwith%20space/department-issues", options: { method: "POST", body: expect.objectContaining({ submissionRound: 3, reason: "Department finding" }) } },
      { path: "/api/reviews/task%2Fwith%20space/issues/issue%2F1/moderations", options: { method: "POST", body: { submissionRound: 3, action: "exclude", reason: "Not relevant" } } },
      { path: "/api/reviews/task%2Fwith%20space/operation-review", options: { method: "POST", body: { submissionRound: 3, focus: "Conversion", comment: "Add proof" } } },
      { path: "/api/reviews/task%2Fwith%20space/workflow-actions", options: { method: "POST", body: { action: "request_design_revision", submissionRound: 3, reason: "Needs revision" } } },
      { path: "/api/reviews/task%2Fwith%20space/final-share?submissionRound=3", options: undefined },
      { path: "/api/reviews/task%2Fwith%20space/final-share/regenerate", options: { method: "POST", body: { submissionRound: 3 } } },
      { path: "/api/reviews/task%2Fwith%20space/final-share/revoke", options: { method: "POST", body: { submissionRound: 3, reason: "Shared in error" } } },
      { path: "/api/reviews/task%2Fwith%20space/final-share/renew", options: { method: "POST", body: { submissionRound: 3, reason: "Reviewer needs more time" } } }
    ]);
    expect(JSON.stringify(calls)).not.toMatch(/signature|credential/i);
  });
});

describe("final share panel", () => {
  const activeShare = {
    id: "share-1",
    publicId: "public-1",
    submissionRound: 1,
    status: "active" as const,
    reviewerName: "Mira",
    createdAt: "2026-05-13T01:20:13.000Z",
    expiresAt: "2026-05-20T01:20:13.000Z",
    firstOpenedAt: "2026-05-13T02:00:00.000Z",
    lastActionAt: "2026-05-13T02:05:00.000Z"
  };

  it("builds the exact six-line share message with the fragment URL", () => {
    const url = resolveFinalShareUrl("/final-review/public-1#safe-signature", "https://review.emke.test");
    expect(url).toBe("https://review.emke.test/final-review/public-1#safe-signature");
    expect(buildFinalShareMessage({
      language: "zh",
      sku: "OLM13",
      designer: "Hale",
      submittedAt: "2026-05-13T09:20:13+08:00",
      version: "V1",
      url,
      formatDate: () => "2026/5/13 09:20:13"
    })).toBe([
      "品牌：EMKE",
      "SKU：OLM13",
      "设计师：Hale",
      "时间：2026/5/13 09:20:13",
      "提交版本：V1",
      "链接：https://review.emke.test/final-review/public-1#safe-signature"
    ].join("\n"));
  });

  it("prefers a live share, then the newest terminal share for the selected round", () => {
    const expired = { ...activeShare, id: "expired-old", status: "expired" as const, createdAt: "2026-05-10T01:20:13.000Z" };
    const approved = { ...activeShare, id: "approved-new", status: "approved" as const, createdAt: "2026-05-14T01:20:13.000Z" };
    const active = { ...activeShare, id: "active-oldest", createdAt: "2026-05-09T01:20:13.000Z" };
    const anotherRound = { ...activeShare, id: "another-round", submissionRound: 2 };

    expect(selectRoundShare([expired, approved, anotherRound], 1)?.id).toBe("approved-new");
    expect(selectRoundShare([expired, approved, active, anotherRound], 1)?.id).toBe("active-oldest");
  });

  it("shows owner copy and lifecycle controls for an active link, then exposes selectable text when clipboard fails", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error("denied"); }) }
    });
    const actions = {
      ...noOpActions,
      getFinalShare: vi.fn(async () => ({ share: activeShare, relativeUrl: "/final-review/public-1#safe-signature" }))
    };
    const host = await render(
      <FinalSharePanel
        role="设计师"
        isOwner
        taskStatus="final_review"
        submissionRound={1}
        selectedRound={1}
        taskTitle="OLM13"
        designer="Hale"
        submittedAt="2026-05-13T09:20:13+08:00"
        initialShare={activeShare}
        actions={actions}
        language="zh"
        origin="https://review.emke.test"
        t={interpolate}
        onChanged={() => undefined}
      />
    );
    await act(async () => undefined);

    expect(host.textContent).toContain("Copy full review information");
    expect(host.textContent).toContain("Copy link");
    expect(host.textContent).toContain("Regenerate link");
    expect(host.textContent).toContain("Revoke link");
    expect(host.textContent).toContain("Mira");

    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="copy-full"]')!.click());
    const fallback = host.querySelector<HTMLTextAreaElement>(".final-share-manual-copy")!;
    expect(fallback).not.toBeNull();
    expect(fallback.readOnly).toBe(true);
    expect(fallback.value).toContain("品牌：EMKE");
    expect(fallback.value).toContain("SKU：OLM13");
    expect(fallback.value).toContain("#safe-signature");

    act(() => {
      flushSync(() => root!.render(
        <FinalSharePanel
          role="运营"
          isOwner={false}
          taskStatus="final_review"
          submissionRound={1}
          selectedRound={1}
          taskTitle="OLM13"
          designer="Hale"
          submittedAt="2026-05-13T09:20:13+08:00"
          initialShare={activeShare}
          actions={actions}
          language="zh"
          origin="https://review.emke.test"
          t={interpolate}
          onChanged={() => undefined}
        />
      ));
      expect(host.querySelector(".final-share-manual-copy")).toBeNull();
      expect(host.innerHTML).not.toContain("safe-signature");
    });
  });

  it("switches an elapsed active share to renewable metadata when the server returns expired", async () => {
    const onChanged = vi.fn();
    const expiredError = Object.assign(new Error("Link expired"), { status: 410, state: "expired" });
    const host = await render(
      <FinalSharePanel
        role="设计师"
        isOwner
        taskStatus="final_review"
        submissionRound={1}
        selectedRound={1}
        taskTitle="OLM13"
        designer="Hale"
        submittedAt={activeShare.createdAt}
        initialShare={activeShare}
        actions={{ ...noOpActions, getFinalShare: vi.fn(async () => { throw expiredError; }) }}
        language="en"
        origin="https://review.emke.test"
        t={interpolate}
        onChanged={onChanged}
      />
    );
    await act(async () => undefined);

    expect(host.textContent).toContain("Expired link");
    expect(host.textContent).toContain("Renew expired link");
    expect(host.textContent).not.toContain("Active link");
    expect(host.querySelector('[data-action="copy-link"]')).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("removes active-link controls in the same render when refreshed share props become terminal", async () => {
    const actions = {
      ...noOpActions,
      getFinalShare: vi.fn(async () => ({ share: activeShare, relativeUrl: "/final-review/public-1#safe-signature" }))
    };
    const panelProps = {
      role: "设计师" as const,
      isOwner: true,
      taskStatus: "final_review" as const,
      submissionRound: 1,
      selectedRound: 1,
      taskTitle: "OLM13",
      designer: "Hale",
      submittedAt: activeShare.createdAt,
      actions,
      language: "zh" as const,
      origin: "https://review.emke.test",
      t: interpolate,
      onChanged: () => undefined
    };
    const host = await render(<FinalSharePanel {...panelProps} initialShare={activeShare} />);
    await act(async () => undefined);
    expect(host.querySelector('[data-action="copy-link"]')).not.toBeNull();

    act(() => {
      flushSync(() => root!.render(
        <FinalSharePanel {...panelProps} initialShare={{ ...activeShare, status: "revoked" }} />
      ));
      expect(host.querySelector('[data-action="copy-link"]')).toBeNull();
      expect(host.textContent).toContain("Revoked link");
    });
  });

  it.each(["部门负责人", "运营", "管理员"] as const)("never exposes the bearer URL or owner controls to %s", async (role) => {
    const actions = {
      ...noOpActions,
      getFinalShare: vi.fn(async () => ({ share: activeShare }))
    };
    const host = await render(
      <FinalSharePanel
        role={role}
        isOwner={false}
        taskStatus="final_review"
        submissionRound={1}
        selectedRound={1}
        taskTitle="OLM13"
        designer="Hale"
        submittedAt="2026-05-13T09:20:13+08:00"
        initialShare={activeShare}
        actions={actions}
        language="zh"
        origin="https://review.emke.test"
        t={interpolate}
        onChanged={() => undefined}
      />
    );
    await act(async () => undefined);
    expect(host.textContent).toContain("Final review share");
    expect(host.textContent).not.toContain("Copy link");
    expect(host.textContent).not.toContain("Regenerate link");
    expect(host.textContent).not.toContain("Revoke link");
    expect(host.innerHTML).not.toContain("safe-signature");
  });

  it("offers renewal only to the owning designer for an expired current-round link", () => {
    const expired = { ...activeShare, status: "expired" as const };
    const renderExpired = (role: ClientRole, isOwner: boolean) => renderToStaticMarkup(
      <FinalSharePanel
        role={role}
        isOwner={isOwner}
        taskStatus="final_review"
        submissionRound={1}
        selectedRound={1}
        taskTitle="OLM13"
        designer="Hale"
        submittedAt={activeShare.createdAt}
        initialShare={expired}
        actions={noOpActions}
        language="en"
        origin="https://review.emke.test"
        t={interpolate}
        onChanged={() => undefined}
      />
    );
    const owner = renderExpired("设计师", true);
    const other = renderExpired("运营", false);
    expect(owner).toContain("Renew expired link");
    expect(owner).toContain("Regenerate link");
    expect(other).not.toContain("Renew expired link");
    expect(other).not.toContain("Regenerate link");
  });

  it("requires a reason and renews an expired link through the owner-only callback", async () => {
    const expired = { ...activeShare, status: "expired" as const };
    const renewFinalShare = vi.fn(async () => ({
      share: { ...activeShare, status: "active" as const },
      relativeUrl: "/final-review/public-1#renewed-signature"
    }));
    const host = await render(
      <FinalSharePanel
        role="设计师"
        isOwner
        taskStatus="final_review"
        submissionRound={1}
        selectedRound={1}
        taskTitle="OLM13"
        designer="Hale"
        submittedAt={activeShare.createdAt}
        initialShare={expired}
        actions={{ ...noOpActions, renewFinalShare }}
        language="en"
        origin="https://review.emke.test"
        t={interpolate}
        onChanged={() => undefined}
      />
    );
    const renewButton = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Renew expired link")!;
    expect(renewButton.disabled).toBe(true);
    await act(async () => setValue(host.querySelector<HTMLTextAreaElement>(".final-share-reason textarea")!, "The reviewer needs one more day"));
    expect(renewButton.disabled).toBe(false);
    await act(async () => renewButton.click());
    await act(async () => undefined);

    expect(renewFinalShare).toHaveBeenCalledWith("The reviewer needs one more day");
  });

  it("allows only operations to cancel a paused final-review supplement", () => {
    const paused = { ...activeShare, status: "paused" as const };
    const renderPaused = (role: ClientRole, isOwner: boolean) => renderToStaticMarkup(
      <FinalSharePanel
        role={role}
        isOwner={isOwner}
        taskStatus="operation_review"
        submissionRound={1}
        selectedRound={1}
        taskTitle="OLM13"
        designer="Hale"
        submittedAt={activeShare.createdAt}
        initialShare={paused}
        actions={noOpActions}
        language="en"
        origin="https://review.emke.test"
        t={interpolate}
        onChanged={() => undefined}
      />
    );
    expect(renderPaused("运营", false)).toContain("Cancel operations supplement and revoke link");
    expect(renderPaused("设计师", true)).not.toContain("Cancel operations supplement and revoke link");
    expect(renderPaused("管理员", false)).not.toContain("Cancel operations supplement and revoke link");
  });
});

describe("detail integration and localized copy", () => {
  it("mounts the three panels, reads selected rounds, filters reviews by round, and includes Chinese copy for every new English key", () => {
    const mainSource = readFileSync(resolve(process.cwd(), "src/main.tsx"), "utf8");
    expect(mainSource).not.toContain("<DepartmentReviewPanel");
    expect(mainSource).toContain("<EvidenceIssueControls");
    expect(mainSource).toContain("<EvidenceIssueComposer");
    expect(mainSource).toContain("<IssueModerationHistory");
    expect(mainSource).not.toContain("department-add-issue-form");
    expect(mainSource).toContain("<WorkflowActionPanel");
    expect(mainSource).toContain("<FinalSharePanel");
    expect(mainSource).toContain("?round=${selectedRound}");
    expect(mainSource).toContain("review.submissionRound === currentRound");
    expect(mainSource).toContain('"Submit to operations": "提交运营审核"');
    expect(mainSource).toContain('"Copy full review information": "复制完整审核信息"');
    expect(mainSource).toContain('"Historical rounds are read-only": "历史版本仅供查看"');
  });
});
