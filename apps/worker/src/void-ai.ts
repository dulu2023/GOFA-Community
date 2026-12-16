/** Strategy only: every candidate is generated and revalidated by the game server. */
export interface VoidDecisionInput {
  decisionId: string;
  ownSummary: Record<string, number>;
  candidates: Array<{
    id: string;
    kind: 'attack' | 'expand' | 'reinforce' | 'defend' | 'retaliate' | 'wait';
    /** Local diagnostic label only; never transmitted to the model. */
    description?: string;
    numeric?: Record<string, number>;
  }>;
  fallbackActionId: string;
}
export interface VoidDecisionOptions {
  env?: Record<string, string | undefined>;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface VoidDecision {
  actionId: string;
  source: 'model' | 'fallback';
  reasonCode: string;
}

const MAX_BYTES = 8192;
const MAX_CANDIDATES = 32;
const idPattern = /^[a-zA-Z0-9:_-]{1,96}$/;
const numericPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;
const encoder = new TextEncoder();

function numericValues(value: Record<string, number>) {
  return Object.fromEntries(Object.entries(value).filter(([key, number]) =>
    numericPattern.test(key) && typeof number === 'number' && Number.isFinite(number)
  ));
}

/** No logging, retries, gameplay mutations, credentials on disk, or hidden model context. */
export async function decideVoidAction(input: VoidDecisionInput, options: VoidDecisionOptions = {}): Promise<VoidDecision> {
  const ids = new Set(input.candidates.map(candidate => candidate.id));
  if (!idPattern.test(input.decisionId) || input.candidates.length < 1 || input.candidates.length > MAX_CANDIDATES
    || ids.size !== input.candidates.length || !ids.has(input.fallbackActionId)
    || input.candidates.some(candidate => !idPattern.test(candidate.id)
      || !['attack', 'expand', 'reinforce', 'defend', 'retaliate', 'wait'].includes(candidate.kind))) {
    throw new Error('Invalid Void decision input');
  }
  const fallback = (reasonCode: string): VoidDecision => ({ actionId: input.fallbackActionId, source: 'fallback', reasonCode });
  const env = options.env ?? process.env;
  if (env.GOFA_OFFLINE_DESKTOP === '1') return fallback('offline-desktop');
  if (!['true', '1'].includes(env.VOID_AI_ENABLED ?? '')) return fallback('disabled');
  if (options.signal?.aborted) return fallback('cancelled');
  // Waiting for a report often leaves exactly one legal action. There is no
  // strategic choice to send to the provider, and its latency cannot help us.
  if (input.candidates.length === 1) return fallback('single-candidate');
  let endpoint: URL;
  const key = env.VOID_AI_API_KEY?.trim();
  const model = env.VOID_AI_MODEL?.trim();
  try {
    endpoint = new URL(env.VOID_AI_BASE_URL ?? '');
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || !key || key.length > 4096 || /[\r\n]/.test(key) || !model || model.length > 160 || /[\r\n]/.test(model)) {
      return fallback('invalid-config');
    }
    const basePath = endpoint.pathname.replace(/\/+$/, '');
    endpoint.pathname = basePath + (basePath.endsWith('/v1') ? '/chat/completions' : '/v1/chat/completions');
  } catch { return fallback('invalid-config'); }

  const body = JSON.stringify({
    model, response_format: { type: 'json_object' }, max_tokens: 80,
    messages: [
      { role: 'system', content: 'You choose one legal strategy action for a game NPC. Use only supplied public facts, our own force and numeric facts from our completed probe battle report. You have no access to current enemy fleets, garrisons, technology or reinforcements. Prefer urgent fortress defense and reclaiming lost fortress planets. fortressTarget 1 marks fortress operations; crossRegion 1 means main-map forces can legally deploy to the fortress. Pool our main-map and fortress reserves for assaults and send reinforcements when useful. Retain the main-map military quiet time only for main-map targets; fortress operations remain available around the clock. tacticStage 1 dispatches 100 to 200 lightly loaded fleets, each with at most 1200 combat ships, based only on our own ready strength to obtain a real battle report; it may win or lose. tacticStage 2 evaluates follow-up strength from our completed report and our own reserves. There is no fixed multiple of probe fleet count or aircraft loading. A larger force, including more than twice the probe, is allowed when projected combat and bombardment gains justify expected losses. Compare light and normal loading and prefer the smallest worthwhile air wave. Do not escalate air strength just to carry more ground troops. A losing probe is evidence to assess rather than an automatic veto; choose another target if no worthwhile follow-up is available. Intelligence can become stale and does not guarantee a win. tacticStage 3 abandons this target so we can probe another planet: choose it when the report shows a poor exchange or an unpromising target. During a pending probe, wait for its completed report; do not assume enemy concentration or invent hidden information. A target cooldown does not stop probes of other planets. Return exactly one JSON object with only actionId and a supplied candidate id as its string value. No other text.' },
      { role: 'user', content: JSON.stringify({ decisionId: input.decisionId, ownSummary: numericValues(input.ownSummary),
        candidates: input.candidates.map(candidate => ({ id: candidate.id, kind: candidate.kind, numeric: numericValues(candidate.numeric ?? {}) })) }) }
    ]
  });
  if (encoder.encode(body).length > MAX_BYTES) return fallback('input-too-large');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onCancel: (() => void) | undefined;
  // Race as well as AbortController: a faulty transport must not hold a worker task forever.
  const interrupted = new Promise<VoidDecision>(resolve => {
    onCancel = () => { controller.abort(); resolve(fallback('cancelled')); };
    options.signal?.addEventListener('abort', onCancel, { once: true });
    const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1, Math.min(15000, options.timeoutMs!)) : 8000;
    timer = setTimeout(() => { controller.abort(); resolve(fallback('timeout')); }, timeoutMs);
  });
  const request = async (): Promise<VoidDecision> => {
    try {
      const response = await (options.fetch ?? globalThis.fetch)(endpoint.toString(), {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body
      });
      if (!response.ok) { await response.body?.cancel(); return fallback('http-error'); }
      const reader = response.body?.getReader();
      if (!reader) return fallback('invalid-response');
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_BYTES) { await reader.cancel(); return fallback('response-too-large'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const raw = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.byteLength; }
      const payload = JSON.parse(new TextDecoder().decode(raw));
      const content = payload?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.length > 512) return fallback('invalid-response');
      const selected = JSON.parse(content);
      if (!selected || typeof selected !== 'object' || Array.isArray(selected)
        || Object.keys(selected).length !== 1 || typeof selected.actionId !== 'string' || !ids.has(selected.actionId)) {
        return fallback('invalid-choice');
      }
      return { actionId: selected.actionId, source: 'model', reasonCode: 'valid-choice' };
    } catch { return fallback('request-failed'); }
  };
  try { return await Promise.race([interrupted, request()]); }
  finally {
    clearTimeout(timer);
    if (onCancel) options.signal?.removeEventListener('abort', onCancel);
  }
}
