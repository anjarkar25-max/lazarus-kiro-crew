// DEV-ONLY mock of `@kirocrew/app-sdk` for `npm run preview`. The real SDK is provided by the Kiro Crew host.
// Never imported by ui/src and never part of ui/dist/index.mjs.
//
// The Gateway endpoints the dashboard reads (status, crons, app config) are answered locally. The Lazarus Studio calls
// (/health, /api/scan, /api/resurrect, ...) are real: the dashboard's Studio URL is this page's origin, and the preview
// server proxies those paths to the chosen Studio.
import type { AppApiClient, AppInfo, LauncherFn } from "@kirocrew/app-sdk";
const CONFIG_PATH = "/api/apps/lazarus-crew/config";
let config: Record<string, unknown> = { lazarusStudioUrl: window.location.origin, targetLegacyDir: "./src" };
const api: AppApiClient = {
  async get(path) {
    if (path === "/api/status") return { version: "preview", provider: "local mock gateway" };
    if (path === "/api/crons") return [{ name: "lazarus-crew:nightly-legacy-audit", enabled: false, cron_expr: "0 3 * * 1-5" }];
    if (path === CONFIG_PATH) return { config };
    throw new Error(`mock gateway: no GET ${path}`);
  },
  async put(path, body) {
    if (path !== CONFIG_PATH) throw new Error(`mock gateway: no PUT ${path}`);
    if (typeof body === "object" && body !== null) config = { ...(body as Record<string, unknown>) };
    return { ok: true };
  },
  async post(path) {
    throw new Error(`mock gateway: no POST ${path}`);
  },
  async patch(path) {
    throw new Error(`mock gateway: no PATCH ${path}`);
  },
  async del(path) {
    throw new Error(`mock gateway: no DELETE ${path}`);
  },
};
const info: AppInfo = { name: "lazarus-crew", version: "1.0.0" };
function toast(text: string): void {
  let box = document.getElementById("kc-toasts");
  if (box === null) {
    box = document.createElement("div");
    box.id = "kc-toasts";
    box.className = "kc-toasts";
    document.body.append(box);
  }
  const el = document.createElement("div");
  el.className = "kc-toast";
  el.textContent = text;
  box.append(el);
  window.setTimeout(() => el.remove(), 4500);
}
const notify = (text: string): void => toast(text);
const launch: LauncherFn = (opts) => toast(`Chat launcher (mock): ${opts.agent ?? "default agent"}: ${(opts.message ?? "").slice(0, 120)}`);
export function useAppApi(): AppApiClient {
  return api;
}
export function useAppEvents(_event: string, _cb: (event: unknown) => void): () => void {
  return () => undefined;
}
export function useAppInfo(): AppInfo {
  return info;
}
export function useNotify(): (text: string, opts?: Record<string, unknown>) => void {
  return notify;
}
export function useChatLauncher(): LauncherFn {
  return launch;
}
