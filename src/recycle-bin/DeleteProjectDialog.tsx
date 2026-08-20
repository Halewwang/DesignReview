import React, { FormEvent, useState } from "react";
import { ModalDialog } from "./ModalDialog";
import type { RecycleProjectInput } from "./recycleBinApi";

type Translate = (key: string, values?: Record<string, string | number>) => string;

export type DeleteProjectDialogTask = {
  id: string;
  title: string;
  updatedAt: string;
  submissionRound: number;
};

export function DeleteProjectDialog({
  task,
  onDelete,
  onClose,
  onConflict,
  t
}: {
  task: DeleteProjectDialogTask;
  onDelete: (input: RecycleProjectInput) => Promise<void>;
  onClose: () => void;
  onConflict?: () => void;
  t: Translate;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmedReason = reason.trim();
    if (!trimmedReason || busy) return;
    setBusy(true);
    setError("");
    try {
      await onDelete({ reason: trimmedReason, expectedUpdatedAt: task.updatedAt });
      onClose();
    } catch (caught) {
      if ((caught as { status?: number }).status === 409 && onConflict) {
        onConflict();
        onClose();
        return;
      }
      setError(caught instanceof Error ? caught.message : t("Delete project failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalDialog className="delete-project-dialog" label={t("Delete project")} onClose={onClose}>
      <div className="recycle-bin-dialog-head">
        <div>
          <h3>{t("Delete project")}</h3>
          <p>{t("Move this project to the Recycle Bin. It can be restored for 7 days.")}</p>
        </div>
        <button type="button" onClick={onClose}>{t("Close")}</button>
      </div>
      <div className="recycle-bin-project-summary">
        <strong>{task.title}</strong>
        <span>{t("All {count} review rounds will move to the Recycle Bin", { count: task.submissionRound })}</span>
      </div>
      <form onSubmit={submit}>
        <label>
          <span>{t("Deletion reason")}</span>
          <textarea name="delete-project-reason" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        {error ? <div className="error" role="alert">{error}</div> : null}
        <div className="recycle-bin-dialog-actions">
          <button className="danger" type="submit" disabled={!reason.trim() || busy}>{busy ? t("Deleting...") : t("Delete project")}</button>
          <button type="button" onClick={onClose}>{t("Cancel")}</button>
        </div>
      </form>
    </ModalDialog>
  );
}
