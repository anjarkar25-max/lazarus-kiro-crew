import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Library build: one ESM file, dist/index.mjs. The Kiro Crew host provides React, lucide-react and the App SDK through
// its import map, so they stay external (bundling them would load a second React and break hooks).
export const EXTERNALS = ["react", "react-dom", "react/jsx-runtime", "lucide-react", "@kirocrew/app-sdk", "@kirocrew/app-sdk/ui"];

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    minify: false,
    lib: {
      entry: "src/App.tsx",
      formats: ["es"],
      fileName: () => "index.mjs",
    },
    rollupOptions: {
      external: (id) => EXTERNALS.includes(id) || /^@kirocrew\/app-sdk(\/|$)/.test(id),
    },
  },
});
