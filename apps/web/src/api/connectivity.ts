export type NotificationEvent = {
  type: "report.created" | "fleet.changed" | "planet.changed" | "scan.changed" | "mothership.changed";
  entityId: string;
};

export type RefreshTarget = "session" | "server-clock" | "fleets" | "scan-missions" | "mothership" | "selected-system" | "selected-planet" | "report-count" | "resync";

export const RECONNECT_REFRESH_TARGETS: readonly RefreshTarget[] = ["resync"];

export type CoalesceRefreshOptions = {
  minIntervalMs?: number;
  now?: () => number;
};

export function coalesceRefresh(
  refresh: () => Promise<void>,
  options: CoalesceRefreshOptions = {}
): () => Promise<void> {
  const minIntervalMs = options.minIntervalMs ?? 0;
  if (!Number.isFinite(minIntervalMs) || minIntervalMs < 0) {
    throw new RangeError("minIntervalMs must be a non-negative finite number");
  }
  const now = options.now ?? Date.now;
  let pending: Promise<void> | undefined;
  let queued = false;
  let coalescingSynchronousPair = false;
  let lastStartedAt = Number.NEGATIVE_INFINITY;
  return () => {
    if (!pending) {
      coalescingSynchronousPair = true;
      queueMicrotask(() => { coalescingSynchronousPair = false; });
      pending = (async () => {
        do {
          const remaining = lastStartedAt + minIntervalMs - now();
          if (remaining > 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, remaining));
          }
          // Invalidations received while waiting are satisfied by the refresh
          // that is about to start. Only an event received during that read
          // needs another trailing pass.
          queued = false;
          lastStartedAt = now();
          await refresh();
        } while (queued);
      })().finally(() => {
        pending = undefined;
        queued = false;
      });
    } else if (!coalescingSynchronousPair) {
      queued = true;
    }
    return pending;
  };
}

type SocketEvent = { data?: string };

export type SocketLike = {
  readyState: number;
  addEventListener(type: string, listener: (event: SocketEvent) => void): void;
  close(): void;
};

type ConnectivityOptions = {
  online?: () => boolean;
  socketFactory?: (url: string) => SocketLike;
  socketUrl?: string;
  scheduleReconnect?: (callback: () => void, delayMs: number) => unknown;
  cancelReconnect?: (handle: unknown) => void;
  random?: () => number;
  visible?: () => boolean;
};

type BrowserReachabilityOptions = {
  browserOnline?: boolean;
  hostname?: string;
};

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (normalized === "localhost" || normalized.endsWith(".localhost")) return true;
  if (normalized === "::1" || normalized === "[::1]") return true;
  const octets = normalized.split(".");
  return octets.length === 4
    && octets[0] === "127"
    && octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
}

export function browserCanReachAppOrigin(options: BrowserReachabilityOptions = {}): boolean {
  const browserOnline = options.browserOnline ?? globalThis.navigator?.onLine !== false;
  const hostname = options.hostname ?? globalThis.location?.hostname ?? "";
  return isLoopbackHostname(hostname) || browserOnline;
}

export type ConnectionState = "connecting" | "online" | "offline";

export interface ConnectivityPort {
  start(): void;
  stop(): void;
  canWrite(): boolean;
  getSnapshot(): ConnectionState;
  subscribe(listener: () => void): () => void;
  onInvalidation(listener: (event: NotificationEvent) => void): () => void;
  onRefresh(listener: (target: RefreshTarget) => void): () => void;
}

function defaultSocketUrl(): string {
  const protocol = globalThis.location?.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${globalThis.location?.host ?? "localhost"}${withAppBase("/api/notifications")}`;
}

function isNotificationEvent(value: unknown): value is NotificationEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<NotificationEvent>;
  return typeof event.entityId === "string" &&
    (event.type === "report.created" || event.type === "fleet.changed"
      || event.type === "planet.changed" || event.type === "scan.changed"
      || event.type === "mothership.changed");
}

export class Connectivity implements ConnectivityPort {
  private readonly online: () => boolean;
  private readonly socketFactory: (url: string) => SocketLike;
  private readonly socketUrl: string;
  private readonly scheduleReconnect: (callback: () => void, delayMs: number) => unknown;
  private readonly cancelReconnect: (handle: unknown) => void;
  private readonly random: () => number;
  private readonly visible: () => boolean;
  private readonly invalidationListeners = new Set<(event: NotificationEvent) => void>();
  private readonly refreshListeners = new Set<(target: RefreshTarget) => void>();
  private readonly stateListeners = new Set<() => void>();
  private socket: SocketLike | null = null;
  private reconnectHandle: unknown;
  private state: ConnectionState = "offline";
  private started = false;
  private connectedOnce = false;
  private reconnectAttempt = 0;
  private readonly handleOffline = () => {
    if (!this.started || this.online()) return;
    if (this.reconnectHandle !== undefined) this.cancelReconnect(this.reconnectHandle);
    this.reconnectHandle = undefined;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.setState("offline");
  };
  private readonly handleOnline = () => {
    if (!this.started || this.socket) return;
    if (this.reconnectHandle !== undefined) this.cancelReconnect(this.reconnectHandle);
    this.reconnectHandle = undefined;
    this.connect();
  };
  private readonly handleVisibility = () => {
    if (!this.started || !this.visible() || this.socket || !this.online()) return;
    if (this.reconnectHandle !== undefined) this.cancelReconnect(this.reconnectHandle);
    this.reconnectHandle = undefined;
    this.connect();
  };

  public constructor(options: ConnectivityOptions = {}) {
    this.online = options.online ?? browserCanReachAppOrigin;
    this.socketFactory = options.socketFactory ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.socketUrl = options.socketUrl ?? defaultSocketUrl();
    this.scheduleReconnect = options.scheduleReconnect ?? ((callback, delayMs) => setTimeout(callback, delayMs));
    this.cancelReconnect = options.cancelReconnect ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.random = options.random ?? Math.random;
    this.visible = options.visible ?? (() => typeof document === "undefined" || document.visibilityState !== "hidden");
  }

  public start(): void {
    if (this.started) return;
    this.started = true;
    globalThis.addEventListener("offline", this.handleOffline);
    globalThis.addEventListener("online", this.handleOnline);
    globalThis.document?.addEventListener("visibilitychange", this.handleVisibility);
    this.connect();
  }

  public stop(): void {
    this.started = false;
    globalThis.removeEventListener("offline", this.handleOffline);
    globalThis.removeEventListener("online", this.handleOnline);
    globalThis.document?.removeEventListener("visibilitychange", this.handleVisibility);
    if (this.reconnectHandle !== undefined) this.cancelReconnect(this.reconnectHandle);
    this.reconnectHandle = undefined;
    this.socket?.close();
    this.socket = null;
    this.reconnectAttempt = 0;
    this.setState("offline");
  }

  public canWrite(): boolean {
    return this.online() && this.state === "online";
  }

  public getSnapshot = (): ConnectionState => this.state;

  public subscribe = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  public onInvalidation(listener: (event: NotificationEvent) => void): () => void {
    this.invalidationListeners.add(listener);
    return () => this.invalidationListeners.delete(listener);
  }

  public onRefresh(listener: (target: RefreshTarget) => void): () => void {
    this.refreshListeners.add(listener);
    return () => this.refreshListeners.delete(listener);
  }

  private connect(): void {
    if (!this.started || !this.online()) {
      this.setState("offline");
      return;
    }
    this.setState("connecting");
    let socket: SocketLike;
    try {
      socket = this.socketFactory(this.socketUrl);
    } catch {
      this.socket = null;
      this.setState("offline");
      this.scheduleNextReconnect();
      return;
    }
    this.socket = socket;
    socket.addEventListener("open", () => {
      if (socket !== this.socket) return;
      this.reconnectAttempt = 0;
      this.setState("online");
      if (this.connectedOnce) {
        for (const listener of this.refreshListeners) listener("resync");
      } else {
        for (const listener of this.refreshListeners) listener("session");
      }
      this.connectedOnce = true;
    });
    socket.addEventListener("message", (event) => {
      try {
        const notification: unknown = JSON.parse(event.data ?? "null");
        if (isNotificationEvent(notification)) {
          for (const listener of this.invalidationListeners) listener(notification);
        }
      } catch {
        // Ignore malformed server frames; authoritative state remains on HTTP.
      }
    });
    socket.addEventListener("close", () => {
      if (socket !== this.socket) return;
      this.socket = null;
      this.setState("offline");
      this.scheduleNextReconnect();
    });
  }

  private scheduleNextReconnect(): void {
    if (!this.started || this.reconnectHandle !== undefined) return;
    const baseDelays = [1_000, 3_000, 5_000, 10_000, 30_000] as const;
    const base = baseDelays[Math.min(this.reconnectAttempt, baseDelays.length - 1)]!;
    this.reconnectAttempt += 1;
    const jitter = 0.8 + this.random() * 0.4;
    this.reconnectHandle = this.scheduleReconnect(() => {
      this.reconnectHandle = undefined;
      this.connect();
    }, Math.round(base * jitter));
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.stateListeners) listener();
  }
}
import { withAppBase } from "../base-path.js";
