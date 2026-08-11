import { configDefaults } from "vitest/config";
import { describe, expect, it } from "vitest";
import config from "../vite.config";

describe("Vitest test scope", () => {
  it("retains default exclusions and ignores nested worktrees", () => {
    const exclude = config.test?.exclude;

    expect(exclude).toEqual(expect.arrayContaining(configDefaults.exclude));
    expect(exclude).toContain("**/.worktrees/**");
  });
});
