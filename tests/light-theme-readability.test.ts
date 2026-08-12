// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const stylesSource = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

function renderLightThemeSurfaces() {
  document.documentElement.dataset.theme = "light";
  const style = document.createElement("style");
  style.textContent = `${stylesSource}
    :root {
      --foreground: rgb(31, 32, 33);
      --muted: rgb(101, 102, 103);
      --field-background: rgb(255, 255, 255);
      --field-foreground: rgb(31, 32, 33);
      --surface-secondary: rgb(241, 242, 243);
      --border: rgb(211, 212, 213);
    }
  `;
  document.head.append(style);
  document.body.innerHTML = `
    <form class="panel form-panel">
      <section class="image-upload-field">
        <div class="upload-label-row"><span>Review images</span></div>
        <label class="image-dropzone"><span>Choose images</span></label>
        <div class="upload-preview-grid">
          <article class="upload-preview-card">
            <strong>preview.png</strong><span>10 KB</span>
          </article>
        </div>
      </section>
    </form>
    <section class="score-panel">
      <div class="score-line">
        <div class="score-issue-list">
          <strong>Related revision items</strong>
          <article><span>Issue title</span><p>Description</p><em>Suggestion</em></article>
        </div>
      </div>
    </section>
  `;
}

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("default light theme readability", () => {
  it("uses semantic foregrounds and surfaces for upload previews and score issues", () => {
    renderLightThemeSurfaces();

    expect(getComputedStyle(document.querySelector(".upload-label-row")!).color).toBe("rgb(31, 32, 33)");

    const preview = getComputedStyle(document.querySelector(".upload-preview-card")!);
    expect(preview.backgroundColor).toBe("rgb(241, 242, 243)");
    expect(preview.borderColor).toBe("rgb(211, 212, 213)");
    expect(getComputedStyle(document.querySelector(".upload-preview-card strong")!).color).toBe("rgb(31, 32, 33)");
    expect(getComputedStyle(document.querySelector(".upload-preview-card span")!).color).toBe("rgb(101, 102, 103)");

    expect(getComputedStyle(document.querySelector(".score-issue-list > strong")!).color).toBe("rgb(31, 32, 33)");
    const issue = getComputedStyle(document.querySelector(".score-issue-list article")!);
    expect(issue.backgroundColor).toBe("rgb(241, 242, 243)");
    expect(issue.borderColor).toBe("rgb(211, 212, 213)");
    expect(getComputedStyle(document.querySelector(".score-issue-list article span")!).color).toBe("rgb(31, 32, 33)");
  });

  it("keeps the image dropzone on the same semantic field surface as the form", () => {
    renderLightThemeSurfaces();

    const dropzone = getComputedStyle(document.querySelector(".image-dropzone")!);
    expect(dropzone.backgroundColor).toBe("rgb(255, 255, 255)");
    expect(dropzone.color).toBe("rgb(31, 32, 33)");
    expect(dropzone.borderColor).toBe("rgb(211, 212, 213)");
  });
});
