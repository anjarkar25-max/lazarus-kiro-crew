// Worker thread for POST /api/hook-test. It runs the PreToolUse evaluator on one in-memory event and posts the verdict back.
// scripts/server.mjs terminates it after its timeout, so a pathological payload cannot stall the server. No file is read or
// written with the payload.
import { parentPort, workerData } from "node:worker_threads";
import { evaluateGate } from "../hooks/gate-policy.mjs";

const { event, memory } = workerData;
try {
  const verdict = evaluateGate(event, { event: "PreToolUse", ...(memory !== undefined ? { memory } : {}) });
  parentPort?.postMessage({ ok: true, verdict });
} catch (err) {
  parentPort?.postMessage({ ok: false, error: err instanceof Error ? err.message : "evaluation failed" });
}
