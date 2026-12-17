import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()] as never,
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.{test,spec}.{ts,tsx,js,jsx}"],
    setupFiles: ["./src/__tests__/setup.ts"],
    css: false,
  },
});
