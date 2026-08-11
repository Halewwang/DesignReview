import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("final-review test environment isolation", () => {
  it("passes the final-review setup probe in a polluted child environment", () => {
    const vitestCli = path.join(process.cwd(), "node_modules/vitest/vitest.mjs");
    const result = spawnSync(process.execPath, [
      vitestCli,
      "run",
      "tests/final-review-api.test.ts",
      "-t",
      "polluted parent environment"
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_ENV: "production",
        VERCEL: "1",
        FINAL_REVIEW_RATE_LIMIT_MAX: "1",
        FINAL_REVIEW_IP_RATE_LIMIT_MAX: "1",
        FINAL_REVIEW_RATE_LIMIT_WINDOW_MS: "1",
        FINAL_REVIEW_RATE_LIMIT_BUCKET_CAP: "1"
      }
    });
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;

    expect(result.error, output).toBeUndefined();
    expect(result.status, output).toBe(0);
    expect(output).toContain("1 passed");
  });
});
