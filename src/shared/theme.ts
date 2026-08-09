export type Theme = "light" | "dark";

export const themeStorageKey = "emke-theme:v1";

export function normalizeStoredTheme(value: unknown): Theme {
  return value === "dark" ? "dark" : "light";
}

export function readStoredTheme(storage: Pick<Storage, "getItem">): Theme {
  try {
    return normalizeStoredTheme(storage.getItem(themeStorageKey));
  } catch {
    return "light";
  }
}

export function persistTheme(storage: Pick<Storage, "setItem">, theme: Theme): void {
  try {
    storage.setItem(themeStorageKey, theme);
  } catch {
    // The selected theme remains active in memory when storage is unavailable.
  }
}

export function applyTheme(
  root: Pick<HTMLElement, "classList" | "setAttribute">,
  theme: Theme
): void {
  root.classList.remove("light", "dark");
  root.classList.add(theme);
  root.setAttribute("data-theme", theme);
}
