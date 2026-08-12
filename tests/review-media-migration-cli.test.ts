import { describe, expect, it, vi } from "vitest";
import { runMigrationCli } from "../scripts/migrate-review-media-lib.mjs";

describe("review media migration CLI", () => {
  it("calls only the maintenance API with an injectable fetch and prints five numeric counts", async () => {
    const fetchImpl = vi.fn(async (_input: URL, _init?: RequestInit) => ({ ok: true, json: async () => ({ scannedFrames: 2, migratedFrames: 1, deduplicatedVariants: 1, skippedFrames: 0, remainingInlineCharacters: 0 }) }));
    const output: string[] = [];
    const status = await runMigrationCli({ args: ["--dry-run", "--batch-size", "2"], env: { REVIEW_MEDIA_MIGRATION_API_URL: "https://migration.invalid", REVIEW_MEDIA_MIGRATION_TOKEN: "test-token" }, fetchImpl, writeOut: (value: string) => output.push(value), writeErr: () => undefined });

    expect(status).toBe(0);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0]?.[0].pathname).toBe("/api/admin/review-media-migration");
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ redirect: "error" });
    expect(JSON.parse(output.join(""))).toEqual({ scannedFrames: 2, migratedFrames: 1, deduplicatedVariants: 1, skippedFrames: 0, remainingInlineCharacters: 0 });
  });

  it("applies bounded server batches until no inline characters remain and aggregates safe counts", async () => {
    const reports = [
      { scannedFrames: 1, migratedFrames: 1, deduplicatedVariants: 1, skippedFrames: 0, remainingInlineCharacters: 20, complete: false, secret: "must-not-print" },
      { scannedFrames: 1, migratedFrames: 1, deduplicatedVariants: 0, skippedFrames: 0, remainingInlineCharacters: 0, complete: true, image: "data:image/png;base64,AA==" }
    ];
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => reports.shift()! }));
    const output: string[] = [];

    const status = await runMigrationCli({ args: ["--apply", "--batch-size", "1"], env: { REVIEW_MEDIA_MIGRATION_API_URL: "https://migration.invalid", REVIEW_MEDIA_MIGRATION_TOKEN: "private-token" }, fetchImpl, writeOut: (value: string) => output.push(value), writeErr: () => undefined });

    expect(status).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(output.join(""))).toEqual({ scannedFrames: 2, migratedFrames: 2, deduplicatedVariants: 1, skippedFrames: 0, remainingInlineCharacters: 0 });
    expect(output.join("")).not.toContain("must-not-print");
    expect(output.join("")).not.toContain("private-token");
    expect(output.join("")).not.toContain("data:image");
  });

  it.each(["http://migration.example", "ftp://migration.example", "https://user:pass@migration.example"])('refuses an unsafe migration URL without sending the token: %s', async (baseUrl) => {
    const fetchImpl = vi.fn();
    const errors: string[] = [];
    const status = await runMigrationCli({ args: ["--dry-run"], env: { REVIEW_MEDIA_MIGRATION_API_URL: baseUrl, REVIEW_MEDIA_MIGRATION_TOKEN: "private-token" }, fetchImpl, writeOut: () => undefined, writeErr: (value: string) => errors.push(value) });
    expect(status).toBe(2);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(errors.join("")).not.toContain("private-token");
  });

  it.each([
    { scannedFrames: null, migratedFrames: 0, deduplicatedVariants: 0, skippedFrames: 0, remainingInlineCharacters: 0 },
    { scannedFrames: 1.5, migratedFrames: 0, deduplicatedVariants: 0, skippedFrames: 0, remainingInlineCharacters: 0 },
    { scannedFrames: -1, migratedFrames: 0, deduplicatedVariants: 0, skippedFrames: 0, remainingInlineCharacters: 0 }
  ])("rejects a malformed numeric report: %j", async (report) => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => report }));
    const status = await runMigrationCli({ args: ["--dry-run"], env: { REVIEW_MEDIA_MIGRATION_API_URL: "https://migration.invalid", REVIEW_MEDIA_MIGRATION_TOKEN: "private-token" }, fetchImpl, writeOut: () => undefined, writeErr: () => undefined });
    expect(status).toBe(1);
  });

  it.each([[], ["--dry-run", "--apply"], ["--unknown"], ["--apply", "--batch-size", "101"]])("refuses invalid mode arguments without calling fetch: %j", async (...args) => {
    const fetchImpl = vi.fn(async (_input: URL, _init?: RequestInit) => ({ ok: false, json: async () => ({}) }));
    const status = await runMigrationCli({ args, env: {}, fetchImpl, writeOut: () => undefined, writeErr: () => undefined });
    expect(status).toBe(2);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
