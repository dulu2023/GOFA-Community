import { mothershipRules } from "@gofa/content/mothership-rules";
import { sliceAccelerationRules } from "@gofa/content/acceleration-rules";
import {
  MothershipDockRequestSchema,
  MothershipJumpRequestSchema,
  MothershipBlueprintAccelerateRequestSchema,
  MothershipBlueprintCancelRequestSchema,
  MothershipBlueprintStartRequestSchema,
  MothershipPostureRequestSchema,
  MothershipPrivateSnapshotSchema,
  MothershipRefitAccelerateRequestSchema,
  MothershipRefitCancelRequestSchema,
  MothershipRefitStartRequestSchema,
  MothershipSimpleCommandRequestSchema,
  type MothershipPrivateSnapshot
} from "@gofa/contracts";
import {
  accelerateMothershipBlueprintResearch,
  accelerateMothershipRefit,
  cancelMothershipBlueprintResearch,
  cancelMothershipRefit,
  cancelMothershipRecoveryProtection,
  cancelMothershipShieldPreparation,
  claimMothershipBlueprint,
  claimMothershipRefit,
  confirmMothershipRecovery,
  dockFleetInHarbor,
  DevelopmentJobClaimError,
  jumpMothershipToPlanet,
  MothershipCommandError,
  MothershipRecoveryError,
  prepareMothershipShield,
  readMothershipSnapshot,
  requestMothershipPosture,
  startMothershipBlueprintResearch,
  startMothershipRefit,
  stopMothershipShield,
  undockFleetFromHarbor,
  type Database
} from "@gofa/persistence";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { resolvePlayerId, type AuthMode } from "../auth.js";
import { startCommandAudit, type AuditLogger } from "../observability.js";

type RouteOptions = {
  db: Database;
  authMode: AuthMode;
  nodeEnv: string;
  now(): Date;
  auditLogger: AuditLogger;
};

type CommandFailure = MothershipCommandError | MothershipRecoveryError;

const IdempotencyRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128)
}).strict();

async function requirePlayerId(
  request: FastifyRequest,
  reply: FastifyReply,
  options: RouteOptions
): Promise<string | null> {
  const playerId = await resolvePlayerId(request, options);
  if (!playerId) {
    void reply.code(401).send({ code: "AUTH_REQUIRED", retryable: false });
    return null;
  }
  return playerId;
}

function bodyString(body: unknown, key: string): string {
  if (!body || typeof body !== "object") return "unknown";
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : "unknown";
}

function isCommandFailure(cause: unknown): cause is CommandFailure {
  return cause instanceof MothershipCommandError || cause instanceof MothershipRecoveryError;
}

function sendCommandFailure(reply: FastifyReply, cause: CommandFailure) {
  return reply.code(cause.statusCode).send({ code: cause.code, retryable: cause.retryable });
}

function sendInvalidRequest(reply: FastifyReply) {
  return reply.code(400).send({ code: "INVALID_REQUEST", retryable: false });
}

async function parseOwnerSnapshot(
  options: RouteOptions,
  actorId: string
): Promise<MothershipPrivateSnapshot> {
  return MothershipPrivateSnapshotSchema.parse(await readMothershipSnapshot(options.db, {
    actorId,
    now: options.now()
  }));
}

function registerCommand<TSchema extends z.ZodType, TResult extends {
  snapshot?: MothershipPrivateSnapshot;
  replayed: boolean;
}>(
  app: FastifyInstance,
  options: RouteOptions,
  input: {
    path: string;
    commandType: string;
    ruleVersion?: string;
    schema: TSchema;
    entityId(body: z.output<TSchema>, actorId: string): string;
    run(actorId: string, body: z.output<TSchema>): Promise<TResult>;
  }
): void {
  app.post(input.path, async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    const parsed = input.schema.safeParse(request.body);
    const audit = startCommandAudit(options.auditLogger, {
      requestId: String(request.id),
      actorId: actorId ?? "anonymous",
      commandType: input.commandType,
      entityId: actorId && parsed.success ? input.entityId(parsed.data, actorId) : "unknown",
      idempotencyKey: bodyString(request.body, "idempotencyKey"),
      ruleVersion: input.ruleVersion ?? mothershipRules.ruleVersion
    });
    if (!actorId) {
      audit.finish("rejected:AUTH_REQUIRED");
      return reply;
    }
    if (!parsed.success) {
      audit.finish("rejected:INVALID_REQUEST");
      return sendInvalidRequest(reply);
    }
    try {
      const result = await input.run(actorId, parsed.data);
      const snapshot = result.snapshot ?? await parseOwnerSnapshot(options, actorId);
      audit.finish(result.replayed ? "replayed" : "accepted");
      return reply.code(result.replayed ? 200 : 201)
        .send(MothershipPrivateSnapshotSchema.parse(snapshot));
    } catch (cause) {
      if (isCommandFailure(cause)) {
        audit.finish(`rejected:${cause.code}`);
        return sendCommandFailure(reply, cause);
      }
      audit.finish(cause instanceof Error ? `failed:${cause.name}` : "failed:unknown");
      throw cause;
    }
  });
}

export function registerMothershipRoutes(app: FastifyInstance, options: RouteOptions): void {
  app.get("/api/mothership", async (request, reply) => {
    const actorId = await requirePlayerId(request, reply, options);
    if (!actorId) return reply;
    try {
      return await parseOwnerSnapshot(options, actorId);
    } catch (cause) {
      if (isCommandFailure(cause)) return sendCommandFailure(reply, cause);
      throw cause;
    }
  });

  registerCommand(app, options, {
    path: "/api/mothership/harbor/dock",
    commandType: "mothership.dock",
    schema: MothershipDockRequestSchema,
    entityId: (body) => body.fleetId,
    run: (actorId, body) => dockFleetInHarbor(options.db, {
      actorId,
      ...body,
      now: options.now()
    })
  });

  const registerClaimRoute = (
    path: string,
    claim: typeof claimMothershipRefit | typeof claimMothershipBlueprint
  ) => {
    app.post<{ Params: { jobId: string } }>(path, async (request, reply) => {
      const actorId = await requirePlayerId(request, reply, options);
      if (!actorId) return reply;
      const parsed = IdempotencyRequestSchema.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply);
      try {
        return reply.send(await claim(options.db, {
          actorId,
          jobId: request.params.jobId,
          claimedAt: options.now(),
          idempotencyKey: parsed.data.idempotencyKey
        }));
      } catch (cause) {
        if (cause instanceof DevelopmentJobClaimError) {
          return reply.code(409).send({ code: cause.code, retryable: false });
        }
        throw cause;
      }
    });
  };
  registerClaimRoute("/api/mothership/refit-jobs/:jobId/claim", claimMothershipRefit);
  registerClaimRoute("/api/mothership/blueprint-jobs/:jobId/claim", claimMothershipBlueprint);
  registerCommand(app, options, {
    path: "/api/mothership/harbor/undock",
    commandType: "mothership.undock",
    schema: MothershipDockRequestSchema,
    entityId: (body) => body.fleetId,
    run: (actorId, body) => undockFleetFromHarbor(options.db, {
      actorId,
      ...body,
      now: options.now()
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/harbor/posture",
    commandType: "mothership.posture",
    schema: MothershipPostureRequestSchema,
    entityId: (_body, actorId) => actorId,
    run: (actorId, body) => requestMothershipPosture(options.db, {
      actorId,
      ...body,
      now: options.now()
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/jump",
    commandType: "mothership.jump",
    schema: MothershipJumpRequestSchema,
    entityId: (body) => body.destinationPlanetId,
    run: (actorId, body) => jumpMothershipToPlanet(options.db, {
      actorId,
      ...body,
      now: options.now()
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/refit/start",
    commandType: "mothership.refit.start",
    schema: MothershipRefitStartRequestSchema,
    entityId: (_body, actorId) => actorId,
    run: (actorId, body) => startMothershipRefit(options.db, {
      actorId,
      ...body,
      submittedAt: options.now()
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/refit/cancel",
    commandType: "mothership.refit.cancel",
    schema: MothershipRefitCancelRequestSchema,
    entityId: (body) => body.jobId,
    run: (actorId, body) => cancelMothershipRefit(options.db, {
      actorId,
      ...body,
      cancelledAt: options.now()
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/refit/accelerate",
    commandType: "mothership.refit.accelerate",
    ruleVersion: sliceAccelerationRules.ruleVersion,
    schema: MothershipRefitAccelerateRequestSchema,
    entityId: (body) => body.jobId,
    run: (actorId, body) => accelerateMothershipRefit(options.db, {
      actorId,
      ...body,
      acceleratedAt: options.now()
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/blueprints/start",
    commandType: "mothership.blueprints.start",
    schema: MothershipBlueprintStartRequestSchema,
    entityId: (_body, actorId) => actorId,
    run: (actorId, body) => startMothershipBlueprintResearch(options.db, {
      actorId,
      ...body,
      submittedAt: options.now()
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/blueprints/cancel",
    commandType: "mothership.blueprints.cancel",
    schema: MothershipBlueprintCancelRequestSchema,
    entityId: (body) => body.jobId,
    run: (actorId, body) => cancelMothershipBlueprintResearch(options.db, {
      actorId,
      ...body,
      cancelledAt: options.now()
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/blueprints/accelerate",
    commandType: "mothership.blueprints.accelerate",
    ruleVersion: sliceAccelerationRules.ruleVersion,
    schema: MothershipBlueprintAccelerateRequestSchema,
    entityId: (body) => body.jobId,
    run: (actorId, body) => accelerateMothershipBlueprintResearch(options.db, {
      actorId,
      ...body,
      acceleratedAt: options.now()
    })
  });

  const simpleCommands = [
    {
      path: "/api/mothership/shield/prepare",
      commandType: "mothership.shield.prepare",
      run: prepareMothershipShield
    },
    {
      path: "/api/mothership/shield/cancel-preparation",
      commandType: "mothership.shield.cancel",
      run: cancelMothershipShieldPreparation
    },
    {
      path: "/api/mothership/shield/stop",
      commandType: "mothership.shield.stop",
      run: stopMothershipShield
    }
  ] as const;
  for (const command of simpleCommands) {
    registerCommand(app, options, {
      path: command.path,
      commandType: command.commandType,
      schema: MothershipSimpleCommandRequestSchema,
      entityId: (_body, actorId) => actorId,
      run: (actorId, body) => command.run(options.db, {
        actorId,
        ...body,
        now: options.now()
      })
    });
  }

  registerCommand(app, options, {
    path: "/api/mothership/recovery/confirm",
    commandType: "mothership.recovery.confirm",
    schema: MothershipSimpleCommandRequestSchema,
    entityId: (_body, actorId) => actorId,
    run: (actorId, body) => confirmMothershipRecovery(options.db, {
      actorId,
      ...body,
      now: options.now(),
      seed: body.idempotencyKey
    })
  });
  registerCommand(app, options, {
    path: "/api/mothership/recovery/end-protection",
    commandType: "mothership.recovery-protection.end",
    schema: MothershipSimpleCommandRequestSchema,
    entityId: (_body, actorId) => actorId,
    run: (actorId, body) => cancelMothershipRecoveryProtection(options.db, {
      actorId,
      ...body,
      now: options.now()
    })
  });
}
