import { runMigrationCli } from "./migrate-review-media-lib.mjs";

process.exitCode = await runMigrationCli({ args: process.argv.slice(2), env: process.env, fetchImpl: fetch, writeOut: (value) => process.stdout.write(value), writeErr: (value) => process.stderr.write(value) });
