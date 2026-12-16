import {Fragment,useCallback,useEffect,useMemo,useRef,useState,type ReactNode} from "react";
import {ApiClient,ApiError} from "../../api/client.js";
import {Connectivity,coalesceRefresh,type ConnectivityPort} from "../../api/connectivity.js";
import {GameBootLoader} from "../../components/GameBootLoader.js";
import {PlaytestEntry,type PlaytestSession} from "./PlaytestEntry.js";

type Session=PlaytestSession;
type SessionState={kind:"loading"}|{kind:"authRequired"}|{kind:"unavailable"}|{kind:"recoverySetup";session:Session}|{kind:"ready";session:Session};
const SESSION_REQUEST_TIMEOUT_MS=10_000;

// Shared authentication and identity isolation, independent of either game UI.
export type AuthenticatedExperienceProps = { client: ApiClient; connectivity: ConnectivityPort; session: PlaytestSession; refreshSession(): Promise<void>; logout?():Promise<void> };

export function SessionBoundary({ children }: { children(props: AuthenticatedExperienceProps): ReactNode }) {
  const connectivity = useMemo(() => new Connectivity(), []);
  const client = useMemo(() => new ApiClient({ connectivity }), [connectivity]);
  const [sessionState, setSessionState] = useState<SessionState>({ kind: "loading" });
  const session = sessionState.kind === "ready" ? sessionState.session : null;
  const sessionPlayerId = session?.player.id ?? null;
  const sessionIdentity = useRef<string | null>(null);
  const sessionRefreshGeneration = useRef(0);
  const sessionRequestAbort = useRef<AbortController | null>(null);
  const credentialAcknowledgementPending = useRef(false);
  const recoveryIsolation = useRef<Promise<void> | null>(null);
  const recoveryIsolationFailure = useRef<{ cause: unknown } | null>(null);

  const transitionSession = useCallback(async (next: SessionState, generation: number) => {
    if (sessionRefreshGeneration.current !== generation) return;
    const failClosed = next.kind !== "ready";
    if (next.kind === "authRequired") {
      recoveryIsolation.current = null;
      recoveryIsolationFailure.current = null;
      credentialAcknowledgementPending.current = false;
    }
    if (failClosed) setSessionState(next);
    const nextIdentity = next.kind === "ready" ? next.session.player.id : null;
    // ApiClient also remembers failed isolation. A matching React identity
    // alone must not bypass a cleanup barrier after a failed same-user login.
    {
      try {
        await client.transitionSessionIdentity(
          nextIdentity,
          () => sessionRefreshGeneration.current === generation
        );
      } catch (cause) {
        if (!failClosed) throw cause;
        console.error(cause);
        return;
      }
      if (sessionRefreshGeneration.current !== generation) return;
      sessionIdentity.current = nextIdentity;
    }
    if (!failClosed) setSessionState(next);
  }, [client]);

  const refreshSession = useCallback(async () => {
    if (credentialAcknowledgementPending.current) return;
    const viewerId = sessionIdentity.current;
    const generation = ++sessionRefreshGeneration.current;
    sessionRequestAbort.current?.abort();
    const controller = new AbortController();
    sessionRequestAbort.current = controller;
    let timedOut = false;
    let timeoutId: ReturnType<typeof globalThis.setTimeout> | undefined;
    const clearSessionTimeout = () => {
      if (timeoutId !== undefined) {
        globalThis.clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };
    controller.signal.addEventListener("abort", clearSessionTimeout, { once: true });
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = globalThis.setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new ApiError(0, "SESSION_TIMEOUT", "会话连接超时"));
      }, SESSION_REQUEST_TIMEOUT_MS);
    });
    try {
      const next = await Promise.race([
        client.query<Session>("/api/session", { signal: controller.signal }),
        timeout
      ]);
      if (sessionRefreshGeneration.current !== generation || sessionIdentity.current !== viewerId) return;
      if (next.passwordConfigured === false) {
        credentialAcknowledgementPending.current = true;
        // Fail closed before waiting on cache isolation: the old HUD must not remain visible.
        setSessionState({ kind: "recoverySetup", session: next });
        const isolation = client.transitionSessionIdentity(
          null,
          () => sessionRefreshGeneration.current === generation
        );
        recoveryIsolation.current = isolation;
        recoveryIsolationFailure.current = null;
        try {
          await isolation;
          if (sessionRefreshGeneration.current !== generation) return;
          sessionIdentity.current = null;
        } catch (isolationError) {
          const ownsBarrier = recoveryIsolation.current === isolation;
          if (ownsBarrier) {
            recoveryIsolation.current = null;
            recoveryIsolationFailure.current = { cause: isolationError };
          }
          if (!ownsBarrier || (!credentialAcknowledgementPending.current
            && sessionRefreshGeneration.current !== generation)) return;
          credentialAcknowledgementPending.current = false;
          setSessionState({ kind: "unavailable" });
          console.error(isolationError);
        }
      } else {
        await transitionSession({ kind: "ready", session: next }, generation);
      }
    } catch (cause) {
      if (controller.signal.aborted && !timedOut) return;
      if (sessionRefreshGeneration.current !== generation || sessionIdentity.current !== viewerId) return;
      const authRequired = cause instanceof ApiError
        && cause.status === 401
        && cause.code === "AUTH_REQUIRED";
      await transitionSession({ kind: authRequired ? "authRequired" : "unavailable" }, generation);
      if (!timedOut && !authRequired && !(cause instanceof ApiError && cause.status === 401)) {
        console.error(cause);
      }
    } finally {
      clearSessionTimeout();
      if (sessionRequestAbort.current === controller) sessionRequestAbort.current = null;
    }
  }, [client, transitionSession]);
  const refreshSessionOnce = useMemo(() => coalesceRefresh(refreshSession), [refreshSession]);

  const invalidateSessionRequest = useCallback(() => {
    credentialAcknowledgementPending.current = true;
    sessionRefreshGeneration.current += 1;
    sessionRequestAbort.current?.abort();
    sessionRequestAbort.current = null;
  }, []);

  const resetSessionFlow = useCallback(() => {
    credentialAcknowledgementPending.current = false;
    sessionRequestAbort.current?.abort();
    sessionRequestAbort.current = null;
    void refreshSession();
  }, [refreshSession]);

  const enterAuthenticatedSession = useCallback(async (authenticatedSession: PlaytestSession) => {
    if (authenticatedSession.passwordConfigured === false) {
      throw new Error("Password setup must be completed before entering the HUD");
    }
    const generation = ++sessionRefreshGeneration.current;
    sessionRequestAbort.current?.abort();
    sessionRequestAbort.current = null;
    if (recoveryIsolationFailure.current) {
      credentialAcknowledgementPending.current = false;
      setSessionState({ kind: "unavailable" });
      throw recoveryIsolationFailure.current.cause;
    }
    const isolation = recoveryIsolation.current;
    if (isolation) {
      try {
        await isolation;
      } catch (cause) {
        if (recoveryIsolation.current === isolation) {
          recoveryIsolation.current = null;
          recoveryIsolationFailure.current = { cause };
          credentialAcknowledgementPending.current = false;
          setSessionState({ kind: "unavailable" });
        }
        throw cause;
      }
    }
    await client.transitionSessionIdentity(
      authenticatedSession.player.id,
      () => sessionRefreshGeneration.current === generation
    );
    if (sessionRefreshGeneration.current !== generation) return;
    sessionIdentity.current = authenticatedSession.player.id;
    credentialAcknowledgementPending.current = false;
    setSessionState({ kind: "ready", session: authenticatedSession });
  }, [client]);

  const switchPlaytestAccount = useCallback(async () => {
    const generation = ++sessionRefreshGeneration.current;
    sessionRequestAbort.current?.abort();
    sessionRequestAbort.current = null;
    await client.authenticate<void>("/api/logout");
    if (sessionRefreshGeneration.current !== generation) return;
    // The server has revoked this identity. Immediately remove private UI and
    // stop its subscriptions, even when browser cache cleanup is unavailable.
    credentialAcknowledgementPending.current = true;
    setSessionState({ kind: "loading" });
    try {
    await client.transitionSessionIdentity(
      null,
      () => sessionRefreshGeneration.current === generation
    );
    } catch (cause) {
      if (sessionRefreshGeneration.current === generation) {
        credentialAcknowledgementPending.current = false;
        setSessionState({ kind: "authRequired" });
      }
      // Entering any subsequent identity still retries the isolation barrier.
      throw cause;
    }
    if (sessionRefreshGeneration.current !== generation) return;
    sessionIdentity.current = null;
    credentialAcknowledgementPending.current = false;
    recoveryIsolation.current = null;
    recoveryIsolationFailure.current = null;
    setSessionState({ kind: "authRequired" });
  }, [client]);

  useEffect(() => () => {
    sessionRefreshGeneration.current += 1;
    sessionRequestAbort.current?.abort();
  }, []);

  useEffect(() => {
    if (sessionPlayerId === null) return;
    connectivity.start();
    return () => connectivity.stop();
  }, [connectivity, sessionPlayerId]);

  // Warm the immutable/topology reads while the boot screen is still visible.
  // ApiClient deduplicates these requests and keeps them identity-scoped; live
  // economy, reports and command responses intentionally remain uncached.
  useEffect(() => {
    if (sessionPlayerId === null) return;
    let cancelled = false;
    const warm = async () => {
      await Promise.allSettled([
        client.query<unknown>("/api/sector/static"),
        client.query<unknown>("/api/sector/dynamic"),
        client.query<unknown>("/api/galaxy-map"),
        client.query<unknown>("/api/fleets"),
        client.query<unknown>("/api/fleet-groups"),
        client.query<unknown>("/api/fleet-avoidance"),
        client.query<unknown>("/api/planet-overview?includeForces=1&includeWork=1"),
        client.query<unknown>("/api/fleet-movements"),
        client.query<unknown>("/api/reports?category=battle&includeBattleResult=1"),
        client.query<unknown>("/api/reports?category=mission")
      ]);
      if (cancelled) return;
    };
    void warm();
    return () => { cancelled = true; };
  }, [client, sessionPlayerId]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => connectivity.onRefresh((target) => {
    if (target === "session" || target === "server-clock" || target === "resync") void refreshSessionOnce();
  }), [connectivity, refreshSessionOnce]);

  useEffect(() => {
    if (sessionState.kind !== "unavailable") return;
    const retry = () => { void refreshSessionOnce(); };
    const retryTimer = globalThis.setInterval(retry, 3_000);
    globalThis.addEventListener("online", retry);
    return () => {
      globalThis.clearInterval(retryTimer);
      globalThis.removeEventListener("online", retry);
    };
  }, [refreshSessionOnce, sessionState.kind]);

  if (sessionState.kind === "loading") {
    return <GameBootLoader />;
  }
  if (sessionState.kind === "authRequired") {
    return <PlaytestEntry
      client={client}
      onFlowStarted={invalidateSessionRequest}
      onFlowReset={resetSessionFlow}
      onAuthenticated={enterAuthenticatedSession}
    />;
  }
  if (sessionState.kind === "recoverySetup") {
    return <PlaytestEntry
      key="recovery-setup"
      client={client}
      initialSetup={sessionState.session}
      onFlowStarted={invalidateSessionRequest}
      onFlowReset={resetSessionFlow}
      onAuthenticated={enterAuthenticatedSession}
      onSwitchAccount={switchPlaytestAccount}
    />;
  }
  if (!session) {
    return <GameBootLoader label="正在重新连接银河资料" ariaLabel="正在重新连接" />;
  }

  return <Fragment key={session.player.id}>{children({client,connectivity,session,refreshSession,logout:switchPlaytestAccount})}</Fragment>;
}
