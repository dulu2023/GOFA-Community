import { createGameEventId } from "@gofa/persistence";
import {lockAllianceGovernanceShared} from '@gofa/persistence';
import { MissionReportSchema, type BattleReport, type MissionReport } from "@gofa/contracts";
import { currentBattleRules } from "@gofa/content/battle-rules";
import { CARRIER_MODELS, type CarrierModel } from "@gofa/content/carrier-rules";
import { sliceStructureFunctionRules } from "@gofa/content/structure-function-rules";
import { carrierAttackMultiplierPpm, carrierDestroyed, effectiveFleetTonnageCapacity, fleetTonnageCapacity, resolveCarrierBattleShipPhase, spyDroneTonnage, scanMissionEnemyShips, loseScanMissionResources } from "@gofa/domain";
import {
  dueJobs,
  fleets,
  fleetOrderUnits,
  fleetOrders,
  fleetShips,
  outboxEvents,
  planets,
  playerBlueprintItems,
  playerGodstones,
  players,
  prelockCommanderExperience,
  readCommanderSkillModifiers,
  scanMissions,
  appendScanMissionChangedEvent,
  scheduleAutomaticFleetReturn,
  createScanBattleReport,
  updateMissionReport,
  type Database,
  type DueJob
} from "@gofa/persistence";
import { and, eq, sql } from "drizzle-orm";

function scanAttackerEffectiveOutput(
  ships: Record<string, number>,
  carrierModel: CarrierModel,
  carrierLevel: number,
  carrierGodstoneType: "redGodstone" | "yellowGodstone" | "blueGodstone" | null,
  carrierEffectVersion?: 'void-red65-1' | 'void-red65-blue65-2'
): number {
  const output = Object.entries(ships).reduce((total, [model, count]) => {
    const basePower = currentBattleRules.shipPower[model as keyof typeof currentBattleRules.shipPower]
      ?? currentBattleRules.unknownShipPower;
    const usesVoidRed65 = carrierEffectVersion === 'void-red65-1'
      || carrierEffectVersion === 'void-red65-blue65-2';
    const multiplierPpm = carrierModel === 'carrierVoid' && carrierGodstoneType === 'redGodstone'
      && !usesVoidRed65 && (model === 'fighter' || model === 'fighterMk2' || model === 'bomber' || model === 'bomberMk2')
      ? 1_000_000 + Math.floor(250_000 * carrierLevel / 20)
      : carrierAttackMultiplierPpm(
      carrierModel,
      model,
      carrierLevel,
      carrierGodstoneType
    );
    return total + basePower * count * multiplierPpm / 1_000_000;
  }, 0);
  return Math.floor(output);
}

function normalizeBattleSide(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
}

export async function resolveScanMission(input: {
  db: Database;
  job: DueJob;
  now: Date;
}): Promise<boolean> {
  return input.db.orm.transaction(async (tx) => {
    await lockAllianceGovernanceShared(tx);
    const [job] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.job.id)).for("update");
    if (!job
      || job.kind !== "scan_mission"
      || job.status !== "resolving"
      || !job.leaseUntil
      || !input.job.leaseUntil
      || job.leaseUntil.getTime() !== input.job.leaseUntil.getTime()
      || job.leaseUntil.getTime() <= input.now.getTime()) return false;
    const [outbound] = await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, job.entityId)).for("update");
    if (!outbound || outbound.kind !== "exploration") {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return true;
    }
    const [mission] = await tx.select().from(scanMissions).where(and(
      eq(scanMissions.fleetId, outbound.fleetId),
      sql`${scanMissions.status} in ('outbound', 'executing')`
    )).for("update");
    // An old cancelled/completed travel order may outlive its mission binding.
    // Retire only its own leased job; the same fleet can already have a newer
    // mission, whose state and rewards must remain untouched. A resolved travel
    // order still drives its matching execution phase, so it is not terminal
    // while that binding exists.
    if ((!mission || mission.outboundAt?.getTime() !== outbound.submittedAt.getTime())
      && ["recalled", "resolved", "failed"].includes(outbound.status)) {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return true;
    }
    if (!mission || !mission.planetId || !mission.completesAt
      || mission.outboundAt?.getTime() !== outbound.submittedAt.getTime()
      || mission.completesAt.getTime() > input.now.getTime()
      || mission.completesAt.getTime() !== job.dueAt.getTime()) return false;
    if (mission.status === "executing") {
      const [fleet] = await tx.select().from(fleets)
        .where(eq(fleets.id, outbound.fleetId)).for("update");
      if (!fleet || fleet.ownerId !== mission.actorId) {
        await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
          .where(eq(dueJobs.id, job.id));
        return true;
      }
      let shipRows = await tx.select().from(fleetShips)
        .where(eq(fleetShips.fleetId, fleet.id)).for("update");
      const orderUnitRows = await tx.select().from(fleetOrderUnits)
        .where(eq(fleetOrderUnits.orderId, outbound.id));
      const selectedShips = Object.fromEntries(orderUnitRows
        .filter((row) => row.unitType.startsWith("ship:") && row.count > 0)
        .map((row) => [row.unitType.slice("ship:".length), row.count]));
      const attackerBefore = Object.keys(selectedShips).length > 0
        ? selectedShips
        : Object.fromEntries(shipRows.map((row) => [row.shipModel, row.count]));
      const hasEnemyShips = (mission.catalog?.enemyMk1 ?? 0) > 0
        || (mission.catalog?.enemyMk2 ?? 0) > 0;
      const isPirateMission = hasEnemyShips || mission.missionType === "pirate"
        || (mission.catalog?.skullCount ?? 0) > 0;
      // Missing combat data is not evidence of an undefended mission, and a
      // historical avoiding fleet must never enter combat. Return the fleet
      // without rewards or invented losses in either case.
      if (isPirateMission && (fleet.avoidCombat || !hasEnemyShips)) {
        const returning = await scheduleAutomaticFleetReturn(tx, {
          outboundOrderId: outbound.id,
          now: input.now
        });
        await tx.update(scanMissions).set({
          status: "failed",
          reservationStatus: "invalidated",
          returningAt: input.now,
          returnPlanetId: returning.order.targetPlanetId,
          completesAt: new Date(returning.order.dueAt),
          terminalAt: input.now,
          rewardOutcome: null
        }).where(eq(scanMissions.id, mission.id));
        await updateMissionReport(tx, {
          missionId: mission.id,
          status: "failed",
          updatedAt: input.now,
          rewardOutcome: null,
          catalog: mission.catalog
        });
        await appendScanMissionChangedEvent(tx, mission.id, input.now);
        await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
          .where(eq(dueJobs.id, job.id));
        return true;
      }
      let combat: MissionReport["combat"];
      let persistBattleReport: (() => Promise<void>) | null = null;
      let markCarrierDestroyedAfterReturn: (() => void) | null = null;
      if (isPirateMission) {
        const [calibration] = await tx.select({ payload: outboxEvents.payload }).from(outboxEvents)
          .where(eq(outboxEvents.id, `scan-carrier-effect:${outbound.id}`));
        const storedCarrierEffectVersion = calibration?.payload.carrierEffectVersion;
        const carrierEffectVersion = calibration?.payload.fleetId === fleet.id
          && (storedCarrierEffectVersion === 'void-red65-1' || storedCarrierEffectVersion === 'void-red65-blue65-2')
          ? storedCarrierEffectVersion : undefined;
        // Older scan orders stored v1 but were executed with v2. Keep that historical behavior.
        const ruleVersion = outbound.battleRuleVersion === "slice-battle-1" ? "slice-battle-2" : outbound.battleRuleVersion;
        const defenderBefore = scanMissionEnemyShips(mission.catalog);
        const carrierModel: CarrierModel = CARRIER_MODELS.includes(fleet.carrierModel as CarrierModel)
          ? fleet.carrierModel as CarrierModel
          : "carrierMk1";
        const resolved = resolveCarrierBattleShipPhase({
          ruleVersion,
          carrierRuleVersion: "slice-carrier-2",
          seed: outbound.seed,
          attackerFleets: [{
            fleetId: fleet.id,
            ships: attackerBefore,
            carrierModel,
            carrierEffectVersion,
            carrierLevel: fleet.carrierLevel,
            carrierGodstoneType: fleet.carrierGodstoneType as "redGodstone" | "yellowGodstone" | "blueGodstone" | null
          }],
          defenderFleets: [{
            fleetId: `pirate:${mission.id}`,
            ships: defenderBefore,
            carrierModel: "carrierMk1",
            carrierLevel: 0
          }],
          groundAttack: 0,
          groundDefense: 0
        });
        const attackerAfter = normalizeBattleSide(resolved.survivorsByFleetId[fleet.id] ?? {});
        const defenderAfter = normalizeBattleSide(resolved.survivorsByFleetId[`pirate:${mission.id}`] ?? {});
        const troopsBefore = orderUnitRows.find((row) => row.unitType === "troops")?.count ?? 0;
        const spaceWinner = resolved.commit.phase.outcome === "defender" ? "defender" : "attacker";
        const isCarrierDestroyed = carrierDestroyed({
          ruleVersion,
          seed: outbound.seed,
          participantId: fleet.id,
          side: "attacker",
          spaceWinner,
          carrierLevel: fleet.carrierLevel,
          carrierModel,
          shipsBefore: attackerBefore,
          shipsAfter: attackerAfter,
          pve: true
        });
        let finalAttackerAfter = attackerAfter;
        if (isCarrierDestroyed) {
          await tx.update(fleets).set({
            status: "destroyed",
            carrierLevel: 0,
            carrierGodstoneType: null,
            capacity: 0,
            systemId: null,
            stationedPlanetId: null,
            troops: 0,
            cargoMetal: 0,
            cargoGas: 0,
            cargoCrystal: 0,
            cargoSpyDrones: 0,
            currentTargetId: null,
            dueAt: null,
            harborOwnerId: null,
            harborBerthCost: null,
            harborRuleVersion: null
          }).where(eq(fleets.id, fleet.id));
          await tx.delete(fleetShips).where(eq(fleetShips.fleetId, fleet.id));
          finalAttackerAfter = {};
          shipRows = [];
          await tx.insert(outboxEvents).values({
            id: createGameEventId(),
            type: "fleet.changed",
            entityId: fleet.id,
            eventVersion: "fleet-changed-1",
            payload: { fleetId: fleet.id }
          });
        } else {
          for (const row of shipRows) {
            if (!Object.prototype.hasOwnProperty.call(attackerBefore, row.shipModel)) continue;
            const count = attackerAfter[row.shipModel] ?? 0;
            if (count === 0) {
              await tx.delete(fleetShips).where(and(
                eq(fleetShips.fleetId, fleet.id),
                eq(fleetShips.shipModel, row.shipModel)
              ));
            } else {
              await tx.update(fleetShips).set({ count }).where(and(
                eq(fleetShips.fleetId, fleet.id),
                eq(fleetShips.shipModel, row.shipModel)
              ));
            }
          }
          shipRows = shipRows
            .map((row) => Object.prototype.hasOwnProperty.call(attackerBefore, row.shipModel)
              ? { ...row, count: attackerAfter[row.shipModel] ?? 0 }
              : row)
            .filter((row) => row.count > 0);
        }
        combat = {
          ruleVersion,
          outcome: spaceWinner,
          attackerBefore,
          attackerAfter: finalAttackerAfter,
          defenderBefore,
          defenderAfter,
          phases: [resolved.commit.phase]
        };
        const participant: NonNullable<BattleReport["participants"]>[number] = {
          fleetId: fleet.id,
          playerId: fleet.ownerId,
          side: "attacker",
          shipsBefore: attackerBefore,
          shipsAfter: finalAttackerAfter,
          troopsBefore,
          troopsAfter: isCarrierDestroyed ? 0 : troopsBefore,
          effectiveOutput: scanAttackerEffectiveOutput(
            attackerBefore,
            carrierModel,
            fleet.carrierLevel,
            fleet.carrierGodstoneType as "redGodstone" | "yellowGodstone" | "blueGodstone" | null,
            carrierEffectVersion
          ),
          carrierModel,
          carrierDestroyed: isCarrierDestroyed,
          terminalAction: isCarrierDestroyed ? "destroyed" : "returning"
        };
        const targetPlanetId = mission.planetId;
        const [target] = await tx.select({ id: planets.id, name: planets.name })
          .from(planets).where(eq(planets.id, targetPlanetId));
        persistBattleReport = async (): Promise<void> => {
          if (!combat) return;
          await createScanBattleReport(tx, {
            reportId: outbound.idempotencyKey === `scan-mission-outbound:${mission.id}`
              ? `scan-battle-report:${mission.id}`
              : `scan-battle-report:${mission.id}:${outbound.id}`,
            orderId: outbound.id,
            actorId: mission.actorId,
            targetPlanetId,
            targetPlanetName: target?.name ?? "未知星球",
            seed: outbound.seed,
            createdAt: input.now,
            combat,
            participants: [participant]
          });
        };
        markCarrierDestroyedAfterReturn = (): void => {
          finalAttackerAfter = {};
          shipRows = [];
          if (combat) combat = { ...combat, attackerAfter: {} };
          participant.shipsAfter = {};
          participant.troopsAfter = 0;
          participant.carrierDestroyed = true;
          participant.terminalAction = "destroyed";
        };
        if (isCarrierDestroyed) {
          await persistBattleReport?.();
          const missionStatus = "failed" as const;
          await tx.update(scanMissions).set({
            status: missionStatus,
            reservationStatus: "invalidated",
            terminalAt: input.now,
            rewardOutcome: null
          }).where(eq(scanMissions.id, mission.id));
          await updateMissionReport(tx, {
            missionId: mission.id,
            status: missionStatus,
            updatedAt: input.now,
            rewardOutcome: null,
            catalog: mission.catalog,
            combat
          });
          await appendScanMissionChangedEvent(tx, mission.id, input.now);
          await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
            .where(eq(dueJobs.id, job.id));
          return true;
        }
        if (combat.outcome === "defender") {
          const returning = await scheduleAutomaticFleetReturn(tx, {
            outboundOrderId: outbound.id,
            now: input.now
          });
          if (returning.order.status === "failed") markCarrierDestroyedAfterReturn?.();
          await persistBattleReport?.();
          const missionStatus = "failed" as const;
          await tx.update(scanMissions).set({
            status: missionStatus,
            reservationStatus: "invalidated",
            returningAt: input.now,
            returnPlanetId: returning.order.targetPlanetId,
            completesAt: new Date(returning.order.dueAt),
            terminalAt: input.now,
            rewardOutcome: null
          }).where(eq(scanMissions.id, mission.id));
          await updateMissionReport(tx, {
            missionId: mission.id,
            status: missionStatus,
            updatedAt: input.now,
            rewardOutcome: null,
            catalog: mission.catalog,
            combat
          });
          await appendScanMissionChangedEvent(tx, mission.id, input.now);
          await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
            .where(eq(dueJobs.id, job.id));
          return true;
        }
      }
      const { season, player } = await prelockCommanderExperience(tx, mission.actorId);
      if (!player) throw new Error(`Reward player is unavailable: ${mission.actorId}`);
      if (mission.reward.godstone) {
        await tx.select().from(playerGodstones).where(and(
          eq(playerGodstones.playerId, player.id),
          eq(playerGodstones.type, mission.reward.godstone)
        )).for("update");
      }
      if (mission.reward.blueprint) {
        await tx.select().from(playerBlueprintItems).where(and(
          eq(playerBlueprintItems.playerId, player.id),
          eq(playerBlueprintItems.type, mission.reward.blueprint)
        )).for("update");
      }
      const cargoTonnageMultiplier = player.commanderSeasonId === season.id
        ? (await readCommanderSkillModifiers(tx, player.id, season.id)).cargoTonnageMultiplierPpm
        : 1_000_000;
      const remainingTonnage = Math.max(0, effectiveFleetTonnageCapacity(
        fleetTonnageCapacity(Object.fromEntries(shipRows.map((row) => [row.shipModel, row.count]))),
        cargoTonnageMultiplier
      ) - fleet.troops - fleet.cargoMetal - fleet.cargoGas - fleet.cargoCrystal
        - spyDroneTonnage(fleet.cargoSpyDrones));
      let availableTonnage = remainingTonnage;
      const loaded = { metal: 0, gas: 0, crystal: 0 };
      for (const resource of ["metal", "gas", "crystal"] as const) {
        loaded[resource] = Math.min(mission.reward.resources[resource], availableTonnage);
        availableTonnage -= loaded[resource];
      }
      let rewardOutcome = MissionReportSchema.parse({
        missionId: mission.id,
        status: "returning",
        updatedAt: input.now.toISOString(),
        rewardOutcome: {
          loaded,
          lost: {
            metal: mission.reward.resources.metal - loaded.metal,
            gas: mission.reward.resources.gas - loaded.gas,
            crystal: mission.reward.resources.crystal - loaded.crystal
          },
          credits: mission.reward.credits,
          godstone: mission.reward.godstone,
          blueprint: mission.reward.blueprint
        }
      }).rewardOutcome!;
      await tx.update(fleets).set({
        cargoMetal: fleet.cargoMetal + loaded.metal,
        cargoGas: fleet.cargoGas + loaded.gas,
        cargoCrystal: fleet.cargoCrystal + loaded.crystal
      }).where(eq(fleets.id, fleet.id));
      if (mission.reward.credits > 0) {
        await tx.update(players).set({ credits: player.credits + mission.reward.credits })
          .where(eq(players.id, player.id));
      }
      if (mission.reward.godstone) {
        await tx.insert(playerGodstones).values({
          playerId: player.id,
          type: mission.reward.godstone,
          count: 1,
          ruleVersion: mission.ruleVersion
        }).onConflictDoUpdate({
          target: [playerGodstones.playerId, playerGodstones.type],
          set: { count: sql`${playerGodstones.count} + 1` }
        });
      }
      if (mission.reward.blueprint) {
        await tx.insert(playerBlueprintItems).values({
          playerId: player.id,
          type: mission.reward.blueprint,
          count: 1,
          ruleVersion: mission.ruleVersion
        }).onConflictDoUpdate({
          target: [playerBlueprintItems.playerId, playerBlueprintItems.type],
          set: { count: sql`${playerBlueprintItems.count} + 1` }
        });
      }
      const returning = await scheduleAutomaticFleetReturn(tx, {
        outboundOrderId: outbound.id,
        now: input.now
      });
      const missionStatus = returning.order.status === "failed" ? "failed" : "returning";
      if (missionStatus === 'failed') rewardOutcome = loseScanMissionResources(rewardOutcome)!;
      if (returning.order.status === "failed") markCarrierDestroyedAfterReturn?.();
      await persistBattleReport?.();
      await tx.update(scanMissions).set({
        status: missionStatus,
        ...(missionStatus === "failed" ? { reservationStatus: "invalidated" as const } : {}),
        returningAt: input.now,
        returnPlanetId: returning.order.targetPlanetId,
        completesAt: new Date(returning.order.dueAt),
        completedAt: input.now,
        terminalAt: missionStatus === "failed" ? input.now : null,
        rewardOutcome
      }).where(eq(scanMissions.id, mission.id));
      await updateMissionReport(tx, {
        missionId: mission.id,
        status: missionStatus,
        updatedAt: input.now,
        rewardOutcome,
        catalog: mission.catalog,
        combat
      });
      await appendScanMissionChangedEvent(tx, mission.id, input.now);
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return true;
    }
    if (outbound.status === "failed") {
      await tx.update(scanMissions).set({
        status: "failed",
        terminalAt: input.now,
        reservationStatus: "invalidated"
      }).where(eq(scanMissions.id, mission.id));
      await updateMissionReport(tx, {
        missionId: mission.id,
        status: "failed",
        updatedAt: input.now,
        rewardOutcome: mission.rewardOutcome,
        catalog: mission.catalog
      });
      await appendScanMissionChangedEvent(tx, mission.id, input.now);
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return true;
    }
    if (outbound.status === "resolved" || outbound.status === "recalled") {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return true;
    }
    const [fleet] = await tx.select().from(fleets)
      .where(eq(fleets.id, outbound.fleetId)).for("update");
    const [destination] = await tx.select().from(planets)
      .where(eq(planets.id, mission.planetId)).for("no key update");
    const missionType = mission.missionType as keyof typeof sliceStructureFunctionRules.scanMissionDurationMs;
    const durationMs = mission.catalog?.runtimeDurationMs
      ?? sliceStructureFunctionRules.scanMissionDurationMs[missionType];
    if (!fleet || fleet.ownerId !== mission.actorId || !destination || !durationMs) {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return true;
    }
    const completesAt = new Date(input.now.getTime() + durationMs);
    await tx.update(scanMissions).set({
      status: "executing",
      executingAt: input.now,
      completesAt
    }).where(eq(scanMissions.id, mission.id));
    await updateMissionReport(tx, {
      missionId: mission.id,
      status: "executing",
      updatedAt: input.now,
      rewardOutcome: null,
      catalog: mission.catalog
    });
    await tx.update(fleetOrders).set({ status: "resolved" })
      .where(eq(fleetOrders.id, outbound.id));
    await tx.update(fleets).set({
      status: "traveling",
      systemId: destination.systemId,
      stationedPlanetId: null,
      currentTargetId: destination.id,
      dueAt: completesAt
    }).where(eq(fleets.id, fleet.id));
    await tx.update(dueJobs).set({
      status: "scheduled", leaseUntil: null, dueAt: completesAt, retryAfter: null, attempts: 0
    })
      .where(eq(dueJobs.id, job.id));
    await tx.insert(outboxEvents).values({
      id: createGameEventId(),
      type: "fleet.changed",
      entityId: fleet.id,
      eventVersion: "fleet-changed-1",
      payload: { fleetId: fleet.id }
    });
    await appendScanMissionChangedEvent(tx, mission.id, input.now);
    return true;
  });
}
