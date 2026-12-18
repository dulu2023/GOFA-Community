import {
  CoordinatedAttackSchema,
  FleetDispatchCandidatesSchema,
  FleetSchema,
  TravelPlanSchema,
  type FleetDispatchCandidates,
  type Fleet,
  type FleetOrderRequest,
  type TravelPlan
} from "@gofa/contracts";
import type { CoordinatedAttack } from "@gofa/contracts";
import { ServerClock } from "../state/server-clock.js";
import { clearAuthoritativeReadCache } from "./private-read-cache.js";
import { withAppBase } from "../base-path.js";
import { browserCanReachAppOrigin } from "./connectivity.js";

export type ApiClientOptions = {
  baseUrl?: string;
  clock?: ServerClock;
  fetcher?: typeof fetch;
  connectivity?: { canWrite(): boolean };
  canReachAppOrigin?: () => boolean;
  cacheStorage?: Pick<CacheStorage, "delete">;
};

type QueryOptions = {
  signal?: AbortSignal;
  /** Bypass the short-lived client read cache for views that must be fresh. */
  cache?: "default" | "reload" | "no-store";
  headers?: Readonly<Record<string, string>>;
};

// A command can fan out into several authoritative roster reads across the
// runtime, dispatch panel and task center. Share one in-flight no-store fetch
// for this short window, then remove it on the next invalidation so a newer
// command never reuses a pre-write snapshot.
const NO_STORE_COALESCE_MS = 500;

type NoStoreInflight = {
  domains: ReadonlySet<ReadDomain>;
  expiresAt: number;
  promise: Promise<unknown>;
};

function queryHeaderFingerprint(headers: Readonly<Record<string, string>> | undefined): string {
  if (!headers) return "";
  return Object.entries(headers)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name.toLowerCase()}=${value}`)
    .join("&");
}

export type ReadDomain = "map" | "identity" | "planet" | "fleet" | "scan" | "reports" | "social" | "session" | "mothership";
const ALL_READ_DOMAINS: readonly ReadDomain[] = ["map", "identity", "planet", "fleet", "scan", "reports", "social", "session", "mothership"];

function readDomains(path: string): ReadonlySet<ReadDomain> {
  const domains = new Set<ReadDomain>();
  if (/^\/api\/(?:galaxy-map|sector(?:\/|\?|$)|systems\/)/.test(path)) domains.add("map");
  if (/^\/api\/players\/[^/?]+\/profile(?:\?|$)/.test(path)) domains.add("identity");
  if (/^\/api\/(?:planet-overview|planets\/|planet-|hud-attention)/.test(path)) domains.add("planet");
  if (/^\/api\/(?:fleets(?:\/|\?|$)|fleet-|coordinated-attacks)/.test(path)) domains.add("fleet");
  if (/^\/api\/scan-missions(?:\/|\?|$)/.test(path)) domains.add("scan");
  if (/^\/api\/reports(?:\/|\?|$)/.test(path)) domains.add("reports");
  if (/^\/api\/(?:social-attention|player-mail|global-chat|alliance)/.test(path)) domains.add("social");
  if (/^\/api\/(?:session|commander|season)/.test(path)) domains.add("session");
  if (/^\/api\/mothership(?:\/|\?|$)/.test(path)) domains.add("mothership");
  return domains.size > 0 ? domains : new Set(ALL_READ_DOMAINS);
}

function commandDomains(path: string): readonly ReadDomain[] {
  if (/^\/api\/reports\/(?:delete|[^/?]+\/read)(?:\?|$)/.test(path)) return ["reports"];
  if (/^\/api\/(?:player-mail|global-chat|alliance-conversations|alliance-channel|alliance-log-read)/.test(path)) return ["social"];
  if (/^\/api\/alliance/.test(path)) return ["social", "map", "identity", "planet", "session"];
  if (/^\/api\/(?:fleet-|fleets\/|coordinated-attacks)/.test(path)) return ["fleet", "planet", "map"];
  if (/^\/api\/scan-missions(?:\/|\?|$)/.test(path)) return ["scan", "fleet", "planet", "reports", "session"];
  if (/^\/api\/(?:planet-|planets\/)/.test(path)) return ["planet", "session"];
  if (/^\/api\/mothership(?:\/|\?|$)/.test(path)) return ["mothership", "fleet", "planet", "session"];
  if (/^\/api\/(?:commander|season)/.test(path)) return ["session", "planet", "fleet"];
  return ALL_READ_DOMAINS;
}

function cacheKeyPath(key: string): string {
  const marker = key.indexOf(":/api/");
  return marker >= 0 ? key.slice(marker + 1) : key;
}

// Longer reuse is restricted to topology reads. Session, dynamic economy and
// command-adjacent endpoints must remain authoritative on every visit.
function isClientCacheableRead(path: string): boolean {
  return /^\/api\/(?:sector\/static|systems\/[^/?]+|planets\/[^/?]+|galaxy-map)(?:\?|$)/.test(path);
}

// A report detail is an immutable result snapshot once it has been created.
// Keep successfully loaded details for the current signed-in session, while
// report lists and read-state remain authoritative and continue to refresh.
function isSessionReportDetailRead(path: string): boolean {
  return /^\/api\/reports\/(?!read-state(?:\?|$)|delete(?:\?|$))[^/?]+(?:\?|$)/.test(path);
}

// Dispatch screens repeatedly revisit the same candidate, route and loadout
// snapshots while the player moves between their steps. Reuse those reads for
// a bounded interval and also clear them when gameplay notifications say the
// underlying fleet, planet, mothership or alliance state may have changed.
function isDispatchSessionRead(path: string): boolean {
  return /^\/api\/(?:fleet-dispatch-candidates|fleet-route-preview|fleets|fleet-groups|fleet-avoidance)(?:\?|$)/.test(path)
    || /^\/api\/fleets\/[^/?]+\/loadout(?:\?|$)/.test(path)
    || /^\/api\/scan-missions\/[^/?]+\/candidates(?:\?|$)/.test(path);
}

// These reads are safe to reuse for a very short window while a player moves
// between the same detail panels. Commands call invalidateReads(), so a write
// never leaves a stale detail view behind. Keep volatile lists (reports,
// movements, economy and read-state) authoritative on every visit.
function isShortLivedCacheableRead(path: string): boolean {
  if (/^\/api\/reports\/read-state(?:\?|$)/.test(path)) return false;
  return /^\/api\/(?:players\/[^/?]+\/profile|alliances\/[^/?]+)(?:\?|$)/.test(path);
}

function isClientDedupableRead(path: string): boolean {
  return isDispatchSessionRead(path)
    || isClientCacheableRead(path)
    || isShortLivedCacheableRead(path)
    || isViewRead(path)
    || /^\/api\/(?:fleets|fleet-movements|sector\/dynamic|planet-overview|fleet-dispatch-candidates|fleet-groups|fleet-avoidance|fleets\/[^/?]+\/loadout|scan-missions(?:\/(?:live|v2))?|commander\/skills|season\/economy|mothership|reports\/read-state)(?:\?|$)/.test(path);
}

// Display-only snapshots. Never include loadout, route validation, jobs or
// resource inventories here: callers must await their authoritative reads.
function isViewRead(path: string): boolean {
  if (/^\/api\/reports\/read-state(?:\?|$)/.test(path)) return false;
  return /^\/api\/(?:reports(?:\/[^/?]+)?|players\/[^/?]+\/profile|alliances(?:\/[^/?]+(?:\/[^/?]+)?)?)(?:\?|$)/.test(path);
}

export type ApiErrorDetails = {
  required?: number;
  available?: number;
  missing?: number;
  issues?: readonly { fleetId: string; code: string; message: string }[];
  diagnostics?: {
    method: "GET" | "POST" | "PUT" | "DELETE";
    path: string;
    status: number;
    contentType: string;
    requestId?: string;
  };
};

export class ApiError extends Error {
  public constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: ApiErrorDetails
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class ApiClient {
  public readonly clock: ServerClock;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly connectivity?: { canWrite(): boolean };
  private readonly canReachAppOrigin: () => boolean;
  private readonly cacheStorage?: Pick<CacheStorage, "delete">;
  private sessionIdentity: string | null = null;
  private identityIsolationPending = false;
  private sessionIdentityTransition: Promise<void> = Promise.resolve();
  private readonly readCache = new Map<string, { value: unknown; expiresAt: number }>();
  private readonly reportDetailCache = new Map<string, unknown>();
  private readonly dispatchReadCache = new Map<string, { value: unknown; expiresAt: number }>();
  private readonly readInflight = new Map<string, Promise<unknown>>();
  private readonly reloadGenerations = new Map<string, number>();
  private readonly readCacheTtlMs = 30_000;
  private readonly shortLivedReadCacheTtlMs = 5_000;
  private readonly dispatchReadCacheTtlMs = 30_000;
  private readonly scanCandidateCacheTtlMs = 5_000;
  private readonly reportDetailCacheLimit = 128;
  private readonly dispatchReadCacheLimit = 128;
  private readEpoch = 0;
  private readonly domainEpochs = new Map<ReadDomain, number>(ALL_READ_DOMAINS.map(domain => [domain, 0]));
  private dispatchReadEpoch = 0;
  private identityTransitions = 0;
  private readonly viewCache = new Map<string, { value: unknown; expiresAt: number }>();
  private readonly noStoreInflight = new Map<string, NoStoreInflight>();

  /** For immediate read-only paint only; query() must still reconcile it. */
  public peekView<T = unknown>(path: string): T | null {
    if (this.identityTransitions || !isViewRead(path)) return null;
    const key = `${this.sessionIdentity ?? "anonymous"}:${path}`;
    const entry = this.viewCache.get(key);
    if (!entry || entry.expiresAt <= Date.now()) { this.viewCache.delete(key); return null; }
    return structuredClone(entry.value) as T;
  }

  public constructor(options: ApiClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? "";
    this.clock = options.clock ?? new ServerClock();
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.connectivity = options.connectivity;
    this.canReachAppOrigin = options.canReachAppOrigin ?? browserCanReachAppOrigin;
    this.cacheStorage = options.cacheStorage;
  }

  public query<T>(path: string, options?: QueryOptions): Promise<T> {
    const key = `${this.sessionIdentity ?? "anonymous"}:${path}`;
    if (options?.cache === "no-store" || options?.signal) {
      if (options?.cache === "no-store" && !options?.signal && isClientDedupableRead(path)) {
        const coalesceKey = `${this.sessionIdentity ?? "anonymous"}:${path}:${queryHeaderFingerprint(options.headers)}`;
        const shared = this.noStoreInflight.get(coalesceKey);
        if (shared && shared.expiresAt > Date.now()) return shared.promise as Promise<T>;
        const promise = this.request<T>("GET", path, undefined, options);
        const expiresAt = Date.now() + NO_STORE_COALESCE_MS;
        this.noStoreInflight.set(coalesceKey, { domains: readDomains(path), expiresAt, promise });
        setTimeout(() => {
          if (this.noStoreInflight.get(coalesceKey)?.promise === promise) {
            this.noStoreInflight.delete(coalesceKey);
          }
        }, NO_STORE_COALESCE_MS);
        return promise;
      }
      return this.request<T>("GET", path, undefined, options);
    }
    const reload = options?.cache === "reload";
    if (reload) {
      // A foreground refresh must not join an older notification read. Keep
      // the last display snapshot available while this request is pending,
      // but prevent any superseded response from repopulating the caches.
      this.reloadGenerations.set(key, (this.reloadGenerations.get(key) ?? 0) + 1);
    }
    if (!reload && isSessionReportDetailRead(path) && this.reportDetailCache.has(key)) {
      const value = this.reportDetailCache.get(key);
      this.reportDetailCache.delete(key);
      this.reportDetailCache.set(key, value);
      return Promise.resolve(structuredClone(value) as T);
    }
    if (!reload && isDispatchSessionRead(path)) {
      const entry = this.dispatchReadCache.get(key);
      if (entry && entry.expiresAt > Date.now()) {
        this.dispatchReadCache.delete(key);
        this.dispatchReadCache.set(key, entry);
        return Promise.resolve(structuredClone(entry.value) as T);
      }
      this.dispatchReadCache.delete(key);
    }
    const cached = this.readCache.get(key);
    if (!reload && (isClientCacheableRead(path) || isShortLivedCacheableRead(path))) {
      if (cached && cached.expiresAt > Date.now()) {
        return Promise.resolve((isShortLivedCacheableRead(path) ? structuredClone(cached.value) : cached.value) as T);
      }
      this.readCache.delete(key);
    }
    if (!isClientDedupableRead(path)) return this.request<T>("GET", path, undefined, options);
    const pending = reload ? undefined : this.readInflight.get(key);
    if (pending) return pending.then(value => value as T);
    const epoch = this.readEpoch;
    const domains = readDomains(path);
    const domainEpochs = new Map([...domains].map(domain => [domain, this.domainEpochs.get(domain) ?? 0]));
    const dispatchEpoch = this.dispatchReadEpoch;
    const reloadGeneration = this.reloadGenerations.get(key) ?? 0;
    const request = this.request<T>("GET", path, undefined, options)
      .then(value => {
        const isLatestForKey = reloadGeneration === (this.reloadGenerations.get(key) ?? 0);
        if (isLatestForKey && isDispatchSessionRead(path) && dispatchEpoch === this.dispatchReadEpoch && !this.identityTransitions) {
          const ttlMs = /^\/api\/scan-missions\/[^/?]+\/candidates(?:\?|$)/.test(path)
            ? this.scanCandidateCacheTtlMs
            : this.dispatchReadCacheTtlMs;
          this.dispatchReadCache.delete(key);
          this.dispatchReadCache.set(key, { value: structuredClone(value), expiresAt: Date.now() + ttlMs });
          while (this.dispatchReadCache.size > this.dispatchReadCacheLimit) {
            this.dispatchReadCache.delete(this.dispatchReadCache.keys().next().value!);
          }
        }
        const domainsCurrent = [...domainEpochs].every(([domain, value]) => (this.domainEpochs.get(domain) ?? 0) === value);
        if (isLatestForKey && epoch === this.readEpoch && domainsCurrent) {
          if (isSessionReportDetailRead(path)) {
            this.reportDetailCache.delete(key);
            this.reportDetailCache.set(key, structuredClone(value));
            while (this.reportDetailCache.size > this.reportDetailCacheLimit) {
              this.reportDetailCache.delete(this.reportDetailCache.keys().next().value!);
            }
          } else if (isClientCacheableRead(path)) {
            this.readCache.set(key, { value, expiresAt: Date.now() + this.readCacheTtlMs });
          } else if (isShortLivedCacheableRead(path)) {
            this.readCache.set(key, { value: structuredClone(value), expiresAt: Date.now() + this.shortLivedReadCacheTtlMs });
          }
          while (this.readCache.size > 128) this.readCache.delete(this.readCache.keys().next().value!);
          if (isViewRead(path) && !this.identityTransitions) {
            this.viewCache.delete(key);
            this.viewCache.set(key, { value: structuredClone(value), expiresAt: Date.now() + 120_000 });
            while (this.viewCache.size > 64) this.viewCache.delete(this.viewCache.keys().next().value!);
          }
        }
        return value;
      })
      .finally(() => { if (this.readInflight.get(key) === request) this.readInflight.delete(key); });
    this.readInflight.set(key, request);
    return request;
  }

  /**
   * Read the complete fleet roster page by page. The header-based mode keeps
   * the legacy `/api/fleets` URL and array response compatible with older
   * servers and test fixtures while removing the old one-thousand-row ceiling
   * for current servers.
   */
  public async listAllFleets(): Promise<Fleet[]> {
    const fleets: Fleet[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      const payload = await this.query<unknown>("/api/fleets", {
        cache: "no-store",
        headers: {
          "X-GOFA-Fleet-Page-Size": "1000",
          ...(cursor === null ? {} : { "X-GOFA-Fleet-Page-Cursor": cursor })
        }
      });
      // Compatibility with a legacy server (and lightweight client doubles).
      if (Array.isArray(payload)) return FleetSchema.array().parse(payload);
      if (!payload || typeof payload !== "object") {
        throw new Error("舰队资料分页响应无效");
      }
      const page = payload as { items?: unknown; nextCursor?: unknown };
      fleets.push(...FleetSchema.array().parse(page.items));
      if (page.nextCursor === null) return fleets;
      if (typeof page.nextCursor !== "string" || page.nextCursor.length === 0
        || seenCursors.has(page.nextCursor)) {
        throw new Error("舰队资料分页游标无效");
      }
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }

  public async previewFleetRoute(
    fleetId: string,
    targetPlanetId: string,
    kind: FleetOrderRequest["kind"]
  ): Promise<TravelPlan> {
    const query = new URLSearchParams({ fleetId, targetPlanetId, kind });
    try {
      return TravelPlanSchema.parse(
        await this.query<unknown>(`/api/fleet-route-preview?${query}`)
      );
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status < 200 || cause.status >= 300)) throw cause;
      throw new Error("航线资料暂时无法读取，请重试");
    }
  }

  public async listFleetDispatchCandidates(
    targetPlanetId: string,
    kind: FleetOrderRequest["kind"]
  ): Promise<FleetDispatchCandidates> {
    const query = new URLSearchParams({ targetPlanetId, kind });
    return FleetDispatchCandidatesSchema.parse(
      await this.query<unknown>(`/api/fleet-dispatch-candidates?${query}`)
    );
  }

  public async createCoordinatedAttack(input: {
    targetPlanetId: string;
    combatAt: string;
  }): Promise<CoordinatedAttack> {
    return CoordinatedAttackSchema.parse(await this.command<unknown>(
      "/api/coordinated-attacks",
      { ...input, idempotencyKey: `coord-create-${globalThis.crypto.randomUUID()}` }
    ));
  }

  public async joinCoordinatedAttack(attackId: string, fleetId: string): Promise<CoordinatedAttack> {
    return CoordinatedAttackSchema.parse(await this.command<unknown>(
      `/api/coordinated-attacks/${encodeURIComponent(attackId)}/join`,
      { fleetId, idempotencyKey: `coord-join-${attackId}-${fleetId}` }
    ));
  }

  public async inviteCoordinatedAttack(attackId: string, playerId: string): Promise<CoordinatedAttack> {
    return CoordinatedAttackSchema.parse(await this.command<unknown>(
      `/api/coordinated-attacks/${encodeURIComponent(attackId)}/invites`,
      { playerId, idempotencyKey: `coord-invite-${attackId}-${playerId}` }
    ));
  }

  public async cancelCoordinatedAttack(attackId: string): Promise<CoordinatedAttack> {
    return CoordinatedAttackSchema.parse(await this.command<unknown>(
      `/api/coordinated-attacks/${encodeURIComponent(attackId)}/cancel`,
      { idempotencyKey: `coord-cancel-${attackId}` }
    ));
  }

  public command<T>(path: string, body?: unknown): Promise<T> {
    if (this.connectivity ? !this.connectivity.canWrite() : !this.canReachAppOrigin()) {
      return Promise.reject(new ApiError(0, "OFFLINE_WRITE_BLOCKED", "离线时无法下达命令"));
    }
    if (/^\/api\/reports\/delete(?:\?|$)/.test(path)) this.reportDetailCache.clear();
    const domains = commandDomains(path);
    this.invalidateDomains(...domains);
    return this.request<T>("POST", path, body).then(value => {
      // Mission report payloads include claim-dependent XP and reward context,
      // so their otherwise session-long snapshots stop being immutable here.
      if (/^\/api\/scan-missions\/[^/?]+\/claim(?:\?|$)/.test(path)) this.reportDetailCache.clear();
      return value;
    }).finally(() => {
      this.invalidateDomains(...domains);
    });
  }

  public deleteCommand<T>(path: string, body?: unknown): Promise<T> {
    if (this.connectivity ? !this.connectivity.canWrite() : !this.canReachAppOrigin()) {
      return Promise.reject(new ApiError(0, "OFFLINE_WRITE_BLOCKED", "离线时无法下达命令"));
    }
    const domains = commandDomains(path);
    this.invalidateDomains(...domains);
    return this.request<T>("DELETE", path, body).finally(() => {
      this.invalidateDomains(...domains);
    });
  }

  public putCommand<T>(path: string, body?: unknown): Promise<T> {
    if (this.connectivity ? !this.connectivity.canWrite() : !this.canReachAppOrigin()) {
      return Promise.reject(new ApiError(0, "OFFLINE_WRITE_BLOCKED", "离线时无法下达命令"));
    }
    const domains = commandDomains(path);
    this.invalidateDomains(...domains);
    return this.request<T>("PUT", path, body).finally(() => {
      this.invalidateDomains(...domains);
    });
  }

  public authenticate<T>(path: string, body?: unknown): Promise<T> {
    if (!this.canReachAppOrigin()) {
      return Promise.reject(new ApiError(0, "OFFLINE_WRITE_BLOCKED", "离线时无法下达命令"));
    }
    return this.request<T>("POST", path, body);
  }

  public transitionSessionIdentity(
    playerId: string | null,
    canCommit: () => boolean = () => true
  ): Promise<void> {
    const changing = this.sessionIdentity !== playerId || this.identityTransitions > 0 || this.identityIsolationPending;
    if (changing) {
      this.identityTransitions++;
      this.reportDetailCache.clear();
      this.invalidateDispatchReads();
      this.invalidateReads();
    }
    const transition = async () => {
      if (!canCommit() || (this.sessionIdentity === playerId && !this.identityIsolationPending)) return;
      this.identityIsolationPending = true;
      await clearAuthoritativeReadCache(this.cacheStorage);
      this.identityIsolationPending = false;
      this.invalidateReads();
      if (!canCommit()) return;
      this.sessionIdentity = playerId;
    };
    const result = this.sessionIdentityTransition.then(transition, transition).finally(() => {
      if (changing) { this.identityTransitions--; this.invalidateReads(); }
    });
    this.sessionIdentityTransition = result.catch(() => undefined);
    return result;
  }

  public invalidateReads(): void {
    this.readEpoch++;
    this.readCache.clear();
    this.readInflight.clear();
    this.reloadGenerations.clear();
    this.viewCache.clear();
    this.noStoreInflight.clear();
  }

  public invalidateDomains(...domains: ReadDomain[]): void {
    const affected = new Set(domains);
    if (affected.size === 0) return;
    for (const domain of affected) this.domainEpochs.set(domain, (this.domainEpochs.get(domain) ?? 0) + 1);
    const matches = (key: string) => [...readDomains(cacheKeyPath(key))].some(domain => affected.has(domain));
    for (const cache of [this.readCache, this.readInflight, this.reloadGenerations, this.viewCache]) {
      for (const key of cache.keys()) if (matches(key)) cache.delete(key);
    }
    if (["fleet", "planet", "scan", "mothership"].some(domain => affected.has(domain as ReadDomain))) {
      this.invalidateDispatchReads();
    }
    for (const [key, shared] of this.noStoreInflight) {
      if ([...shared.domains].some(domain => affected.has(domain))) this.noStoreInflight.delete(key);
    }
  }

  public invalidateDispatchReads(): void {
    this.dispatchReadEpoch++;
    this.dispatchReadCache.clear();
  }

  private async request<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    options?: QueryOptions
  ): Promise<T> {
    if (method !== "GET") return this.requestResponse<T>(method, path, body, options);
    // Bound both response headers and body reads. An unfinished movement read
    // otherwise holds every coalesced deadline/notification refresh forever.
    const controller = new AbortController();
    const abort = () => controller.abort();
    const callerSignal = options?.signal;
    if (callerSignal?.aborted) abort();
    else callerSignal?.addEventListener("abort", abort, { once: true });
    let timedOut = false;
    const timeout = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
    }, 20_000);
    try {
      return await this.requestResponse<T>(method, path, body, { ...options, signal: controller.signal });
    } catch (cause) {
      if (timedOut) throw new ApiError(0, "READ_TIMEOUT", "读取超时，请重试");
      throw cause;
    } finally {
      clearTimeout(timeout);
      callerSignal?.removeEventListener("abort", abort);
    }
  }

  private async requestResponse<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    options?: QueryOptions
  ): Promise<T> {
    const fetchResponse = async (): Promise<Response> => {
      try {
        return await this.fetcher(`${this.baseUrl}${withAppBase(path)}`, {
          method,
          credentials: "include",
          signal: options?.signal,
          headers: {
            "X-Requested-With": "gofa-web",
            "X-GOFA-Client": "web",
            "x-gofa-client-version": "1",
            "x-gofa-blueprint-levels": "1",
            "x-gofa-production-event": "1",
            ...(method === "GET" && /^\/api\/planets\/[^/?]+\/base(?:\?|$)/.test(path) ? {"x-gofa-trade-rate": "2", "x-gofa-lab-slots": "1"} : {}),
            ...(import.meta.env.MODE === "offline-desktop"
              ? {}
              : { "ngrok-skip-browser-warning": "1" }),
            ...options?.headers,
            ...(body === undefined ? {} : { "Content-Type": "application/json" })
          },
          body: body === undefined ? undefined : JSON.stringify(body)
        });
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
        throw new ApiError(0, "NETWORK_ERROR", "网络连接失败，请重试");
      }
    };
    const malformedResponse = (response: Response): ApiError => {
      const rawRequestId = response.headers.get("x-request-id")?.trim();
      const requestId = rawRequestId && /^[A-Za-z0-9._:-]{1,128}$/.test(rawRequestId)
        ? rawRequestId
        : undefined;
      const baseMessage = response.status >= 500 ? "服务器暂时不可用" : "服务器响应格式异常";
      return new ApiError(
        response.status,
        "UNKNOWN_ERROR",
        requestId ? `${baseMessage}（请求编号 ${requestId}）` : baseMessage,
        {
          diagnostics: {
            method,
            path: path.split("?", 1)[0]!.slice(0, 256),
            status: response.status,
            contentType: (response.headers.get("content-type") ?? "").slice(0, 256),
            ...(requestId ? { requestId } : {})
          }
        }
      );
    };

    let response!: Response;
    let payload: unknown;
    let replayedMalformedResponse: ApiError | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await fetchResponse();
      } catch (cause) {
        if (replayedMalformedResponse && cause instanceof ApiError && cause.code === "NETWORK_ERROR") {
          const requestId = replayedMalformedResponse.details?.diagnostics?.requestId;
          throw new ApiError(
            cause.status,
            cause.code,
            requestId ? `${cause.message}（前次请求编号 ${requestId}）` : cause.message,
            replayedMalformedResponse.details
          );
        }
        throw cause;
      }
      this.clock.observe(response.headers);
      if (response.status === 204) return undefined as T;
      try {
        payload = await response.json();
        break;
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
        // A successful GET may have received a truncated body through the
        // public tunnel. It is safe to replay once; writes are never replayed.
        const malformed = malformedResponse(response);
        const isLegacyUnboundedScanList = /^\/api\/scan-missions(?:\?|$)/.test(path);
        if (method === "GET" && response.ok && attempt === 0 && !options?.signal?.aborted && !isLegacyUnboundedScanList) {
          replayedMalformedResponse = malformed;
          continue;
        }
        throw malformed;
      }
    }
    if (!response.ok) {
      const errorPayload = payload && typeof payload === "object"
        ? payload as { code?: unknown; message?: unknown; required?: unknown; available?: unknown; missing?: unknown; issues?: unknown }
        : {};
      const issues = Array.isArray(errorPayload.issues)
        ? errorPayload.issues.flatMap((issue) => {
            if (!issue || typeof issue !== "object") return [];
            const value = issue as { fleetId?: unknown; code?: unknown; message?: unknown };
            return typeof value.fleetId === "string" && typeof value.code === "string" && typeof value.message === "string"
              ? [{ fleetId: value.fleetId, code: value.code, message: value.message }]
              : [];
          })
        : [];
      throw new ApiError(
        response.status,
        typeof errorPayload.code === "string" ? errorPayload.code : "UNKNOWN_ERROR",
        response.status >= 500
          ? "服务器暂时不可用"
          : typeof errorPayload.message === "string"
            ? errorPayload.message
            : `Request failed with ${response.status}`,
        Object.keys({
          ...(typeof errorPayload.required === "number" ? { required: errorPayload.required } : {}),
          ...(typeof errorPayload.available === "number" ? { available: errorPayload.available } : {}),
          ...(typeof errorPayload.missing === "number" ? { missing: errorPayload.missing } : {}),
          ...(issues.length > 0 ? { issues } : {})
        }).length > 0 ? {
          ...(typeof errorPayload.required === "number" ? { required: errorPayload.required } : {}),
          ...(typeof errorPayload.available === "number" ? { available: errorPayload.available } : {}),
          ...(typeof errorPayload.missing === "number" ? { missing: errorPayload.missing } : {}),
          ...(issues.length > 0 ? { issues } : {})
        } : undefined
      );
    }
    return payload as T;
  }
}
