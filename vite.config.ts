import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The API serves web/dist in Docker. For local work, `npx vite` proxies API calls to it.
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://localhost:8380" } },
});
