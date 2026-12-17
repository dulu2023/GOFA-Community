import { createCommandKey } from "../../api/command-key.js";
import {useCallback, useEffect, useRef, useState} from "react";
import {FleetAvoidanceSchema, FleetDispatchReceiptSchema, FleetGroupSchema, FleetLoadoutSnapshotSchema, FleetOrderSchema, type FleetComposition, type FleetDispatchCandidates, type FleetGroup, type FleetLoadoutSnapshot, type FleetOrderRequest, type TravelPlan} from "@gofa/contracts";
import {ApiError, type ApiClient} from "../../api/client.js";
import {FleetSchema,type Fleet} from '@gofa/contracts';

export type DispatchKind = FleetOrderRequest["kind"];
export type DispatchEntry = {
  fleet: Fleet;
  loadoutStateVersion: number;
  travelPlan: TravelPlan;
  loadout?: FleetLoadoutSnapshot;
};
export type DispatchDraft = FleetComposition & {spyDrones: number};
export type DispatchCompletion = {count: number; dueAt: string};
const key = createCommandKey;
const initialDraft = (entry: DispatchEntry): DispatchDraft => ({ships: {...entry.fleet.ships}, troops: entry.fleet.troops, cargo: {...entry.fleet.cargo}, spyDrones: entry.fleet.spyDrones ?? 0});

/** A mounted instance represents one target/action. Commands retain their payload
 * and keys across ambiguous network errors, including the separate refit step. */
export function useLiveDispatch(client: ApiClient, targetPlanetId: string, kind: DispatchKind, onChanged: () => void, onComplete: (summary: DispatchCompletion) => void) {
  const [candidates, setCandidates] = useState<FleetDispatchCandidates>([]);
  const [residentFleets,setResidentFleets]=useState<Fleet[]>([]);
  const [groups, setGroups] = useState<FleetGroup[]>([]);
  const [entries, setEntries] = useState<DispatchEntry[]>([]);
  const [draft, setDraft] = useState<DispatchDraft | null>(null);
  const [stage, setStage] = useState<"pick" | "ships" | "cargo" | "confirm">("pick");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [canRevise,setCanRevise] = useState(false);
  const active = useRef(true), generation = useRef(0), serial = useRef(false);
  const transaction = useRef<null | {orders: FleetOrderRequest[]; batchKey: string; syncMode: "slowest" | "independent"; loadout: {path: string; body: Record<string, unknown>; applied: boolean} | null}>(null);
  useEffect(() => {active.current = true; return () => {active.current = false; generation.current++;};}, []);
  const load = useCallback(async () => {
    const current = ++generation.current;
    setBusy(true); setError("");
    try {
      const [available, saved, roster, avoidance] = await Promise.all([
        client.listFleetDispatchCandidates(targetPlanetId, kind),
        client.query<unknown>("/api/fleet-groups"),
        client.query<unknown>('/api/fleets'),
        // Avoidance is intentionally exposed by its compatibility endpoint so
        // old Fleet payloads remain strict-compatible. Merge it into the
        // dispatch view before rows are rendered.
        client.query<unknown>('/api/fleet-avoidance')
          .then(data => FleetAvoidanceSchema.parse(data))
          .catch(() => [])
      ]);
      if (!active.current || current !== generation.current) return;
      const flags = new Map(avoidance.map(row => [row.fleetId, row.avoidCombat] as const));
      const withAvoidance = <T extends { fleet: Fleet }>(entry: T): T => ({ ...entry, fleet: { ...entry.fleet, avoidCombat: flags.has(entry.fleet.id) ? flags.get(entry.fleet.id) : entry.fleet.avoidCombat } });
      // A few older gateways omit the optional roster/group reads. Treat an
      // invalid optional response as empty rather than hiding valid candidates.
      const parsedRoster = FleetSchema.array().safeParse(roster).success
        ? FleetSchema.array().parse(roster).map(fleet => ({ ...fleet, avoidCombat: flags.has(fleet.id) ? flags.get(fleet.id) : fleet.avoidCombat }))
        : [];
      const parsedGroups = FleetGroupSchema.array().safeParse(saved).success
        ? FleetGroupSchema.array().parse(saved)
        : [];
      setCandidates(available.map(withAvoidance)); setGroups(parsedGroups);
      setResidentFleets(parsedRoster.filter(f=>f.status!=='destroyed'));
    } catch (cause) {if (active.current && current === generation.current) setError(cause instanceof Error ? cause.message : "可派遣舰队读取失败");}
    finally {if (active.current && current === generation.current) setBusy(false);}
  }, [client, targetPlanetId, kind]);
  useEffect(() => {void load();}, [load]);
  const choose = async (ids: string[], group = false) => {
    if (serial.current || busy || submitted || !ids.length) return;
    serial.current = true; setBusy(true); setError("");
    const current = ++generation.current;
    try {
      if (ids.some(id => !candidates.some(c => c.fleet.id === id))) throw new Error("舰队群中有不可派遣的航母，请更新编队");
      const candidateById = new Map(candidates.map(candidate => [candidate.fleet.id, candidate]));
      const selected:DispatchEntry[]=new Array(ids.length);
      const canUseBatchSnapshot = group && ids.every(id => candidateById.get(id)?.loadoutStateVersion !== undefined);
      if (canUseBatchSnapshot) {
        ids.forEach((id, index) => {
          const candidate = candidateById.get(id)!;
          selected[index] = {
            fleet: candidate.fleet,
            loadoutStateVersion: candidate.loadoutStateVersion!,
            travelPlan: candidate.travelPlan
          };
        });
      } else {
        // Compatibility path for a single editable fleet and for an older
        // gateway that does not yet expose batch review versions.
        let cursor=0,failed=false;
        const workers=await Promise.allSettled(Array.from({length:Math.min(4,ids.length)},async()=>{while(cursor<ids.length){
          if(failed||!active.current||current!==generation.current)return;
          const index=cursor++,id=ids[index]!;
          try {
            const [travelPlan, payload] = await Promise.all([client.previewFleetRoute(id, targetPlanetId, kind), client.query<unknown>(`/api/fleets/${encodeURIComponent(id)}/loadout`)]);
            const loadout = FleetLoadoutSnapshotSchema.parse(payload);
            selected[index]={fleet:loadout.fleet,loadoutStateVersion:loadout.stateVersion,travelPlan,loadout};
          } catch(cause) {failed=true;throw cause;}
        }}));
        const failure=workers.find(worker=>worker.status==='rejected');
        if(failure?.status==='rejected')throw failure.reason;
      }
      if (!active.current || current !== generation.current) return;
      setEntries(selected); setDraft(initialDraft(selected[0]!)); setStage(group ? "confirm" : "ships");
    } catch (cause) {if (active.current && current === generation.current) setError(cause instanceof Error ? cause.message : "派遣资料读取失败");}
    finally {serial.current = false; if (active.current && current === generation.current) setBusy(false);}
  };
  const payloads=entries.length>1?entries.map(initialDraft):draft?[draft]:[];
  const emptyTransportCount=kind==='transport'?payloads.filter(p=>p.troops+p.spyDrones+p.cargo.metal+p.cargo.gas+p.cargo.crystal===0).length:0;
  const sendDisabledReason=emptyTransportCount?(entries.length>1?`所选舰队中有 ${emptyTransportCount} 艘为空载，请返回取消选择或装载货物。`:'')+'请至少装载一种货物：金属、燃气、水晶、登陆兵或间谍无人机。':'';
  const send = async (speedPercent: number, syncMode: "slowest" | "independent" = "slowest") => {
    if (serial.current || !entries.length || !draft) return;
    if(!transaction.current&&sendDisabledReason){setError(sendDisabledReason);return;}
    serial.current = true; setBusy(true); setError(""); setSubmitted(true); setCanRevise(false);
    try {
      if (!transaction.current) {
        const batch = entries.length > 1;
        const orders: FleetOrderRequest[] = entries.map(entry => {
          const fleet = entry.fleet;
          const chosen = batch ? initialDraft(entry) : draft;
          const base = {fleetId: fleet.id, originPlanetId: fleet.stationedPlanetId, targetPlanetId, speedPercent, idempotencyKey: key()};
          if (kind === "attack") return {...base, kind, composition: {ships: {...chosen.ships}, troops: chosen.troops, cargo: chosen.cargo}, expectedLoadoutStateVersion: entry.loadoutStateVersion};
          if (kind === "transport") return {...base, kind, cargo: {...chosen.cargo, spyDrones: chosen.spyDrones}};
          return {...base, kind};
        });
        const entry = entries[0]!;
        const baseline = initialDraft(entry);
        // Non-attack orders use the actual carrier inventory. A separate, visible
        // refit command is necessary only when the player changed its loadout.
        // Commit the edited loadout before creating the order. In particular,
        // transport cargo must not race the order request: the order validator
        // reads the authoritative fleet inventory and can otherwise reject a
        // perfectly valid draft as over capacity. The idempotent transaction
        // below preserves the same command on retry.
        const changed = JSON.stringify(draft.ships) !== JSON.stringify(baseline.ships)
          || draft.troops !== baseline.troops
          || JSON.stringify(draft.cargo) !== JSON.stringify(baseline.cargo)
          || draft.spyDrones !== baseline.spyDrones;
        transaction.current = {orders, batchKey: key(), syncMode, loadout: !batch && kind !== "attack" && changed ? {path: `/api/fleets/${encodeURIComponent(entry.fleet.id)}/loadout-batch`, body: {expectedStateVersion: entry.loadoutStateVersion, shipCounts: draft.ships, troops: draft.troops, cargo: draft.cargo, spyDrones: draft.spyDrones, idempotencyKey: key()}, applied: false} : null};
      }
      const tx = transaction.current;
      if (tx.loadout && !tx.loadout.applied) {
        await client.command<unknown>(tx.loadout.path, tx.loadout.body);
        tx.loadout.applied = true;
        if (active.current) onChanged();
      }
      if (!active.current) return;
      let accepted:DispatchCompletion;
      if (tx.orders.length > 1) {
        const payload = await client.command<unknown>("/api/fleet-order-batches?summary=1", {
          orders: tx.orders, syncMode: tx.syncMode, idempotencyKey: tx.batchKey
        });
        const receipt = FleetDispatchReceiptSchema.safeParse(payload);
        if (!receipt.success) throw new Error("舰队群回执无法确认，请重试同一命令");
        const ack = receipt.data;
        if (ack.accepted !== tx.orders.length) throw new Error("舰队群响应数量不一致，请重试核实");
        accepted = {count: ack.accepted, dueAt: ack.dueAt};
      } else {
        const order = FleetOrderSchema.parse(await client.command<unknown>("/api/fleet-orders", tx.orders[0]!));
        accepted={count: 1, dueAt: order.dueAt};
      }
      if (active.current) {onChanged(); onComplete(accepted);}
    } catch (cause) {if (active.current) {
      setError(cause instanceof Error ? cause.message : "派遣未确认，请重试同一命令");
      setCanRevise(cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408);
    }}
    finally {serial.current = false; if (active.current) setBusy(false);}
  };
  const revise=()=>{if(!canRevise||serial.current)return;transaction.current=null;setSubmitted(false);setCanRevise(false);setEntries([]);setDraft(null);setStage("pick");void load();};
  return {candidates, residentFleets, groups, entries, draft, setDraft, stage, setStage, busy, error, submitted, canRevise, revise, load, choose, send,sendDisabledReason};
}
