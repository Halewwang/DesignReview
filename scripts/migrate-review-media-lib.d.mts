export type MigrationCliOptions = {
  args: string[];
  env: Record<string, string | undefined>;
  fetchImpl: (input: URL, init?: RequestInit) => Promise<{ ok: boolean; json: () => Promise<Record<string, unknown>> }>;
  writeOut: (value: string) => void;
  writeErr: (value: string) => void;
};

export function parseMigrationCliArgs(args: string[]): { apply: boolean; batchSize: number } | undefined;
export function runMigrationCli(options: MigrationCliOptions): Promise<number>;
