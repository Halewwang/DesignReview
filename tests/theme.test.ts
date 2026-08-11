import { describe, expect, it, vi } from "vitest";
import {
  applyTheme,
  normalizeStoredTheme,
  persistTheme,
  readStoredTheme,
  themeStorageKey
} from "../src/shared/theme";

describe("theme preference", () => {
  it("defaults missing and invalid stored values to light", () => {
    expect(normalizeStoredTheme(undefined)).toBe("light");
    expect(normalizeStoredTheme(null)).toBe("light");
    expect(normalizeStoredTheme("system")).toBe("light");
    expect(normalizeStoredTheme("dark")).toBe("dark");
  });

  it("reads and persists the explicit theme", () => {
    const getItem = vi.fn(() => "dark");
    const setItem = vi.fn();

    expect(readStoredTheme({ getItem })).toBe("dark");
    persistTheme({ setItem }, "light");

    expect(getItem).toHaveBeenCalledWith(themeStorageKey);
    expect(setItem).toHaveBeenCalledWith(themeStorageKey, "light");
  });

  it("keeps the application usable when storage access is denied", () => {
    expect(readStoredTheme({ getItem: () => { throw new Error("denied"); } })).toBe("light");
    expect(() => persistTheme({ setItem: () => { throw new Error("denied"); } }, "dark")).not.toThrow();
  });

  it("replaces stale theme classes and synchronizes the root theme attribute", () => {
    const classes = new Set(["dark", "application-root"]);
    const root = {
      classList: {
        add: (value: string) => classes.add(value),
        remove: (...values: string[]) => values.forEach((value) => classes.delete(value))
      } as unknown as DOMTokenList,
      setAttribute: vi.fn()
    };

    applyTheme(root, "light");

    expect([...classes]).toEqual(["application-root", "light"]);
    expect(root.setAttribute).toHaveBeenCalledWith("data-theme", "light");
  });
});
