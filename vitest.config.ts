import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({
  // ui/ has its own copy of react (a type-only peer of lucide-react); tests render ui/src components with the root react-dom, so both must share one react.
  resolve: { alias: { react: fileURLToPath(new URL("./node_modules/react/index.js", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 120_000,
  },
});
