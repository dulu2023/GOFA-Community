import { useEffect, useRef, useState } from "react";
import { PlayerPublicProfileSchema } from "@gofa/contracts";
import type { ApiClient } from "../../api/client.js";
import type { StarMapSystem } from "./LegacyStarMap.js";

export function mapOwnerLabel(name: string, allianceTag?: string | null): string {
  return allianceTag ? `${name} [${allianceTag}]` : name;
}

// Public identity reads only; never infer names from affinity or expose IDs as
// names. Deduplicate by player, cap concurrency, and scope cache to the session.
export function useMapOwnerLabels(client: ApiClient, viewerId: string, systems: readonly StarMapSystem[], generation=0) {
  const ownerKey = JSON.stringify([...new Set(systems.flatMap(s => s.ownerId && s.ownerId !== viewerId ? [s.ownerId] : []))].sort());
  const cache = useRef({ client, viewerId, generation, labels: new Map<string, string>() });
  const [snapshot, setSnapshot] = useState(cache.current);
  useEffect(() => {
    if (cache.current.client !== client || cache.current.viewerId !== viewerId||cache.current.generation!==generation) {
      cache.current = { client, viewerId, generation, labels: new Map() };
    }
    const current = cache.current;
    const abort = new AbortController();
    const pending = (JSON.parse(ownerKey) as string[]).filter(id => !current.labels.has(id));
    setSnapshot({ ...current, labels: new Map(current.labels) });
    async function worker() {
      while (pending.length && !abort.signal.aborted) {
        const id = pending.shift()!;
        try {
          const payload = await client.query<unknown>(`/api/players/${encodeURIComponent(id)}/profile`, { signal: abort.signal });
          const profile = PlayerPublicProfileSchema.parse(payload);
          if (abort.signal.aborted || profile.player.id !== id) continue;
          current.labels.set(id, mapOwnerLabel(profile.player.commanderName, profile.alliance?.tag));
          setSnapshot({ ...current, labels: new Map(current.labels) });
        } catch {
          // A failed label must not block navigation or supply invented names.
          // It remains uncached and can be retried on the next owner-set load.
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(3, pending.length) }, worker));
    return () => abort.abort();
  }, [client, viewerId, ownerKey,generation]);
  return snapshot.client === client && snapshot.viewerId === viewerId ? snapshot.labels : new Map<string, string>();
}
