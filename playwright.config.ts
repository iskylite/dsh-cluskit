import { defineConfig } from '@playwright/test'
export default defineConfig({ testDir:'tests/e2e', workers:1, timeout:150_000, use:{
  viewport:{width:1280,height:820},
  ...(process.env.CLUSCLAW_CHROMIUM_EXECUTABLE ? {launchOptions:{executablePath:process.env.CLUSCLAW_CHROMIUM_EXECUTABLE}} : {}),
}})
