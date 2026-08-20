import React, { useEffect, useState } from "react";
import type { Language } from "../shared/i18n";
import type { ClientRole } from "../shared/reviewContracts";
import { ModalDialog } from "./ModalDialog";
import type { RecycleBinItem } from "./recycleBinApi";

type Translate = (key: string, values?: Record<string, string | number>) => string;

export type RemainingRecycleTime = {
  key: string;
  values?: Record<string, number>;
  expired: boolean;
};

export function remainingRecycleTime(purgeAfter: string, currentTime = Date.now()): RemainingRecycleTime {
  const milliseconds = Date.parse(purgeAfter) - currentTime;
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return { key: "Expired, awaiting cleanup", expired: true };
  const totalSeconds = Math.ceil(milliseconds / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return { key: "{days} days {hours} hours remaining", values: { days, hours }, expired: false };
  if (hours > 0) return { key: "{hours} hours {minutes} minutes remaining", values: { hours, minutes }, expired: false };
  if (minutes > 0 || seconds > 0) return { key: "{minutes} minutes {seconds} seconds remaining", values: { minutes, seconds }, expired: false };
  return { key: "Expired, awaiting cleanup", expired: true };
}

export function formatRecycleDateTime(value: string, language: Language) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(parsed));
}

export function RecycleBinPage({
  items,
  loading,
  error,
  role,
  language,
  now,
  onRefresh,
  onRestore,
  t,
  label
}: {
  items: RecycleBinItem[];
  loading: boolean;
  error: string;
  role: ClientRole;
  language: Language;
  now?: () => number;
  onRefresh: () => void;
  onRestore: (item: RecycleBinItem) => Promise<void>;
  t: Translate;
  label: (value: string) => string;
}) {
  const [clock, setClock] = useState(() => now?.() ?? Date.now());
  const [restoring, setRestoring] = useState<string>("");
  const [conflict, setConflict] = useState("");
  const [restoreDialogItem, setRestoreDialogItem] = useState<RecycleBinItem | null>(null);
  const canRestore = role === "设计师" || role === "部门负责人" || role === "管理员";

  useEffect(() => {
    const timer = window.setInterval(() => setClock(now?.() ?? Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [now]);

  async function restore(item: RecycleBinItem) {
    setRestoreDialogItem(null);
    setRestoring(item.id);
    setConflict("");
    try {
      await onRestore(item);
    } catch (caught) {
      if ((caught as { status?: number }).status === 409) setConflict(t("This project changed. Refresh and try again."));
      else setConflict(caught instanceof Error ? caught.message : t("Restore project failed"));
    } finally {
      setRestoring("");
    }
  }

  return (
    <main className="workspace recycle-bin-workspace" aria-busy={loading || Boolean(restoring)}>
      <section className="recycle-bin-head">
        <div>
          <p className="detail-kicker">{t("Project recovery")}</p>
          <h2>{t("Recycle Bin")}</h2>
          <p>{t("Projects in the Recycle Bin are kept for 7 days before permanent removal.")}</p>
        </div>
        <button type="button" onClick={onRefresh}>{t("Refresh")}</button>
      </section>
      {error ? <div className="error" role="alert">{error}</div> : null}
      {conflict ? <div className="error recycle-bin-conflict" role="alert"><span>{conflict}</span><button type="button" onClick={onRefresh}>{t("Refresh")}</button></div> : null}
      {loading ? <section className="panel recycle-bin-state"><p>{t("Loading Recycle Bin...")}</p></section> : null}
      {!loading && !error && items.length === 0 ? <section className="panel recycle-bin-state"><h3>{t("No projects in the Recycle Bin")}</h3><p>{t("Deleted projects that you can recover will appear here.")}</p></section> : null}
      {!loading && !error && items.length > 0 ? <section className="recycle-bin-list" aria-label={t("Recycle Bin projects")}>
        {items.map((item) => (
          <RecycleBinItemRow
            item={item}
            clock={clock}
            language={language}
            restoring={restoring === item.id}
            canRestore={canRestore}
            onRestore={() => setRestoreDialogItem(item)}
            t={t}
            label={label}
            key={item.id}
          />
        ))}
      </section> : null}
      {restoreDialogItem ? (
        <ModalDialog className="restore-project-dialog" label={t("Restore project")} onClose={() => setRestoreDialogItem(null)}>
          <div className="recycle-bin-dialog-head">
            <div><h3>{t("Restore project")}</h3><p>{t("The project will return to its previous review stage. Cancelled reviews and old final-review links will stay inactive.")}</p></div>
            <button type="button" onClick={() => setRestoreDialogItem(null)}>{t("Close")}</button>
          </div>
          <div className="recycle-bin-project-summary"><strong>{restoreDialogItem.title}</strong><span>{t("The project remains available until the server removes it.")}</span></div>
          <div className="recycle-bin-dialog-actions"><button className="primary" type="button" onClick={() => restore(restoreDialogItem)}>{t("Restore project")}</button><button type="button" onClick={() => setRestoreDialogItem(null)}>{t("Cancel")}</button></div>
        </ModalDialog>
      ) : null}
    </main>
  );
}

function RecycleBinItemRow({
  item,
  clock,
  language,
  restoring,
  canRestore,
  onRestore,
  t,
  label
}: {
  item: RecycleBinItem;
  clock: number;
  language: Language;
  restoring: boolean;
  canRestore: boolean;
  onRestore: () => void;
  t: Translate;
  label: (value: string) => string;
}) {
  const remaining = remainingRecycleTime(item.purgeAfter, clock);
  return (
    <article className="panel recycle-bin-item">
      <div className="recycle-bin-item-head">
        <div>
          <h3>{item.title}</h3>
          <p>{t("Deleted by {name}", { name: item.deletedByName })} · {label(item.deletedByRole)}</p>
        </div>
        <span className={`recycle-bin-countdown ${remaining.expired ? "expired" : ""}`}>{t(remaining.key, remaining.values)}</span>
      </div>
      <dl className="recycle-bin-meta">
        <div><dt>{t("Deleted at")}</dt><dd>{formatRecycleDateTime(item.deletedAt, language)}</dd></div>
        <div><dt>{t("Previous stage")}</dt><dd>{label(item.previousStatus)}</dd></div>
        <div><dt>{t("Permanent removal after")}</dt><dd>{formatRecycleDateTime(item.purgeAfter, language)}</dd></div>
      </dl>
      <div className="recycle-bin-item-actions">
        {canRestore ? <button type="button" disabled={restoring} onClick={onRestore}>{restoring ? t("Restoring...") : t("Restore project")}</button> : null}
      </div>
    </article>
  );
}
