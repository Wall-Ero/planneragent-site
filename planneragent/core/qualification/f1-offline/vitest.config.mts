import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

createRequire(import.meta.url)("../teacher-one-shot/offline.network-deny.cjs");

export default defineConfig({
  cacheDir: process.env.F1_OFFLINE_CACHE_DIR,
  test: {
    environment: "node",
    silent: true,
    include: ["qualification/f1-offline/evaluate.v1.qualification.ts"],
    setupFiles: ["qualification/teacher-one-shot/offline.network.setup.ts"],
    maxWorkers: 1,
    fileParallelism: false,
    cache: false,
  },
});
