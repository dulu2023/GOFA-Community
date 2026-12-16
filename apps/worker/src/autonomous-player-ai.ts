export type AutonomousActionKind = "claim" | "build" | "produce" | "attack" | "spy" | "scan" | "skill" | "expand" | "accelerate" | "transfer" | "wait";

export type AutonomousActionCandidate = {
  id: string;
  kind: AutonomousActionKind;
  numeric?: Record<string, number>;
};

export type AutonomousActionInput = {
  decisionId: string;
  summary: Record<string, number>;
  candidates: AutonomousActionCandidate[];
  fallbackActionId: string;
};

export type AutonomousActionResult = {
  actionId: string;
  source: "model" | "fallback";
  reasonCode: string;
};

const MAX_BYTES = 8192;
const idPattern = /^[a-zA-Z0-9:_-]{1,96}$/;
const keyPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;
const encoder = new TextEncoder();

function fallback(input: AutonomousActionInput, reasonCode: string): AutonomousActionResult {
  return { actionId: input.fallbackActionId, source: "fallback", reasonCode };
}

function numbers(value: Record<string, number> | undefined): Record<string, number> {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([key, number]) =>
    keyPattern.test(key) && Number.isFinite(number)
  ));
}

/** Model selection only. The server owns candidate generation and execution. */
export async function decideAutonomousAction(
  input: AutonomousActionInput,
  options: { env?: Record<string, string | undefined>; fetch?: typeof globalThis.fetch; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<AutonomousActionResult> {
  const ids = new Set(input.candidates.map(candidate => candidate.id));
  if (!idPattern.test(input.decisionId) || input.candidates.length < 1 || input.candidates.length > 32
    || ids.size !== input.candidates.length || !ids.has(input.fallbackActionId)
    || input.candidates.some(candidate => !idPattern.test(candidate.id))) {
    throw new Error("Invalid autonomous action input");
  }
  const env = options.env ?? process.env;
  if (env.GOFA_OFFLINE_DESKTOP === "1") return fallback(input, "offline-desktop");
  if (!["true", "1"].includes(env.VOID_AI_ENABLED ?? "")) return fallback(input, "disabled");
  if (options.signal?.aborted) return fallback(input, "cancelled");
  const key = env.VOID_AI_API_KEY?.trim();
  const model = env.VOID_AI_MODEL?.trim();
  let endpoint: URL;
  try {
    endpoint = new URL(env.VOID_AI_BASE_URL ?? "");
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || !key || !model || model.length > 160 || /[\r\n]/.test(key) || /[\r\n]/.test(model)) {
      return fallback(input, "invalid-config");
    }
    const basePath = endpoint.pathname.replace(/\/+$/, "");
    endpoint.pathname = `${basePath}${basePath.endsWith("/v1") ? "/chat/completions" : "/v1/chat/completions"}`;
  } catch {
    return fallback(input, "invalid-config");
  }
  const body = JSON.stringify({
    model,
    response_format: { type: "json_object" },
    max_tokens: 100,
    messages: [
      { role: "system", content: "You choose one legal action for a normal strategy game player. Think about the fastest sustainable growth: claim finished work, develop the economy and base, research technologies and blueprints, allocate commander points, produce advanced ships and troops, load freighters and ground forces into idle fleets before conquest, complete scan missions, buy expansion capacity when needed, manufacture spy drones, scout Void only when intelligence is stale, and use fresh intelligence before a Void attack. Prefer unowned planets for expansion. You may attack unowned planets or Void; never attack planets owned by other players. Use only supplied facts. Return exactly one JSON object with only actionId." },
      { role: "user", content: JSON.stringify({ decisionId: input.decisionId, summary: numbers(input.summary), candidates: input.candidates.map(candidate => ({ id: candidate.id, kind: candidate.kind, numeric: numbers(candidate.numeric) })) }) }
    ]
  });
  if (encoder.encode(body).length > MAX_BYTES) return fallback(input, "input-too-large");
  const controller = new AbortController();
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1, Math.min(15_000, options.timeoutMs!)) : 8_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onCancel: (() => void) | undefined;
  const interrupted = new Promise<AutonomousActionResult>(resolve => {
    onCancel = () => { controller.abort(); resolve(fallback(input, "cancelled")); };
    options.signal?.addEventListener("abort", onCancel, { once: true });
    timer = setTimeout(() => { controller.abort(); resolve(fallback(input, "timeout")); }, timeoutMs);
  });
  const request = (async (): Promise<AutonomousActionResult> => {
    try {
      const response = await (options.fetch ?? globalThis.fetch)(endpoint.toString(), {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body
      });
      if (!response.ok) { await response.body?.cancel(); return fallback(input, "http-error"); }
      const raw = await response.text();
      if (encoder.encode(raw).length > MAX_BYTES) return fallback(input, "response-too-large");
      const content = (JSON.parse(raw) as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.length > 512) return fallback(input, "invalid-response");
      const selected = JSON.parse(content) as { actionId?: unknown };
      if (!selected || typeof selected !== "object" || Array.isArray(selected)
        || Object.keys(selected).length !== 1 || typeof selected.actionId !== "string" || !ids.has(selected.actionId)) {
        return fallback(input, "invalid-choice");
      }
      return { actionId: selected.actionId, source: "model", reasonCode: "valid-choice" };
    } catch {
      return fallback(input, "request-failed");
    }
  })();
  try {
    return await Promise.race([interrupted, request]);
  } finally {
    clearTimeout(timer);
    if (onCancel) options.signal?.removeEventListener("abort", onCancel);
  }
}
