import React, { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import ArrowLeft from "lucide-react/dist/esm/icons/arrow-left.mjs";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.mjs";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right.mjs";
import ImageIcon from "lucide-react/dist/esm/icons/image.mjs";
import KeyRound from "lucide-react/dist/esm/icons/key-round.mjs";
import Maximize2 from "lucide-react/dist/esm/icons/maximize-2.mjs";
import Minus from "lucide-react/dist/esm/icons/minus.mjs";
import Plus from "lucide-react/dist/esm/icons/plus.mjs";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw.mjs";
import Settings from "lucide-react/dist/esm/icons/settings.mjs";
import Sparkles from "lucide-react/dist/esm/icons/sparkles.mjs";
import Trash2 from "lucide-react/dist/esm/icons/trash-2.mjs";
import UploadCloud from "lucide-react/dist/esm/icons/upload-cloud.mjs";
import { AccessPreferences } from "./AccessPreferences";
import { AppShell } from "./AppShell";
import { BrandLogo } from "./BrandLogo";
import { AccountManagementPanel } from "./settings/AccountManagementPanel";
import { createAccountAdminApi } from "./settings/accountAdminApi";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { VisOutlineNavigation } from "./VisOutlineNavigation";
import "./styles.css";
import { formatDeductionItem } from "./shared/aiDisplay";
import { defaultTaskFilters, filterIssues, filterTasks, IssueFilters, TaskFilters } from "./shared/filters";
import { canManageReviewTask, dashboardCommandCenter, filterReviewFramesByRound, locateReviewIssue, normalizeStoredReviewNavigation, reviewRoundNavigation, reviewUiPermissions, selectReviewRoundData, sortIssuesByPriority, type ReviewAppView } from "./shared/reviewFlow";
import { scoreTone } from "./shared/scoreDisplay";
import { detectPreferredLanguage, languageLabel, localizeDynamicText, type Language } from "./shared/i18n";
import { localizedArrayItem, reviewText } from "./shared/localizedReviewText";
import { normalizeStoredSession, type StoredSession } from "./shared/session";
import { applyTheme, persistTheme, readStoredTheme, type Theme } from "./shared/theme";
import { DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET, partitionImageFiles, prepareUploadImageDrafts, uploadRequestErrorMessage, uploadRequestKey, uploadRequestSignature, validateImageFiles, type UploadRequestKeyCache } from "./shared/uploads";
import { createLatestRequestController, createRequestIdentityKey } from "./shared/requestControl";
import { buildVisOutline, countVisOutlineNodes, filterVisOutline, findVisOutlineNode, hasVisOutlineNodes, resolveVisExpandedChapterKeys, type VisDisplaySection } from "./shared/visDisplay";
import { clearUploadDraftState, validateFigmaReviewUrl } from "./shared/newTaskForm";
import type { ClientRole as Role, ReviewStatus } from "./shared/reviewContracts";
import { ReviewAuditDisclosure, ReviewCanvas, ReviewIssueCard } from "./review/ReviewCanvas";
import { buildIssueAnnotationIndex, issueAccessibleName, issueLocationLabel, resolveIssueTitle, visibleAnnotatedIssuesForFrame } from "./review/issuePresentation";
import { DepartmentReviewPanel } from "./review/DepartmentReviewPanel";
import { FinalSharePanel } from "./review/FinalSharePanel";
import { selectRoundShare } from "./review/finalSharePresentation";
import { createInternalReviewActions, type InternalFinalShare, type InternalReviewRequest } from "./review/internalReviewApi";
import { CurrentRoundBusinessActions, WorkflowActionPanel, type OpenReviewReturn } from "./review/WorkflowActionPanel";
import { WorkflowUtilityActions } from "./review/WorkflowUtilityActions";
import { aiReviewProgressStep, ReviewFlowRail as ReviewFlowRailView } from "./review/ReviewFlowRail";
import { FinalReviewPage } from "./final-review/FinalReviewPage";
import { resolveFinalReviewRouteAccess } from "./final-review/finalReviewApi";

type ContentType = "电商页面" | "Amazon A+ 页面" | "官网 Banner";

type Session = StoredSession;
type Task = {
  id: string;
  title: string;
  contentType: ContentType;
  description: string;
  figmaUrl?: string;
  source?: "figma" | "upload";
  status: ReviewStatus;
  priority: "普通" | "加急";
  submitterName: string;
  submitterId?: string;
  ownerMigrationState?: "mapped" | "unresolved";
  aiTotalScore?: number;
  finalDecision?: string;
  finalReason?: string;
  createdAt: string;
  updatedAt: string;
  submissionRound: number;
  frameCount?: number;
  issueCount?: number;
};
type Frame = {
  id: string;
  submissionRound?: number;
  figmaNodeId: string;
  pageName: string;
  frameName: string;
  width: number;
  height: number;
  thumbnailUrl?: string;
  exportedImageUrl?: string;
  selected: boolean;
};
type Issue = {
  id: string;
  frameId?: string;
  submissionRound?: number;
  title: string;
  type: string;
  severity: string;
  frameName?: string;
  locationDescription?: string;
  description: string;
  suggestion: string;
  relatedStandardSection: string;
  i18n?: {
    title?: LocalizedText;
    locationDescription?: LocalizedText;
    description?: LocalizedText;
    suggestion?: LocalizedText;
    relatedStandardSection?: LocalizedText;
  };
  mustFix: boolean;
  resolutionStatus: string;
  origin?: "ai" | "department" | "final";
  annotationProvenance?: "department_moderation";
  excluded?: boolean;
  createdAt?: string;
  annotationSuggestion?: { type: "point" | "rect"; xPercent: number; yPercent: number; widthPercent?: number; heightPercent?: number; confidence?: number; source?: string };
};
type LocalizedText = { zh?: string; en?: string };
type OperationReview = {
  id: string;
  taskId: string;
  submissionRound: number;
  reviewerName: string;
  comment: string;
  focus: string;
  createdAt: string;
};
type Submission = {
  id: string;
  taskId: string;
  submissionRound: number;
  createdAt: string;
};
type IssueModeration = {
  id: string;
  taskId: string;
  issueId: string;
  submissionRound: number;
  action: "exclude" | "restore" | "update";
  reason: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  actorName: string;
  createdAt: string;
};
type Detail = {
  task: Task;
  submissions: Submission[];
  frames: Frame[];
  results: any[];
  baseIssues: Issue[];
  effectiveIssues: Issue[];
  issues: Issue[];
  issueModerations: IssueModeration[];
  operationReviews: OperationReview[];
  reviewReturns: Array<OpenReviewReturn & { submissionRound: number }>;
  finalReviewShares: InternalFinalShare[];
  rounds?: number[];
  logs: any[];
  job?: ReviewJob;
};
type ReviewJob = {
  id: string;
  taskId: string;
  submissionRound: number;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  stage: "queued" | "preparing" | "exporting" | "analyzing" | "reporting" | "succeeded" | "failed" | "cancelled";
  attempt: number;
  updatedAt: string;
  leaseExpiresAt?: string;
  error?: string;
};
type UploadedImageDraft = { id: string; fileName: string; mimeType: string; dataUrl: string; size: number };

const aiRubric = [
  { key: "brand_consistency", label: "品牌一致性", maxScore: 25, definition: "品牌资产、色彩、字体、图片气质是否符合 EMKE VIS 中的 warm-minimal 与理性可信赖定位。" },
  { key: "layout_standard", label: "排版规范", maxScore: 25, definition: "栅格、层级、留白、对齐和阅读路径是否在 VIS 规范下稳定清晰。" },
  { key: "ecommerce_expression", label: "电商表达", maxScore: 25, definition: "产品、卖点、证明信息和 CTA 是否帮助用户快速决策。" },
  { key: "delivery_standard", label: "交付规范", maxScore: 15, definition: "尺寸、安全区、文案准确性、素材完整性和导出质量是否达标。" },
  { key: "design_system_discipline", label: "设计系统纪律", maxScore: 10, definition: "是否以 EMKE VIS 为最高依据，保持网格、字体层级、留白、组件/模块和跨 Frame 视觉系统一致。" }
];
const languageStorageKey = "emke-language";
const navigationStorageKey = "emke-navigation:v1";
const primaryQueueDescription: Record<Role, string> = {
  设计师: "Designer maintenance and final-share queue",
  部门负责人: "Department review queue",
  运营: "Operations review queue",
  管理员: "No administrator business tasks"
};

const uiCopy: Record<Language, Record<string, string>> = {
  zh: {
    "Internal design review command center. Use the access code to create tasks, select Frames, and view AI pre-review results.": "内部设计审核工作台。使用访问口令进入后，可创建任务、选择 Frame 并查看 AI 初审结果。",
    "Account ID": "账户 ID",
    "Access code": "访问口令",
    "Enter workspace": "进入工作台",
    "Invalid account or access code": "账号或访问码错误",
    "Page render failed": "页面显示失败",
    "The current data contains fields that cannot be rendered directly, so the app prevented a blank screen.": "当前数据包含无法直接渲染的字段，系统已拦截黑屏。",
    "Back to dashboard": "返回工作台",
    "Menu": "Menu",
    "Dashboard": "工作台",
    "VIS source": "VIS 标准源",
    "Settings": "设置",
    "Account settings": "账户设置",
    "Close account settings": "关闭账户设置",
    "Preferences": "偏好设置",
    "Open preferences": "打开偏好设置",
    "Close preferences": "关闭偏好设置",
    "Language": "界面语言",
    "Chinese language": "中文界面",
    "English language": "英文界面",
    "Appearance": "界面主题",
    "Light theme": "浅色主题",
    "Dark theme": "深色主题",
    "Switch account": "切换账户",
    "Log out": "退出登录",
    "Account management": "账户管理",
    "Roles and access are owned by the server.": "角色与访问权限由服务端统一管理。",
    "Create account": "新增账户",
    "Edit account": "编辑账户",
    "Display name": "显示名称",
    "Role": "角色",
    "Legacy aliases": "历史别名",
    "Active": "启用",
    "Inactive": "停用",
    "Edit": "编辑",
    "Deactivate": "停用",
    "Reactivate": "重新启用",
    "Reset access code": "重置访问口令",
    "New access code": "新访问口令",
    "Confirm deactivating this account?": "确认停用这个账户？",
    "Confirm resetting this access code?": "确认重置这个账户的访问口令？",
    "Project ownership migration": "历史项目归属迁移",
    "Scanned": "已扫描",
    "Mapped": "可映射",
    "Already mapped": "已映射",
    "Unresolved": "未解决",
    "No unresolved project owners": "没有未解决的项目归属",
    "Apply ownership mappings": "应用归属映射",
    "Confirm applying ownership mappings?": "确认应用本次项目归属映射？",
    "Loading ownership report...": "正在读取归属报告...",
    "Unable to load accounts": "账户读取失败",
    "Account change failed": "账户修改失败",
    "Ownership migration failed": "项目归属迁移失败",
    "Track review queues, AI pre-review results, revision risks, and VIS sources.": "跟踪审核队列、AI 初审结果、修改风险和 VIS 标准源。",
    "New review task": "新建审核任务",
    "All tasks": "全部任务",
    "My tasks": "我的任务",
    "Show more ({count} remaining)": "加载更多（剩余 {count} 条）",
    "Unable to load tasks. Existing results are retained; retry to refresh.": "任务加载失败。已保留上次结果，请重试刷新。",
    "AI suggests revision": "AI 建议修改",
    "AI approved": "AI 已通过",
    "Action required": "待我处理",
    "AI reviewing": "AI 审核中",
    "Exceptions / archived": "异常/已归档",
    "Reviews in progress": "审核进行中",
    "Failed tasks": "异常任务",
    "Average AI score": "平均 AI 分",
    "Review Queue": "Review Queue",
    "Command center": "审核指挥台",
    "Decision required": "待决策",
    "Live review": "进行中审核",
    "Revision risk": "返修风险",
    "Primary workflow": "主流程",
    "Next action": "下一步",
    "Watching": "观察中",
    "Reference": "参考",
    "Priority work": "优先处理",
    "Designer maintenance queue": "设计维护：选择 Frame、重试、撤回、作废或重新提交本人任务。",
    "Designer maintenance and final-share queue": "设计维护：处理本人返修、异常任务，并复制当前终审链接。",
    "Department review queue": "部门待审：处理部门审核阶段的任务。",
    "Operations review queue": "运营待审：处理运营审核阶段的任务。",
    "No administrator business tasks": "管理员无业务待办；可查看全部任务并管理系统设置。",
    "Pipeline": "流程状态",
    "Reviews currently reading Figma, running AI, or comparing resubmissions.": "正在读取 Figma、运行 AI 或比对重新提交的审核。",
    "Outcome watch": "结果观察",
    "Returned work from other submitters and completed reference items.": "其他提交人的返修结果，以及已通过/归档的参考任务。",
    "Browse all reviews": "浏览全部审核",
    "Use filters for lookup; priority panels above stay focused on operational state.": "筛选用于查找；上方重点面板始终聚焦运营状态。",
    "Refresh": "刷新",
    "Loading tasks...": "读取任务中...",
    "AI passed": "AI 通过",
    "In progress": "进行中",
    "Failed": "异常",
    "Empty": "暂无",
    "Filtered results": "筛选结果",
    "No tasks match the current filters": "当前筛选条件下暂无任务",
    "No review tasks yet. Create a task and start AI review first.": "暂无审核任务。先新建任务并发起 AI 初审。",
    "Search tasks": "搜索任务",
    "Search task name / Figma file / submitter": "搜索任务名 / Figma 文件 / 提交人",
    "Content type": "内容类型",
    "All types": "全部类型",
    "Task status": "任务状态",
    "Updated": "更新时间",
    "Open": "打开",
    "All statuses": "全部状态",
    "Submitter ID": "提交人 ID",
    "Reset": "重置",
    "NEW REVIEW": "NEW REVIEW",
    "Back": "返回",
    "Task name": "任务名称",
    "Basic information": "基本信息",
    "Review assets": "审核素材",
    "Submission summary": "提交摘要",
    "Example: Mother's Day website banner review": "例如：母亲节官网 Banner 审核",
    "Submission method": "提交方式",
    "Upload images": "上传图片",
    "Figma link": "Figma 链接",
    "Project notes": "项目说明",
    "Use case, channel, key product selling points": "使用场景、投放渠道、重点产品卖点",
    "Review images": "审核图片",
    "Choose PNG / JPG / WebP images": "选择 PNG / JPG / WebP 图片",
    "Up to {count} images per task, each no larger than 20MB": "单个项目最多 {count} 张，单张不超过 20MB",
    "Remove image": "移除图片",
    "Figma project link": "Figma 项目链接",
    "Paste a Figma design or file link and make sure the review account has access": "请粘贴 Figma design 或 file 链接，并确保审核账号拥有访问权限",
    "Enter a valid Figma design or file link": "请输入有效的 Figma design 或 file 链接",
    "Clear all": "清空全部",
    "Used to track submitters, e.g. EMKE-Hale": "用于追踪提交人，例如 EMKE-Hale",
    "Priority": "优先级",
    "Processing...": "处理中...",
    "Create and AI review ({count})": "创建并 AI 初审 ({count})",
    "Read Figma": "读取 Figma",
    "Please upload at least 1 image": "请至少上传 1 张图片",
    "A task can include at most {count} images": "单个项目最多上传 {count} 张图片",
    "Only PNG, JPG, and WebP images are supported": "仅支持 PNG、JPG、WebP 图片",
    "A single image cannot exceed 20MB": "单张图片不能超过 20MB",
    "Image read failed": "图片读取失败",
    "{name}: The optimized image is still too large. Split the images into multiple tasks.": "{name}：图片优化后仍超过在线提交限制，请拆分为多个任务。",
    "The images are still too large after optimization. Split them into multiple tasks.": "图片优化后仍超过在线提交限制，请拆分为多个任务。",
    "This browser cannot optimize upload images. Try the latest Chrome or Edge.": "当前浏览器无法处理上传图片，请使用最新版 Chrome 或 Edge。",
    "The upload limit is temporarily unavailable. Refresh and try again.": "图片上传限制暂时不可用，请刷新后重试。",
    "The images exceed the online submission limit. Reduce the image count and try again.": "图片总量超过在线提交限制，请减少图片数量后重试。",
    "Create failed": "创建失败",
    "Enter a task name to continue": "请输入任务名称后继续",
    "Upload at least one valid image to continue": "请至少上传一张有效图片后继续",
    "Enter a Figma link to continue": "请输入 Figma 链接后继续",
    "Choose Frames to review": "选择需要审核的 Frame",
    "Only manually selected top-level Frames are exported. Up to {max} per review. Selected {selected}/{max}.": "只导出手动选择的顶层 Frame，单次最多 {max} 个。已选 {selected}/{max}。",
    "Start AI review ({count})": "开始 AI 初审 ({count})",
    "The current selection exceeds the limit. Reduce it to {max} Frames or fewer.": "当前选择超过单次上限，请减少到 {max} 个 Frame 以内。",
    "Select current Page": "全选当前 Page",
    "Deselect current Page": "取消当前 Page",
    "No thumbnail": "暂无缩略图",
    "Retry in {seconds}s": "等待 {seconds}s 后重试",
    "Reload Figma": "重新读取 Figma",
    "Reload task": "重新读取任务",
    "AI pre-review failed": "AI 初审失败",
    "Figma read failed": "读取 Figma 失败",
    "Loading review details...": "读取审核详情...",
    "Round {round} submission": "第 {round} 轮提交",
    "No project notes": "无项目说明",
    "Submitter: {name}": "提交人：{name}",
    "Save": "保存",
    "Edit name / ID": "编辑名称 / ID",
    "Submitting...": "提交中...",
    "Upload images and resubmit": "上传图片重新提交",
    "Resubmit": "重新提交",
    "Retry AI review": "重新 AI 初审",
    "Withdraw": "撤回",
    "Delete": "删除",
    "Decision summary": "审核结论",
    "Workflow actions": "流程操作",
    "No workflow action needed": "当前无需流程操作",
    "Evidence and issues": "证据与问题",
    "Enter an operations supplemental review": "请输入运营补充评价",
    "Operations review failed": "运营补充评价提交失败",
    "Operations supplemental reviews": "运营补充评价",
    "Append-only context that does not change the AI decision or workflow status.": "仅补充业务背景，不改变 AI 结论或流程状态。",
    "No operations reviews yet": "暂无运营补充评价",
    "Review focus": "评价重点",
    "Supplemental review": "补充评价",
    "Submit supplemental review": "提交补充评价",
    "Supporting history": "辅助记录",
    "Design submission": "设计提交",
    "Department review": "部门审核",
    "Operations review": "运营审核",
    "Final review": "终审",
    "Archived": "已归档",
    "Current": "当前",
    "Complete": "完成",
    "Pending": "待定",
    "Blocked": "阻断",
    "Queued": "排队中",
    "Waiting for resubmission": "等待重新提交",
    "Review utilities": "审核辅助操作",
    "Zoom out": "缩小",
    "Zoom": "缩放比例",
    "Zoom in": "放大",
    "Reset to 100%": "恢复 100%",
    "No exported image": "暂无导出图",
    "Issue list": "问题清单",
    "No issue records yet.": "暂无问题记录。",
    "No issues match the current filters": "当前筛选条件下暂无问题",
    "Submission history": "提交记录",
    "Latest round": "最新轮次",
    "Round {round}": "第 {round} 轮",
    "All Frames": "全部 Frame",
    "All severities": "全部严重度",
    "All issues": "全部问题",
    "Must fix": "必须修改",
    "AI pre-review": "AI 初审",
    "No AI result yet.": "尚无 AI 结果。",
    "AI pre-review total score": "AI 初审总分",
    "Pass rule: total score >= 85 and no veto issues.": "通过规则：总分 >= 85 且没有一票否决项。",
    "Dimension evidence": "五维审核证据",
    "No clear deduction items": "无明确扣分项",
    "Related revision items": "关联修改项",
    "Veto risk {count} items": "一票否决风险 {count} 项",
    "No veto risk found": "未发现一票否决风险",
    "AI marks must fix": "AI 判定必须修改",
    "AI suggests optimization": "AI 建议优化",
    "Canvas annotation #{index}": "画面标注 #{index}",
    "No canvas annotation": "未生成画面标注",
    "Locate on canvas": "在画布中定位",
    "Location": "位置",
    "See canvas annotation #{index}": "见画面标注 #{index}",
    "Unspecified area": "未指定区域",
    "Judgment": "判断",
    "Revision suggestion": "修改建议",
    "Basis": "依据",
    "STANDARD SOURCE": "STANDARD SOURCE",
    "The AI pre-review sends these Markdown sections as the only VIS standard source and requires the vision model to understand, cite, and apply them one by one.": "AI 初审会把这里的 Markdown 章节作为唯一 VIS 标准源发送给视觉模型，并要求模型逐条理解、引用和应用。",
    "Path not loaded": "未加载路径",
    "Upload standard source": "上传标准源",
    "Analyzing...": "分析中...",
    "Analyze standard source": "分析标准源",
    "File name": "文件名",
    "Read-only VIS source": "只读 VIS 标准源",
    "Only administrators can upload or edit the VIS source. The complete current source remains available below.": "仅管理员可上传或编辑 VIS 标准源。当前完整标准源仍可在下方查看。",
    "VIS source is loading...": "VIS 标准源加载中...",
    "Title-only section": "仅标题章节",
    "Manage standard source": "管理标准源",
    "Search sections": "搜索章节",
    "Search title, rule type, or content": "搜索标题、规则类型或内容",
    "VIS chapter navigation": "VIS 章节目录",
    "Introduction": "导言",
    "Expand chapter": "展开章节",
    "Collapse chapter": "收起章节",
    "{count} sections": "{count} 个章节",
    "{count} matches": "{count} 个匹配结果",
    "No matching sections": "没有匹配的章节",
    "Select a section to preview its rule": "选择一个章节以预览规则",
    "View complete source": "查看完整源文件",
    "SERVER CONFIG": "SERVER CONFIG",
    "System settings": "系统设置",
    "ACCESS": "ACCESS",
    "Only admins can edit system settings": "仅管理员可编辑系统设置",
    "Current role: {role}. Use an admin role to update AI Key, model, or VIS configuration.": "当前身份：{role}。如需修改 AI Key、模型或 VIS 配置，请使用管理员身份进入。",
    "Configured": "已配置",
    "FIGMA_TOKEN not configured": "未配置 FIGMA_TOKEN",
    "Key not configured, local placeholder review is used": "未配置 Key，本地使用占位审核",
    "Current source": "当前来源",
    "Environment variables": "环境变量",
    "Runtime config": "运行时配置",
    "System preset": "系统预设",
    "Max Frame count": "最大 Frame 数",
    "Max upload image count": "最大上传图片数",
    "VIS standard source path": "VIS 标准源路径",
    "AI model endpoint": "AI 模型接口",
    "Provider name": "Provider 名称",
    "Model": "模型",
    "Enter a new Key to save; the full Key will not be shown in the frontend": "输入新 Key 后保存；不会在前端回显完整 Key",
    "Saving...": "保存中...",
    "Save AI config": "保存 AI 配置",
    "Save failed": "保存失败",
    "Upload failed": "上传失败",
    "Request failed": "请求失败",
    "Confirm withdrawing this review task? It will remain recorded but leave the review queue.": "确认撤回这个审核任务？撤回后会保留记录，但不再进入审核队列。",
    "Withdraw failed": "撤回失败",
    "Confirm voiding this review task? Its Frames, results, issues, and activity history will be retained.": "确认作废这个审核任务？Frame、审核结果、问题和操作历史都会保留。",
    "Delete failed": "删除失败",
    "Void": "作废",
    "Void failed": "作废失败",
    "Edit task name": "编辑任务名称",
    "Resubmit failed": "重新提交失败",
    "AI review in progress": "AI 审核进行中",
    "The system is analyzing selected images. This usually takes 1-3 minutes.": "系统正在分析已选图片，通常需要 1-3 分钟。",
    "If it runs longer than a few minutes, refresh this page. Timed-out reviews will become retryable automatically.": "如果等待超过几分钟，请刷新页面。超时的审核会自动变为可重新发起。",
    "Step 1": "步骤 1",
    "Preparing images": "准备图片",
    "Step 2": "步骤 2",
    "AI visual analysis": "AI 视觉分析",
    "Step 3": "步骤 3",
    "Generating report": "生成审核报告",
    "Queued for review": "等待审核执行",
    "Preparing review": "准备审核数据",
    "Exporting images": "导出审核图片",
    "Attempt {attempt}": "第 {attempt} 次执行",
    "Reviewing now": "正在审核",
    "Started {minutes} min ago": "已开始 {minutes} 分钟",
    "Auto-refreshing": "自动刷新中",
    "Review may take 1-3 min": "预计 1-3 分钟",
    "Refresh status": "刷新状态",
    "Department issue review": "部门问题审核",
    "Department changes are recorded with a reason": "部门对问题的每次调整都会记录原因。",
    "Department issue history is read-only for this role": "当前身份仅可查看部门问题审核记录。",
    "Raw AI evidence": "AI 原始证据",
    "Original AI issues": "AI 原始问题",
    "Raw AI response": "AI 原始回应",
    "Untitled issue": "未命名问题",
    "Department issue": "部门问题",
    "AI issue": "AI 问题",
    "Suggestion": "建议",
    "Excluded": "已排除",
    "Moderation reason": "调整原因",
    "Update issue": "调整问题",
    "Restore issue": "恢复问题",
    "Exclude issue": "排除问题",
    "Save issue update": "保存问题调整",
    "Cancel": "取消",
    "Add department issue": "新增部门问题",
    "Creation reason": "新增原因",
    "Moderation history": "调整记录",
    "Issue title": "问题名称",
    "Issue type": "问题类型",
    "Severity": "严重程度",
    "Frame": "Frame",
    "Annotation type": "标注类型",
    "Point annotation": "点标注",
    "Area annotation": "区域标注",
    "Width": "宽度",
    "Height": "高度",
    "Department issue action failed": "部门问题操作失败",
    "Historical rounds are read-only": "历史版本仅供查看",
    "Business actions are read-only for administrators": "管理员仅可查看业务审核，不能执行审核操作。",
    "Workflow action failed": "流程操作失败",
    "Supplement reason: {reason}": "补充原因：{reason}",
    "Return or supplement reason": "退回或补充原因",
    "Enter a clear reason before returning the review": "请填写清晰的退回或补充原因",
    "Submit to operations": "提交运营审核",
    "Return to designer": "退回设计师",
    "Complete department supplement": "完成部门补充",
    "Submit to final review": "提交终审",
    "Request department supplement": "请求部门补充",
    "Complete operations supplement": "完成运营补充",
    "Resolve or return all must-fix issues before submitting": "提交运营前，请先处理所有必须修改问题，或退回设计师。",
    "Final review share": "终审分享",
    "The final reviewer can open this link without an internal account": "终审人员无需内部账号即可通过链接打开当前项目。",
    "Unable to load final review share": "终审分享读取失败",
    "Clipboard is unavailable": "剪贴板不可用",
    "Final review share action failed": "终审分享操作失败",
    "Active link": "链接有效",
    "Paused for operations supplement": "等待运营补充",
    "Approved and archived": "已通过并归档",
    "Revision requested": "已要求修改",
    "Revoked link": "链接已停用",
    "Expired link": "链接已过期",
    "Expires at": "有效期至",
    "Opened at": "打开时间",
    "Not opened": "尚未打开",
    "Final reviewer": "终审人员",
    "Not claimed": "尚未填写",
    "Last action": "最近操作",
    "No action yet": "暂无操作",
    "Copy full review information": "复制完整审核信息",
    "Copy link": "复制链接",
    "Revoke reason": "停用原因",
    "Renewal or regeneration reason": "续期或重新生成原因",
    "Explain why the link lifecycle is changing": "说明本次链接变更原因",
    "Regenerate link": "重新生成链接",
    "Revoke link": "停用链接",
    "Renew expired link": "续期过期链接",
    "Cancel operations supplement and revoke link": "取消运营补充并停用链接",
    "Cancellation reason": "取消原因",
    "Clipboard failed. Select and copy the text below.": "复制失败，请选择并手动复制下方文字。",
    "Annotation coordinates must be valid": "标注坐标必须填写有效数值，并保持在画面范围内。"
  },
  en: {}
};

uiCopy.en = Object.fromEntries(Object.keys(uiCopy.zh).map((key) => [key, key]));
Object.assign(uiCopy.en, {
  "品牌资产、色彩、字体、图片气质是否符合 EMKE warm-minimal 与理性可信赖定位。": "Whether brand assets, colors, typography, and image tone match EMKE's warm-minimal, rational, trustworthy positioning.",
  "品牌资产、色彩、字体、图片气质是否符合 EMKE VIS 中的 warm-minimal 与理性可信赖定位。": "Whether brand assets, colors, typography, and image tone match EMKE VIS's warm-minimal, rational, trustworthy positioning.",
  "栅格、层级、留白、对齐和阅读路径是否稳定清晰。": "Whether grids, hierarchy, spacing, alignment, and reading flow are stable and clear.",
  "栅格、层级、留白、对齐和阅读路径是否在 VIS 规范下稳定清晰。": "Whether grids, hierarchy, spacing, alignment, and reading flow stay stable and clear under the VIS standards.",
  "产品、卖点、证明信息和 CTA 是否帮助用户快速决策。": "Whether products, selling points, proof, and CTAs help users decide quickly.",
  "尺寸、安全区、文案准确性、素材完整性和导出质量是否达标。": "Whether dimensions, safe areas, copy accuracy, asset completeness, and export quality meet delivery standards.",
  "是否以 EMKE VIS 为最高依据，保持网格、字体层级、留白、组件/模块和跨 Frame 视觉系统一致。": "Whether the work treats EMKE VIS as the highest authority and keeps grid, type hierarchy, spacing, components/modules, and cross-frame visual systems consistent."
});

type I18nValue = string | number;
type I18nContextValue = {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (key: string, values?: Record<string, I18nValue>) => string;
  label: (value: string) => string;
  dynamic: (value: unknown) => string;
};

const I18nContext = React.createContext<I18nContextValue | null>(null);

function interpolate(text: string, values?: Record<string, I18nValue>) {
  if (!values) return text;
  return Object.entries(values).reduce((current, [key, value]) => current.replaceAll(`{${key}}`, String(value)), text);
}

function useI18n() {
  const value = React.useContext(I18nContext);
  if (!value) throw new Error("I18n context is missing");
  return value;
}

function readStoredNavigation(role?: Role) {
  try {
    const raw = localStorage.getItem(navigationStorageKey);
    return normalizeStoredReviewNavigation(raw ? JSON.parse(raw) : undefined, role);
  } catch {
    return normalizeStoredReviewNavigation(undefined, role);
  }
}

function App() {
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme(localStorage));
  const [language, setLanguageState] = useState<Language>(() => {
    const savedLanguage = localStorage.getItem(languageStorageKey);
    return detectPreferredLanguage(savedLanguage, navigator.languages?.length ? navigator.languages : [navigator.language].filter(Boolean));
  });

  useEffect(() => {
    applyTheme(document.documentElement, theme);
    persistTheme(localStorage, theme);
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
    localStorage.setItem(languageStorageKey, language);
  }, [language]);

  const i18n = useMemo<I18nContextValue>(() => ({
    language,
    setLanguage: setLanguageState,
    t: (key, values) => interpolate(uiCopy[language][key] ?? key, values),
    label: (value) => languageLabel(language, value),
    dynamic: (value) => localizeDynamicText(language, value)
  }), [language]);

  const [session, setSession] = useState<Session | null>(() => {
    const raw = localStorage.getItem("emke-session");
    if (!raw) return null;
    try {
      const saved = normalizeStoredSession(JSON.parse(raw));
      if (!saved) localStorage.removeItem("emke-session");
      return saved;
    } catch {
      localStorage.removeItem("emke-session");
      return null;
    }
  });
  const [navigation, setNavigation] = useState(() => readStoredNavigation(session?.role));
  const resolvedNavigation = normalizeStoredReviewNavigation(navigation, session?.role);
  const { view, activeTaskId } = resolvedNavigation;

  function clearSession() {
    localStorage.removeItem("emke-session");
    localStorage.removeItem(navigationStorageKey);
    setNavigation(normalizeStoredReviewNavigation({ view: "dashboard", activeTaskId: null }));
    setSession(null);
  }

  useEffect(() => {
    const onSessionExpired = () => clearSession();
    window.addEventListener("emke-session-expired", onSessionExpired);
    return () => window.removeEventListener("emke-session-expired", onSessionExpired);
  }, []);

  function leaveSession() {
    const token = session?.token;
    clearSession();
    if (token) {
      void fetch("/api/session", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        keepalive: true
      }).catch(() => undefined);
    }
  }

  useEffect(() => {
    const persistedNavigation = normalizeStoredReviewNavigation(navigation, session?.role);
    localStorage.setItem(navigationStorageKey, JSON.stringify(persistedNavigation));
    if (navigation.view !== persistedNavigation.view || navigation.activeTaskId !== persistedNavigation.activeTaskId) {
      setNavigation(persistedNavigation);
    }
  }, [navigation, session?.role]);

  function navigate(nextView: ReviewAppView, taskId?: string | null) {
    setNavigation((current) => normalizeStoredReviewNavigation({
      view: nextView,
      activeTaskId: taskId ?? current.activeTaskId
    }, session?.role));
  }

  if (!session) {
    return (
      <I18nContext.Provider value={i18n}>
        <AccessScreen theme={theme} onThemeChange={setTheme} onEnter={setSession} />
      </I18nContext.Provider>
    );
  }
  return (
    <I18nContext.Provider value={i18n}>
      <AppErrorBoundary resetKey={`${view}:${activeTaskId ?? ""}`} onDashboard={() => navigate("dashboard")}>
        <Shell theme={theme} onThemeChange={setTheme} session={session} view={view} onView={navigate} onLogout={leaveSession} onSwitchAccount={leaveSession}>
          {view === "dashboard" && <Dashboard session={session} onNew={() => navigate("new")} onOpen={(id) => navigate("detail", id)} />}
          {view === "new" && <NewTask session={session} onBack={() => navigate("dashboard")} onFrames={(id) => navigate("frames", id)} onDetail={(id) => navigate("detail", id)} />}
          {view === "frames" && activeTaskId && <FrameSelection session={session} taskId={activeTaskId} onBack={() => navigate("dashboard")} onDetail={() => navigate("detail", activeTaskId)} />}
          {view === "detail" && activeTaskId && <ReviewDetail session={session} taskId={activeTaskId} onFrames={() => navigate("frames", activeTaskId)} onDashboard={() => navigate("dashboard")} />}
          {view === "vis" && <VisPage session={session} />}
          {view === "settings" && <SettingsPage session={session} onSessionInvalidated={clearSession} />}
        </Shell>
      </AppErrorBoundary>
    </I18nContext.Provider>
  );
}

class AppErrorBoundary extends React.Component<{ children: React.ReactNode; resetKey: string; onDashboard: () => void }, { error: string }> {
  state = { error: "" };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : "Page render failed" };
  }

  componentDidUpdate(previousProps: { resetKey: string }) {
    if (previousProps.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: "" });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <I18nContext.Consumer>
        {(i18n) => (
          <main className="workspace error-fallback">
            <section className="panel">
              <h2>{i18n?.t("Page render failed")}</h2>
              <p className="meta">{i18n?.t("The current data contains fields that cannot be rendered directly, so the app prevented a blank screen.")}</p>
              <div className="error">{this.state.error}</div>
              <button className="primary" type="button" onClick={this.props.onDashboard}>{i18n?.t("Back to dashboard")}</button>
            </section>
          </main>
        )}
      </I18nContext.Consumer>
    );
  }
}

function AccessScreen({ theme, onThemeChange, onEnter }: { theme: Theme; onThemeChange: (theme: Theme) => void; onEnter: (session: Session) => void }) {
  const { t, language, setLanguage } = useI18n();
  const [accountId, setAccountId] = useState("");
  const [accessCode, setAccessCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitInFlight = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitInFlight.current) return;
    submitInFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: accountId.trim().toLowerCase(), accessCode }) });
      if (!response.ok) {
        if (response.status === 401) {
          setError(t("Invalid account or access code"));
        } else {
          setError(t("Request failed"));
        }
        return;
      }
      const result = await response.json().catch(() => ({}));
      const session = normalizeStoredSession(result.session);
      if (!session) throw new Error(t("Request failed"));
      localStorage.setItem("emke-session", JSON.stringify(session));
      onEnter(session);
    } catch (error) {
      setError(error instanceof Error ? error.message : t("Request failed"));
    } finally {
      submitInFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="access-page">
      <AccessPreferences
        language={language}
        theme={theme}
        labels={{
          dialog: t("Preferences"),
          open: t("Open preferences"),
          close: t("Close preferences"),
          language: t("Language"),
          zh: t("Chinese language"),
          en: t("English language"),
          appearance: t("Appearance"),
          light: t("Light theme"),
          dark: t("Dark theme")
        }}
        onLanguageChange={setLanguage}
        onThemeChange={onThemeChange}
      />
      <form className="access-card" onSubmit={submit} aria-busy={busy}>
        <h1 className="access-brand-heading">EMKE DESIGN REVIEW</h1>
        <div className="access-brand-logo-support">
          <BrandLogo variant="wordmark" className="access-brand-logo" />
        </div>
        <p>{t("Internal design review command center. Use the access code to create tasks, select Frames, and view AI pre-review results.")}</p>
        <label>{t("Account ID")}<input name="accountId" autoComplete="username" value={accountId} onChange={(event) => setAccountId(event.target.value)} required /></label>
        <label>{t("Access code")}<input name="accessCode" type="password" autoComplete="current-password" value={accessCode} onChange={(event) => setAccessCode(event.target.value)} required /></label>
        {error && <div className="error">{error}</div>}
        <button className="primary access-submit" type="submit" disabled={busy}>{busy ? t("Processing...") : t("Enter workspace")} <ChevronRight size={16} /></button>
      </form>
    </main>
  );
}

function Shell({ theme, onThemeChange, session, view, onView, onLogout, onSwitchAccount, children }: { theme: Theme; onThemeChange: (theme: Theme) => void; session: Session; view: ReviewAppView; onView: (view: ReviewAppView) => void; onLogout: () => void; onSwitchAccount: () => void; children: React.ReactNode }) {
  const { t, label, language, setLanguage } = useI18n();
  return (
    <AppShell
      theme={theme}
      onThemeChange={onThemeChange}
      language={language}
      onLanguageChange={setLanguage}
      session={session}
      view={view}
      onView={onView}
      onLogout={onLogout}
      onSwitchAccount={onSwitchAccount}
      translate={t}
      label={label}
    >
      {children}
    </AppShell>
  );
}

function Dashboard({ session, onNew, onOpen }: { session: Session; onNew: () => void; onOpen: (id: string) => void }) {
  const { t, label } = useI18n();
  const { data: tasks, error, reload, loading } = useApi<Task[]>("/api/reviews", session, []);
  const [filters, setFilters] = useState<TaskFilters>(() => defaultTaskFilters(session.role));
  const [visibleTaskCount, setVisibleTaskCount] = useState(10);
  const hasActiveAiReview = tasks.some((task) => task.status === "ai_reviewing");
  const filteredTasks = useMemo(
    () => filterTasks(tasks, { ...filters, currentUserId: session.accountId, currentUserName: session.name }),
    [tasks, filters, session.accountId, session.name]
  );
  const commandCenter = useMemo(
    () => dashboardCommandCenter(tasks, { currentUserId: session.accountId, currentUserName: session.name }, session.role),
    [tasks, session.accountId, session.name, session.role]
  );

  function updateFilters(nextFilters: TaskFilters) {
    setFilters(nextFilters);
    setVisibleTaskCount(10);
  }

  useEffect(() => {
    if (!hasActiveAiReview) return;
    const timer = window.setInterval(() => reload(), 10000);
    return () => window.clearInterval(timer);
  }, [hasActiveAiReview, reload]);

  return (
    <main className="workspace">
      <section className="hero-row dashboard-hero">
        <div>
          <h1>Hi,{session.name}</h1>
          <p>{t("Track review queues, AI pre-review results, revision risks, and VIS sources.")}</p>
        </div>
        {session.role === "设计师" && (
          <button className="hero-button primary" type="button" onClick={onNew}>
            <UploadCloud size={16} />
            {t("New review task")}
          </button>
        )}
      </section>

      <section className="command-dashboard">
        <div className="command-topline">
          <div>
            <h2>{t("Command center")}</h2>
            <p>{t("Track review queues, AI pre-review results, revision risks, and VIS sources.")}</p>
          </div>
          <button className="hero-button subtle" type="button" onClick={reload}><RefreshCw size={15} />{t("Refresh")}</button>
        </div>
        {error && <div className="error">{error}</div>}

        <StatusSummary commandCenter={commandCenter} />

        <div className="dashboard-primary-grid">
          <TaskLanePanel
            className="priority-panel"
            title={t("Priority work")}
            description={t(primaryQueueDescription[session.role])}
            tasks={commandCenter.primaryAction}
            emptyText={error ? t("Unable to load tasks. Existing results are retained; retry to refresh.") : loading ? t("Loading tasks...") : t("Empty")}
            onOpen={onOpen}
          />
        </div>

        <div className="dashboard-secondary-groups">
          <CompactTaskGroup title={t("Pipeline")} tasks={commandCenter.liveReview} onOpen={onOpen} />
          <CompactTaskGroup title={t("Outcome watch")} tasks={commandCenter.revisionRisk} onOpen={onOpen} />
          <CompactTaskGroup title={label("Reference archive")} tasks={commandCenter.reference.slice(0, 4)} onOpen={onOpen} />
        </div>

        <section className="panel browse-panel">
          <div className="panel-section-head browse-head">
            <div>
              <h3>{t("Browse all reviews")}</h3>
              <p>{t("Use filters for lookup; priority panels above stay focused on operational state.")}</p>
            </div>
            <span className="chip-soft">{filteredTasks.length}</span>
          </div>
          <TaskFilterBar filters={filters} onChange={updateFilters} />
          <TaskLedger
            tasks={filteredTasks.slice(0, visibleTaskCount)}
            onOpen={onOpen}
            emptyText={!loading && !error && filteredTasks.length === 0 && tasks.length > 0 ? t("No tasks match the current filters") : !loading && !error && tasks.length === 0 ? t("No review tasks yet. Create a task and start AI review first.") : ""}
          />
          {filteredTasks.length > visibleTaskCount && <button className="hero-button subtle browse-more" type="button" onClick={() => setVisibleTaskCount((count) => count + 10)}>{t("Show more ({count} remaining)", { count: filteredTasks.length - visibleTaskCount })}</button>}
        </section>
      </section>
    </main>
  );
}

function StatusSummary({ commandCenter }: { commandCenter: ReturnType<typeof dashboardCommandCenter<Task>> }) {
  const { t } = useI18n();
  const items = [
    { label: t("Decision required"), value: commandCenter.metrics.primaryAction, tone: "action" },
    { label: t("Live review"), value: commandCenter.metrics.liveReview, tone: "live" },
    { label: t("Revision risk"), value: commandCenter.metrics.revisionRisk, tone: "revision" },
    { label: t("Average AI score"), value: commandCenter.metrics.averageScore, tone: "score", suffix: "/100" }
  ];
  return (
    <div className="status-summary" aria-label={t("Command center")}>
      {items.map((item) => <div className={`status-summary-item status-summary-item--${item.tone}`} key={item.label}><span>{item.label}</span><strong>{item.value}{item.suffix}</strong></div>)}
    </div>
  );
}

function TaskLanePanel({
  className = "",
  title,
  description,
  tasks,
  emptyText,
  onOpen,
  compact = false
}: {
  className?: string;
  title: string;
  description?: string;
  tasks: Task[];
  emptyText: string;
  onOpen: (id: string) => void;
  compact?: boolean;
}) {
  return (
    <section className={`panel task-lane-panel ${className}`}>
      <div className="panel-section-head">
        <div>
          <h3>{title}</h3>
          {description ? <p>{description}</p> : null}
        </div>
        <span className="chip-soft">{tasks.length}</span>
      </div>
      <div className="task-lane-list">
        {tasks.map((task) => <TaskCard task={task} onOpen={onOpen} key={task.id} compact={compact} />)}
        {tasks.length === 0 && <div className="lane-empty">{emptyText}</div>}
      </div>
    </section>
  );
}

function CompactTaskGroup({ title, tasks, onOpen }: { title: string; tasks: Task[]; onOpen: (id: string) => void }) {
  return (
    <details className="compact-task-group" open={tasks.length > 0}>
      <summary><span>{title}</span><strong>{tasks.length}</strong><ChevronDown size={16} /></summary>
      {tasks.length > 0 ? <div>{tasks.map((task) => <TaskCard key={task.id} task={task} onOpen={onOpen} compact />)}</div> : null}
    </details>
  );
}

function TaskLedger({ tasks, onOpen, emptyText }: { tasks: Task[]; onOpen: (id: string) => void; emptyText: string }) {
  const { t, label } = useI18n();
  const columns = [t("Task name"), t("Content type"), t("Submitter ID"), t("Average AI score"), t("Task status"), t("Updated"), t("Next action")];
  return (
    <div className="task-ledger" role="table" aria-label={t("Browse all reviews")}>
      <div className="task-ledger-header" role="row">{columns.map((column) => <span key={column} role="columnheader">{column}</span>)}</div>
      <div className="task-ledger-body" role="rowgroup">
        {tasks.map((task) => (
          <div className="task-ledger-row" role="row" key={task.id}>
            <span role="cell" data-label={columns[0]}><strong>{task.title}</strong></span>
            <span role="cell" data-label={columns[1]}>{label(task.contentType)}</span>
            <span role="cell" data-label={columns[2]}>{task.submitterName}{task.submitterId ? ` #${task.submitterId}` : ""}</span>
            <span role="cell" data-label={columns[3]}>{task.aiTotalScore ?? "--"}</span>
            <span role="cell" data-label={columns[4]}><em className={`status ${task.status}`}>{label(task.status)}</em></span>
            <time role="cell" data-label={columns[5]} dateTime={task.updatedAt}>{new Date(task.updatedAt).toLocaleString()}</time>
            <span className="task-ledger-action" role="cell" data-label={columns[6]}><button type="button" onClick={() => onOpen(task.id)}>{t("Open")} <ChevronRight size={14} /></button></span>
          </div>
        ))}
        {emptyText ? <div className="lane-empty task-ledger-empty" role="row"><span role="cell" aria-colspan={columns.length}>{emptyText}</span></div> : null}
      </div>
    </div>
  );
}

function TaskFilterBar({ filters, onChange }: { filters: TaskFilters; onChange: (filters: TaskFilters) => void }) {
  const { t, label } = useI18n();
  const selectedContentType = filters.contentType || "all";
  const selectedStatus = filters.status || "all";
  return (
    <div className="filter-bar hero-filter-bar">
      <div className="filter-bar-grid">
        <input
          aria-label={t("Search tasks")}
          placeholder={t("Search task name / Figma file / submitter")}
          value={filters.keyword ?? ""}
          onChange={(event) => onChange({ ...filters, keyword: event.target.value })}
        />
        <select
          aria-label={t("Content type")}
          value={selectedContentType}
          onChange={(event) => onChange({ ...filters, contentType: event.target.value === "all" ? "" : event.target.value })}
        >
          <option value="all">{t("All types")}</option>
          <option value="电商页面">{label("电商页面")}</option>
          <option value="Amazon A+ 页面">{label("Amazon A+ 页面")}</option>
          <option value="官网 Banner">{label("官网 Banner")}</option>
        </select>
        <select
          aria-label={t("Task status")}
          value={selectedStatus}
          onChange={(event) => onChange({ ...filters, status: event.target.value === "all" ? "" : event.target.value })}
        >
          <option value="all">{t("All statuses")}</option>
          <option value="action_required">{label("action_required")}</option>
          <option value="reviewing">{label("reviewing")}</option>
          <option value="needs_revision">{label("needs_revision")}</option>
          <option value="approved">{label("approved")}</option>
          <option value="closed">{label("closed")}</option>
        </select>
        <input
          aria-label={t("Submitter ID")}
          placeholder={t("Submitter ID")}
          value={filters.submitterId ?? ""}
          onChange={(event) => onChange({ ...filters, submitterId: event.target.value })}
        />
        <button className={`hero-button subtle mine-toggle ${filters.onlyMine ? "active" : ""}`} type="button" aria-pressed={Boolean(filters.onlyMine)} onClick={() => onChange({ ...filters, onlyMine: !filters.onlyMine })}>{filters.onlyMine ? t("My tasks") : t("All tasks")}</button>
        <button className="hero-button subtle" type="button" onClick={() => onChange({ ...filters, contentType: "", status: "", submitterId: "", keyword: "" })}>{t("Reset")}</button>
      </div>
    </div>
  );
}

function TaskCard({ task, onOpen, compact = false }: { task: Task; onOpen: (id: string) => void; compact?: boolean }) {
  const { t, label } = useI18n();
  const isReviewing = task.status === "ai_reviewing";
  return (
    <button className={`task-card ${compact ? "compact" : ""}`} type="button" onClick={() => onOpen(task.id)}>
      <div className="task-card-body">
        <div className="task-info">
          <div className="task-title">{task.title}</div>
          <div className="meta">{label(task.contentType)} · {task.submitterName}{task.submitterId ? ` #${task.submitterId}` : ""}</div>
        </div>
        <div className="task-stats">
          <span className={`status ${task.status}`}>{label(task.status)}</span>
          <span className={`score-chip score-chip--${scoreTone(task.aiTotalScore)}`}>{task.aiTotalScore ?? "--"}</span>
        </div>
        {isReviewing && (
          <div className="task-review-progress">
            <span>{t("AI visual analysis")}</span>
          </div>
        )}
      </div>
    </button>
  );
}

function FormSection({ className, title, children }: { className: string; title: string; children: React.ReactNode }) {
  return (
    <section className={className} aria-label={title}>
      <h3>{title}</h3>
      <div className="form-section-content">{children}</div>
    </section>
  );
}

function NewTask({ session, onBack, onFrames, onDetail }: { session: Session; onBack: () => void; onFrames: (id: string) => void; onDetail: (id: string) => void }) {
  const { t, label } = useI18n();
  const [form, setForm] = useState({ title: "", contentType: "官网 Banner" as ContentType, description: "", figmaUrl: "", priority: "普通" });
  const { data: health } = useApi<any>("/api/health", session, null);
  const [sourceMode, setSourceMode] = useState<"upload" | "figma">("upload");
  const [images, setImages] = useState<UploadedImageDraft[]>([]);
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [figmaFieldError, setFigmaFieldError] = useState("");
  const uploadRequestKeyRef = useRef<UploadRequestKeyCache | undefined>(undefined);
  const maxUploadImages = Number(health?.maxUploadImagesPerTask ?? 9);
  const maxUploadDataUrlCharacters = Number(health?.maxUploadDataUrlCharacters ?? DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET);
  const submitReason = !form.title.trim()
    ? t("Enter a task name to continue")
    : sourceMode === "upload" && images.length === 0
      ? t("Upload at least one valid image to continue")
      : sourceMode === "figma" && !form.figmaUrl.trim()
        ? t("Enter a Figma link to continue")
        : "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    let submittedFigmaUrl = form.figmaUrl;
    if (sourceMode === "figma") {
      const validation = validateFigmaReviewUrl(form.figmaUrl);
      if (validation.error) {
        setFigmaFieldError(validation.error === "required" ? t("Enter a Figma link to continue") : t("Enter a valid Figma design or file link"));
        return;
      }
      submittedFigmaUrl = validation.normalizedUrl;
      setFigmaFieldError("");
    }
    setBusy(true);
    let createdTaskId = "";
    try {
      if (sourceMode === "upload") {
        if (images.length === 0) throw new Error(t("Please upload at least 1 image"));
        if (images.length > maxUploadImages) throw new Error(t("A task can include at most {count} images", { count: maxUploadImages }));
        const preparedImages = await prepareUploadImageDrafts(images, uploadPreparationOptions(maxUploadDataUrlCharacters, t));
        setImages(preparedImages);
        const body = {
          ...form,
          images: preparedImages.map(({ fileName, mimeType, dataUrl }) => ({ fileName, mimeType, dataUrl }))
        };
        const signature = uploadRequestSignature({ kind: "upload_create", ...form }, preparedImages);
        uploadRequestKeyRef.current = uploadRequestKey(uploadRequestKeyRef.current, signature);
        const response = await api<{ task: Task }>("/api/reviews/upload-images", session, {
          method: "POST",
          body,
          idempotencyKey: uploadRequestKeyRef.current.key,
          payloadTooLargeMessage: t("The images exceed the online submission limit. Reduce the image count and try again.")
        });
        onDetail(response.task.id);
        return;
      }
      const task = await api<Task>("/api/reviews", session, { method: "POST", body: { ...form, figmaUrl: submittedFigmaUrl } });
      createdTaskId = task.id;
      await api(`/api/reviews/${task.id}/read-figma`, session, { method: "POST" });
      onFrames(task.id);
    } catch (err) {
      if ((err as { status?: number }).status === 409) uploadRequestKeyRef.current = undefined;
      setError(err instanceof Error ? err.message : t("Create failed"));
      if (createdTaskId) onFrames(createdTaskId);
    } finally {
      setBusy(false);
    }
  }

  async function pickImages(fileList?: FileList | null) {
    if (!fileList?.length) return;
    setError("");
    const files = Array.from(fileList);
    const { accepted, rejected } = partitionImageFiles(files, {
      currentCount: images.length,
      maxCount: maxUploadImages,
      messages: {
        tooMany: t("A task can include at most {count} images", { count: maxUploadImages }),
        unsupported: t("Only PNG, JPG, and WebP images are supported"),
        tooLarge: t("A single image cannot exceed 20MB")
      }
    });
    const readResults = await Promise.all(accepted.map(async (file) => {
      try {
        return { file, draft: await readImageDraft(file, t("Image read failed")) };
      } catch (err) {
        return { file, error: err instanceof Error ? err.message : t("Image read failed") };
      }
    }));
    const rejectedByName = Object.fromEntries(rejected.map(({ file, reason }) => [file.name, reason]));
    const readErrors = readResults.reduce<Record<string, string>>((current, result) => {
      if ("error" in result && result.error) current[result.file.name] = result.error;
      return current;
    }, {});
    const acceptedNames = new Set(accepted.map((file) => file.name));
    setUploadErrors((current) => {
      const next = { ...current };
      for (const fileName of acceptedNames) delete next[fileName];
      return { ...next, ...rejectedByName, ...readErrors };
    });
    const drafts = readResults.reduce<UploadedImageDraft[]>((current, result) => {
      if ("draft" in result && result.draft) current.push(result.draft);
      return current;
    }, []);
    if (drafts.length > 0) setImages((current) => [...current, ...drafts]);
  }

  function removeImage(id: string) {
    setImages((current) => current.filter((image) => image.id !== id));
  }

  function clearAllImages() {
    const cleared = clearUploadDraftState<UploadedImageDraft>();
    setImages(cleared.images);
    setUploadErrors(cleared.uploadErrors);
  }

  function validateFigmaField() {
    const validation = validateFigmaReviewUrl(form.figmaUrl);
    setFigmaFieldError(validation.error === "invalid" ? t("Enter a valid Figma design or file link") : "");
  }

  return (
    <main className="workspace narrow task-workspace">
      <div className="task-page-top">
        <div className="task-page-title">
          <div className="eyebrow">{t("NEW REVIEW")}</div>
          <h2>{t("New review task")}</h2>
        </div>
        <button className="ghost" type="button" onClick={onBack}><ArrowLeft size={15} /> {t("Back")}</button>
      </div>
      <form className="panel form-panel" onSubmit={submit} aria-busy={busy}>
        <FormSection className="form-section basic-information" title={t("Basic information")}>
          <label>{t("Task name")}<input value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder={t("Example: Mother's Day website banner review")} required /></label>
          <fieldset className="choice-field">
            <legend>{t("Content type")}</legend>
            <div className="choice-group">
              {(["电商页面", "Amazon A+ 页面", "官网 Banner"] as ContentType[]).map((contentType) => (
                <button type="button" className={form.contentType === contentType ? "active" : ""} aria-pressed={form.contentType === contentType} key={contentType} onClick={() => setForm({ ...form, contentType })}>{label(contentType)}</button>
              ))}
            </div>
          </fieldset>
          <label>{t("Project notes")}<textarea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder={t("Use case, channel, key product selling points")} /></label>
        </FormSection>
        <FormSection className="form-section review-assets" title={t("Review assets")}>
          <fieldset className="choice-field compact">
            <legend>{t("Submission method")}</legend>
            <div className="choice-group">
              <button type="button" className={sourceMode === "upload" ? "active" : ""} aria-pressed={sourceMode === "upload"} onClick={() => setSourceMode("upload")}><UploadCloud size={15} /> {t("Upload images")}</button>
              <button type="button" className={sourceMode === "figma" ? "active" : ""} aria-pressed={sourceMode === "figma"} onClick={() => setSourceMode("figma")}><ImageIcon size={15} /> {t("Figma link")}</button>
            </div>
          </fieldset>
          {sourceMode === "upload" ? (
            <section className="image-upload-field">
              <div className="upload-label-row">
                <span>{t("Review images")}</span>
                <span className="upload-label-actions">
                  <span className="meta">{images.length}/{maxUploadImages}</span>
                  {images.length > 0 || Object.keys(uploadErrors).length > 0 ? <button className="ghost upload-clear-all" type="button" onClick={clearAllImages}>{t("Clear all")}</button> : null}
                </span>
              </div>
              <label className="image-dropzone">
                <UploadCloud size={18} />
                <span>{t("Choose PNG / JPG / WebP images")}</span>
                <small>{t("Up to {count} images per task, each no larger than 20MB", { count: maxUploadImages })}</small>
                <input aria-label={t("Choose PNG / JPG / WebP images")} type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={(event) => { pickImages(event.target.files); event.currentTarget.value = ""; }} />
              </label>
              {Object.entries(uploadErrors).map(([fileName, reason]) => <div className="upload-feedback error-inline" role="alert" key={fileName}>{fileName}: {reason}</div>)}
              {images.length > 0 && (
                <div className="upload-preview-grid">
                  {images.map((image) => (
                    <article className="upload-preview-card" key={image.id}>
                      <div className="thumb"><img src={image.dataUrl} alt={image.fileName} /></div>
                      <div className="upload-preview-meta">
                        <strong title={image.fileName}>{image.fileName}</strong>
                        <span>{formatFileSize(image.size)}</span>
                      </div>
                      <button type="button" className="danger compact icon-only" onClick={() => removeImage(image.id)} aria-label={`${t("Remove image")}: ${image.fileName}`} title={`${t("Remove image")}: ${image.fileName}`}><Trash2 size={14} /></button>
                    </article>
                  ))}
                </div>
              )}
            </section>
          ) : (
            <label className="figma-source-field">
              {t("Figma project link")}
              <input
                value={form.figmaUrl}
                onChange={(event) => {
                  setForm({ ...form, figmaUrl: event.target.value });
                  if (figmaFieldError) {
                    const validation = validateFigmaReviewUrl(event.target.value);
                    setFigmaFieldError(validation.error ? t("Enter a valid Figma design or file link") : "");
                  }
                }}
                onBlur={validateFigmaField}
                placeholder="https://www.figma.com/design/..."
                required={sourceMode === "figma"}
                aria-invalid={Boolean(figmaFieldError)}
                aria-describedby={figmaFieldError ? "figma-url-help figma-url-error" : "figma-url-help"}
              />
              <small className="field-help" id="figma-url-help">{t("Paste a Figma design or file link and make sure the review account has access")}</small>
              {figmaFieldError ? <small className="field-error" id="figma-url-error" role="alert">{figmaFieldError}</small> : null}
            </label>
          )}
        </FormSection>
        <FormSection className="form-section submission-summary" title={t("Submission summary")}>
          <div className="submission-summary">
            <div className="submission-details">
              <div><span>{t("Task name")}</span><strong>{form.title.trim() || "--"}</strong></div>
              <div><span>{t("Submission method")}</span><strong>{sourceMode === "upload" ? t("Upload images") : t("Figma link")}</strong></div>
              <div><span>{t("Review images")}</span><strong>{sourceMode === "upload" ? `${images.length}/${maxUploadImages}` : form.figmaUrl.trim() || "--"}</strong></div>
              <div><span>{t("Submitter: {name}", { name: session.name })}</span><strong>ID {session.accountId}</strong></div>
            </div>
            <fieldset className="choice-field compact">
              <legend>{t("Priority")}</legend>
              <div className="choice-group">
                {["普通", "加急"].map((priority) => (
                  <button type="button" className={form.priority === priority ? "active" : ""} aria-pressed={form.priority === priority} key={priority} onClick={() => setForm({ ...form, priority })}>{label(priority)}</button>
                ))}
              </div>
            </fieldset>
          </div>
        </FormSection>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-submit">
          <p className="submit-reason" id="new-task-submit-reason" aria-live="polite">{submitReason}</p>
          <button className="primary" type="submit" disabled={busy || Boolean(submitReason)} aria-describedby="new-task-submit-reason">{busy ? t("Processing...") : sourceMode === "upload" ? t("Create and AI review ({count})", { count: images.length }) : t("Read Figma")} <ChevronRight size={16} /></button>
        </div>
      </form>
    </main>
  );
}

function FrameSelection({ session, taskId, onBack, onDetail }: { session: Session; taskId: string; onBack: () => void; onDetail: () => void }) {
  const { t } = useI18n();
  const { data, error, reload } = useApi<Detail>(`/api/reviews/${taskId}`, session, null as any);
  const { data: health } = useApi<any>("/api/health", session, null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [retryAfter, setRetryAfter] = useState(0);
  const frames = data?.frames ?? [];
  const pages = [...new Set(frames.map((frame) => frame.pageName))];
  const maxFrames = Number(health?.maxFramesPerTask ?? 12);

  useEffect(() => setSelected(new Set(frames.filter((frame) => frame.selected).map((frame) => frame.id))), [frames.length]);
  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = window.setTimeout(() => setRetryAfter((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [retryAfter]);

  async function startAiReview() {
    setBusy(true);
    setActionError("");
    try {
      await api(`/api/reviews/${taskId}/select-frames`, session, { method: "POST", body: { frameIds: [...selected] } });
      await api(`/api/reviews/${taskId}/start-ai-review`, session, { method: "POST" });
      onDetail();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("AI pre-review failed"));
    } finally {
      setBusy(false);
    }
  }

  async function readFigmaAgain() {
    setBusy(true);
    setActionError("");
    try {
      await api(`/api/reviews/${taskId}/read-figma`, session, { method: "POST" });
      reload();
    } catch (err) {
      const message = err instanceof Error ? err.message : t("Figma read failed");
      if (message.includes("Figma API 限流") || message.includes("Rate limit")) setRetryAfter(60);
      setActionError(message);
    } finally {
      setBusy(false);
    }
  }

  function toggle(id: string) {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  }

  function togglePage(page: string) {
    const pageIds = frames.filter((frame) => frame.pageName === page).map((frame) => frame.id);
    const allSelected = pageIds.every((id) => selected.has(id));
    const next = new Set(selected);
    pageIds.forEach((id) => allSelected ? next.delete(id) : next.add(id));
    setSelected(next);
  }

  return (
    <main className="workspace">
      <div className="page-head frame-selection-head">
        <div><h2>{t("Choose Frames to review")}</h2><p>{t("Only manually selected top-level Frames are exported. Up to {max} per review. Selected {selected}/{max}.", { max: maxFrames, selected: selected.size })}</p></div>
        <div className="frame-head-actions">
          <button className="ghost" type="button" onClick={onBack}><ArrowLeft size={15} /> {t("Back")}</button>
          <button className="primary" type="button" disabled={busy || selected.size === 0 || selected.size > maxFrames} onClick={startAiReview}>{busy ? t("Processing...") : t("Start AI review ({count})", { count: selected.size })} <Sparkles size={16} /></button>
        </div>
      </div>
      {selected.size > maxFrames && <div className="error">{t("The current selection exceeds the limit. Reduce it to {max} Frames or fewer.", { max: maxFrames })}</div>}
      {(error || actionError) && <div className="error">{error || actionError}</div>}
      {pages.map((page) => (
        <section key={page} className="frame-section">
          <div className="section-bar"><h3>{page}</h3><button className="ghost" type="button" onClick={() => togglePage(page)}>{frames.filter((frame) => frame.pageName === page).every((frame) => selected.has(frame.id)) ? t("Deselect current Page") : t("Select current Page")}</button></div>
          <div className="frame-grid">
            {frames.filter((frame) => frame.pageName === page).map((frame) => (
              <button className={`frame-card ${selected.has(frame.id) ? "selected" : ""}`} type="button" key={frame.id} onClick={() => toggle(frame.id)}>
                <div className="thumb">{frame.thumbnailUrl ? <img src={frame.thumbnailUrl} alt={frame.frameName} /> : <><ImageIcon /><span>{t("No thumbnail")}</span></>}</div>
                <div className="frame-name">{frame.frameName}</div>
                <div className="meta">{frame.width} x {frame.height} · {frame.figmaNodeId}</div>
              </button>
            ))}
          </div>
        </section>
      ))}
      {frames.length === 0 && <div className="empty frame-empty">{data?.task?.status === "figma_read_failed" ? <button className="primary" type="button" onClick={readFigmaAgain} disabled={busy || retryAfter > 0}>{retryAfter > 0 ? t("Retry in {seconds}s", { seconds: retryAfter }) : t("Reload Figma")}</button> : <button className="primary" type="button" onClick={reload}>{t("Reload task")}</button>}</div>}
    </main>
  );
}

function ReviewDetail({ session, taskId, onFrames, onDashboard }: { session: Session; taskId: string; onFrames: () => void; onDashboard: () => void }) {
  const { t, label, dynamic, language } = useI18n();
  const [selectedRound, setSelectedRound] = useState<number | "latest">("latest");
  const detailUrl = selectedRound === "latest" ? `/api/reviews/${taskId}` : `/api/reviews/${taskId}?round=${selectedRound}`;
  const { data, error: loadError, reload } = useApi<Detail>(detailUrl, session, null as any);
  const { data: health } = useApi<any>("/api/health", session, null);
  const detailData = data?.task.id === taskId ? data : null;
  const [activeFrameId, setActiveFrameId] = useState("");
  const [zoom, setZoom] = useState(100);
  const [editingMeta, setEditingMeta] = useState(false);
  const [metaDraft, setMetaDraft] = useState({ title: "" });
  const [issueFilters, setIssueFilters] = useState<IssueFilters>({ frameName: "", type: "", severity: "", resolutionStatus: "", mustFixOnly: false });
  const [activeIssueId, setActiveIssueId] = useState("");
  const [error, setError] = useState("");
  const [resubmitBusy, setResubmitBusy] = useState(false);
  const uploadResubmitInputRef = useRef<HTMLInputElement>(null);
  const uploadResubmitRequestKeyRef = useRef<UploadRequestKeyCache | undefined>(undefined);
  const roundData = selectReviewRoundData({
    selectedRound,
    taskSubmissionRound: detailData?.task.submissionRound,
    availableRounds: detailData?.rounds,
    results: detailData?.results ?? [],
    issues: detailData?.issues ?? []
  });
  const { rounds, currentRound, result, issues } = roundData;
  const frames = filterReviewFramesByRound(detailData?.frames ?? [], currentRound).filter((frame) => frame.selected || frame.exportedImageUrl);
  const activeFrame = frames.find((frame) => frame.id === activeFrameId) ?? frames[0];
  const roundOperationReviews = (detailData?.operationReviews ?? []).filter((review) => review.submissionRound === currentRound);
  const roundSubmission = (detailData?.submissions ?? []).find((submission) => submission.submissionRound === currentRound);
  const openReturn = (detailData?.reviewReturns ?? []).find((reviewReturn) => reviewReturn.submissionRound === currentRound && reviewReturn.status === "open");
  const roundShare = selectRoundShare(detailData?.finalReviewShares ?? [], currentRound);
  const internalReviewActions = useMemo(() => {
    const request: InternalReviewRequest = (path, options) => api(path, session, options);
    return createInternalReviewActions(taskId, currentRound, request);
  }, [currentRound, session, taskId]);
  const filteredIssues = sortIssuesByPriority(filterIssues(issues, issueFilters));
  const annotationIndexByIssueId = buildIssueAnnotationIndex(issues);
  const visibleAnnotatedIssues = visibleAnnotatedIssuesForFrame(filteredIssues, activeFrame);
  const viewingCurrentRound = currentRound === (detailData?.task.submissionRound ?? currentRound);
  const aiReviewing = detailData?.task.status === "ai_reviewing" && viewingCurrentRound;
  const reviewJob = detailData?.job;
  const maxUploadImages = Number(health?.maxUploadImagesPerTask ?? 9);
  const maxUploadDataUrlCharacters = Number(health?.maxUploadDataUrlCharacters ?? DEFAULT_UPLOAD_DATA_URL_CHARACTER_BUDGET);
  const reviewUpdatedAt = detailData?.task.updatedAt ? Date.parse(detailData.task.updatedAt) : NaN;
  const reviewAgeMinutes = Number.isFinite(reviewUpdatedAt) ? Math.max(0, Math.floor((Date.now() - reviewUpdatedAt) / 60000)) : 0;

  function locateIssue(issue: Issue) {
    locateReviewIssue({
      issue,
      frames,
      activeFrameId: activeFrame?.id,
      onIssueChange: setActiveIssueId,
      onFrameChange: setActiveFrameId,
      requestFrame: (callback) => { window.requestAnimationFrame(callback); },
      findAnnotation: (issueId) => document.querySelector<HTMLElement>(`[data-issue-id="${CSS.escape(issueId)}"]`)
    });
  }

  function changeRound(round: number | "latest") {
    const next = reviewRoundNavigation(round, issueFilters);
    setSelectedRound(next.selectedRound);
    setActiveFrameId(next.activeFrameId);
    setActiveIssueId(next.activeIssueId);
    setIssueFilters(next.issueFilters);
    setEditingMeta(false);
  }

  useEffect(() => {
    if (!aiReviewing) return;
    const timer = window.setInterval(() => reload(), 10000);
    return () => window.clearInterval(timer);
  }, [aiReviewing, reload]);

  async function resubmit() {
    setError("");
    try {
      await api(`/api/reviews/${taskId}/resubmit`, session, { method: "POST", body: {} });
      onFrames();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Resubmit failed"));
    }
  }

  async function resubmitUploadedImages(fileList?: FileList | null) {
    if (!fileList?.length) return;
    setError("");
    setResubmitBusy(true);
    try {
      const files = Array.from(fileList);
      const accepted = validateImageFiles(files, {
        currentCount: 0,
        maxCount: maxUploadImages,
        messages: {
          tooMany: t("A task can include at most {count} images", { count: maxUploadImages }),
          unsupported: t("Only PNG, JPG, and WebP images are supported"),
          tooLarge: t("A single image cannot exceed 20MB")
        }
      });
      const images = await Promise.all(accepted.map((file) => readImageDraft(file, t("Image read failed"))));
      const preparedImages = await prepareUploadImageDrafts(images, uploadPreparationOptions(maxUploadDataUrlCharacters, t));
      const body = { images: preparedImages.map(({ fileName, mimeType, dataUrl }) => ({ fileName, mimeType, dataUrl })) };
      const signature = uploadRequestSignature({ kind: "upload_resubmit", taskId }, preparedImages);
      uploadResubmitRequestKeyRef.current = uploadRequestKey(uploadResubmitRequestKeyRef.current, signature);
      await api(`/api/reviews/${taskId}/resubmit`, session, {
        method: "POST",
        body,
        idempotencyKey: uploadResubmitRequestKeyRef.current.key,
        payloadTooLargeMessage: t("The images exceed the online submission limit. Reduce the image count and try again.")
      });
      reload();
    } catch (err) {
      if ((err as { status?: number }).status === 409) uploadResubmitRequestKeyRef.current = undefined;
      setError(err instanceof Error ? err.message : t("Resubmit failed"));
    } finally {
      setResubmitBusy(false);
      if (uploadResubmitInputRef.current) uploadResubmitInputRef.current.value = "";
    }
  }

  async function retryReadFigma() {
    setError("");
    try {
      await api(`/api/reviews/${taskId}/read-figma`, session, { method: "POST" });
      onFrames();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Figma read failed"));
    }
  }

  async function retryAiReview() {
    setError("");
    try {
      await api(`/api/reviews/${taskId}/start-ai-review`, session, { method: "POST" });
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("AI pre-review failed"));
    }
  }

  async function saveMeta() {
    setError("");
    try {
      await api(`/api/reviews/${taskId}`, session, { method: "PATCH", body: metaDraft });
      setEditingMeta(false);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Save failed"));
    }
  }

  async function withdrawTask() {
    if (!window.confirm(t("Confirm withdrawing this review task? It will remain recorded but leave the review queue."))) return;
    setError("");
    try {
      await api(`/api/reviews/${taskId}/withdraw`, session, { method: "POST" });
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Withdraw failed"));
    }
  }

  async function deleteTask() {
    if (!window.confirm(t("Confirm voiding this review task? Its Frames, results, issues, and activity history will be retained."))) return;
    setError("");
    try {
      await api(`/api/reviews/${taskId}`, session, { method: "DELETE" });
      onDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Void failed"));
    }
  }

  if (!detailData) return <main className="workspace"><div className="panel">{loadError || t("Loading review details...")}</div></main>;
  const ownsTask = detailData.task.ownerMigrationState !== "unresolved"
    && String(detailData.task.submitterId ?? "").trim().toLowerCase() === session.accountId.trim().toLowerCase();
  const canManageTask = canManageReviewTask({
    role: session.role,
    ownsTask,
    selectedRound: currentRound,
    submissionRound: detailData.task.submissionRound
  });
  const canWithdraw = canManageTask && ["frame_selection", "needs_revision", "resubmitted", "figma_read_failed", "ai_review_failed"].includes(detailData.task.status);
  const canDelete = canManageTask && ["draft", "figma_reading", "frame_selection", "ai_reviewing", "needs_revision", "resubmitted", "approved", "archived", "withdrawn", "figma_read_failed", "ai_review_failed"].includes(detailData.task.status);
  const renderRecoveryAction = (className: "primary" | "workflow-overflow-action") => {
    if (!canManageTask) return null;
    if (detailData.task.status === "needs_revision" && detailData.task.source === "upload") return (
      <>
        <button className={className} type="button" onClick={() => uploadResubmitInputRef.current?.click()} disabled={resubmitBusy}><UploadCloud size={15} /> {resubmitBusy ? t("Submitting...") : t("Upload images and resubmit")}</button>
        <input ref={uploadResubmitInputRef} aria-label={t("Upload images and resubmit")} className="hidden-file-input" type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={(event) => resubmitUploadedImages(event.target.files)} />
      </>
    );
    if (detailData.task.status === "needs_revision") return <button className={className} type="button" onClick={resubmit}><RefreshCw size={15} /> {t("Resubmit")}</button>;
    if (detailData.task.status === "figma_read_failed") return <button className={className} type="button" onClick={retryReadFigma}><RefreshCw size={15} /> {t("Reload Figma")}</button>;
    if (detailData.task.status === "ai_review_failed") return <button className={className} type="button" onClick={retryAiReview}><Sparkles size={15} /> {t("Retry AI review")}</button>;
    return null;
  };
  const recoveryAction = renderRecoveryAction("primary");
  const primaryAction = recoveryAction;
  const secondaryAction = null;

  return (
    <main className="workspace detail" aria-busy={aiReviewing || resubmitBusy}>
      <section className="detail-head">
        <div className="detail-title-block">
          {editingMeta && viewingCurrentRound ? (
            <div className="meta-editor">
              <input aria-label={t("Task name")} value={metaDraft.title} onChange={(event) => setMetaDraft({ ...metaDraft, title: event.target.value })} />
            </div>
          ) : (
            <>
              <h2>{detailData.task.title}</h2>
              <div className="detail-meta-grid">
                <span className="round-badge">{t("Round {round} submission", { round: currentRound })}</span>
                <span>{detailData.task.description || t("No project notes")}</span>
                <span>{t("Submitter: {name}", { name: detailData.task.submitterName })}{detailData.task.submitterId ? ` · ID ${detailData.task.submitterId}` : ""}</span>
              </div>
            </>
          )}
        </div>
        <div className="detail-tag-block">
          <span className="round-badge">{label(detailData.task.contentType)}</span>
          <span className={`status ${detailData.task.status}`}>{label(detailData.task.status)}</span>
        </div>
      </section>
      <ReviewFlowRailView status={detailData.task.status} hasCurrentResult={Boolean(result)} job={reviewJob} t={t} />
      <DecisionStrip
        status={detailData.task.status}
        score={result?.totalScore}
        mustFixCount={issues.filter((issue) => issue.mustFix).length}
        round={currentRound}
        primaryAction={<CurrentRoundBusinessActions submissionRound={detailData.task.submissionRound} selectedRound={currentRound}>{primaryAction}</CurrentRoundBusinessActions>}
        overflow={<CurrentRoundBusinessActions submissionRound={detailData.task.submissionRound} selectedRound={currentRound}><WorkflowUtilityActions secondaryAction={secondaryAction} reload={reload} canWithdraw={canWithdraw} withdrawTask={withdrawTask} canDelete={canDelete} deleteTask={deleteTask} t={t} /></CurrentRoundBusinessActions>}
      />
      {(loadError || error) && <div className="error" role="alert">{loadError || error}</div>}
      <WorkflowActionPanel
        role={session.role}
        status={detailData.task.status}
        submissionRound={detailData.task.submissionRound}
        selectedRound={currentRound}
        openReturn={openReturn}
        hasMustFix={issues.some((issue) => issue.mustFix)}
        actions={internalReviewActions}
        onChanged={reload}
        t={t}
      />
      {roundShare ? (
        <FinalSharePanel
          role={session.role}
          isOwner={ownsTask}
          taskStatus={detailData.task.status}
          submissionRound={detailData.task.submissionRound}
          selectedRound={currentRound}
          taskTitle={detailData.task.title}
          designer={detailData.task.submitterName}
          submittedAt={roundSubmission?.createdAt ?? detailData.task.updatedAt}
          initialShare={roundShare}
          actions={internalReviewActions}
          language={language}
          t={t}
          onChanged={reload}
        />
      ) : null}
      {aiReviewing && <AiReviewProgressPanel minutes={reviewAgeMinutes} job={detailData.job} onRefresh={reload} />}
      <section className="review-layout">
        <aside className="review-issues-region">
          <section className="panel review-list-panel">
            <div className="panel-head"><h3>{t("Evidence and issues")}</h3><span>{filteredIssues.length}/{issues.length}</span></div>
            <IssueFilterBar filters={issueFilters} onChange={setIssueFilters} frames={frames} rounds={rounds} selectedRound={selectedRound} onRoundChange={changeRound} />
            <div className="review-list-scroll">
              {filteredIssues.map((issue, index) => <IssueCard issue={issue} index={index + 1} annotationIndex={annotationIndexByIssueId.get(issue.id)} active={issue.id === activeIssueId} onFocus={() => setActiveIssueId(issue.id)} onLocate={() => locateIssue(issue)} key={issue.id} />)}
              {issues.length === 0 && <p className="meta">{t("No issue records yet.")}</p>}
              {issues.length > 0 && filteredIssues.length === 0 && <div className="lane-empty">{t("No issues match the current filters")}</div>}
            </div>
          </section>
        </aside>
        <div className="review-evidence-region">
          <div className="preview-toolbar">
            <div className="frame-tabs">{frames.map((frame) => (
              <button className={activeFrame?.id === frame.id ? "active" : ""} type="button" onClick={() => setActiveFrameId(frame.id)} title={frame.frameName} key={frame.id}>
                {compactFrameLabel(frame.frameName)}
              </button>
            ))}</div>
            <div className="preview-action-row head-actions">
              <CurrentRoundBusinessActions submissionRound={detailData.task.submissionRound} selectedRound={currentRound}>
                {editingMeta ? <button className="action-button primary-action" type="button" onClick={saveMeta}>{t("Save")}</button> : canManageTask && <button className="action-button icon-only" type="button" onClick={() => { setMetaDraft({ title: detailData.task.title }); setEditingMeta(true); }} aria-label={t("Edit task name")} title={t("Edit task name")}><Settings size={15} /></button>}
              </CurrentRoundBusinessActions>
            </div>
            <div className="zoom-controls">
              <button type="button" onClick={() => setZoom(Math.max(50, zoom - 10))} title={t("Zoom out")}><Minus size={15} /></button>
              <input aria-label={t("Zoom")} type="range" min="50" max="220" value={zoom} onChange={(event) => setZoom(Number(event.target.value))} />
              <button type="button" onClick={() => setZoom(Math.min(220, zoom + 10))} title={t("Zoom in")}><Plus size={15} /></button>
              <button className="zoom-reset" type="button" onClick={() => setZoom(100)} title={t("Reset to 100%")}><Maximize2 size={15} /><span>{zoom}%</span></button>
            </div>
          </div>
          <ReviewCanvas
            frame={activeFrame}
            issues={visibleAnnotatedIssues}
            activeIssueId={activeIssueId}
            zoom={zoom}
            getIssueTitle={(issue) => displayIssueTitle(issue, language, dynamic)}
            getIssueSuggestion={(issue) => localizedIssueText(issue, "suggestion", language, dynamic)}
            getIssueAccessibleName={(_issue, index) => issueAccessibleName(index, language)}
            getIssueNumber={(issue, fallbackIndex) => annotationIndexByIssueId.get(issue.id) ?? fallbackIndex}
            onIssueFocus={(issue) => setActiveIssueId(issue.id)}
            emptyImageLabel={t("No exported image")}
          />
        </div>
        <section className="review-audit-region" aria-label={t("Supporting history")}>
          <ReviewAuditDisclosure title={t("Department issue review")} count={(detailData.effectiveIssues ?? []).filter((issue) => (issue.submissionRound ?? 1) === currentRound).length}>
            <DepartmentReviewPanel
              role={session.role}
              status={detailData.task.status}
              submissionRound={detailData.task.submissionRound}
              selectedRound={currentRound}
              frames={frames}
              baseIssues={detailData.baseIssues ?? []}
              effectiveIssues={detailData.effectiveIssues ?? []}
              issueModerations={detailData.issueModerations ?? []}
              aiResult={result}
              actions={internalReviewActions}
              onChanged={reload}
              t={t}
              label={label}
              language={language}
            />
          </ReviewAuditDisclosure>
          <ReviewAuditDisclosure title={t("Dimension evidence")} count={Object.keys(result?.dimensionScores ?? {}).length} defaultOpen>
            <ScorePanel result={result} status={detailData.task.status} issues={issues} />
          </ReviewAuditDisclosure>
          <ReviewAuditDisclosure title={t("Operations supplemental reviews")} count={roundOperationReviews.length} defaultOpen>
            <section className="panel operation-review-panel">
              <div className="panel-head">
                <div>
                  <h3>{t("Operations supplemental reviews")}</h3>
                  <p className="meta">{t("Append-only context that does not change the AI decision or workflow status.")}</p>
                </div>
                <span>{roundOperationReviews.length}</span>
              </div>
              <div className="operation-review-list">
                {roundOperationReviews.map((review) => (
                  <article className="operation-review-card" key={review.id}>
                    <div>
                      <strong>{review.reviewerName}</strong>
                      <span>{t("Round {round} submission", { round: review.submissionRound })}</span>
                      <time>{new Date(review.createdAt).toLocaleString()}</time>
                    </div>
                    {review.focus && <em>{review.focus}</em>}
                    <p>{review.comment}</p>
                  </article>
                ))}
                {roundOperationReviews.length === 0 && <p className="meta">{t("No operations reviews yet")}</p>}
              </div>
            </section>
          </ReviewAuditDisclosure>
          <ReviewAuditDisclosure title={t("Supporting history")} count={detailData.logs.length}>
            <section className="panel log-panel review-log-panel">
              <div className="panel-head"><h3>{t("Supporting history")}</h3><span>{detailData.logs.length}</span></div>
              <div className="log-grid">
                {detailData.logs.map((log) => <div className="log" key={log.id}>{dynamic(log.action)}<span>{new Date(log.createdAt).toLocaleString()}</span></div>)}
              </div>
            </section>
          </ReviewAuditDisclosure>
        </section>
      </section>
    </main>
  );
}

function DecisionStrip({
  status,
  score,
  mustFixCount,
  round,
  primaryAction,
  overflow
}: {
  status: ReviewStatus;
  score?: number;
  mustFixCount: number;
  round: number;
  primaryAction: React.ReactNode;
  overflow: React.ReactNode;
}) {
  const { t, label } = useI18n();
  return (
    <section className="panel decision-strip" aria-label={t("Workflow actions")}>
      <div className="decision-strip-summary">
        <span className={`status ${status}`}>{label(status)}</span>
        <span><b>{score ?? "--"}</b>{t("AI score")}</span>
        <span><b>{mustFixCount}</b>{t("Must fix")}</span>
        <span>{t("Round {round}", { round })}</span>
      </div>
      <div className="decision-strip-actions">
        {primaryAction}
        {overflow}
      </div>
    </section>
  );
}

function AiReviewProgressPanel({ minutes, job, onRefresh }: { minutes: number; job?: ReviewJob; onRefresh: () => void }) {
  const { t } = useI18n();
  const activeStep = aiReviewProgressStep(job?.stage);
  const stageLabel = job?.stage === "queued" ? t("Queued for review") : job?.stage === "preparing" ? t("Preparing review") : job?.stage === "exporting" ? t("Exporting images") : job?.stage === "reporting" ? t("Generating report") : t("AI visual analysis");
  return (
    <section className="panel ai-progress-panel">
      <div>
        <div className="eyebrow">{t("Reviewing now")}</div>
        <h3>{t("AI review in progress")}</h3>
        <p><strong>{stageLabel}</strong>{job?.attempt ? ` · ${t("Attempt {attempt}", { attempt: job.attempt })}` : ""}</p>
        <p>{t("The system is analyzing selected images. This usually takes 1-3 minutes.")}</p>
        <p>{t("If it runs longer than a few minutes, refresh this page. Timed-out reviews will become retryable automatically.")}</p>
      </div>
      <div className="ai-progress-steps" aria-label={t("AI review in progress")}>
        <span className={activeStep === 1 ? "active" : ""}><b>{t("Step 1")}</b>{t("Preparing images")}</span>
        <span className={activeStep === 2 ? "active" : ""}><b>{t("Step 2")}</b>{t("AI visual analysis")}</span>
        <span className={activeStep === 3 ? "active" : ""}><b>{t("Step 3")}</b>{t("Generating report")}</span>
      </div>
      <div className="ai-progress-actions">
        <span>{t("Started {minutes} min ago", { minutes })}</span>
        <button className="action-button" type="button" onClick={onRefresh}><RefreshCw size={15} />{t("Refresh status")}</button>
      </div>
    </section>
  );
}

function IssueFilterBar({
  filters,
  onChange,
  frames,
  rounds,
  selectedRound,
  onRoundChange
}: {
  filters: IssueFilters;
  onChange: (filters: IssueFilters) => void;
  frames: Frame[];
  rounds: number[];
  selectedRound: number | "latest";
  onRoundChange: (round: number | "latest") => void;
}) {
  const { t, label } = useI18n();
  return (
    <section className="issue-filter-bar">
      <select value={selectedRound} onChange={(event) => onRoundChange(event.target.value === "latest" ? "latest" : Number(event.target.value))}>
        <option value="latest">{t("Latest round")}</option>
        {rounds.map((round) => <option value={round} key={round}>{t("Round {round}", { round })}</option>)}
      </select>
      <select value={filters.frameName ?? ""} onChange={(event) => onChange({ ...filters, frameName: event.target.value })}>
        <option value="">{t("All Frames")}</option>
        {frames.map((frame) => <option value={frame.frameName} key={frame.id}>{frame.frameName}</option>)}
      </select>
      <select value={filters.type ?? ""} onChange={(event) => onChange({ ...filters, type: event.target.value })}>
        <option value="">{t("All types")}</option>
        <option value="品牌一致性">{label("品牌一致性")}</option>
        <option value="排版规范">{label("排版规范")}</option>
        <option value="电商表达">{label("电商表达")}</option>
        <option value="交付规范">{label("交付规范")}</option>
        <option value="设计系统纪律">{label("设计系统纪律")}</option>
      </select>
      <select value={filters.severity ?? ""} onChange={(event) => onChange({ ...filters, severity: event.target.value })}>
        <option value="">{t("All severities")}</option>
        <option value="严重">{label("严重")}</option>
        <option value="中等">{label("中等")}</option>
        <option value="轻微">{label("轻微")}</option>
        <option value="建议">{label("建议")}</option>
      </select>
      <div className="segmented">
        <button className={!filters.mustFixOnly ? "active" : ""} type="button" aria-pressed={!filters.mustFixOnly} onClick={() => onChange({ ...filters, mustFixOnly: false })}>{t("All issues")}</button>
        <button className={filters.mustFixOnly ? "active" : ""} type="button" aria-pressed={Boolean(filters.mustFixOnly)} onClick={() => onChange({ ...filters, mustFixOnly: true })}>{t("Must fix")}</button>
      </div>
    </section>
  );
}

function ScorePanel({ result, status, issues = [] }: { result: any; status?: ReviewStatus; issues?: Issue[] }) {
  const { t, label, dynamic, language } = useI18n();
  if (!result) return <section className="panel"><h3>{t("AI pre-review")}</h3><p className="meta">{t("No AI result yet.")}</p></section>;
  const scores = result.dimensionScores;
  const vetoIssues = result.rawAiResponse?.veto_issues ?? [];
  const mustFixCount = issues.filter((issue) => issue.mustFix).length;
  return (
    <section className="score-panel">
      <div className="score-hero">
        <div className="score-title">
          <span>{t("Decision summary")}</span>
          <em>{t("Pass rule: total score >= 85 and no veto issues.")}</em>
        </div>
        {status ? <span className={`status ${status}`}>{label(status)}</span> : null}
        <strong className={`score-value score-value--${scoreTone(result.totalScore)}`}>{result.totalScore}</strong>
      </div>
      <div className="score-signal-grid">
        <span><b>{issues.length}</b>{t("All issues")}</span>
        <span><b>{mustFixCount}</b>{t("Must fix")}</span>
      </div>
      <div className={`veto-strip ${vetoIssues.length ? "risk" : ""}`}>{vetoIssues.length ? t("Veto risk {count} items", { count: vetoIssues.length }) : t("No veto risk found")}</div>
      <section className="dimension-details" aria-label={t("Dimension evidence")}>
        <div className="dimension-details-heading">{t("Dimension evidence")}</div>
        <div className="dimension-grid">
          {Object.entries(scores).map(([key, value]: any) => {
            const rubric = aiRubric.find((item) => item.key === key);
            const rawLabel = rubric?.label ?? scoreName(key);
            const relatedIssues = issues.filter((issue) => issue.type === rawLabel);
            return (
              <div className="score-line" key={key}>
                <span>{label(rawLabel)}</span>
                <b>{value.score}/{value.max_score}</b>
                <p>{rubric?.definition ? t(rubric.definition) : ""}</p>
                <p>{reviewText(language, value.comment_i18n ?? value.commentI18n ?? value.i18n?.comment, value.comment)}</p>
                {value.deduction_items?.length ? <ul>{value.deduction_items.map((item: unknown, index: number) => <li key={`${key}-${index}`}>{reviewText(language, localizedArrayItem(value.deduction_items_i18n ?? value.deductionItemsI18n, index), formatDeductionItem(item))}</li>)}</ul> : <em>{t("No clear deduction items")}</em>}
                {relatedIssues.length ? (
                  <div className="score-issue-list">
                    <strong>{t("Related revision items")}</strong>
                    {relatedIssues.map((issue) => (
                      <article key={issue.id}>
                        {displayIssueTitle(issue, language, dynamic) ? <span>{displayIssueTitle(issue, language, dynamic)}</span> : null}
                        <p>{localizedIssueText(issue, "description", language, dynamic)}</p>
                        <em>{localizedIssueText(issue, "suggestion", language, dynamic)}</em>
                      </article>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
    </section>
  );
}

function IssueCard({ issue, index, annotationIndex, active, onFocus, onLocate }: { issue: Issue; index: number; annotationIndex?: number; active?: boolean; onFocus?: () => void; onLocate: () => void }) {
  const { t, label, dynamic, language } = useI18n();
  const title = displayIssueTitle(issue, language, dynamic);
  return (
    <ReviewIssueCard
      issue={issue}
      index={index}
      annotationIndex={annotationIndex}
      title={title}
      accessibleName={title || issueAccessibleName(annotationIndex ?? index, language)}
      location={issueLocationLabel({
        annotationIndex,
        language,
        frameName: issue.frameName,
        locationDescription: localizedIssueText(issue, "locationDescription", language, dynamic)
      })}
      description={localizedIssueText(issue, "description", language, dynamic)}
      suggestion={localizedIssueText(issue, "suggestion", language, dynamic)}
      standard={localizedIssueText(issue, "relatedStandardSection", language, dynamic)}
      active={active}
      onFocus={onFocus}
      onLocate={onLocate}
      t={t}
      label={label}
    />
  );
}

function displayIssueTitle(issue: Issue, language: Language, dynamic: (value: unknown) => string) {
  return resolveIssueTitle({
    title: localizedIssueText(issue, "title", language, dynamic),
    description: localizedIssueText(issue, "description", language, dynamic)
  }, language);
}

function localizedIssueText(issue: Issue, field: keyof NonNullable<Issue["i18n"]>, language: Language, dynamic: (value: unknown) => string) {
  const fallbackKey = field === "locationDescription" ? "locationDescription" : field === "relatedStandardSection" ? "relatedStandardSection" : field;
  return reviewText(language, issue.i18n?.[field], issue[fallbackKey as keyof Issue]);
}

function VisPage({ session }: { session: Session }) {
  const { t } = useI18n();
  const permissions = reviewUiPermissions(session.role);
  const { data, error, reload } = useApi<any>("/api/vis/current", session, null);
  const [draft, setDraft] = useState("");
  const [fileName, setFileName] = useState("brand-standard.md");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [query, setQuery] = useState("");
  const [selectedSectionKey, setSelectedSectionKey] = useState("");
  const [chapterDisclosureState, setChapterDisclosureState] = useState<{
    documentIdentity: string;
    expandedChapterKeys: Set<string>;
  }>(() => ({ documentIdentity: "", expandedChapterKeys: new Set() }));
  const sections = useMemo(() => (data?.sections ?? []) as VisDisplaySection[], [data?.sections]);
  const outline = useMemo(() => buildVisOutline(sections), [sections]);
  const filteredOutline = useMemo(() => filterVisOutline(outline, query), [outline, query]);
  const fallbackSelection = outline.documentContext[0] ?? outline.chapters.flatMap((chapter) => [chapter.root, ...chapter.children]
    .filter((node): node is NonNullable<typeof node> => Boolean(node)))[0];
  const requestedOutlineEntry = findVisOutlineNode(outline, selectedSectionKey);
  const selectedOutlineEntry = requestedOutlineEntry
    ?? (fallbackSelection ? findVisOutlineNode(outline, fallbackSelection.key) : undefined);
  const initialChapterKey = selectedOutlineEntry?.chapter?.root
    ? selectedOutlineEntry.chapter.key
    : undefined;
  const visDocumentIdentity = useMemo(() => data
    ? [data.path ?? "", data.fileName ?? "", data.content ?? ""].join("\u0000")
    : "", [data?.content, data?.fileName, data?.path]);
  const expandedChapterKeys = resolveVisExpandedChapterKeys(
    chapterDisclosureState,
    visDocumentIdentity,
    initialChapterKey
  );
  const selectedNode = selectedOutlineEntry?.node;
  const selectedSection = selectedNode?.section;
  const selectedChapter = selectedOutlineEntry?.chapter;
  const searchActive = Boolean(query.trim());
  const visibleSectionCount = countVisOutlineNodes(filteredOutline);

  useEffect(() => {
    if (data?.content) {
      setDraft(data.content);
      setFileName(data.fileName ?? "brand-standard.md");
    }
  }, [data?.content, data?.fileName]);

  async function pickFile(file?: File) {
    if (!file) return;
    setFileName(file.name);
    setDraft(await file.text());
  }

  async function upload() {
    setBusy(true);
    setActionError("");
    try {
      await api("/api/vis/current", session, { method: "POST", body: { fileName, content: draft } });
      reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("Upload failed"));
    } finally {
      setBusy(false);
    }
  }

  function updateExpandedChapterKeys(update: (keys: Set<string>) => void) {
    setChapterDisclosureState((current) => {
      const next = new Set(
        current.documentIdentity === visDocumentIdentity
          ? current.expandedChapterKeys
          : expandedChapterKeys
      );
      update(next);
      return { documentIdentity: visDocumentIdentity, expandedChapterKeys: next };
    });
  }

  function selectOutlineNode(nodeKey: string, chapterKey?: string) {
    setSelectedSectionKey(nodeKey);
    if (!chapterKey) return;
    updateExpandedChapterKeys((keys) => keys.add(chapterKey));
  }

  function toggleOutlineChapter(chapterKey: string) {
    updateExpandedChapterKeys((keys) => {
      if (keys.has(chapterKey)) keys.delete(chapterKey);
      else keys.add(chapterKey);
    });
  }

  const breadcrumbItems = [
    data?.fileName ?? fileName,
    selectedChapter?.root?.section.title,
    selectedSection?.title
  ].filter((item, index, items): item is string => Boolean(item) && items.indexOf(item) === index);

  return (
    <main className="workspace">
      <section className="panel vis-source-panel">
        <div>
          <div className="eyebrow">{t("STANDARD SOURCE")}</div>
          <h2>{data?.fileName ?? "品牌设计规范.md"}</h2>
          <p>{t("The AI pre-review sends these Markdown sections as the only VIS standard source and requires the vision model to understand, cite, and apply them one by one.")}</p>
          <div className="source-meta"><span>{data?.path ?? t("Path not loaded")}</span><span>{t("{count} sections", { count: data?.sections?.length ?? 0 })}</span></div>
        </div>
      </section>
      {permissions.canMutateVis && (
        <details className="panel vis-editor">
          <summary>{t("Manage standard source")}</summary>
          <div className="vis-editor-body">
            <div className="vis-actions">
              <label className="file-picker">{t("Upload standard source")}<input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" onChange={(event) => pickFile(event.target.files?.[0])} /></label>
              <button className="primary" type="button" disabled={busy || !draft.trim()} onClick={upload}>{busy ? t("Analyzing...") : t("Analyze standard source")} <UploadCloud size={15} /></button>
            </div>
            <div className="upload-box">
              <input value={fileName} onChange={(event) => setFileName(event.target.value)} placeholder={t("File name")} />
              <textarea value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="# EMKE VIS Standard..." />
            </div>
          </div>
          {(error || actionError) && <div className="error">{error || actionError}</div>}
        </details>
      )}
      <section className="panel vis-reader" aria-label={t("Read-only VIS source")}>
        <aside className="vis-section-nav">
          <label className="vis-search">
            <span className="vis-search-label"><span>{t("Search sections")}</span><strong className="vis-search-count">{searchActive ? t("{count} matches", { count: visibleSectionCount }) : t("{count} sections", { count: sections.length })}</strong></span>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Search title, rule type, or content")} />
          </label>
          <div className="vis-outline-scroll">
            {hasVisOutlineNodes(filteredOutline) ? (
              <VisOutlineNavigation
                outline={filteredOutline}
                selectedKey={selectedNode?.key ?? ""}
                expandedChapterKeys={expandedChapterKeys}
                forceExpanded={searchActive}
                labels={{
                  navigation: t("VIS chapter navigation"),
                  introduction: t("Introduction"),
                  untitled: t("Title-only section"),
                  expand: t("Expand chapter"),
                  collapse: t("Collapse chapter")
                }}
                onSelect={selectOutlineNode}
                onToggle={toggleOutlineChapter}
              />
            ) : <p className="meta vis-no-results">{t("No matching sections")}</p>}
          </div>
        </aside>
        <article className="vis-section-detail">
          {error ? <div className="error">{error}</div> : selectedSection ? (
            <>
              <nav className="vis-breadcrumb" aria-label={t("VIS chapter navigation")}>
                {breadcrumbItems.map((item) => <span key={item}>{item}</span>)}
              </nav>
              <div className="eyebrow">{selectedSection.ruleType}</div>
              <h2>{selectedSection.title || t("Title-only section")}</h2>
              {selectedSection.content ? <p>{selectedSection.content}</p> : <p className="meta">{t("Title-only section")}</p>}
            </>
          ) : <p className="meta">{t("Select a section to preview its rule")}</p>}
          <details className="vis-full-source">
            <summary>{t("View complete source")}</summary>
            <pre>{data?.content ?? t("VIS source is loading...")}</pre>
          </details>
        </article>
      </section>
    </main>
  );
}

function SettingsPage({ session, onSessionInvalidated }: { session: Session; onSessionInvalidated: () => void }) {
  const { t, label } = useI18n();
  const permissions = reviewUiPermissions(session.role);
  const { data, error, reload } = useApi<any>("/api/settings", session, null);
  const [form, setForm] = useState({ providerName: "Derouter", baseURL: "https://api.derouter.ai/openai/v1", model: "claude-sonnet-4-6", apiKey: "" });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const accountAdminApi = useMemo(() => createAccountAdminApi((path, options) => api(path, session, options)), [session]);

  useEffect(() => {
    if (data?.aiProvider) {
      setForm({
        providerName: data.aiProvider.providerName ?? "Derouter",
        baseURL: data.aiProvider.baseURL ?? "https://api.derouter.ai/openai/v1",
        model: data.aiProvider.model ?? "claude-sonnet-4-6",
        apiKey: ""
      });
    }
  }, [data?.aiProvider]);

  async function saveConfig(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setActionError("");
    try {
      await api("/api/settings/ai-config", session, { method: "POST", body: form });
      setForm({ ...form, apiKey: "" });
      reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("Save failed"));
    } finally {
      setBusy(false);
    }
  }

  if (!permissions.canMutateSettings) {
    return (
      <main className="workspace narrow settings-page">
        <header className="settings-page-head">
          <div className="eyebrow">{t("SERVER CONFIG")}</div>
          <h2>{t("System settings")}</h2>
        </header>
        <section className="panel form-panel settings-panel">
          <div className="eyebrow">{t("ACCESS")}</div>
          <h3>{t("Only admins can edit system settings")}</h3>
          <p className="meta">{t("Current role: {role}. Use an admin role to update AI Key, model, or VIS configuration.", { role: label(session.role) })}</p>
        </section>
      </main>
    );
  }

  return (
    <main className="workspace narrow settings-page">
      <header className="settings-page-head">
        <div className="eyebrow">{t("SERVER CONFIG")}</div>
        <h2>{t("System settings")}</h2>
      </header>
      <div className="settings-workspace">
      <section className="panel form-panel settings-panel">
        <div className="eyebrow">{t("SERVER CONFIG")}</div>
        {(error || actionError) && <div className="error">{error || actionError}</div>}
        <Setting label="Figma Token" value={data?.figmaTokenConfigured ? t("Configured") : t("FIGMA_TOKEN not configured")} />
        <Setting label="AI API Key" value={data?.aiProvider?.configured ? `${t("Configured")} ${data?.aiProvider?.keyPreview ?? ""}` : t("Key not configured, local placeholder review is used")} />
        <Setting label={t("Current source")} value={data?.aiProvider?.source === "env" ? t("Environment variables") : data?.aiProvider?.source === "runtime" ? t("Runtime config") : t("System preset")} />
        <Setting label={t("Max Frame count")} value={data?.maxFramesPerTask} />
        <Setting label={t("Max upload image count")} value={data?.maxUploadImagesPerTask} />
        <Setting label={t("VIS standard source path")} value={data?.brandStandardPath} />
      </section>
      <form className="panel form-panel settings-panel ai-config-form" onSubmit={saveConfig}>
        <div className="panel-head"><h3><KeyRound size={15} /> {t("AI model endpoint")}</h3><span>{data?.aiProvider?.model ?? "--"}</span></div>
        <label>{t("Provider name")}<input value={form.providerName} onChange={(event) => setForm({ ...form, providerName: event.target.value })} /></label>
        <label>Base URL<input value={form.baseURL} onChange={(event) => setForm({ ...form, baseURL: event.target.value })} /></label>
        <label>{t("Model")}<input value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })} /></label>
        <label>API Key<input type="password" value={form.apiKey} onChange={(event) => setForm({ ...form, apiKey: event.target.value })} placeholder={t("Enter a new Key to save; the full Key will not be shown in the frontend")} /></label>
        <button className="primary" type="submit" disabled={busy}>{busy ? t("Saving...") : t("Save AI config")}</button>
      </form>
      <AccountManagementPanel
        api={accountAdminApi}
        currentAccountId={session.accountId}
        onCurrentAccountChanged={onSessionInvalidated}
        t={t}
        label={label}
      />
      </div>
    </main>
  );
}

function Metric({ label, value, accent, tone = "live" }: { label: string; value: number; accent?: string; tone?: "live" | "revision" | "success" | "queue" | "danger" | "score" }) {
  return (
    <div className={`metric metric--${tone}`}>
      <div className="metric-body">
        <div className="metric-head"><span>{label}</span>{accent ? <em>{accent}</em> : null}</div>
        <strong>{value}</strong>
      </div>
    </div>
  );
}

function Setting({ label, value }: { label: string; value: any }) {
  return <div className="setting"><span>{label}</span><strong>{value ?? "--"}</strong></div>;
}

function scoreName(key: string) {
  return ({ brand_consistency: "品牌一致性", layout_standard: "排版规范", ecommerce_expression: "电商表达", delivery_standard: "交付规范", design_system_discipline: "设计系统纪律" } as Record<string, string>)[key] ?? key;
}

function compactFrameLabel(name: string) {
  const trimmed = name.trim();
  if (trimmed.length <= 18) return trimmed || "--";
  const extension = trimmed.match(/\.[a-z0-9]{2,5}$/i)?.[0] ?? "";
  const base = extension ? trimmed.slice(0, -extension.length) : trimmed;
  if (base.length <= 18) return trimmed;
  return extension ? `${base.slice(0, 8)}...${base.slice(-4)}${extension}` : `${trimmed.slice(0, 10)}...${trimmed.slice(-5)}`;
}

function readImageDraft(file: File, errorMessage = "图片读取失败"): Promise<UploadedImageDraft> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(errorMessage));
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(errorMessage));
        return;
      }
      resolve({
        id: `${file.name}_${file.size}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        fileName: file.name,
        mimeType: file.type,
        dataUrl: reader.result,
        size: file.size
      });
    };
    reader.readAsDataURL(file);
  });
}

function formatFileSize(size: number) {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function uploadPreparationOptions(maxDataUrlCharacters: number, t: (key: string, values?: Record<string, string | number>) => string) {
  return {
    maxDataUrlCharacters,
    messages: {
      optimizedStillTooLarge: (fileName: string) => t("{name}: The optimized image is still too large. Split the images into multiple tasks.", { name: fileName }),
      optimizationFailed: t("The images are still too large after optimization. Split them into multiple tasks."),
      readFailed: t("Image read failed"),
      unsupportedBrowser: t("This browser cannot optimize upload images. Try the latest Chrome or Edge."),
      invalidLimit: t("The upload limit is temporarily unavailable. Refresh and try again.")
    }
  };
}

async function api<T>(url: string, session: Session, options: { method?: string; body?: unknown; payloadTooLargeMessage?: string; idempotencyKey?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  headers.Authorization = `Bearer ${session.token}`;
  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const json = await response.json().catch(() => ({}));
  if (response.status === 401) {
    localStorage.removeItem("emke-session");
    window.dispatchEvent(new Event("emke-session-expired"));
  }
  if (!response.ok) {
    const requestError = new Error(uploadRequestErrorMessage(response.status, json.error, "请求失败", options.payloadTooLargeMessage)) as Error & { status: number; state?: string };
    requestError.status = response.status;
    if (typeof json.state === "string") requestError.state = json.state;
    throw requestError;
  }
  return json;
}

function useApi<T>(url: string, session: Session, fallback: T) {
  const [data, setData] = useState<T>(fallback);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [executeRequest] = useState(createLatestRequestController);
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  const reload = React.useCallback(() => {
    const requestKey = createRequestIdentityKey(url, session);
    return executeRequest(requestKey, () => api<T>(url, session), {
      onStart: () => {
        setLoading(true);
        setError("");
      },
      onSuccess: (nextData) => setData(nextData),
      onError: (err) => {
        setError(err instanceof Error ? err.message : "请求失败");
      },
      onFinish: () => setLoading(false)
    });
  }, [url, session, executeRequest]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, loading, error, reload };
}

const rootElement = document.getElementById("root")!;
const appRoot = ((globalThis as any).__emkeReviewRoot ??= createRoot(rootElement));
const finalReviewRoute = resolveFinalReviewRouteAccess();
appRoot.render(finalReviewRoute.isFinalReviewRoute
  ? <FinalReviewPage publicId={finalReviewRoute.publicId} api={finalReviewRoute.api} credentialAvailable={finalReviewRoute.credentialAvailable} />
  : <App />);
