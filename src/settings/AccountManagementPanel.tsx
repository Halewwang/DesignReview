import React, { type FormEvent, useEffect, useState } from "react";
import type { ClientRole } from "../shared/reviewContracts.js";
import type { AccountAdminApi, OwnershipMigrationPreview, PublicTrustedAccount } from "./accountAdminApi.js";

type Translate = (key: string) => string;
type AccountDraft = { id: string; displayName: string; role: ClientRole; accessCode: string; legacyAliases: string };
type DialogState =
  | { kind: "create"; draft: AccountDraft }
  | { kind: "edit"; account: PublicTrustedAccount; draft: AccountDraft }
  | { kind: "reset"; account: PublicTrustedAccount; accessCode: string };

const emptyDraft: AccountDraft = { id: "", displayName: "", role: "设计师", accessCode: "", legacyAliases: "" };

export function AccountManagementPanel({ api, currentAccountId, onCurrentAccountChanged, t, label }: {
  api: AccountAdminApi;
  currentAccountId: string;
  onCurrentAccountChanged: () => void;
  t: Translate;
  label: (value: string) => string;
}) {
  const [accounts, setAccounts] = useState<PublicTrustedAccount[]>([]);
  const [migration, setMigration] = useState<OwnershipMigrationPreview | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([api.listAccounts(), api.previewOwnershipMigration()])
      .then(([nextAccounts, nextMigration]) => {
        if (!active) return;
        setAccounts(nextAccounts);
        setMigration(nextMigration);
      })
      .catch((reason) => { if (active) setError(errorMessage(reason, t("Unable to load accounts"))); });
    return () => { active = false; };
  }, [api, t]);

  async function reloadAccounts() {
    setAccounts(await api.listAccounts());
  }

  async function refreshMigration() {
    setMigration(await api.previewOwnershipMigration());
  }

  function replaceAccount(nextAccount: PublicTrustedAccount) {
    setAccounts((current) => {
      const next = current.some((account) => account.id === nextAccount.id)
        ? current.map((account) => account.id === nextAccount.id ? nextAccount : account)
        : [...current, nextAccount];
      return next.sort((left, right) => left.displayName.localeCompare(right.displayName) || left.id.localeCompare(right.id));
    });
  }

  async function runAccountChange(operation: () => Promise<PublicTrustedAccount>, accountId?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const nextAccount = await operation();
      replaceAccount(nextAccount);
      setDialog(null);
      if (accountId === currentAccountId) onCurrentAccountChanged();
    } catch (reason) {
      setError(errorMessage(reason, t("Account change failed")));
      if (errorStatus(reason) === 409) await reloadAccounts().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function submitAccount(event: FormEvent) {
    event.preventDefault();
    if (!dialog || dialog.kind === "reset") return;
    const aliases = splitAliases(dialog.draft.legacyAliases);
    if (dialog.kind === "create") {
      await runAccountChange(() => api.createAccount({
        id: dialog.draft.id.trim().toLowerCase(),
        displayName: dialog.draft.displayName.trim(),
        role: dialog.draft.role,
        accessCode: dialog.draft.accessCode,
        legacyAliases: aliases
      }));
      return;
    }
    await runAccountChange(() => api.updateAccount(dialog.account.id, {
      displayName: dialog.draft.displayName.trim(),
      role: dialog.draft.role,
      legacyAliases: aliases,
      expectedUpdatedAt: dialog.account.updatedAt
    }), dialog.account.id);
  }

  async function toggleAccount(account: PublicTrustedAccount) {
    if (account.active && !window.confirm(t("Confirm deactivating this account?"))) return;
    await runAccountChange(() => api.updateAccount(account.id, {
      active: !account.active,
      expectedUpdatedAt: account.updatedAt
    }), account.id);
  }

  async function submitReset(event: FormEvent) {
    event.preventDefault();
    if (!dialog || dialog.kind !== "reset" || !window.confirm(t("Confirm resetting this access code?"))) return;
    await runAccountChange(() => api.resetAccessCode(dialog.account.id, {
      accessCode: dialog.accessCode,
      expectedUpdatedAt: dialog.account.updatedAt
    }), dialog.account.id);
  }

  async function applyMigration() {
    if (!migration || busy || !window.confirm(t("Confirm applying ownership mappings?"))) return;
    setBusy(true);
    setError("");
    try {
      await api.applyOwnershipMigration(migration.scanId);
      await refreshMigration();
    } catch (reason) {
      setError(errorMessage(reason, t("Ownership migration failed")));
      if (errorStatus(reason) === 409 || errorStatus(reason) === 404) await refreshMigration().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel account-management-panel" aria-label={t("Account management")}>
      <div className="panel-head account-management-head">
        <div><h3>{t("Account management")}</h3><p className="meta">{t("Roles and access are owned by the server.")}</p></div>
        <button className="primary" type="button" onClick={() => setDialog({ kind: "create", draft: { ...emptyDraft } })}>{t("Create account")}</button>
      </div>
      {error ? <div className="error" role="alert">{error}</div> : null}
      <div className="account-admin-list">
        {accounts.map((account) => (
          <article className="account-admin-row" key={account.id}>
            <div><strong>{account.displayName}</strong><small>{account.id}</small></div>
            <span>{label(account.role)}</span>
            <span className={`account-state ${account.active ? "active" : "inactive"}`}>{account.active ? t("Active") : t("Inactive")}</span>
            <div className="account-admin-actions">
              <button type="button" aria-label={`${t("Edit")} ${account.id}`} onClick={() => setDialog({
                kind: "edit",
                account,
                draft: { id: account.id, displayName: account.displayName, role: account.role, accessCode: "", legacyAliases: account.legacyAliases.join("\n") }
              })}>{t("Edit")}</button>
              <button type="button" aria-label={`${t("Reset access code")} ${account.id}`} onClick={() => setDialog({ kind: "reset", account, accessCode: "" })}>{t("Reset access code")}</button>
              <button className={account.active ? "danger" : ""} type="button" aria-label={`${account.active ? t("Deactivate") : t("Reactivate")} ${account.id}`} onClick={() => void toggleAccount(account)} disabled={busy}>{account.active ? t("Deactivate") : t("Reactivate")}</button>
            </div>
          </article>
        ))}
      </div>
      <details className="ownership-migration-disclosure" open>
        <summary>{t("Project ownership migration")}</summary>
        {migration ? (
          <div className="ownership-migration-body">
            <div className="ownership-migration-counts">
              <span>{t("Scanned")} {migration.report.scannedTasks}</span>
              <span>{t("Mapped")} {migration.report.mappedTasks}</span>
              <span>{t("Already mapped")} {migration.report.alreadyMappedTasks}</span>
              <span>{t("Unresolved")} {migration.report.unresolvedTasks.length}</span>
            </div>
            {migration.report.unresolvedTasks.length ? <ul>{migration.report.unresolvedTasks.map((item) => <li key={item.taskId}><strong>{item.taskId}</strong><span>{item.legacyOwner || "--"}</span><em>{item.reason}</em></li>)}</ul> : <p className="meta">{t("No unresolved project owners")}</p>}
            <button type="button" onClick={() => void applyMigration()} disabled={busy}>{t("Apply ownership mappings")}</button>
          </div>
        ) : <p className="meta">{t("Loading ownership report...")}</p>}
      </details>
      {dialog?.kind === "create" || dialog?.kind === "edit" ? <AccountEditor dialog={dialog} busy={busy} setDialog={setDialog} submit={submitAccount} t={t} label={label} /> : null}
      {dialog?.kind === "reset" ? <ResetCodeDialog dialog={dialog} busy={busy} setDialog={setDialog} submit={submitReset} t={t} /> : null}
    </section>
  );
}

function AccountEditor({ dialog, busy, setDialog, submit, t, label }: {
  dialog: Extract<DialogState, { kind: "create" | "edit" }>;
  busy: boolean;
  setDialog: React.Dispatch<React.SetStateAction<DialogState | null>>;
  submit: (event: FormEvent) => Promise<void>;
  t: Translate;
  label: (value: string) => string;
}) {
  const title = t(dialog.kind === "create" ? "Create account" : "Edit account");
  const update = (changes: Partial<AccountDraft>) => setDialog({ ...dialog, draft: { ...dialog.draft, ...changes } });
  return (
    <div className="account-admin-dialog-backdrop">
      <form className="account-admin-dialog" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit}>
        <div className="panel-head"><h3>{title}</h3><button type="button" onClick={() => setDialog(null)}>{t("Cancel")}</button></div>
        <label>{t("Account ID")}<input name="accountId" value={dialog.draft.id} disabled={dialog.kind === "edit"} onChange={(event) => update({ id: event.target.value })} required /></label>
        <label>{t("Display name")}<input name="displayName" value={dialog.draft.displayName} onChange={(event) => update({ displayName: event.target.value })} required /></label>
        <label>{t("Role")}<select name="role" value={dialog.draft.role} onChange={(event) => update({ role: event.target.value as ClientRole })}><option value="设计师">{label("设计师")}</option><option value="部门负责人">{label("部门负责人")}</option><option value="运营">{label("运营")}</option><option value="管理员">{label("管理员")}</option></select></label>
        <label>{t("Legacy aliases")}<textarea name="legacyAliases" value={dialog.draft.legacyAliases} onChange={(event) => update({ legacyAliases: event.target.value })} /></label>
        {dialog.kind === "create" ? <label>{t("Access code")}<input name="accessCode" type="password" autoComplete="new-password" value={dialog.draft.accessCode} onChange={(event) => update({ accessCode: event.target.value })} required /></label> : null}
        <button className="primary" type="submit" disabled={busy}>{busy ? t("Saving...") : t("Save")}</button>
      </form>
    </div>
  );
}

function ResetCodeDialog({ dialog, busy, setDialog, submit, t }: {
  dialog: Extract<DialogState, { kind: "reset" }>;
  busy: boolean;
  setDialog: React.Dispatch<React.SetStateAction<DialogState | null>>;
  submit: (event: FormEvent) => Promise<void>;
  t: Translate;
}) {
  return (
    <div className="account-admin-dialog-backdrop">
      <form className="account-admin-dialog" role="dialog" aria-modal="true" aria-label={t("Reset access code")} onSubmit={submit}>
        <div className="panel-head"><h3>{t("Reset access code")}</h3><button type="button" onClick={() => setDialog(null)}>{t("Cancel")}</button></div>
        <p className="meta">{dialog.account.displayName} · {dialog.account.id}</p>
        <label>{t("New access code")}<input name="accessCode" type="password" autoComplete="new-password" value={dialog.accessCode} onChange={(event) => setDialog({ ...dialog, accessCode: event.target.value })} required /></label>
        <button className="primary" type="submit" disabled={busy}>{busy ? t("Saving...") : t("Reset access code")}</button>
      </form>
    </div>
  );
}

function splitAliases(value: string) {
  return value.split(/[\n,]/).map((alias) => alias.trim()).filter(Boolean);
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function errorStatus(error: unknown) {
  return error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 0;
}
