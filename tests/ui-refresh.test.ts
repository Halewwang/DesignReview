import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const mainSource = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const stylesSource = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("approved UI refresh contracts", () => {
  it("hides system settings from ordinary roles and renders a mobile app bar", () => {
    const shell = mainSource.slice(mainSource.indexOf("function Shell"), mainSource.indexOf("function LanguageSwitcher"));
    expect(shell).toContain('session.role === "管理员"');
    expect(shell).toContain('className="mobile-app-bar"');
    expect(shell).toContain('aria-label={t("Account and language")}');
  });

  it("defines the approved type and spacing tokens", () => {
    expect(stylesSource).toContain("--type-page: 24px");
    expect(stylesSource).toContain("--type-body: 14px");
    expect(stylesSource).toContain("--type-meta: 12px");
    expect(stylesSource).toContain("--space-6: 24px");
    expect(stylesSource).toMatch(/\.mobile-app-bar\s*\{/);
  });
});
