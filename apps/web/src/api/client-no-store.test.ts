import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "./client.js";

function jsonFetcher(payload: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" }
  }));
}

describe("no-store read coalescing", () => {
  it("shares one fleet request for authoritative reads in the same window", async () => {
    const fetcher = jsonFetcher([{ id: "fleet-1" }]);
    const client = new ApiClient({ fetcher: fetcher as unknown as typeof fetch });

    const [first, second] = await Promise.all([
      client.query("/api/fleets", { cache: "no-store" }),
      client.query("/api/fleets", { cache: "no-store" })
    ]);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
  });

  it("starts a fresh request after a domain invalidation", async () => {
    const fetcher = jsonFetcher([{ id: "fleet-1" }]);
    const client = new ApiClient({ fetcher: fetcher as unknown as typeof fetch });

    await client.query("/api/fleets", { cache: "no-store" });
    client.invalidateDomains("fleet");
    await client.query("/api/fleets", { cache: "no-store" });

    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps reads with different paging headers separate", async () => {
    const fetcher = jsonFetcher({ items: [], nextCursor: null });
    const client = new ApiClient({ fetcher: fetcher as unknown as typeof fetch });

    await Promise.all([
      client.query("/api/fleets", {
        cache: "no-store",
        headers: { "X-GOFA-Fleet-Page-Size": "1000" }
      }),
      client.query("/api/fleets", {
        cache: "no-store",
        headers: { "X-GOFA-Fleet-Page-Cursor": "next-page" }
      })
    ]);

    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
