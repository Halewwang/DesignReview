import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    setupFiles: ["./tests/setup.ts"],
    pool: "threads",
    maxWorkers: 1,
    fileParallelism: false,
    exclude: [...configDefaults.exclude, "**/.worktrees/**"]
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8787"
    }
  }
});
