import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThemeSwitcher } from "../src/ThemeSwitcher";

const labels = {
  group: "Appearance",
  light: "Light theme",
  dark: "Dark theme"
};

describe("ThemeSwitcher", () => {
  it("exposes both explicit themes and marks light as selected", () => {
    const html = renderToStaticMarkup(
      <ThemeSwitcher theme="light" labels={labels} onThemeChange={() => undefined} />
    );

    expect(html).toContain('class="preference-switcher theme-switcher"');
    expect(html).toContain('aria-label="Appearance"');
    expect(html).toContain('aria-label="Light theme" aria-pressed="true"');
    expect(html).toContain('aria-label="Dark theme" aria-pressed="false"');
  });

  it("marks dark as selected without hiding the light option", () => {
    const html = renderToStaticMarkup(
      <ThemeSwitcher theme="dark" labels={labels} onThemeChange={() => undefined} />
    );

    expect(html).toContain('aria-label="Light theme" aria-pressed="false"');
    expect(html).toContain('aria-label="Dark theme" aria-pressed="true"');
  });
});
