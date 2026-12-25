import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Relative paths, so the built site works from any folder or host.
// Two pages: the live view, and the four-week analysis.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { rolldownOptions: { input: ["live.html", "index.html"] } },
  test: { include: ["src/**/*.test.ts"] },
});
