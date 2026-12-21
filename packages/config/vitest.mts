import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The jSquash wasm codecs are loaded as `?inline` data URIs (see
  // packages/files/src/media/node.ts) — Vite only honours that query for a file
  // it treats as an asset, and `.wasm` is not one by default.
  assetsInclude: ["**/*.wasm"],
  test: {
    globals: false,
    environment: "node",
    passWithNoTests: true,
    // A passing test's logs are its failure paths working: shown only when it fails.
    silent: "passed-only",
    setupFiles: [fileURLToPath(new URL("./vitest-setup.ts", import.meta.url))],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    exclude: ["node_modules", "dist", "test/__fixtures__", ".turbo"],
    // Importing @carbon/kv or the auth package's Supabase client reads these.
    // With them set, a test imports the real modules instead of mocking them;
    // none of the hosts answers, so nothing a test forgot to stub gets out.
    env: {
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_API_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "test",
      SUPABASE_SERVICE_ROLE_KEY: "test",
      SESSION_SECRET: "test",
      REDIS_URL: "redis://stub.invalid",
      INNGEST_EVENT_KEY: "test",
      INNGEST_SIGNING_KEY: "test",
      INNGEST_EVENT_API_BASE_URL: "http://127.0.0.1:9",
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      exclude: ["src/**/*.test.ts", "src/**/*.test.tsx", "src/**/index.ts"],
    },
  },
});
