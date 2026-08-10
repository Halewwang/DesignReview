import React, { type Ref } from "react";
import X from "lucide-react/dist/esm/icons/x.mjs";
import { LanguageSwitcherControl } from "./LanguageSwitcherControl";
import { ThemeSwitcher } from "./ThemeSwitcher";
import type { Language } from "./shared/i18n";
import type { Theme } from "./shared/theme";

export type AccessPreferencesLabels = {
  dialog: string;
  open: string;
  close: string;
  language: string;
  zh: string;
  en: string;
  appearance: string;
  light: string;
  dark: string;
};

export function AccessPreferencesPanel({
  id, panelRef, language, theme, labels, onLanguageChange, onThemeChange, onClose
}: {
  id: string;
  panelRef: Ref<HTMLElement>;
  language: Language;
  theme: Theme;
  labels: AccessPreferencesLabels;
  onLanguageChange: (language: Language) => void;
  onThemeChange: (theme: Theme) => void;
  onClose: () => void;
}) {
  return (
    <section className="account-settings-panel access-preferences-panel" id={id} ref={panelRef} role="dialog" aria-label={labels.dialog}>
      <header className="account-settings-header">
        <strong className="access-preferences-title">{labels.dialog}</strong>
        <button className="account-settings-close" type="button" aria-label={labels.close} onClick={onClose}>
          <X aria-hidden="true" size={16} />
        </button>
      </header>
      <div className="account-settings-preference">
        <span>{labels.language}</span>
        <LanguageSwitcherControl
          language={language}
          labels={{ group: labels.language, zh: labels.zh, en: labels.en }}
          onLanguageChange={onLanguageChange}
        />
      </div>
      <div className="account-settings-preference">
        <span>{labels.appearance}</span>
        <ThemeSwitcher
          theme={theme}
          labels={{ group: labels.appearance, light: labels.light, dark: labels.dark }}
          onThemeChange={onThemeChange}
        />
      </div>
    </section>
  );
}
