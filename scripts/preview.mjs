// DEV-ONLY local browser preview of the real Lazarus Crew dashboard (ui/src/App.tsx).
//
//   npm run preview                                  -> http://localhost:4173, Studio https://lazarus-yf0a.onrender.com
//   npm run preview -- --target http://localhost:3000 --port 4173
//   LAZARUS_STUDIO_TARGET=http://localhost:3000 npm run preview
//
// It mounts App.tsx with a mock `@kirocrew/app-sdk` (ui/preview/) inside a Kiro Crew dark frame. The public Studio sends no
// CORS headers, so this server proxies /health and /api/* (including the SSE stream) to the target; the mock app config
// points the dashboard at this server's own origin. Nothing here is imported by ui/src or written to ui/dist.
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_TARGET = "https://lazarus-yf0a.onrender.com";
export const DEFAULT_PORT = 4173;
/**
 * Studio routes the dashboard calls. The single `/api` proxy rule below forwards all of them (and any future `/api/*`) to the
 * target, so a route needs no entry here to work; the list documents what the dashboard uses and is what the tests assert.
 */
export const PROXIED_API_PATHS = ["/api/scan", "/api/resurrect", "/api/mutation-audit", "/api/compare-naive", "/api/verify-certificate", "/api/perf-parity", "/api/audit-sarif"];
const repoRoot = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..");
const uiDir = nodePath.join(repoRoot, "ui");

/** https, or http for localhost only (same rule as the dashboard's own Studio URL check). */
export function normalizeTarget(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error(`Invalid Studio target "${raw}".`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("The Studio target must use https:// (http:// only for localhost).");
  if (url.username !== "" || url.password !== "") throw new Error("The Studio target must not contain credentials.");
  return url.origin;
}

async function loadVite() {
  const entry = nodePath.join(uiDir, "node_modules", "vite", "dist", "node", "index.js");
  if (!fs.existsSync(entry)) throw new Error("Vite is not installed. Run: cd ui && npm install");
  return import(pathToFileURL(entry).href);
}

/**
 * Starts the preview. `port: 0` picks a free port (tests). Resolves with `{ server, url, port, target, close }`.
 */
export async function createPreviewServer({ port = DEFAULT_PORT, target = process.env.LAZARUS_STUDIO_TARGET ?? DEFAULT_TARGET, host = "localhost" } = {}) {
  const studio = normalizeTarget(target);
  for (const dep of ["react", "react-dom"]) {
    if (!fs.existsSync(nodePath.join(repoRoot, "node_modules", dep))) throw new Error(`${dep} is not installed. Run: npm install`);
  }
  const { createServer } = await loadVite();
  const proxy = { target: studio, changeOrigin: true, secure: true };
  const server = await createServer({
    configFile: false,
    root: uiDir,
    cacheDir: nodePath.join(repoRoot, "node_modules", ".vite-preview"),
    appType: "spa",
    logLevel: "warn",
    esbuild: { jsx: "automatic" },
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: [
        { find: /^@kirocrew\/app-sdk\/ui$/, replacement: nodePath.join(uiDir, "preview", "mock-ui.tsx") },
        { find: /^@kirocrew\/app-sdk$/, replacement: nodePath.join(uiDir, "preview", "mock-sdk.tsx") },
      ],
    },
    optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "lucide-react"] },
    server: {
      host,
      port,
      strictPort: port !== 0,
      fs: { allow: [repoRoot] },
      proxy: { "/health": proxy, "/api": proxy },
    },
    plugins: [
      {
        name: "lazarus-preview-shell",
        configureServer(vite) {
          vite.middlewares.use((req, res, next) => {
            const path = (req.url ?? "/").split("?")[0];
            if (path === "/__preview/config") {
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({ target: studio }));
              return;
            }
            if (path === "/" || path === "/index.html") req.url = "/preview.html";
            next();
          });
        },
      },
    ],
  });
  await server.listen();
  const address = server.httpServer?.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : port;
  const url = `http://${host}:${boundPort}`;
  return { server, url, port: boundPort, target: studio, close: () => server.close() };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target" || arg === "--port") {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      if (arg === "--target") out.target = value;
      else {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error("--port must be an integer from 0 to 65535");
        out.port = n;
      }
    } else if (arg === "--help" || arg === "-h") {
      out.help = true;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return out;
}

const isMain = process.argv[1] !== undefined && nodePath.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log("usage: npm run preview -- [--port 4173] [--target https://lazarus-yf0a.onrender.com | http://localhost:3000]");
    } else {
      const preview = await createPreviewServer(args);
      console.log(`Lazarus Crew preview (dev only): ${preview.url}`);
      console.log(`  Studio target: ${preview.target} (proxied, so the browser needs no CORS)`);
      console.log("  Click 'Verify live on Lazarus Studio'. Ctrl+C to stop.");
    }
  } catch (err) {
    console.error(`preview: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
