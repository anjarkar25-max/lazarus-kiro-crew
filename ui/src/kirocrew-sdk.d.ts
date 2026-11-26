// Ambient declarations for the Kiro Crew App SDK. The host provides these modules at runtime through its import map;
// they are never installed or bundled (https://kiro.dev/docs/crew/apps/sdk.md). The docs list the hooks and
// components by name and example only, so these declarations cover just what this app uses.

declare module "@kirocrew/app-sdk" {
  /** Permission-scoped Gateway client; out-of-scope paths throw. Resolves to the parsed JSON body. */
  export interface AppApiClient {
    get(path: string): Promise<unknown>;
    post(path: string, body?: unknown): Promise<unknown>;
    put(path: string, body?: unknown): Promise<unknown>;
    patch(path: string, body?: unknown): Promise<unknown>;
    del(path: string): Promise<unknown>;
  }
  export interface AppInfo {
    readonly name: string;
    readonly version: string;
    readonly permissions?: unknown;
  }
  /** Opens chat with an optional agent and seed message. */
  export type LauncherFn = (opts: { agent?: string; message?: string }) => void;

  export function useAppApi(): AppApiClient;
  /** Subscribes to a WebSocket event type; returns an unsubscribe function. */
  export function useAppEvents(event: string, cb: (event: unknown) => void): () => void;
  export function useAppInfo(): AppInfo;
  export function useNotify(): (text: string, opts?: Record<string, unknown>) => void;
  export function useChatLauncher(): LauncherFn;
}

declare module "@kirocrew/app-sdk/ui" {
  import type { ButtonHTMLAttributes, FC, HTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

  export const PageHeader: FC<{ title: string; subtitle?: string }>;
  export const Card: FC<HTMLAttributes<HTMLDivElement> & { children?: ReactNode }>;
  export const CardTitle: FC<{ children?: ReactNode; className?: string }>;
  export const Btn: FC<ButtonHTMLAttributes<HTMLButtonElement> & { children?: ReactNode }>;
  export const Badge: FC<{ children?: ReactNode; className?: string; title?: string }>;
  export const StatCard: FC<{ label: string; value: ReactNode; accent?: boolean }>;
  export const Input: FC<InputHTMLAttributes<HTMLInputElement>>;
  export const EmptyState: FC<{ title?: string; description?: string; children?: ReactNode }>;
}
