import type { ReactNode } from "react";
import MoreHorizontal from "lucide-react/dist/esm/icons/more-horizontal.mjs";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw.mjs";
import Trash2 from "lucide-react/dist/esm/icons/trash-2.mjs";
import Undo2 from "lucide-react/dist/esm/icons/undo-2.mjs";

type Translate = (key: string) => string;

export type WorkflowUtilityActionsProps = {
  secondaryAction?: ReactNode;
  reload: () => void;
  canWithdraw: boolean;
  withdrawTask: () => void;
  canDelete: boolean;
  deleteTask: () => void;
  t: Translate;
};

function UtilityButtons({
  secondaryAction,
  reload,
  canWithdraw,
  withdrawTask,
  canDelete,
  deleteTask,
  t
}: WorkflowUtilityActionsProps) {
  return (
    <>
      {secondaryAction}
      <button type="button" onClick={reload}><RefreshCw size={16} />{t("Refresh")}</button>
      {canWithdraw ? <button type="button" onClick={withdrawTask}><Undo2 size={16} />{t("Withdraw")}</button> : null}
      {canDelete ? <button className="danger" type="button" onClick={deleteTask}><Trash2 size={16} />{t("Void")}</button> : null}
    </>
  );
}

export function WorkflowUtilityActions(props: WorkflowUtilityActionsProps) {
  return (
    <div className="workflow-utilities" aria-label={props.t("Review utilities")}>
      <div className="workflow-utility-actions workflow-utility-actions--wide">
        <UtilityButtons {...props} />
      </div>
      <details className="workflow-overflow">
        <summary>{props.t("More")}<MoreHorizontal size={16} /></summary>
        <div className="workflow-overflow-panel">
          <UtilityButtons {...props} />
        </div>
      </details>
    </div>
  );
}
