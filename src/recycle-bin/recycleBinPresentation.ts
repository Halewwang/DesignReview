import type { Language } from "../shared/i18n";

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
