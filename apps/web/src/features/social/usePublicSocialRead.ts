import type { ApiClient } from "../../api/client.js";
import { useEffect, useState } from "react";

export function usePublicSocialRead<T>(input: {
  client: ApiClient;
  path: string | null;
  parse(payload: unknown): T;
  errorCopy: string;
}) {
  const [snapshot, setSnapshot] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setSnapshot(null);
    setError("");
    if (!input.path) {
      setLoading(false);
      return () => { active = false; };
    }

    const cached = input.client.peekView?.(input.path);
    if (cached) { try { setSnapshot(input.parse(cached)); } catch { /* Read below remains authoritative. */ } }
    setLoading(true);
    void input.client.query<unknown>(input.path).then((payload) => {
      if (!active) return;
      setSnapshot(input.parse(payload));
    }).catch(() => {
      if (active) setError(input.errorCopy);
    }).finally(() => {
      if (active) setLoading(false);
    });

    return () => { active = false; };
  }, [input.client, input.errorCopy, input.parse, input.path]);

  return { snapshot, loading, error };
}
