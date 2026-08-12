import React, { type Ref } from "react";
import LogOut from "lucide-react/dist/esm/icons/log-out.mjs";
import RefreshCcw from "lucide-react/dist/esm/icons/refresh-ccw.mjs";
import X from "lucide-react/dist/esm/icons/x.mjs";
import { LanguageSwitcherControl } from "./LanguageSwitcherControl";
import { ThemeSwitcher } from "./ThemeSwitcher";
import type { Language } from "./shared/i18n";
import type { Theme } from "./shared/theme";

export type AccountSettingsLabels = {
  dialog: string;
  close: string;
  language: string;
  zh: string;
  en: string;
  appearance: string;
  light: string;
  dark: string;
  switchAccount: string;
  logout: string;
};

export function AccountSettingsPanel({
  id, panelRef, name, role, avatar, language, theme, labels,
  onLanguageChange, onThemeChange, onClose, onSwitchAccount, onLogout
}: {
  id: string;
  panelRef: Ref<HTMLElement>;
  name: string;
  role: string;
  avatar: string;
  language: Language;
  theme: Theme;
  labels: AccountSettingsLabels;
  onLanguageChange: (language: Language) => void;
  onThemeChange: (theme: Theme) => void;
  onClose: () => void;
  onSwitchAccount: () => void;
  onLogout: () => void;
}) {
  return (
    <section className="account-settings-panel" id={id} ref={panelRef} role="dialog" aria-label={labels.dialog}>
      <header className="account-settings-header">
        <div className="account-settings-user">
          <span className="avatar" aria-hidden="true">{avatar}</span>
          <span><strong>{name}</strong><small>{role}</small></span>
        </div>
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
      <div className="account-settings-actions">
        <button type="button" onClick={onSwitchAccount}><RefreshCcw aria-hidden="true" size={16} />{labels.switchAccount}</button>
        <button className="account-settings-logout" type="button" onClick={onLogout}><LogOut aria-hidden="true" size={16} />{labels.logout}</button>
      </div>
    </section>
  );
}
