import React, { useState } from "react";
import Settings from "lucide-react/dist/esm/icons/settings.mjs";
import { AccessPreferencesPanel, type AccessPreferencesLabels } from "./AccessPreferencesPanel";
import type { Language } from "./shared/i18n";
import type { Theme } from "./shared/theme";
import { useAccountSettingsOverlay } from "./useAccountSettingsOverlay";

export function AccessPreferences({ language, theme, labels, onLanguageChange, onThemeChange }: {
  language: Language;
  theme: Theme;
  labels: AccessPreferencesLabels;
  onLanguageChange: (language: Language) => void;
  onThemeChange: (theme: Theme) => void;
}) {
  const [open, setOpen] = useState(false);
  const overlay = useAccountSettingsOverlay(open, setOpen);
  const panelId = "access-preferences-panel";

  return (
    <>
      <button
        ref={overlay.desktopTriggerRef}
        className="access-preferences-trigger"
        type="button"
        aria-label={labels.open}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={(event) => overlay.toggleFrom(event.currentTarget)}
      >
        <Settings aria-hidden="true" size={18} />
      </button>
      {open ? (
        <>
          <div className="account-settings-backdrop" aria-hidden="true" />
          <AccessPreferencesPanel
            id={panelId}
            panelRef={overlay.panelRef}
            language={language}
            theme={theme}
            labels={labels}
            onLanguageChange={onLanguageChange}
            onThemeChange={onThemeChange}
            onClose={() => overlay.close()}
          />
        </>
      ) : null}
    </>
  );
}
