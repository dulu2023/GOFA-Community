import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  AllianceLetterSchema, BattleReportSchema, DetectedSpyEventSchema,
  EspionageReportSchema, MissionReportSchema, ReportSummarySchema, TransportReportSchema,
  type AllianceLetter, type BattleReport, type DetectedSpyEvent, type EspionageReport,
  type MissionReport, type ReportSummary, type TransportReport
} from "@gofa/contracts";
import type { ApiClient } from "../api/client.js";
import type { ActivePanel } from "./active-panel.js";

export type ReportSelection =
  | { category: "battle"; report: BattleReport }
  | { category: "espionage"; report: EspionageReport | DetectedSpyEvent }
  | { category: "transport"; report: TransportReport }
  | { category: "mission"; report: MissionReport }
  | { category: "alliance"; report: AllianceLetter };

type ReadOptions = {
  client: ApiClient;
  activePanelRef: RefObject<ActivePanel>;
  onError(message: string): void;
  refresh: number;
  includeBattleResult?:boolean;
  includeBattleContext?:boolean;
  includeMissionContext?:boolean;
  onRead?(reportId:string):Promise<void>;
};
function reportReadError(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.name === "ZodError") return "报告数据格式不匹配，请重新读取";
  return cause instanceof Error ? cause.message : fallback;
}

export function useReportRuntime<TSelected = ReportSelection>(viewerId?: string, options?: ReadOptions) {
  const [reportSummaries, setReportSummaries] = useState<ReportSummary[]>([]);
  const [selectedReport, setSelectedReport] = useState<TSelected | null>(null);
  const [reportCategory, setReportCategory] = useState<ReportSummary["category"]>("battle");
  const [reportScrollTop, setReportScrollTop] = useState(0);
  const generation = useRef(0);
  const mounted = useRef(false);
  const reads = useRef(options);
  useLayoutEffect(() => { reads.current = options; });
  const reset = useCallback(() => {
    setReportSummaries([]);
    setSelectedReport(null);
    setReportCategory("battle");
    setReportScrollTop(0);
  }, []);
  useLayoutEffect(() => {
    mounted.current = true;
    generation.current += 1;
    if (viewerId !== undefined) reset();
    return () => { mounted.current = false; generation.current += 1; };
  }, [options?.client, reset, viewerId]);

  const loadReports = useCallback(async (category: ReportSummary["category"]) => {
    const current = reads.current;
    if (!current) return;
    const requestGeneration = ++generation.current;
    const normalizedCategory = category === "mission" ? "transport" : category;
    const isCurrent = () => mounted.current && generation.current === requestGeneration
      && current.activePanelRef.current.kind === "reports"
      && current.activePanelRef.current.reportId === undefined;
    try {
      const path = `/api/reports?category=${encodeURIComponent(normalizedCategory)}${current.includeBattleResult&&normalizedCategory==='battle'?'&includeBattleResult=1':''}`;
      const cached = current.client.peekView?.(path);
      const parsedCache = cached ? ReportSummarySchema.array().safeParse(cached) : null;
      if (isCurrent() && parsedCache?.success) { setReportSummaries(parsedCache.data); setReportCategory(normalizedCategory); }
      // A foreground navigation is a newer intent than any notification read
      // already in flight. Do not let generic request de-duplication make the
      // user wait for (or reconcile against) that superseded list request.
      const payload = await current.client.query<unknown>(path, { cache: "reload" });
      if (!isCurrent()) return;
      setReportSummaries(ReportSummarySchema.array().parse(payload));
      setReportCategory(normalizedCategory);
    } catch (cause) {
      if (isCurrent()) current.onError(reportReadError(cause, "战报读取失败"));
    }
  }, []);

  const loadReport = useCallback(async (reportId: string, category: ReportSummary["category"]) => {
    const current = reads.current;
    if (!current) return;
    const requestGeneration = ++generation.current;
    const isCurrent = () => mounted.current && generation.current === requestGeneration
      && current.activePanelRef.current.kind === "reports"
      && current.activePanelRef.current.reportId === reportId;
    const accept = (payload: unknown) => {
      const selected: ReportSelection = category === "battle"
        ? { category: "battle", report: BattleReportSchema.parse(payload) }
        : category === "espionage"
          ? { category: "espionage", report: EspionageReportSchema.safeParse(payload).data ?? DetectedSpyEventSchema.parse(payload) }
          : category === "transport"
            ? { category: "transport", report: TransportReportSchema.parse(payload) }
            : category === "mission"
              ? { category: "mission", report: MissionReportSchema.parse(payload) }
              : { category: "alliance", report: AllianceLetterSchema.parse(payload) };
      setSelectedReport(selected as TSelected);
    };
    try {
      const detailQuery = category === 'battle' && current.includeBattleContext
        ? '?includeBattleContext=1'
        : category === 'mission' && current.includeMissionContext
          ? '?includeMissionContext=1'
          : '';
      const path = `/api/reports/${encodeURIComponent(reportId)}${detailQuery}`;
      const cached = current.client.peekView?.(path);
      if (cached && isCurrent()) { try { accept(cached); } catch { /* A malformed display copy never replaces the authoritative read. */ } }
      const payload = await current.client.query<unknown>(path);
      if (!isCurrent()) return;
      accept(payload);
      if(current.onRead)await current.onRead(reportId);
    } catch (cause) {
      if (isCurrent()) current.onError(reportReadError(cause, "战报详情读取失败"));
    }
  }, []);

  const refresh = options?.refresh ?? 0;
  useEffect(() => {
    const panel = reads.current?.activePanelRef.current;
    if (refresh !== 0 && panel?.kind === "reports" && panel.reportId === undefined) {
      void loadReports(reportCategory);
    }
  }, [loadReports, refresh, reportCategory, viewerId]);
  return {
    reportSummaries, setReportSummaries,
    selectedReport, setSelectedReport,
    reportCategory, setReportCategory,
    reportScrollTop, setReportScrollTop, reset, loadReports, loadReport
  };
}
