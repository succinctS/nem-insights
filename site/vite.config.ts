import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Relative paths, so the built site works from any folder or host.
export default defineConfig({ base: "./", plugins: [react()], test: { include: ["src/**/*.test.ts"] } });
