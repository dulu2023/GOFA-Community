import { randomUUID } from "node:crypto";
import { z } from "zod";
import { and, asc, desc, eq, inArray, isNull, lte, or } from "drizzle-orm";
import {
  allianceInboxVisibleTo,
  fleetOrders,
  fleets,
  isReportParticipant,
  outboxEvents,
  planets,
  playtestAuthHandles,
  reportParticipants,
  reports,
  scanMissions,
  type Database
} from "@gofa/persistence";
import websocket from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import { readSignedSessionToken, resolvePlayerId } from "./auth.js";
import type { AuthMode } from "./auth.js";

const NotificationEventSchema = z.object({
  type: z.enum(["report.created", "fleet.changed", "planet.changed", "scan.changed", "mothership.changed"]),
  entityId: z.string().min(1)
});

export type NotificationEvent = z.infer<typeof NotificationEventSchema>;

type NotificationSocket = {
  readyState: number;
  send(data: string): void;
  close?(code?: number, reason?: string): void;
  on(event: "close", listener: () => void): void;
};

export class NotificationHub {
  private readonly sockets = new Map<NotificationSocket, {
    playerId: string;
    authorize(): Promise<boolean>;
    selector?: string;
  }>();

  public constructor(private readonly options: { db: Database; now?: () => Date }) {}

  public add(
    playerId: string,
    socket: NotificationSocket,
    authorize: () => Promise<boolean> = async () => true,
    selector?: string
  ): void {
    this.sockets.set(socket, { playerId, authorize, ...(selector ? { selector } : {}) });
    socket.on("close", () => this.sockets.delete(socket));
  }

  public disconnectPlayer(playerId: string): void {
    for (const [socket, connected] of this.sockets) {
      if (connected.playerId !== playerId) continue;
      this.sockets.delete(socket);
      socket.close?.(1008, "Authentication revoked");
    }
  }

  public async publish(event: NotificationEvent): Promise<void> {
    await this.publishBatch([event]);
  }

  public async publishBatch(events: readonly NotificationEvent[]): Promise<void> {
    if (events.length === 0) return;
    const active = [...this.sockets].filter(([socket]) => socket.readyState === 1);
    const selectors = [...new Set(active.flatMap(([, connected]) =>
      connected.selector ? [connected.selector] : []
    ))];
    const handleRows = selectors.length === 0 ? [] : await this.options.db.orm.select({
      selector: playtestAuthHandles.selector,
      state: playtestAuthHandles.state,
      playerId: playtestAuthHandles.playerId,
      expiresAt: playtestAuthHandles.expiresAt
    }).from(playtestAuthHandles).where(inArray(playtestAuthHandles.selector, selectors));
    const validHandles = new Map(handleRows.map((handle) => [handle.selector, handle]));
    const now = (this.options.now ?? (() => new Date()))();
    const authorized = await Promise.all(active.map(async ([socket, connected]) => {
      const handle = connected.selector ? validHandles.get(connected.selector) : undefined;
      const allowed = connected.selector
        ? handle?.state === "authenticated"
          && handle.playerId === connected.playerId
          && handle.expiresAt > now
        : await connected.authorize();
      return { socket, connected, allowed };
    }));
    const connectedSockets = authorized.flatMap(({ socket, connected, allowed }) => {
      if (!allowed) {
        this.sockets.delete(socket);
        socket.close?.(1008, "Authentication revoked");
        return [];
      }
      return [{ socket, playerId: connected.playerId }];
    });
    if (connectedSockets.length === 0) return;

    const recipients = await resolveNotificationRecipients(this.options.db, events);
    for (let index = 0; index < events.length; index += 1) {
      const frame = JSON.stringify(events[index]);
      const allowedPlayerIds = recipients[index]!;
      for (const connected of connectedSockets) {
        if (allowedPlayerIds.has(connected.playerId)) connected.socket.send(frame);
      }
    }
  }
}

async function resolveNotificationRecipients(
  db: Database,
  events: readonly NotificationEvent[]
): Promise<Set<string>[]> {
  const reportIds = [...new Set(events
    .filter((event) => event.type === "report.created")
    .map((event) => event.entityId))];
  const fleetIds = [...new Set(events
    .filter((event) => event.type === "fleet.changed")
    .map((event) => event.entityId))];
  const planetIds = [...new Set(events
    .filter((event) => event.type === "planet.changed")
    .map((event) => event.entityId))];
  const scanIds = [...new Set(events
    .filter((event) => event.type === "scan.changed")
    .map((event) => event.entityId))];

  const [reportRows, fleetRows, planetRows, scanRows] = await Promise.all([
    reportIds.length === 0
      ? Promise.resolve([])
      : db.orm.select({
          reportId: reportParticipants.reportId,
          playerId: reportParticipants.playerId
        }).from(reportParticipants)
          .innerJoin(reports, eq(reports.id, reportParticipants.reportId))
          .where(and(
            inArray(reportParticipants.reportId, reportIds),
            isNull(reportParticipants.deletedAt),
            allianceInboxVisibleTo(reportParticipants.playerId)
          )),
    fleetIds.length === 0
      ? Promise.resolve([])
      : db.orm.select({
          fleetId: fleets.id,
          ownerId: fleets.ownerId,
          targetOwnerId: planets.ownerId,
          submittedAt: fleetOrders.submittedAt
        }).from(fleets)
          .leftJoin(
            fleetOrders,
            and(
              eq(fleetOrders.fleetId, fleets.id),
              inArray(fleetOrders.status, ["scheduled", "resolving"])
            )
          )
          .leftJoin(planets, eq(planets.id, fleetOrders.targetPlanetId))
          .where(inArray(fleets.id, fleetIds))
          .orderBy(asc(fleets.id), desc(fleetOrders.submittedAt)),
    planetIds.length === 0
      ? Promise.resolve([])
      : db.orm.select({ id: planets.id, ownerId: planets.ownerId })
          .from(planets)
          .where(inArray(planets.id, planetIds)),
    scanIds.length === 0
      ? Promise.resolve([])
      : db.orm.select({ id: scanMissions.id, actorId: scanMissions.actorId })
          .from(scanMissions)
          .where(inArray(scanMissions.id, scanIds))
  ]);

  const reportRecipients = new Map<string, Set<string>>();
  for (const row of reportRows) {
    const recipients = reportRecipients.get(row.reportId) ?? new Set<string>();
    recipients.add(row.playerId);
    reportRecipients.set(row.reportId, recipients);
  }
  const fleetRecipients = new Map<string, Set<string>>();
  for (const row of fleetRows) {
    if (fleetRecipients.has(row.fleetId)) continue;
    const recipients = new Set<string>([row.ownerId]);
    if (row.targetOwnerId) recipients.add(row.targetOwnerId);
    fleetRecipients.set(row.fleetId, recipients);
  }
  const planetOwners = new Map(planetRows.map((row) => [row.id, row.ownerId]));
  const scanOwners = new Map(scanRows.map((row) => [row.id, row.actorId]));

  return events.map((event) => {
    if (event.type === "mothership.changed") return new Set([event.entityId]);
    if (event.type === "report.created") return reportRecipients.get(event.entityId) ?? new Set();
    if (event.type === "fleet.changed") return fleetRecipients.get(event.entityId) ?? new Set();
    if (event.type === "scan.changed") {
      const ownerId = scanOwners.get(event.entityId);
      return ownerId ? new Set([ownerId]) : new Set();
    }
    const ownerId = planetOwners.get(event.entityId);
    return ownerId ? new Set([ownerId]) : new Set();
  });
}

export async function canReceiveNotification(
  db: Database,
  playerId: string,
  event: NotificationEvent
): Promise<boolean> {
  if (event.type === "mothership.changed") {
    return event.entityId === playerId;
  }
  if (event.type === "report.created") {
    return isReportParticipant(db, event.entityId, playerId);
  }
  if (event.type === "fleet.changed") {
    const [visibility] = await db.orm
      .select({
        ownerId: fleets.ownerId,
        targetOwnerId: planets.ownerId
      })
      .from(fleets)
      .leftJoin(
        fleetOrders,
        and(
          eq(fleetOrders.fleetId, fleets.id),
          inArray(fleetOrders.status, ["scheduled", "resolving"])
        )
      )
      .leftJoin(planets, eq(planets.id, fleetOrders.targetPlanetId))
      .where(eq(fleets.id, event.entityId))
      .orderBy(desc(fleetOrders.submittedAt))
      .limit(1);
    return visibility?.ownerId === playerId || visibility?.targetOwnerId === playerId;
  }
  if (event.type === "scan.changed") {
    const [mission] = await db.orm.select({ actorId: scanMissions.actorId })
      .from(scanMissions)
      .where(eq(scanMissions.id, event.entityId));
    return mission?.actorId === playerId;
  }

  const [planet] = await db.orm
    .select({ ownerId: planets.ownerId })
    .from(planets)
    .where(eq(planets.id, event.entityId));
  return planet?.ownerId === playerId;
}

export async function authorizePlaytestNotificationHandle(
  db: Database,
  selector: string,
  playerId: string,
  now: Date = new Date()
): Promise<boolean> {
  const [handle] = await db.orm.select({
    state: playtestAuthHandles.state,
    playerId: playtestAuthHandles.playerId,
    expiresAt: playtestAuthHandles.expiresAt
  }).from(playtestAuthHandles).where(eq(playtestAuthHandles.selector, selector));
  return handle?.state === "authenticated"
    && handle.playerId === playerId
    && handle.expiresAt > now;
}

export function catchNotificationDrainFailure(
  drain: () => Promise<void>,
  onError: (cause: unknown) => void
): () => Promise<void> {
  return async () => {
    try {
      await drain();
    } catch (cause) {
      onError(cause);
    }
  };
}

export async function drainOutboxNotifications(input: {
  db: Database;
  publish(event: NotificationEvent): void | Promise<void>;
  publishBatch?(events: readonly NotificationEvent[]): void | Promise<void>;
  now: Date;
  limit?: number;
  claimLeaseMs?: number;
}): Promise<number> {
  const claimToken = randomUUID();
  const claimExpiredAt = new Date(input.now.getTime() - (input.claimLeaseMs ?? 60_000));
  const claimed = await input.db.orm.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(outboxEvents)
      .where(and(
        isNull(outboxEvents.publishedAt),
        or(isNull(outboxEvents.claimedAt), lte(outboxEvents.claimedAt, claimExpiredAt))
      ))
      .orderBy(asc(outboxEvents.createdAt), asc(outboxEvents.id))
      .limit(input.limit ?? 100)
      .for("update", { skipLocked: true });
    if (rows.length === 0) return { rows, notifications: [] };

    // Validate the complete batch before emitting anything. Otherwise one
    // unsupported row after valid rows rolls the transaction back after some
    // sockets already received notifications, and the next drain duplicates
    // those earlier messages.
    const notificationsByEntity = new Map<string, NotificationEvent>();
    for (const row of rows) {
      if (row.type === "battle.snapshot") continue;
      const notification = NotificationEventSchema.parse({
        type: row.type,
        entityId: row.entityId
      });
      notificationsByEntity.set(`${notification.type}\u0000${notification.entityId}`, notification);
    }
    await tx.update(outboxEvents).set({ claimToken, claimedAt: input.now })
      .where(inArray(outboxEvents.id, rows.map((row) => row.id)));
    return { rows, notifications: [...notificationsByEntity.values()] };
  });
  if (claimed.rows.length === 0) return 0;

  try {
    if (input.publishBatch) {
      await input.publishBatch(claimed.notifications);
    } else {
      for (const notification of claimed.notifications) {
        await input.publish(notification);
      }
    }
  } catch (cause) {
    await input.db.orm.update(outboxEvents)
      .set({ claimToken: null, claimedAt: null })
      .where(and(
        eq(outboxEvents.claimToken, claimToken),
        inArray(outboxEvents.id, claimed.rows.map((row) => row.id))
      ));
    throw cause;
  }
  await input.db.orm.update(outboxEvents)
    .set({ publishedAt: input.now, claimToken: null, claimedAt: null })
    .where(and(
      eq(outboxEvents.claimToken, claimToken),
      inArray(outboxEvents.id, claimed.rows.map((row) => row.id))
    ));
  return claimed.rows.length;
}

export function registerNotifications(app: FastifyInstance, options: {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  publicOrigins: ReadonlySet<string>;
  pollIntervalMs: number | false;
  invalidateReads?: (events: readonly NotificationEvent[]) => void;
}): NotificationHub {
  const hub = new NotificationHub({ db: options.db });
  app.register(websocket);
  app.after(() => {
    app.get("/api/notifications", { websocket: true }, async (socket, request) => {
      if ((options.authMode === "playtest" || options.authMode === "offline-desktop")
        && (typeof request.headers.origin !== "string"
          || !options.publicOrigins.has(request.headers.origin))) {
        socket.close(1008, "Origin rejected");
        return;
      }
      const playerId = await resolvePlayerId(request, options);
      if (!playerId) {
        socket.close(1008, "Authentication required");
        return;
      }
      if (options.authMode !== "playtest") {
        hub.add(playerId, socket);
        return;
      }
      const handleToken = readSignedSessionToken(request, options.nodeEnv);
      const selector = handleToken ? /^([A-Za-z0-9_-]{22})\./.exec(handleToken)?.[1] : undefined;
      if (!selector) {
        socket.close(1008, "Authentication required");
        return;
      }
      hub.add(playerId, socket, () => authorizePlaytestNotificationHandle(
        options.db,
        selector,
        playerId
      ), selector);
    });
  });

  let timer: ReturnType<typeof setInterval> | undefined;
  let draining = false;
  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      await drainOutboxNotifications({
        db: options.db,
        now: new Date(),
        publish: (event) => {
          options.invalidateReads?.([event]);
          return hub.publish(event);
        },
        publishBatch: (events) => {
          if (events.length > 0) options.invalidateReads?.(events);
          return hub.publishBatch(events);
        }
      });
    } finally {
      draining = false;
    }
  };
  const drainSafely = catchNotificationDrainFailure(drain, (cause) => {
    app.log.error(cause, "notification outbox drain failed");
  });
  let inFlightDrain: Promise<void> | undefined;
  let closing = false;
  const startDrain = (): void => {
    if (closing || inFlightDrain) return;
    inFlightDrain = drainSafely().finally(() => { inFlightDrain = undefined; });
  };

  app.addHook("onReady", async () => {
    if (options.pollIntervalMs === false) return;
    startDrain();
    timer = setInterval(startDrain, options.pollIntervalMs);
  });
  app.addHook("onClose", async () => {
    closing = true;
    if (timer) clearInterval(timer);
    await inFlightDrain;
  });
  return hub;
}
