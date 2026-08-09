import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LanguageSwitcherControl } from "../src/LanguageSwitcherControl";

describe("LanguageSwitcherControl", () => {
  it("renders compact language glyphs with explicit accessible names", () => {
    const html = renderToStaticMarkup(
      <LanguageSwitcherControl
        language="zh"
        labels={{ group: "Language", zh: "Chinese language", en: "English language" }}
        onLanguageChange={() => undefined}
      />
    );

    expect(html).toContain('class="preference-switcher language-switcher"');
    expect(html).toContain('aria-label="Chinese language" aria-pressed="true"');
    expect(html).toContain('aria-label="English language" aria-pressed="false"');
    expect(html).toContain('<span aria-hidden="true">中</span>');
    expect(html).toContain('<span aria-hidden="true">A</span>');
    expect(html).not.toContain(">中文<");
    expect(html).not.toContain(">EN<");
  });
});
