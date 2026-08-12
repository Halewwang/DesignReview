export function parseMigrationCliArgs(args) {
  const modes = args.filter((arg) => arg === "--dry-run" || arg === "--apply");
  const batchIndex = args.indexOf("--batch-size");
  const batchSize = batchIndex === -1 ? 100 : Number(args[batchIndex + 1]);
  const known = new Set(["--dry-run", "--apply", "--batch-size", ...(batchIndex === -1 ? [] : [args[batchIndex + 1]])]);
  if (modes.length !== 1 || args.some((arg) => !known.has(arg)) || (batchIndex !== -1 && (batchIndex !== args.length - 2 || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100))) return undefined;
  return { apply: modes[0] === "--apply", batchSize };
}

export async function runMigrationCli({ args, env, fetchImpl, writeOut, writeErr }) {
  const input = parseMigrationCliArgs(args);
  if (!input) { writeErr("Usage: node scripts/migrate-review-media.mjs --dry-run|--apply [--batch-size 1..100]\n"); return 2; }
  const baseUrl = env.REVIEW_MEDIA_MIGRATION_API_URL;
  const token = env.REVIEW_MEDIA_MIGRATION_TOKEN;
  if (!baseUrl || !token) { writeErr("Migration API URL and token are required\n"); return 2; }
  let endpoint;
  try {
    const parsed = new URL(baseUrl);
    const localHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname);
    if ((parsed.protocol !== "https:" && !localHttp) || parsed.username || parsed.password) throw new Error("unsafe migration URL");
    endpoint = new URL("/api/admin/review-media-migration", parsed);
  } catch {
    writeErr("Migration API URL must use HTTPS or local HTTP\n");
    return 2;
  }
  try {
    const total = { scannedFrames: 0, migratedFrames: 0, deduplicatedVariants: 0, skippedFrames: 0, remainingInlineCharacters: 0 };
    for (let batch = 0; batch < 10_000; batch += 1) {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(input)
      });
      if (!response.ok) { writeErr("Migration request failed\n"); return 1; }
      const safe = strictMigrationReport(await response.json());
      if (!safe) { writeErr("Migration request failed\n"); return 1; }
      for (const key of ["scannedFrames", "migratedFrames", "deduplicatedVariants", "skippedFrames"]) {
        total[key] += safe[key];
        if (!Number.isSafeInteger(total[key])) { writeErr("Migration request failed\n"); return 1; }
      }
      total.remainingInlineCharacters = safe.remainingInlineCharacters;
      if (!input.apply || safe.remainingInlineCharacters === 0) {
        writeOut(`${JSON.stringify(total)}\n`);
        return 0;
      }
      if (safe.migratedFrames === 0) { writeErr("Migration request failed\n"); return 1; }
    }
    writeErr("Migration request failed\n");
    return 1;
  } catch { writeErr("Migration request failed\n"); return 1; }
}

function strictMigrationReport(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) return undefined;
  const keys = ["scannedFrames", "migratedFrames", "deduplicatedVariants", "skippedFrames", "remainingInlineCharacters"];
  if (keys.some((key) => typeof report[key] !== "number" || !Number.isSafeInteger(report[key]) || report[key] < 0)) return undefined;
  return Object.fromEntries(keys.map((key) => [key, report[key]]));
}
