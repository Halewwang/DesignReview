/** @vitest-environment happy-dom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("brand document presentation", () => {
  it("uses the approved emblem as the browser icon", () => {
    const page = new DOMParser().parseFromString(readFileSync(resolve(process.cwd(), "index.html"), "utf8"), "text/html");

    expect(page.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe("/brand/emke-emblem.jpg");
  });
});
