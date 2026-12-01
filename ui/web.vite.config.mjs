// Static build of the Mission Control page for hosting (scripts/server.mjs serves ui/web-dist). Same page and mock SDK as
// `npm run preview`, built once instead of served by the Vite dev server. Not used by the Kiro Crew bundle (vite.config.ts).
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const at = (rel) => fileURLToPath(new URL(rel, import.meta.url));

export default defineConfig({
  root: here,
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      { find: /^@kirocrew\/app-sdk\/ui$/, replacement: at("./preview/mock-ui.tsx") },
      { find: /^@kirocrew\/app-sdk$/, replacement: at("./preview/mock-sdk.tsx") },
    ],
  },
  build: { outDir: "web-dist", emptyOutDir: true, sourcemap: false, rollupOptions: { input: at("./preview.html") } },
});
