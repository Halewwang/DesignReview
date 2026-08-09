import React from "react";
import Moon from "lucide-react/dist/esm/icons/moon.mjs";
import Sun from "lucide-react/dist/esm/icons/sun.mjs";
import type { Theme } from "./shared/theme";

type ThemeSwitcherLabels = {
  group: string;
  light: string;
  dark: string;
};

export function ThemeSwitcher({
  theme,
  labels,
  onThemeChange
}: {
  theme: Theme;
  labels: ThemeSwitcherLabels;
  onThemeChange: (theme: Theme) => void;
}) {
  return (
    <div className="preference-switcher theme-switcher" aria-label={labels.group}>
      <button
        type="button"
        className={theme === "light" ? "active" : ""}
        aria-label={labels.light}
        aria-pressed={theme === "light"}
        onClick={() => onThemeChange("light")}
      >
        <Sun aria-hidden="true" size={15} />
      </button>
      <button
        type="button"
        className={theme === "dark" ? "active" : ""}
        aria-label={labels.dark}
        aria-pressed={theme === "dark"}
        onClick={() => onThemeChange("dark")}
      >
        <Moon aria-hidden="true" size={15} />
      </button>
    </div>
  );
}
