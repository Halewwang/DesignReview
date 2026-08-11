import type { Language } from "../shared/i18n";
import type { InternalFinalShare } from "./internalReviewApi";

export type FinalShareMessageInput = {
  language: Language;
  sku: string;
  designer: string;
  submittedAt: string;
  version: string;
  url: string;
  formatDate?: (value: string) => string;
};

export function formatShareDate(value: string, language: Language) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value || "--";
  return new Date(parsed).toLocaleString(language === "zh" ? "zh-CN" : "en-US", { hour12: false });
}

export function buildFinalShareMessage({
  language,
  sku,
  designer,
  submittedAt,
  version,
  url,
  formatDate = (value) => formatShareDate(value, language)
}: FinalShareMessageInput) {
  const values = language === "zh"
    ? [
      ["品牌", "EMKE"],
      ["SKU", sku],
      ["设计师", designer],
      ["时间", formatDate(submittedAt)],
      ["提交版本", version],
      ["链接", url]
    ]
    : [
      ["Brand", "EMKE"],
      ["SKU", sku],
      ["Designer", designer],
      ["Time", formatDate(submittedAt)],
      ["Submission version", version],
      ["Link", url]
    ];
  return values.map(([label, value]) => `${label}${language === "zh" ? "：" : ": "}${value}`).join("\n");
}

export function resolveFinalShareUrl(relativeUrl: string, origin?: string) {
  const base = origin || globalThis.location?.origin || "http://localhost";
  return new URL(relativeUrl, base).toString();
}

export function selectRoundShare(shares: InternalFinalShare[], submissionRound: number) {
  return shares
    .filter((share) => share.submissionRound === submissionRound)
    .sort((left, right) => Number(isLiveShare(right)) - Number(isLiveShare(left))
      || shareTimestamp(right.createdAt) - shareTimestamp(left.createdAt))[0];
}

function isLiveShare(share: InternalFinalShare) {
  return share.status === "active" || share.status === "paused";
}

function shareTimestamp(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}
