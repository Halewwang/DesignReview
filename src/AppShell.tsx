import React, { useState } from "react";
import ArrowLeft from "lucide-react/dist/esm/icons/arrow-left.mjs";
import FileText from "lucide-react/dist/esm/icons/file-text.mjs";
import Gauge from "lucide-react/dist/esm/icons/gauge.mjs";
import Settings from "lucide-react/dist/esm/icons/settings.mjs";
import Trash2 from "lucide-react/dist/esm/icons/trash-2.mjs";
import { AccountSettingsPanel } from "./AccountSettingsPanel";
import { BrandLogo } from "./BrandLogo";
import type { Language } from "./shared/i18n";
import { canAccessRecycleBin, mobileBackTarget, type ReviewAppView } from "./shared/reviewFlow";
import type { StoredSession } from "./shared/session";
import type { Theme } from "./shared/theme";
import { useAccountSettingsOverlay } from "./useAccountSettingsOverlay";

type AppShellProps = {
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  language: Language;
  onLanguageChange: (language: Language) => void;
  session: StoredSession;
  view: ReviewAppView;
  onView: (view: ReviewAppView) => void;
  onLogout: () => void;
  onSwitchAccount: () => void;
  translate: (key: string) => string;
  label: (value: string) => string;
  children: React.ReactNode;
};

export function AppShell({
  theme,
  onThemeChange,
  language,
  onLanguageChange,
  session,
  view,
  onView,
  onLogout,
  onSwitchAccount,
  translate: t,
  label,
  children
}: AppShellProps) {
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
  const accountSettings = useAccountSettingsOverlay(accountSettingsOpen, setAccountSettingsOpen);
  const accountPanelId = "account-settings-panel";
  const mobileBackView = mobileBackTarget(view);

  const triggerAccountSettings = (event: React.MouseEvent<HTMLButtonElement>) => {
    accountSettings.toggleFrom(event.currentTarget);
  };
  const switchAccountFromSettings = () => {
    accountSettings.close({ restoreFocus: false });
    onSwitchAccount();
  };
  const logoutFromSettings = () => {
    accountSettings.close({ restoreFocus: false });
    onLogout();
  };

  return (
    <div className="app-shell">
      <header className="mobile-app-bar">
        <div className="mobile-navigation">
          {view !== "dashboard" && mobileBackView ? (
            <button className="mobile-back" aria-label={t("Back to dashboard")} onClick={() => onView("dashboard")} type="button">
              <ArrowLeft size={18} /><span>{t("Back")}</span>
            </button>
          ) : null}
          <button className="mobile-brand" aria-label="EMKE Review" type="button" onClick={() => onView("dashboard")}>
            <span className="brand-mark"><BrandLogo variant="emblem" decorative /></span>
            <strong>EMKE Review</strong>
          </button>
        </div>
        <div className="mobile-account">
          <button
            ref={accountSettings.mobileTriggerRef}
            className="mobile-account-trigger"
            type="button"
            aria-label={t("Account settings")}
            aria-expanded={accountSettingsOpen}
            aria-controls={accountPanelId}
            onClick={triggerAccountSettings}
          >
            <span className="avatar" aria-hidden="true">{avatarText(session.name)}</span>
          </button>
        </div>
      </header>
      <aside className="sidebar">
        <button className="sidebar-brand" type="button" onClick={() => onView("dashboard")}>
          <span className="brand-mark"><BrandLogo variant="emblem" decorative /></span>
          <span><strong>EMKE Review</strong><small>AI Design Audit</small></span>
        </button>
        <nav className="sidebar-nav">
          <span>{t("Menu")}</span>
          <button className={view === "dashboard" ? "active" : ""} type="button" onClick={() => onView("dashboard")}><Gauge size={15} /> {t("Dashboard")}</button>
          {canAccessRecycleBin(session.role) ? <button className={view === "recycle-bin" ? "active" : ""} type="button" onClick={() => onView("recycle-bin")}><Trash2 size={15} /> {t("Recycle Bin")}</button> : null}
          <button className={view === "vis" ? "active" : ""} type="button" onClick={() => onView("vis")}><FileText size={15} /> {t("VIS source")}</button>
        </nav>
        <div className="sidebar-footer">
          {session.role === "管理员" ? (
            <button className={`sidebar-link ${view === "settings" ? "active" : ""}`} type="button" onClick={() => onView("settings")}>
              <Settings size={16} /> {t("Settings")}
            </button>
          ) : null}
          <button
            ref={accountSettings.desktopTriggerRef}
            className="sidebar-account-trigger"
            type="button"
            aria-label={t("Account settings")}
            aria-expanded={accountSettingsOpen}
            aria-controls={accountPanelId}
            onClick={triggerAccountSettings}
          >
            <span className="avatar" aria-hidden="true">{avatarText(session.name)}</span>
            <span><strong>{session.name}</strong><small>{label(session.role)}</small></span>
            <Settings aria-hidden="true" size={16} />
          </button>
        </div>
      </aside>
      {accountSettingsOpen ? (
        <>
          <div className="account-settings-backdrop" aria-hidden="true" />
          <AccountSettingsPanel
            id={accountPanelId}
            panelRef={accountSettings.panelRef}
            name={session.name}
            role={label(session.role)}
            avatar={avatarText(session.name)}
            language={language}
            theme={theme}
            labels={{
              dialog: t("Account settings"),
              close: t("Close account settings"),
              language: t("Language"),
              zh: t("Chinese language"),
              en: t("English language"),
              appearance: t("Appearance"),
              light: t("Light theme"),
              dark: t("Dark theme"),
              switchAccount: t("Switch account"),
              logout: t("Log out")
            }}
            onLanguageChange={onLanguageChange}
            onThemeChange={onThemeChange}
            onClose={() => accountSettings.close()}
            onSwitchAccount={switchAccountFromSettings}
            onLogout={logoutFromSettings}
          />
        </>
      ) : null}
      <section className="app-main">
        {children}
      </section>
    </div>
  );
}

function avatarText(name: string) {
  return (name || "U").trim().slice(0, 1).toUpperCase();
}
