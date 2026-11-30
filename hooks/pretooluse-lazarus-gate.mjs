#!/usr/bin/env node
// Lazarus Crew PreToolUse guardrail (fail closed).
//
// Register it in Kiro Crew > Agent Capabilities > Hooks:
//   trigger PreToolUse, matcher *, command  node hooks/pretooluse-lazarus-gate.mjs
//
// Contract (https://kiro.dev/docs/crew/capabilities/hooks/): the event JSON arrives on stdin, KIROCREW_HOOK_EVENT and
// KIROCREW_HOOK_CONTEXT are in the environment. Exit 0 allows the call (one JSON audit line on stdout). Exit 2 denies it and
// sends the `BLOCKED: <reason>` line on stderr to the model. Anything unexpected (empty or malformed stdin, an oversized
// payload, a missing sibling module, an exception) also exits 2, so the gate never fails open.
//
// Crew Memory: the dashboard's Crew Memory card shows a LAZARUS_CREW_MEMORY value (a JSON object). Set it in the hook's environment to
// hand the same rules to this process. Today the gate reads blockDeprecatedBufferCtor (LAZ011) and blockDynamicEval (LAZ012); both are
// on when the variable is unset, and only an explicit false turns one off. LAZ013 (a catastrophic nested-quantifier regex, ReDoS) has no
// flag: it always blocks. A value that is not a JSON object fails closed.
//
// No npm dependency: Node 18 or later. The policy is in ./gate-policy.mjs, which the dashboard's Test PreToolUse Hook shares.

const MAX_STDIN_BYTES = 4 * 1024 * 1024;

function block(reason) {
  process.stderr.write(`BLOCKED: ${String(reason).replace(/\s+/g, " ").slice(0, 1500)}\n`);
  process.exitCode = 2;
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_STDIN_BYTES) throw new Error(`stdin is larger than ${MAX_STDIN_BYTES} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").replace(/^\uFEFF/, "");
}

async function main() {
  if (process.stdin.isTTY) return block("no PreToolUse event on stdin");
  const raw = await readStdin();
  if (raw.trim() === "") return block("empty stdin, expected the PreToolUse event JSON");
  let event;
  try {
    event = JSON.parse(raw);
  } catch (err) {
    return block(`malformed stdin JSON (${err instanceof Error ? err.message : "parse error"})`);
  }
  const { evaluateGate, GATE_ID } = await import("./gate-policy.mjs");
  let memory;
  const rawMemory = process.env.LAZARUS_CREW_MEMORY;
  if (rawMemory !== undefined && rawMemory.trim() !== "") {
    try {
      memory = JSON.parse(rawMemory);
    } catch (err) {
      return block(`malformed LAZARUS_CREW_MEMORY (${err instanceof Error ? err.message : "parse error"})`);
    }
    if (typeof memory !== "object" || memory === null || Array.isArray(memory)) return block("LAZARUS_CREW_MEMORY must be a JSON object");
  }
  const verdict = evaluateGate(event, { event: process.env.KIROCREW_HOOK_EVENT, context: process.env.KIROCREW_HOOK_CONTEXT, ...(memory !== undefined ? { memory } : {}) });
  if (!verdict.allow) return block(verdict.reasons.join("; ") || "policy denied the call");
  const context = (process.env.KIROCREW_HOOK_CONTEXT ?? "").slice(0, 120);
  process.stdout.write(
    `${JSON.stringify({
      gate: GATE_ID,
      decision: "allow",
      tool: verdict.tool,
      scanned: verdict.scanned,
      exportsBundle: verdict.exportsBundle,
      ...(verdict.skipped !== undefined ? { skipped: verdict.skipped } : {}),
      ...(context !== "" ? { context } : {}),
    })}\n`
  );
}

process.on("uncaughtException", (err) => block(`gate failed closed (${err instanceof Error ? err.message : String(err)})`));
main().catch((err) => block(`gate failed closed (${err instanceof Error ? err.message : String(err)})`));
