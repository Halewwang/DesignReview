import { describe, expect, it } from "vitest";
import { filterVisSections } from "../src/shared/visDisplay";

const sections = [
  { id: "logo", title: "Logo 使用", ruleType: "品牌", content: "保持安全间距" },
  { id: "type", title: "字体规范", ruleType: "排版", content: "正文行高" }
];

describe("VIS display", () => {
  it("searches title, type, and content case-insensitively", () => {
    expect(filterVisSections(sections, "排版").map((section) => section.id)).toEqual(["type"]);
    expect(filterVisSections(sections, "安全间距").map((section) => section.id)).toEqual(["logo"]);
    expect(filterVisSections(sections, "logo").map((section) => section.id)).toEqual(["logo"]);
    expect(filterVisSections(sections, "")).toEqual(sections);
  });
});
