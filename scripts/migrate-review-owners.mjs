#!/usr/bin/env node

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const apply = args.includes("--apply");

if (Number(dryRun) + Number(apply) !== 1) fail("Choose exactly one of --dry-run or --apply.");

const knownFlags = new Set(["--dry-run", "--apply", "--scan-id"]);
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (!knownFlags.has(arg)) fail(`Unknown argument: ${arg}`);
  if (arg === "--scan-id") index += 1;
}

const scanId = flagValue("--scan-id");
if (dryRun && scanId) fail("--scan-id is only valid with --apply.");
if (apply && !scanId) fail("--apply requires --scan-id from a previous dry run.");

const baseUrl = String(process.env.EMKE_API_URL ?? "").trim().replace(/\/+$/, "");
const sessionToken = String(process.env.EMKE_SESSION_TOKEN ?? "").trim();
if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) fail("EMKE_API_URL must be an absolute HTTP(S) URL.");
if (!sessionToken) fail("EMKE_SESSION_TOKEN is required.");

const endpoint = dryRun ? "/api/accounts/ownership-migration/dry-run" : "/api/accounts/ownership-migration/apply";
const response = await fetch(`${baseUrl}${endpoint}`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${sessionToken}`,
    "Content-Type": "application/json"
  },
  body: JSON.stringify(apply ? { scanId } : {})
});
const body = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
if (!response.ok) {
  process.stderr.write(`${String(body?.error ?? `HTTP ${response.status}`)}\n`);
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);

function flagValue(flag) {
  const positions = args.flatMap((arg, index) => arg === flag ? [index] : []);
  if (positions.length > 1) fail(`${flag} may be provided only once.`);
  if (positions.length === 0) return "";
  const value = args[positions[0] + 1];
  if (!value || value.startsWith("--")) fail(`${flag} requires a value.`);
  return value;
}

function fail(message) {
  process.stderr.write(`${message}\nUsage: migrate-review-owners.mjs (--dry-run | --apply --scan-id <id>)\n`);
  process.exit(2);
}
