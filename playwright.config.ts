import { loadEnvConfig } from "@next/env";
import { defineConfig } from "@playwright/test";

loadEnvConfig(process.cwd());

const projectRef = process.env.E2E_DEMO_PROJECT_REF?.trim();
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const origin = process.env.APP_ORIGIN?.trim() || "http://127.0.0.1:3000";

if (process.env.E2E_DEMO_CONFIRM !== "YES-I-UNDERSTAND-DEMO") {
  throw new Error("E2E is opt-in. Set E2E_DEMO_CONFIRM=YES-I-UNDERSTAND-DEMO only for a disposable DEMO Supabase project.");
}
if (
  !projectRef ||
  !supabaseUrl ||
  new URL(supabaseUrl).hostname !== `${projectRef}.supabase.co`
) {
  throw new Error("E2E_DEMO_PROJECT_REF must match the project ref in NEXT_PUBLIC_SUPABASE_URL.");
}
if (!process.env.SEED_STAFF_PASSWORD?.trim()) {
  throw new Error("Set SEED_STAFF_PASSWORD for the seeded E2E staff accounts.");
}
const parsedOrigin = new URL(origin);
const isLocalOrigin = ["localhost", "127.0.0.1", "::1"].includes(parsedOrigin.hostname);
if (
  !isLocalOrigin &&
  (parsedOrigin.protocol !== "https:" ||
    process.env.E2E_ALLOW_REMOTE_ORIGIN !== "YES-I-UNDERSTAND-REMOTE-DEMO")
) {
  throw new Error(
    "Remote E2E requires HTTPS and E2E_ALLOW_REMOTE_ORIGIN=YES-I-UNDERSTAND-REMOTE-DEMO for the disposable DEMO deployment.",
  );
}

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never" }]],
  outputDir: "test-results",
  use: {
    baseURL: origin,
    browserName: "chromium",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  ...(isLocalOrigin
    ? {
        webServer: {
          command: "npm run dev",
          url: origin,
          reuseExistingServer: false,
          timeout: 120_000,
        },
      }
    : {}),
});
