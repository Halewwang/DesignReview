import React from "react";
import type { Language } from "./shared/i18n";

type LanguageSwitcherLabels = {
  group: string;
  zh: string;
  en: string;
};

export function LanguageSwitcherControl({
  language,
  labels,
  onLanguageChange
}: {
  language: Language;
  labels: LanguageSwitcherLabels;
  onLanguageChange: (language: Language) => void;
}) {
  return (
    <div className="preference-switcher language-switcher" aria-label={labels.group}>
      <button type="button" className={language === "zh" ? "active" : ""} aria-label={labels.zh} aria-pressed={language === "zh"} onClick={() => onLanguageChange("zh")}>
        <span aria-hidden="true">中</span>
      </button>
      <button type="button" className={language === "en" ? "active" : ""} aria-label={labels.en} aria-pressed={language === "en"} onClick={() => onLanguageChange("en")}>
        <span aria-hidden="true">A</span>
      </button>
    </div>
  );
}
