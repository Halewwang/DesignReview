// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const stylesSource = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

function renderOutlineStyles(source: string) {
  const style = document.createElement("style");
  style.textContent = `${source}
    :root {
      --space-2: 8px;
      --space-3: 12px;
      --surface-tertiary: rgb(1, 2, 3);
      --interactive-hover: rgb(4, 5, 6);
      --border: rgb(7, 8, 9);
    }
  `;
  document.head.append(style);
  document.body.innerHTML = `
    <aside class="vis-section-nav">
      <nav class="vis-outline">
        <section class="vis-outline-chapter">
          <div class="vis-chapter-sections">
            <button class="vis-outline-section" type="button">
              <span class="vis-depth-guides" aria-hidden="true">
                <i class="vis-depth-guide is-terminal"></i>
              </span>
              <span class="vis-outline-copy">
                <span>general</span>
                <strong>A sufficiently long VIS section title</strong>
              </span>
            </button>
          </div>
        </section>
      </nav>
    </aside>
  `;

  return document.querySelector<HTMLButtonElement>(".vis-outline-section")!;
}

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("VIS outline browser cascade", () => {
  it("keeps row lanes joined and long copy wrappable inside the legacy nav container", () => {
    const row = renderOutlineStyles(stylesSource);
    const rowStyle = getComputedStyle(row);
    const strongStyle = getComputedStyle(row.querySelector("strong")!);

    expect({
      gap: rowStyle.gap,
      padding: rowStyle.padding,
      whiteSpace: strongStyle.whiteSpace
    }).toEqual({
      gap: "8px",
      padding: "0px 12px 0px 8px",
      whiteSpace: "normal"
    });
  });

  it("lets the VIS row hover treatment outrank the legacy button hover", () => {
    const hoverableSource = stylesSource.replaceAll(":hover", ".is-test-hover");
    const row = renderOutlineStyles(hoverableSource);
    row.classList.add("is-test-hover");

    expect(getComputedStyle(row).backgroundColor).toBe("rgb(4, 5, 6)");
  });
});
