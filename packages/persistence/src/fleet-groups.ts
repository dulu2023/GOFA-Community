import { randomUUID } from "node:crypto";
import { FleetGroupSchema, type FleetGroup } from "@gofa/contracts";
import { and, asc, eq, inArray, ne,sql } from "drizzle-orm";
import type { Database } from "./db.js";
type Transaction = Parameters<Parameters<Database['orm']['transaction']>[0]>[0];
import {lockFleetCommands} from "./fleet-travel.js";
import { FleetCommandError, type FleetCommandErrorCode } from "./fleet-command-error.js";
import { fleetGroupMembers, fleetGroups, fleets } from "./schema.js";

function fail(code: FleetCommandErrorCode, statusCode = 409): never {
  throw new FleetCommandError(statusCode, code, code);
}

export async function lockFleetGroupOwner(tx:Transaction,actorId:string){
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'fleet-groups:'+actorId}))`);
}

export async function listFleetGroups(database: Database, actorId: string): Promise<FleetGroup[]> {
  const groups = await database.orm.select().from(fleetGroups)
    .where(eq(fleetGroups.ownerId, actorId))
    .orderBy(asc(fleetGroups.createdAt), asc(fleetGroups.id));
  if (groups.length === 0) return [];
  const members = await database.orm.select().from(fleetGroupMembers)
    .where(inArray(fleetGroupMembers.groupId, groups.map((group) => group.id)))
    .orderBy(asc(fleetGroupMembers.groupId), asc(fleetGroupMembers.ordinal));
  const membersByGroup = Map.groupBy(members, (member) => member.groupId);
  // A combat loss can remove the last member; never expose an invalid empty group.
  return groups.filter(group=>(membersByGroup.get(group.id)?.length??0)>0).map((group) => FleetGroupSchema.parse({
    id: group.id,
    name: group.name,
    fleetIds: (membersByGroup.get(group.id) ?? []).map((member) => member.fleetId)
  }));
}

export async function saveFleetGroup(database: Database, input: {
  actorId: string;
  groupId?: string;
  name: string;
  fleetIds: string[];
}): Promise<FleetGroup> {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 24 || input.fleetIds.length < 1
    || new Set(input.fleetIds).size !== input.fleetIds.length) fail("FLEET_GROUP_INVALID", 400);
  return database.orm.transaction(async (tx) => {
    await lockFleetGroupOwner(tx,input.actorId);
    // Match destruction and dispatch locks before inspecting membership eligibility.
    await lockFleetCommands(tx,input.fleetIds);
    const owned = await tx.select({ id: fleets.id }).from(fleets).where(and(
      eq(fleets.ownerId, input.actorId), inArray(fleets.id, input.fleetIds), ne(fleets.status, "destroyed")
    ));
    if (owned.length !== input.fleetIds.length) fail("FLEET_GROUP_MEMBER_INVALID");
    const groupId = input.groupId ?? randomUUID();
    if (input.groupId) {
      const [group] = await tx.select().from(fleetGroups).where(and(
        eq(fleetGroups.id, input.groupId), eq(fleetGroups.ownerId, input.actorId)
      )).for("update");
      if (!group) fail("FLEET_GROUP_NOT_FOUND", 404);
      await tx.update(fleetGroups).set({ name }).where(eq(fleetGroups.id, groupId));
      await tx.delete(fleetGroupMembers).where(eq(fleetGroupMembers.groupId, groupId));
    } else {
      await tx.insert(fleetGroups).values({ id: groupId, ownerId: input.actorId, name });
    }
    const previous = await tx.select({ groupId: fleetGroupMembers.groupId }).from(fleetGroupMembers)
      .where(inArray(fleetGroupMembers.fleetId, input.fleetIds));
    await tx.delete(fleetGroupMembers).where(inArray(fleetGroupMembers.fleetId,input.fleetIds));
    await tx.insert(fleetGroupMembers).values(input.fleetIds.map((fleetId, ordinal) => ({ groupId, fleetId, ordinal })));
    for(const source of new Set(previous.map(m=>m.groupId)))await tx.delete(fleetGroups).where(and(eq(fleetGroups.id,source),sql`not exists (select 1 from ${fleetGroupMembers} where ${fleetGroupMembers.groupId}=${source})`));
    return FleetGroupSchema.parse({ id: groupId, name, fleetIds: input.fleetIds });
  });
}

export async function deleteFleetGroup(database: Database, input: { actorId: string; groupId: string }): Promise<void> {
 return database.orm.transaction(async tx=>{
  await lockFleetGroupOwner(tx,input.actorId);
  const deleted = await tx.delete(fleetGroups).where(and(
    eq(fleetGroups.id, input.groupId), eq(fleetGroups.ownerId, input.actorId)
  )).returning({ id: fleetGroups.id });
  if (deleted.length === 0) fail("FLEET_GROUP_NOT_FOUND", 404);
 });
}

/** Desired-state PUT, atomic across source and target group. */
export async function setFleetGroupMembership(database:Database,input:{actorId:string;fleetId:string;groupId:string|null}){
 await setFleetGroupMemberships(database,{actorId:input.actorId,fleetIds:[input.fleetId],groupId:input.groupId});
 return {fleetId:input.fleetId,groupId:input.groupId};
}

/** One desired-state update for every selected fleet, never a partial sequence. */
export async function setFleetGroupMemberships(database:Database,input:{actorId:string;fleetIds:string[];groupId:string|null}){
 if(!input.fleetIds.length||new Set(input.fleetIds).size!==input.fleetIds.length)fail('FLEET_GROUP_INVALID',400);
 return database.orm.transaction(async tx=>{
  await lockFleetGroupOwner(tx,input.actorId);
  await lockFleetCommands(tx,input.fleetIds);
  const owned=await tx.select().from(fleets).where(and(inArray(fleets.id,input.fleetIds),eq(fleets.ownerId,input.actorId),ne(fleets.status,'destroyed')));
  if(owned.length!==input.fleetIds.length)fail('FLEET_GROUP_MEMBER_INVALID');
  const current=await tx.select().from(fleetGroupMembers).where(inArray(fleetGroupMembers.fleetId,input.fleetIds));
  if(input.groupId){
   const [target]=await tx.select().from(fleetGroups).where(and(eq(fleetGroups.id,input.groupId),eq(fleetGroups.ownerId,input.actorId)));
   if(!target)fail('FLEET_GROUP_NOT_FOUND',404);
  }
  const targetMembers=input.groupId?await tx.select().from(fleetGroupMembers).where(eq(fleetGroupMembers.groupId,input.groupId)):[];
  const targetFleetIds=new Set(targetMembers.map(member=>member.fleetId));
  const moving=input.fleetIds.filter(id=>!targetFleetIds.has(id));
  if(moving.length){
   await tx.delete(fleetGroupMembers).where(inArray(fleetGroupMembers.fleetId,moving));
   const ordinal=targetMembers.reduce((maximum,member)=>Math.max(maximum,member.ordinal),-1)+1;
   if(input.groupId)await tx.insert(fleetGroupMembers).values(moving.map((fleetId,i)=>({fleetId,groupId:input.groupId!,ordinal:ordinal+i})));
  }
  for(const source of new Set(current.map(m=>m.groupId)))await tx.delete(fleetGroups).where(and(eq(fleetGroups.id,source),sql`not exists (select 1 from ${fleetGroupMembers} where ${fleetGroupMembers.groupId}=${source})`));
  return input.fleetIds.map(fleetId=>({fleetId,groupId:input.groupId}));
 });
}
