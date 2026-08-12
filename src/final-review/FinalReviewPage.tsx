import React, { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { BrandLogo } from "../BrandLogo";
import { LanguageSwitcherControl } from "../LanguageSwitcherControl";
import { ThemeSwitcher } from "../ThemeSwitcher";
import { applyTheme, persistTheme, readStoredTheme, type Theme } from "../shared/theme";
import type { Language } from "../shared/i18n";
import type {
  FinalReviewAnnotation,
  FinalReviewAnnotationInput,
  FinalReviewApi,
  FinalReviewPayload
} from "./finalReviewApi";
import {
  EvidenceSections,
  FinalAnnotations,
  FinalReviewEndState,
  ProjectSummary,
  ReviewWorkspace
} from "./FinalReviewPresentation";
import {
  emptyDraft,
  hasBlockingMustFix,
  numberValue,
  text,
  type AnnotationDraft,
  type FinalReviewEndStateKey
} from "./finalReviewViewState";

export type FinalReviewCopyKey = keyof typeof copy.zh;

const copy = {
  zh: {
    finalReview: "终审",
    externalReview: "EMKE 设计终审",
    secureReview: "此页面仅显示当前项目的安全审核内容。",
    language: "界面语言",
    chinese: "中文",
    english: "English",
    appearance: "界面主题",
    light: "浅色主题",
    dark: "深色主题",
    loading: "正在读取终审内容…",
    retry: "重新读取",
    invalidTitle: "终审链接无法继续使用",
    invalidBody: "链接缺少当前标签页所需的安全信息，请向设计师索取新的完整链接。",
    approvedTitle: "已通过并自动归档",
    approvedBody: "本次终审已经完成，项目已自动归档。",
    revisionTitle: "已退回设计修改",
    revisionBody: "本次终审意见已经提交，项目已进入设计返修。",
    revokedTitle: "链接已停用",
    revokedBody: "此终审链接已被停用，请联系设计师获取新链接。",
    expiredTitle: "链接已过期",
    expiredBody: "此终审链接已超过有效期，请联系设计师续期或生成新链接。",
    versionTitle: "审核版本或阶段已变化",
    versionBody: "此链接不再对应当前审核版本，请联系设计师确认最新链接。",
    pausedTitle: "等待运营补充",
    pausedBody: "终审已暂停。运营补充完成后，可使用同一链接继续审核。",
    completedTitle: "本次终审已结束",
    completedBody: "当前项目已经结束此轮终审，页面保持只读。",
    unavailableTitle: "终审内容暂时无法读取",
    unavailableBody: "请稍后重试；如持续出现，请联系设计师。",
    reviewerIdentity: "终审人员",
    reviewerName: "姓名",
    reviewerPlaceholder: "填写您的姓名",
    startReview: "开始终审",
    nameLocked: "姓名已锁定，后续评价将记录在此姓名下。",
    projectSummary: "项目说明",
    brand: "品牌",
    sku: "SKU",
    designer: "设计师",
    submittedAt: "提交时间",
    version: "提交版本",
    contentType: "内容类型",
    expiresAt: "链接有效期",
    frames: "审核画面",
    noImage: "暂无审核画面",
    canvasInstruction: "在画面上点击添加点标注，拖动添加区域标注。键盘可用方向键移动位置，Enter 确认点标注。",
    previousFrame: "上一张画面",
    nextFrame: "下一张画面",
    annotationDraft: "添加终审批注",
    editDraft: "编辑草稿",
    saveDraft: "保存草稿",
    updateDraft: "更新草稿",
    cancelEdit: "取消编辑",
    feedbackType: "评价类型",
    supplemental: "补充意见",
    mustFix: "必须修改",
    annotationType: "标注方式",
    point: "点标注",
    area: "区域标注",
    frame: "画面",
    x: "横向位置 (%)",
    y: "纵向位置 (%)",
    width: "区域宽度 (%)",
    height: "区域高度 (%)",
    comment: "评价内容",
    commentPlaceholder: "说明您看到的问题或建议",
    suggestion: "修改建议（可选）",
    suggestionPlaceholder: "给出清晰、可执行的建议",
    coordinatesInvalid: "请填写有效的画面位置。",
    commentRequired: "请填写评价内容。",
    draftSaved: "草稿已保存。",
    currentAnnotations: "终审评价",
    noAnnotations: "暂无终审评价。",
    draft: "草稿",
    submitted: "已提交",
    reclassified: "已重新分类",
    changeToSupplemental: "改为补充意见",
    changeToMustFix: "改为必须修改",
    reclassificationReason: "重新分类原因",
    reclassificationPlaceholder: "说明为什么此项不再阻止通过",
    reclassificationRequired: "请填写重新分类原因。",
    submitFeedback: "提交评价",
    returnDesign: "退回设计修改",
    designReturnReason: "设计返修原因",
    designReturnPlaceholder: "说明必须修改的原因和完成标准",
    designReturnRequired: "请填写设计返修原因。",
    requestOperations: "请求运营补充",
    operationsReason: "运营补充原因",
    operationsPlaceholder: "说明需要运营补充的背景或证据",
    operationsRequired: "请填写运营补充原因。",
    draftsBeforeOperations: "请先提交全部草稿，再请求运营补充。",
    approveArchive: "通过并归档",
    confirmApprove: "确认终审通过并自动归档？待提交的补充意见会同时正式保存。",
    mustFixBlocksApproval: "仍有必须修改项，暂时不能通过。",
    unsavedEditBlocksActions: "请先保存或取消当前草稿编辑，再执行终审操作。",
    actionFailed: "操作失败",
    aiEvidence: "AI 初审证据",
    aiScore: "AI 初审总分",
    dimensionEvidence: "五维审核证据",
    effectiveIssues: "当前有效问题",
    noIssues: "当前版本没有有效问题。",
    departmentHistory: "部门调整记录",
    noModerations: "暂无部门调整记录。",
    operationsReviews: "运营补充评价",
    noOperationsReviews: "暂无运营补充评价。",
    versionHistory: "历史版本摘要",
    noHistory: "暂无历史版本。",
    outcome: "结果",
    reason: "原因",
    location: "位置",
    status: "状态"
  },
  en: {
    finalReview: "Final review",
    externalReview: "EMKE design final review",
    secureReview: "This page shows only the approved review content for this project.",
    language: "Language",
    chinese: "Chinese",
    english: "English",
    appearance: "Appearance",
    light: "Light theme",
    dark: "Dark theme",
    loading: "Loading final-review content…",
    retry: "Try again",
    invalidTitle: "This final-review link cannot continue",
    invalidBody: "The link is missing the secure information required by this tab. Ask the designer for a new complete link.",
    approvedTitle: "Approved and automatically archived",
    approvedBody: "This final review is complete and the project has been archived.",
    revisionTitle: "Returned for design revision",
    revisionBody: "The final-review feedback was submitted and the project is back with the designer.",
    revokedTitle: "Link revoked",
    revokedBody: "This final-review link was revoked. Ask the designer for a new link.",
    expiredTitle: "Link expired",
    expiredBody: "This link has expired. Ask the designer to renew it or create a new link.",
    versionTitle: "Review version or stage changed",
    versionBody: "This link no longer matches the current review version. Ask the designer for the latest link.",
    pausedTitle: "Waiting for operations input",
    pausedBody: "Final review is paused. Continue with the same link after operations completes the supplement.",
    completedTitle: "This final review has ended",
    completedBody: "The project has ended this review round. This page is read-only.",
    unavailableTitle: "Final-review content is temporarily unavailable",
    unavailableBody: "Try again later. Contact the designer if the problem continues.",
    reviewerIdentity: "Final reviewer",
    reviewerName: "Name",
    reviewerPlaceholder: "Enter your name",
    startReview: "Start final review",
    nameLocked: "Your name is locked and will be recorded on later feedback.",
    projectSummary: "Project summary",
    brand: "Brand",
    sku: "SKU",
    designer: "Designer",
    submittedAt: "Submitted",
    version: "Version",
    contentType: "Content type",
    expiresAt: "Link expires",
    frames: "Review images",
    noImage: "No review image",
    canvasInstruction: "Click to add a point annotation or drag to add an area. With the keyboard, use arrow keys to move and Enter to confirm a point.",
    previousFrame: "Previous image",
    nextFrame: "Next image",
    annotationDraft: "Add final-review annotation",
    editDraft: "Edit draft",
    saveDraft: "Save draft",
    updateDraft: "Update draft",
    cancelEdit: "Cancel editing",
    feedbackType: "Feedback type",
    supplemental: "Supplemental",
    mustFix: "Must fix",
    annotationType: "Annotation type",
    point: "Point",
    area: "Area",
    frame: "Image",
    x: "Horizontal position (%)",
    y: "Vertical position (%)",
    width: "Area width (%)",
    height: "Area height (%)",
    comment: "Feedback",
    commentPlaceholder: "Describe the issue or guidance",
    suggestion: "Suggested change (optional)",
    suggestionPlaceholder: "Give clear, actionable guidance",
    coordinatesInvalid: "Enter a valid position on the image.",
    commentRequired: "Enter feedback before saving.",
    draftSaved: "Draft saved.",
    currentAnnotations: "Final-review feedback",
    noAnnotations: "No final-review feedback yet.",
    draft: "Draft",
    submitted: "Submitted",
    reclassified: "Reclassified",
    changeToSupplemental: "Change to supplemental",
    changeToMustFix: "Change to must fix",
    reclassificationReason: "Reclassification reason",
    reclassificationPlaceholder: "Explain why this item no longer blocks approval",
    reclassificationRequired: "Enter a reclassification reason.",
    submitFeedback: "Submit feedback",
    returnDesign: "Return for design revision",
    designReturnReason: "Design-revision reason",
    designReturnPlaceholder: "Explain the required change and completion standard",
    designReturnRequired: "Enter a design-revision reason.",
    requestOperations: "Request operations input",
    operationsReason: "Operations-input reason",
    operationsPlaceholder: "Explain what business context or evidence is needed",
    operationsRequired: "Enter a reason for the operations request.",
    draftsBeforeOperations: "Submit all drafts before requesting operations input.",
    approveArchive: "Approve and archive",
    confirmApprove: "Approve this final review and archive the project? Pending supplemental drafts will also be submitted.",
    mustFixBlocksApproval: "A must-fix item still blocks approval.",
    unsavedEditBlocksActions: "Save or cancel the current draft edit before taking a final-review action.",
    actionFailed: "Action failed",
    aiEvidence: "AI pre-review evidence",
    aiScore: "AI pre-review score",
    dimensionEvidence: "Five-dimension evidence",
    effectiveIssues: "Current effective issues",
    noIssues: "There are no effective issues for this version.",
    departmentHistory: "Department adjustment history",
    noModerations: "No department adjustments.",
    operationsReviews: "Operations reviews",
    noOperationsReviews: "No operations reviews.",
    versionHistory: "Prior version summary",
    noHistory: "No prior versions.",
    outcome: "Outcome",
    reason: "Reason",
    location: "Location",
    status: "Status"
  }
} as const;

function errorInfo(error: unknown) {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  return {
    message: error instanceof Error ? error.message : "",
    status: typeof record.status === "number" ? record.status : 0,
    state: typeof record.state === "string" ? record.state : undefined
  };
}

function initialEndState(error: unknown): FinalReviewEndStateKey {
  const { status, state } = errorInfo(error);
  if (status === 423 || state === "paused") return "paused";
  if (state === "approved") return "approved";
  if (state === "revision_requested") return "revision_requested";
  if (state === "revoked") return "revoked";
  if (state === "expired") return "expired";
  if (state === "version_mismatch") return "version_mismatch";
  if (state === "completed") return "completed";
  if (status === 410) return "completed";
  if (status === 404) return "invalid";
  if (status === 409) return "version_mismatch";
  return "unavailable";
}

function shouldClearEndState(state: FinalReviewEndStateKey) {
  return state !== "paused" && state !== "unavailable";
}

export function FinalReviewPage({
  publicId: _publicId,
  api,
  credentialAvailable
}: {
  publicId?: string;
  api?: FinalReviewApi;
  credentialAvailable: boolean;
}) {
  const [language, setLanguage] = useState<Language>("zh");
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme(localStorage));
  const [payload, setPayload] = useState<FinalReviewPayload | null>(null);
  const [endState, setEndState] = useState<FinalReviewEndStateKey | null>(credentialAvailable ? null : "invalid");
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const loadRequestIdRef = useRef(0);
  const loadInFlightRef = useRef(false);
  const [reviewerName, setReviewerName] = useState("");
  const [selectedFrameId, setSelectedFrameId] = useState("");
  const [draft, setDraft] = useState<AnnotationDraft>(() => emptyDraft());
  const [editingAnnotationId, setEditingAnnotationId] = useState<string>();
  const [draftNotice, setDraftNotice] = useState("");
  const [returnReason, setReturnReason] = useState("");
  const [operationsReason, setOperationsReason] = useState("");
  const [reclassificationReasons, setReclassificationReasons] = useState<Record<string, string>>({});
  const tr = useCallback((key: FinalReviewCopyKey) => copy[language][key], [language]);

  useEffect(() => {
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  }, [language]);

  useEffect(() => {
    applyTheme(document.documentElement, theme);
    persistTheme(localStorage, theme);
  }, [theme]);

  const showEndState = useCallback((state: FinalReviewEndStateKey) => {
    setPayload(null);
    setEndState(state);
    setBusy(false);
    if (shouldClearEndState(state)) api?.clearAccess();
  }, [api]);

  const acceptPayload = useCallback((next: FinalReviewPayload) => {
    setPayload(next);
    setEndState(null);
    setReviewerName(text(next.share.reviewerName));
    const firstFrameId = next.frames[0]?.id ?? "";
    setSelectedFrameId((current) => next.frames.some((frame) => frame.id === current) ? current : firstFrameId);
    setDraft((current) => ({ ...current, frameId: next.frames.some((frame) => frame.id === current.frameId) ? current.frameId : firstFrameId }));
  }, []);

  const reload = useCallback(async () => {
    if (loadInFlightRef.current) return;
    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    loadInFlightRef.current = true;
    try {
      if (!credentialAvailable || !api) {
        setEndState("invalid");
        return;
      }
      setLoading(true);
      const next = await api.load();
      if (requestId !== loadRequestIdRef.current) return;
      acceptPayload(next);
    } catch (error) {
      if (requestId !== loadRequestIdRef.current) return;
      const state = initialEndState(error);
      showEndState(state);
    } finally {
      if (requestId === loadRequestIdRef.current) {
        loadInFlightRef.current = false;
        setLoading(false);
      }
    }
  }, [acceptPayload, api, credentialAvailable, showEndState]);

  useEffect(() => {
    void reload();
    return () => {
      loadRequestIdRef.current += 1;
      loadInFlightRef.current = false;
    };
  }, [reload]);

  async function runAction<T>(action: () => Promise<T>): Promise<T | undefined> {
    if (busyRef.current) return undefined;
    busyRef.current = true;
    setBusy(true);
    setActionError("");
    try {
      return await action();
    } catch (error) {
      const info = errorInfo(error);
      const hasExplicitEndState = info.state === "paused" || info.state === "approved" ||
        info.state === "revision_requested" || info.state === "revoked" || info.state === "expired" ||
        info.state === "version_mismatch" || info.state === "completed";
      if (hasExplicitEndState || info.status === 404 || info.status === 410 || info.status === 423) {
        showEndState(initialEndState(error));
      } else if (info.status === 409 && api) {
        setEditingAnnotationId(undefined);
        setDraft(emptyDraft(selectedFrameId));
        setDraftNotice("");
        setReclassificationReasons({});
        try {
          const latest = await api.load();
          acceptPayload(latest);
          const firstFrameId = latest.frames[0]?.id ?? "";
          const refreshedFrameId = latest.frames.some((frame) => frame.id === selectedFrameId) ? selectedFrameId : firstFrameId;
          setDraft(emptyDraft(refreshedFrameId));
          setActionError(tr("actionFailed"));
        } catch (refreshError) {
          const refreshState = initialEndState(refreshError);
          showEndState(refreshState);
        }
      } else {
        setActionError(tr("actionFailed"));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function claimReviewer(event: FormEvent) {
    event.preventDefault();
    const claimedName = reviewerName.trim();
    if (!claimedName || !api || !payload) return;
    const result = await runAction(() => api.claim(claimedName));
    if (!result) return;
    setReviewerName(text(result.share.reviewerName) || claimedName);
    setPayload((current) => current ? { ...current, share: { ...current.share, ...result.share } } : current);
  }

  function resetDraft(frameId = selectedFrameId) {
    setEditingAnnotationId(undefined);
    setDraft(emptyDraft(frameId));
    setDraftNotice("");
  }

  function annotationInput(): FinalReviewAnnotationInput | undefined {
    const xPercent = numberValue(draft.xPercent, Number.NaN);
    const yPercent = numberValue(draft.yPercent, Number.NaN);
    const widthPercent = numberValue(draft.widthPercent, Number.NaN);
    const heightPercent = numberValue(draft.heightPercent, Number.NaN);
    if (!draft.frameId || !Number.isFinite(xPercent) || !Number.isFinite(yPercent) || xPercent < 0 || xPercent > 100 || yPercent < 0 || yPercent > 100) {
      setActionError(tr("coordinatesInvalid"));
      return undefined;
    }
    if (draft.type === "rect" && (
      !Number.isFinite(widthPercent) || !Number.isFinite(heightPercent) || widthPercent <= 0 || heightPercent <= 0 ||
      xPercent + widthPercent > 100 || yPercent + heightPercent > 100
    )) {
      setActionError(tr("coordinatesInvalid"));
      return undefined;
    }
    if (!draft.comment.trim()) {
      setActionError(tr("commentRequired"));
      return undefined;
    }
    return {
      reviewerName: reviewerName.trim(),
      frameId: draft.frameId,
      kind: draft.kind,
      annotation: draft.type === "point"
        ? { type: "point", xPercent, yPercent }
        : { type: "rect", xPercent, yPercent, widthPercent, heightPercent },
      comment: draft.comment.trim(),
      ...(draft.suggestion.trim() ? { suggestion: draft.suggestion.trim() } : {})
    };
  }

  async function saveAnnotation(event: FormEvent) {
    event.preventDefault();
    const input = annotationInput();
    if (!input || !api) return;
    const result = await runAction(() => editingAnnotationId
      ? api.updateAnnotation(editingAnnotationId, {
          reviewerName: input.reviewerName,
          kind: input.kind,
          annotation: input.annotation,
          comment: input.comment,
          suggestion: input.suggestion
        })
      : api.createAnnotation(input));
    if (!result) return;
    setPayload((current) => current ? {
      ...current,
      finalAnnotations: editingAnnotationId
        ? current.finalAnnotations.map((item) => item.id === editingAnnotationId ? result.annotation : item)
        : [...current.finalAnnotations, result.annotation]
    } : current);
    resetDraft(input.frameId);
    setDraftNotice(tr("draftSaved"));
  }

  function editAnnotation(annotation: FinalReviewAnnotation) {
    if (!annotation.draft || !annotation.annotation) return;
    setEditingAnnotationId(annotation.id);
    setSelectedFrameId(text(annotation.frameId));
    setDraft({
      frameId: text(annotation.frameId),
      kind: annotation.kind === "must_fix" ? "must_fix" : "supplemental",
      type: annotation.annotation.type,
      xPercent: numberValue(annotation.annotation.xPercent, 50),
      yPercent: numberValue(annotation.annotation.yPercent, 50),
      widthPercent: numberValue(annotation.annotation.widthPercent, 20),
      heightPercent: numberValue(annotation.annotation.heightPercent, 16),
      comment: text(annotation.comment),
      suggestion: text(annotation.suggestion)
    });
    document.querySelector<HTMLElement>(".final-review-annotation-form")?.scrollIntoView?.({ block: "start" });
  }

  async function reclassifyAnnotation(annotation: FinalReviewAnnotation, kind: "must_fix" | "supplemental") {
    if (!api) return;
    const reason = text(reclassificationReasons[annotation.id]).trim();
    if (annotation.kind === "must_fix" && kind === "supplemental" && !reason) {
      setActionError(tr("reclassificationRequired"));
      return;
    }
    const result = await runAction(() => api.updateAnnotation(annotation.id, {
        reviewerName: reviewerName.trim(),
        kind,
        ...(reason ? { reclassificationReason: reason } : {})
      }));
    if (!result) return;
    setPayload((current) => current ? {
      ...current,
      finalAnnotations: current.finalAnnotations.map((item) => item.id === annotation.id ? result.annotation : item)
    } : current);
    setReclassificationReasons((current) => ({ ...current, [annotation.id]: "" }));
  }

  async function submitFeedback() {
    if (!api || !payload) return;
    const drafts = payload.finalAnnotations.filter((item) => item.draft);
    const hasMustFix = drafts.some((item) => item.kind === "must_fix");
    const reason = returnReason.trim();
    if (hasMustFix && !reason) {
      setActionError(tr("designReturnRequired"));
      return;
    }
    const result = await runAction(() => api.submitFeedback(reviewerName.trim(), hasMustFix ? reason : undefined));
    if (!result) return;
    if (result.outcome === "revision_requested" || result.state === "revision_requested") {
      showEndState("revision_requested");
      return;
    }
    setPayload((current) => current ? {
      ...current,
      finalAnnotations: current.finalAnnotations.map((item) => item.draft ? { ...item, draft: false, submittedAt: new Date().toISOString() } : item)
    } : current);
    setReturnReason("");
  }

  async function requestOperationsSupplement() {
    if (!api || !payload) return;
    const reason = operationsReason.trim();
    if (payload.finalAnnotations.some((item) => item.draft)) {
      setActionError(tr("draftsBeforeOperations"));
      return;
    }
    if (!reason) {
      setActionError(tr("operationsRequired"));
      return;
    }
    const result = await runAction(() => api.requestOperationsSupplement(reviewerName.trim(), reason));
    if (!result) return;
    showEndState("paused");
  }

  async function approve() {
    if (busyRef.current || !api || !payload || !window.confirm(tr("confirmApprove"))) return;
    const result = await runAction(() => api.approve(reviewerName.trim()));
    if (!result) return;
    showEndState("approved");
  }

  const editingAnnotation = editingAnnotationId
    ? payload?.finalAnnotations.find((annotation) => annotation.id === editingAnnotationId)
    : undefined;
  const terminal = endState ? <FinalReviewEndState state={endState} tr={tr} onRetry={endState === "unavailable" ? reload : undefined} /> : null;

  return (
    <main className="final-review-page">
      <header className="final-review-header">
        <div>
          <span className="final-review-brand-logo-wrap"><BrandLogo variant="emblem" decorative className="final-review-brand-logo" /></span>
          <h1>{tr("externalReview")}</h1>
          <p>{tr("secureReview")}</p>
        </div>
        <div className="final-review-preferences">
          <LanguageSwitcherControl
            language={language}
            labels={{ group: tr("language"), zh: tr("chinese"), en: tr("english") }}
            onLanguageChange={setLanguage}
          />
          <ThemeSwitcher
            theme={theme}
            labels={{ group: tr("appearance"), light: tr("light"), dark: tr("dark") }}
            onThemeChange={setTheme}
          />
        </div>
      </header>

      {loading ? <section className="final-review-state panel" aria-live="polite"><h2>{tr("loading")}</h2></section> : null}
      {!loading && terminal}
      {!loading && !endState && payload ? (
        <div className="final-review-content">
          <ProjectSummary payload={payload} language={language} tr={tr} />

          <section className="panel final-review-identity-panel">
            <div>
              <h2>{tr("reviewerIdentity")}</h2>
              {payload.share.reviewerName ? <p>{tr("nameLocked")}</p> : null}
            </div>
            <form onSubmit={claimReviewer}>
              <label>{tr("reviewerName")}<input name="reviewer-name" value={reviewerName} onChange={(event) => setReviewerName(event.target.value)} placeholder={tr("reviewerPlaceholder")} readOnly={Boolean(payload.share.reviewerName)} maxLength={100} required /></label>
              {!payload.share.reviewerName ? <button className="primary" type="submit" disabled={busy || !reviewerName.trim()}>{tr("startReview")}</button> : null}
            </form>
          </section>

          <ReviewWorkspace
            payload={payload}
            selectedFrameId={selectedFrameId}
            setSelectedFrameId={(frameId) => { setSelectedFrameId(frameId); setDraft((current) => ({ ...current, frameId })); }}
            frameSelectionLocked={Boolean(editingAnnotationId)}
            draft={draft}
            setDraft={setDraft}
            language={language}
            tr={tr}
          />

          {payload.share.reviewerName ? (
            <form className="panel final-review-annotation-form" onSubmit={saveAnnotation}>
              <div className="panel-section-head">
                <div>
                  <h2>{editingAnnotationId ? tr("editDraft") : tr("annotationDraft")}</h2>
                  {draftNotice ? <p className="success" role="status">{draftNotice}</p> : null}
                </div>
                {editingAnnotationId ? <button className="ghost" type="button" onClick={() => resetDraft()}>{tr("cancelEdit")}</button> : null}
              </div>
              <div className="final-review-annotation-fields">
                <label>{tr("frame")}<select name="annotation-frame" value={draft.frameId} onChange={(event) => { setDraft((current) => ({ ...current, frameId: event.target.value })); setSelectedFrameId(event.target.value); }} disabled={Boolean(editingAnnotationId)}>{payload.frames.map((frame) => <option value={frame.id} key={frame.id}>{text(frame.frameName) || frame.id}</option>)}</select></label>
                <label>{tr("feedbackType")}<select name="annotation-kind" value={draft.kind} onChange={(event) => setDraft((current) => ({ ...current, kind: event.target.value as AnnotationDraft["kind"] }))} disabled={editingAnnotation?.kind === "must_fix"}><option value="supplemental">{tr("supplemental")}</option><option value="must_fix">{tr("mustFix")}</option></select></label>
                <label>{tr("annotationType")}<select name="annotation-type" value={draft.type} onChange={(event) => setDraft((current) => ({ ...current, type: event.target.value as AnnotationDraft["type"] }))}><option value="point">{tr("point")}</option><option value="rect">{tr("area")}</option></select></label>
                <label>{tr("x")}<input name="annotation-x" type="number" min="0" max="100" step="0.1" value={draft.xPercent} onChange={(event) => setDraft((current) => ({ ...current, xPercent: Number(event.target.value) }))} /></label>
                <label>{tr("y")}<input name="annotation-y" type="number" min="0" max="100" step="0.1" value={draft.yPercent} onChange={(event) => setDraft((current) => ({ ...current, yPercent: Number(event.target.value) }))} /></label>
                {draft.type === "rect" ? <>
                  <label>{tr("width")}<input name="annotation-width" type="number" min="0.1" max="100" step="0.1" value={draft.widthPercent} onChange={(event) => setDraft((current) => ({ ...current, widthPercent: Number(event.target.value) }))} /></label>
                  <label>{tr("height")}<input name="annotation-height" type="number" min="0.1" max="100" step="0.1" value={draft.heightPercent} onChange={(event) => setDraft((current) => ({ ...current, heightPercent: Number(event.target.value) }))} /></label>
                </> : null}
                <label className="field-wide">{tr("comment")}<textarea name="annotation-comment" value={draft.comment} onChange={(event) => setDraft((current) => ({ ...current, comment: event.target.value }))} placeholder={tr("commentPlaceholder")} maxLength={2000} required /></label>
                <label className="field-wide">{tr("suggestion")}<textarea name="annotation-suggestion" value={draft.suggestion} onChange={(event) => setDraft((current) => ({ ...current, suggestion: event.target.value }))} placeholder={tr("suggestionPlaceholder")} maxLength={2000} /></label>
              </div>
              <button className="primary" type="submit" disabled={busy}>{editingAnnotationId ? tr("updateDraft") : tr("saveDraft")}</button>
            </form>
          ) : null}

          <FinalAnnotations
            annotations={payload.finalAnnotations}
            language={language}
            tr={tr}
            reviewerClaimed={Boolean(payload.share.reviewerName)}
            busy={busy || Boolean(editingAnnotationId)}
            reclassificationReasons={reclassificationReasons}
            setReclassificationReasons={setReclassificationReasons}
            onEdit={editAnnotation}
            onReclassify={reclassifyAnnotation}
          />

          <EvidenceSections payload={payload} language={language} tr={tr} />

          {actionError ? <div className="error final-review-action-error" role="alert">{actionError}</div> : null}
          {payload.share.reviewerName ? (
            <section className="panel final-review-actions">
              {editingAnnotationId ? <p className="final-review-unsaved-warning" role="status">{tr("unsavedEditBlocksActions")}</p> : null}
              <div className="final-review-return-actions">
                {payload.finalAnnotations.some((item) => item.draft) ? (
                  payload.finalAnnotations.some((item) => item.draft && item.kind === "must_fix") ? (
                    <label>{tr("designReturnReason")}<textarea name="design-return-reason" value={returnReason} onChange={(event) => setReturnReason(event.target.value)} placeholder={tr("designReturnPlaceholder")} maxLength={2000} /></label>
                  ) : null
                ) : null}
                {payload.finalAnnotations.some((item) => item.draft) ? <button className={payload.finalAnnotations.some((item) => item.draft && item.kind === "must_fix") ? "danger" : "primary"} type="button" onClick={submitFeedback} disabled={busy || Boolean(editingAnnotationId)}>{payload.finalAnnotations.some((item) => item.draft && item.kind === "must_fix") ? tr("returnDesign") : tr("submitFeedback")}</button> : null}
              </div>

              <div className="final-review-operations-action">
                <label>{tr("operationsReason")}<textarea name="operations-supplement-reason" value={operationsReason} onChange={(event) => setOperationsReason(event.target.value)} placeholder={tr("operationsPlaceholder")} maxLength={2000} /></label>
                <button className="subtle" type="button" onClick={requestOperationsSupplement} disabled={busy || Boolean(editingAnnotationId) || payload.finalAnnotations.some((item) => item.draft)}>{tr("requestOperations")}</button>
                {payload.finalAnnotations.some((item) => item.draft) ? <p className="meta">{tr("draftsBeforeOperations")}</p> : null}
              </div>

              <div className="final-review-approve-action">
                {hasBlockingMustFix(payload) ? <p>{tr("mustFixBlocksApproval")}</p> : null}
                <button className="primary" type="button" onClick={approve} disabled={busy || Boolean(editingAnnotationId) || hasBlockingMustFix(payload)}>{tr("approveArchive")}</button>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}
