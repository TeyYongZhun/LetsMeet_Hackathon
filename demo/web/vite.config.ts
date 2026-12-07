import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Root is demo/web. `npm run demo` builds to demo/web/dist and the Studio server serves it.
// For UI hot reload: `npm run demo:dev` in one terminal, `npx vite demo/web` in another.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 1200 },
  server: {
    port: 5173,
    proxy: {
      "/ws": { target: "ws://127.0.0.1:4321", ws: true },
      "/files": "http://127.0.0.1:4321",
    },
  },
});
