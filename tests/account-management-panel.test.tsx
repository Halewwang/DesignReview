/** @vitest-environment happy-dom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountManagementPanel } from "../src/settings/AccountManagementPanel";
import type { AccountAdminApi, PublicTrustedAccount } from "../src/settings/accountAdminApi";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

const admin: PublicTrustedAccount = {
  id: "admin.one",
  displayName: "Administrator One",
  role: "管理员",
  active: true,
  legacyAliases: [],
  createdAt: "2026-08-12T00:00:00.000Z",
  updatedAt: "2026-08-12T00:00:00.000Z",
  createdById: "bootstrap"
};
const designer: PublicTrustedAccount = {
  ...admin,
  id: "designer.hale",
  displayName: "Hale",
  role: "设计师",
  legacyAliases: ["EMKE-Hale"],
  createdById: "admin.one"
};

function api(overrides: Partial<AccountAdminApi> = {}): AccountAdminApi {
  return {
    listAccounts: vi.fn(async () => [admin, designer]),
    createAccount: vi.fn(async (input) => ({ ...designer, ...input, active: true, updatedAt: "2026-08-12T00:01:00.000Z" })),
    updateAccount: vi.fn(async (id, input) => ({ ...(id === admin.id ? admin : designer), ...input, updatedAt: "2026-08-12T00:01:00.000Z" })),
    resetAccessCode: vi.fn(async (id) => ({ ...(id === admin.id ? admin : designer), updatedAt: "2026-08-12T00:01:00.000Z" })),
    previewOwnershipMigration: vi.fn(async () => ({
      scanId: "scan-1",
      expiresAt: "2026-08-12T00:15:00.000Z",
      report: { scannedTasks: 4, mappedTasks: 1, alreadyMappedTasks: 2, unresolvedTasks: [{ taskId: "task-4", legacyOwner: "Unknown", reason: "no_match" as const }] }
    })),
    applyOwnershipMigration: vi.fn(async () => ({
      scannedTasks: 4,
      mappedTasks: 1,
      alreadyMappedTasks: 2,
      unresolvedTasks: [{ taskId: "task-4", legacyOwner: "Unknown", reason: "no_match" as const }]
    })),
    ...overrides
  };
}

async function renderPanel(accountApi = api(), onCurrentAccountChanged = vi.fn()) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <AccountManagementPanel
        api={accountApi}
        currentAccountId="admin.one"
        onCurrentAccountChanged={onCurrentAccountChanged}
        t={(key) => key}
        label={(value) => value}
      />
    );
    await Promise.resolve();
  });
  return { host, accountApi, onCurrentAccountChanged };
}

function button(host: HTMLElement, text: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(text))!;
}

function allowConfirm() {
  const confirm = vi.fn(() => true);
  Object.defineProperty(window, "confirm", { configurable: true, value: confirm });
  return confirm;
}

async function setValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.replaceChildren();
  Reflect.deleteProperty(window, "confirm");
  vi.restoreAllMocks();
});

describe("AccountManagementPanel", () => {
  it("lists public account fields and creates an account with a write-only code", async () => {
    const accountApi = api({
      listAccounts: vi.fn(async () => [{ ...admin, accessCodeHash: "must-never-render" } as PublicTrustedAccount])
    });
    const { host } = await renderPanel(accountApi);
    expect(host.textContent).toContain("Administrator One");
    expect(host.textContent).not.toContain("must-never-render");

    await act(async () => button(host, "Create account").click());
    const form = host.querySelector<HTMLFormElement>('[aria-label="Create account"]')!;
    const accessCode = form.querySelector<HTMLInputElement>('[name="accessCode"]')!;
    expect(accessCode.type).toBe("password");
    expect(accessCode.autocomplete).toBe("new-password");
    await setValue(form.querySelector<HTMLInputElement>('[name="accountId"]')!, "designer.mei");
    await setValue(form.querySelector<HTMLInputElement>('[name="displayName"]')!, "Mei");
    await setValue(form.querySelector<HTMLSelectElement>('[name="role"]')!, "设计师");
    await setValue(form.querySelector<HTMLTextAreaElement>('[name="legacyAliases"]')!, "Mei Legacy\nEMKE-Mei");
    await setValue(accessCode, "new-account-code");
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });

    expect(accountApi.createAccount).toHaveBeenCalledWith({
      id: "designer.mei",
      displayName: "Mei",
      role: "设计师",
      accessCode: "new-account-code",
      legacyAliases: ["Mei Legacy", "EMKE-Mei"]
    });
    expect(host.querySelector('[aria-label="Create account"]')).toBeNull();
    expect(host.textContent).not.toContain("new-account-code");
  });

  it("edits, deactivates, reactivates, and resets accounts with confirmation", async () => {
    const confirm = allowConfirm();
    const accountApi = api();
    const { host, onCurrentAccountChanged } = await renderPanel(accountApi);

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit designer.hale"]')!.click());
    const editForm = host.querySelector<HTMLFormElement>('[aria-label="Edit account"]')!;
    await setValue(editForm.querySelector<HTMLInputElement>('[name="displayName"]')!, "Hale Updated");
    await setValue(editForm.querySelector<HTMLSelectElement>('[name="role"]')!, "部门负责人");
    await setValue(editForm.querySelector<HTMLTextAreaElement>('[name="legacyAliases"]')!, "hale\nlegacy hale");
    await act(async () => { editForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(accountApi.updateAccount).toHaveBeenCalledWith("designer.hale", expect.objectContaining({
      displayName: "Hale Updated", role: "部门负责人", legacyAliases: ["hale", "legacy hale"], expectedUpdatedAt: designer.updatedAt
    }));

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Deactivate designer.hale"]')!.click());
    expect(confirm).toHaveBeenCalled();
    expect(accountApi.updateAccount).toHaveBeenCalledWith("designer.hale", expect.objectContaining({ active: false }));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Reactivate designer.hale"]')!.click());
    expect(accountApi.updateAccount).toHaveBeenCalledWith("designer.hale", expect.objectContaining({ active: true }));

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Reset access code admin.one"]')!.click());
    const resetForm = host.querySelector<HTMLFormElement>('[aria-label="Reset access code"]')!;
    const code = resetForm.querySelector<HTMLInputElement>('[name="accessCode"]')!;
    expect(code.autocomplete).toBe("new-password");
    await setValue(code, "replacement-admin-code");
    await act(async () => { resetForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(accountApi.resetAccessCode).toHaveBeenCalledWith("admin.one", { accessCode: "replacement-admin-code", expectedUpdatedAt: admin.updatedAt });
    expect(onCurrentAccountChanged).toHaveBeenCalledOnce();
  });

  it("refreshes stale data and shows final-administrator protection without losing the server message", async () => {
    const stale = Object.assign(new Error("Stored account changed"), { status: 409 });
    const listAccounts = vi.fn(async () => [admin, designer]);
    const accountApi = api({ listAccounts, updateAccount: vi.fn(async () => { throw stale; }) });
    const { host } = await renderPanel(accountApi);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit designer.hale"]')!.click());
    const form = host.querySelector<HTMLFormElement>('[aria-label="Edit account"]')!;
    await setValue(form.querySelector<HTMLInputElement>('[name="displayName"]')!, "Stale update");
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(listAccounts).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Stored account changed");

    const protectedApi = api({ updateAccount: vi.fn(async () => { throw Object.assign(new Error("Cannot remove the final active administrator"), { status: 409 }); }) });
    await act(async () => root!.render(
      <AccountManagementPanel api={protectedApi} currentAccountId="admin.one" onCurrentAccountChanged={() => undefined} t={(key) => key} label={(value) => value} />
    ));
    await act(async () => { await Promise.resolve(); });
    allowConfirm();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Deactivate admin.one"]')!.click());
    expect(host.textContent).toContain("Cannot remove the final active administrator");
  });

  it("discloses migration counts and unresolved records and confirms before apply", async () => {
    allowConfirm();
    const accountApi = api();
    const { host } = await renderPanel(accountApi);
    expect(host.textContent).toContain("Mapped 1");
    expect(host.textContent).toContain("Unresolved 1");
    expect(host.textContent).toContain("task-4");
    expect(host.textContent).toContain("Unknown");
    await act(async () => { button(host, "Apply ownership mappings").click(); await Promise.resolve(); });
    expect(accountApi.applyOwnershipMigration).toHaveBeenCalledWith("scan-1");
    expect(accountApi.previewOwnershipMigration).toHaveBeenCalledTimes(2);
  });
});
