import { defineConfig } from "@playwright/test";
import config from "../playwright.config";

const chromium = process.env.E2E_CHROMIUM_EXECUTABLE;
if (!chromium) throw new Error("Set E2E_CHROMIUM_EXECUTABLE to the Chromium executable path.");

export default defineConfig({
  ...config,
  testDir: "./browser",
  testMatch: "workflow-group-collaboration.spec.ts",
  globalSetup: "./support/global-setup.ts",
  use: { ...config.use, video: "off", launchOptions: { executablePath: chromium } },
});
