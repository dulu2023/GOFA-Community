import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AllianceCenterSchema,
  AllianceLogsSchema,
  AllianceConversationSummarySchema,
  type ReportSummary,
} from "@gofa/contracts";
import type { InformationEntry } from "./information-preview-data.js";
import {canCreateAllianceConversation} from '@gofa/domain';
import type { ApiClient } from "../../api/client.js";
import type { ActivePanel } from "../../app/active-panel.js";
import { useReportRuntime } from "../../app/useReportRuntime.js";
import { OriginalInformationPanel } from "./OriginalInformationPanel.js";
import {LiveAllianceConversation} from './LiveAllianceConversation.js';
import {
  liveCampaignDetail,
  liveCampaignSummary,
  liveInformationDetail,
  liveInformationSummary,
} from "./live-report-data.js";

const utf8Bytes=(value:string)=>typeof TextEncoder!=="undefined"?new TextEncoder().encode(value).length:encodeURIComponent(value).replace(/%[0-9A-F]{2}/gi,"x").length;
// Keep every delete command below the server's 8 KiB default JSON body limit.
const reportIdBatches=(ids:string[])=>{const batches:string[][]=[];let current:string[]=[];for(const id of ids){const candidate=[...current,id];if(current.length&&(candidate.length>100||utf8Bytes(JSON.stringify({ids:candidate}))>6*1024)){batches.push(current);current=[id];}else current=candidate;}if(current.length)batches.push(current);return batches;};

// Each category retains the existing controller's identity and request guards.
// Independent list reads must not cancel one another when filling the same UI.
function useCategory(
  client: ApiClient,
  viewerId: string,
  category: ReportSummary["category"],
  refresh: number,
  selected: ReportSummary | null,
  onRead?: Props["onRead"],
  enabled = true,
) {
  const panel = useRef<ActivePanel>({ kind: "reports" });
  const [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [retry, setRetry] = useState(0);
  const [completedId, setCompletedId] = useState<string | null>(null);
  const matching =
    selected &&
    (selected.category === category ||
      (category === "transport" && selected.category === "mission"));
  const id = matching ? selected.id : undefined,
    detailCategory = matching ? selected.category : undefined;
  useLayoutEffect(() => {
    panel.current = selected
      ? matching
        ? { kind: "reports", reportId: id }
        : { kind: "none" }
      : { kind: "reports" };
  }, [selected, matching, id]);
  const runtime = useReportRuntime(viewerId, {
    client,
    activePanelRef: panel,
    onError: setError,
    refresh: 0,
    includeBattleResult: true,
    includeBattleContext: true,
    includeMissionContext: true,
    onRead,
  });
  const { loadReports, loadReport, setSelectedReport } = runtime;
  useEffect(() => {
    if (!enabled) return;
    if (selected && !matching) return;
    let active = true;
    setError("");
    setLoading(true);
    setSelectedReport(null);
    setCompletedId(id ?? null);
    const request =
      id && detailCategory
        ? loadReport(id, detailCategory)
        : loadReports(category);
    void request.finally(() => {
      if (active) {
        setLoading(false);
        setCompletedId(id ?? null);
      }
    });
    return () => {
      active = false;
    };
  }, [
    client,
    viewerId,
    category,
    refresh,
    retry,
    selected,
    matching,
    id,
    detailCategory,
    loadReports,
    loadReport,
    setSelectedReport,
    enabled,
  ]);
  return {
    ...runtime,
    selectedReport: id && completedId === id ? runtime.selectedReport : null,
    error,
    loading,
    retry: useCallback(() => setRetry((v) => v + 1), []),
  };
}
type Props = {
  active?: boolean;
  composeRequest?:{to:string;nonce:number};
  onComposeConsumed?():void;
  client: ApiClient;
  viewerId: string;
  viewerName: string;
  planetImages?: Record<string, string>;
  refreshSignal: number;
  unreadIds?: ReadonlySet<string>;
  onRead?(id: string): Promise<void>;
  onClose(): void;
  onPlanetNavigate?(planetId: string): void;
  onPlayerNavigate?(playerId: string): void;
  onReadStateChange?():void;
};
export function LiveInformationPanel(props: Props) {
  return <ConnectedInformationPanel key={props.viewerId} {...props} />;
}
function ConnectedInformationPanel({
  composeRequest,
  onComposeConsumed,
  client,
  viewerId,
  viewerName,
  planetImages,
  refreshSignal,
  unreadIds,
  onRead,
  onClose,
  onPlanetNavigate,
  onPlayerNavigate,
  onReadStateChange,
  active = true,
}: Props) {
  const mail=usePlayerMail(client,onReadStateChange,active);
  const [mailId,setMailId]=useState<string|null>(null);
  const [conversation,setConversation]=useState<string|null>(null);
  const [locallyReadIds,setLocallyReadIds]=useState<Set<string>>(new Set());
  const [canCreateConversation,setCanCreateConversation]=useState(false);
  const [conversations,setConversations]=useState<Array<ReturnType<typeof AllianceConversationSummarySchema.parse>>>([]);
  const [conversationError,setConversationError]=useState('');
  const [selected, setSelected] = useState<ReportSummary | null>(null);
  const [logEvents, setLogEvents] = useState<
      ReturnType<typeof AllianceLogsSchema.parse>["events"]
    >([]),
    [selectedLog, setSelectedLog] = useState<string | null>(null),
    [myAlliance, setMyAlliance] = useState<string | null>(null),
    [logError, setLogError] = useState(""),
    [socialRefresh, setSocialRefresh] = useState(0),
    [readLogs, setReadLogs] = useState<Set<string>>(new Set());
  useEffect(()=>{if(composeRequest){setConversation(null);setMailId(null);setSelected(null);setSelectedLog(null);mail.clear();}},[composeRequest]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void Promise.all([
      client.query("/api/alliance-logs").then(AllianceLogsSchema.parse),
      client.query("/api/alliance-center").then(AllianceCenterSchema.parse),
    ])
      .then(([logs, center]) => {
        if (alive) {
          setLogEvents(logs.events);
          setMyAlliance(center.myAllianceId);
          setCanCreateConversation(canCreateAllianceConversation(center.myRole));
          setLogError("");
        }
      })
      .catch(() => {
        if (alive) setLogError("联盟记录读取失败");
      });
    return () => {
      alive = false;
    };
  }, [client, viewerId, refreshSignal, socialRefresh, active]);
  useEffect(()=>{
    let alive=true;
    const load=()=>{void client.query<{conversations:unknown[]}>('/api/alliance-conversations',{cache:'no-store'}).then(data=>{
      const rows=data.conversations.map(r=>AllianceConversationSummarySchema.parse(r));
      if(alive){setConversations(rows);setConversationError('');}
    }).catch(()=>{if(alive)setConversationError('联盟对话读取失败');});};
    if(active&&myAlliance){load();const timer=window.setInterval(load,15000);return()=>{alive=false;clearInterval(timer);};}
    setConversations([]);return()=>{alive=false;};
  },[client,viewerId,myAlliance,socialRefresh,active]);
  const battle = useCategory(
    client,
    viewerId,
    "battle",
    refreshSignal,
    selected,
    onRead,
    active,
  );
  const espionage = useCategory(
    client,
    viewerId,
    "espionage",
    refreshSignal,
    selected,
    onRead,
    active,
  );
  const transport = useCategory(
    client,
    viewerId,
    "transport",
    refreshSignal,
    selected,
    onRead,
    active,
  );
  const alliance = useCategory(
    client,
    viewerId,
    "alliance",
    refreshSignal + socialRefresh,
    selected,
    onRead,
    active,
  );
  const streams = [battle, espionage, transport, alliance];
  const summaries = useMemo(
    () =>
      [
        ...battle.reportSummaries,
        ...espionage.reportSummaries,
        ...transport.reportSummaries,
        ...alliance.reportSummaries,
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [
      battle.reportSummaries,
      espionage.reportSummaries,
      transport.reportSummaries,
      alliance.reportSummaries,
    ],
  );
  const current = selected
    ? selected.category === "battle"
      ? battle
      : selected.category === "espionage"
        ? espionage
        : selected.category === "alliance"
          ? alliance
          : transport
    : null;
  const detail = current?.selectedReport;
  const detailPlanetId =
    detail?.category === "mission"
      ? detail.report.displayContext?.planetId
      : detail && "targetPlanetId" in detail.report
        ? detail.report.targetPlanetId
        : null;
  const planetImage = detailPlanetId
    ? (planetImages?.[detailPlanetId] ?? null)
    : null;
  // Battle reports use the same high-definition body art as the live planet
  // view, including the generated red/yellow citadel energy detail.
  const reportPlanetImage = planetImage;
  const error = current
    ? current.error
    : streams
        .map((s) => s.error)
        .filter(Boolean)
        .join("；");
  const events = [...logEvents].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  const systemLogIds = new Set(events.map(e => e.id));
  // L0518/L0547: one pinned system conversation, containing both diplomacy
  // and membership changes. Only events authorized by the API are included.
  const logs: InformationEntry[] = events.length ? [{
      id: 'alliance-log:system',
      kind: "alliance-log",
      tab: "联盟",
      filter: "protocol",
      sender: "系统",
      subject: "Alliance Changelog",
      time: new Date(events[0]!.createdAt).toLocaleString("sv-SE").slice(0,16).replaceAll('-','/'),
      unread: events.some((e) => unreadIds?.has(e.id) && !readLogs.has(e.id)),
      entries: events.map((e) => ({
        time: new Date(e.createdAt).toLocaleString("sv-SE").slice(2,16).replaceAll('-','/'),
        body: e.body,
      })),
    }] : [];
  return (
    <OriginalInformationPanel
      onClose={onClose}
      live={{
        composeRequest,
        onComposeConsumed,
        loadMoreMail:mail.hasMore?()=>void mail.loadMore():undefined,
        sendPlayerMessage:mail.send,
        hasAlliance: myAlliance !== null,
        allianceError:logError||conversationError,
        onNewConversation:myAlliance&&canCreateConversation?()=>setConversation('new'):undefined,
        conversationView:conversation?<LiveAllianceConversation key={conversation} client={client} viewerId={viewerId} id={conversation==='new'?null:conversation} onCreated={id=>{setConversation(id);setSocialRefresh(v=>v+1);}} onBack={()=>{setConversation(null);setSelected(null);setSelectedLog(null);setSocialRefresh(v=>v+1);}} onRead={()=>{setSocialRefresh(v=>v+1);onReadStateChange?.();}}/>:undefined,
        entries: [
          ...mail.rows,
          ...logs,
          ...conversations.map(c=>({id:`conversation:${c.id}`,kind:'summary' as const,tab:'联盟' as const,filter:'alliance' as const,subject:c.title,sender:c.sender,time:new Date(c.updatedAt).toLocaleString('sv-SE').slice(2,16).replaceAll('-','/'),unread:c.unread})),
          ...summaries
            .filter(
              (s) =>
                s.category !== "battle" &&
                !systemLogIds.has(s.id),
            )
            .map((s) => ({
              ...liveInformationSummary(s),
              unread: unreadIds?.has(s.id) && !locallyReadIds.has(s.id),
            })),
        ],
        campaigns: summaries
          .filter(
            (s): s is Extract<ReportSummary, { category: "battle" }> =>
              s.category === "battle",
          )
          .map((s) => ({
            ...liveCampaignSummary(s),
            unread: unreadIds?.has(s.id) && !locallyReadIds.has(s.id),
          })),
        onPlanetNavigate,
        onPlayerNavigate,
        detail: mailId ? mail.detail : selectedLog
          ? (logs.find((e) => e.id === selectedLog) ?? null)
          : selected && detail && detail.category !== "battle"
            ? {
                ...liveInformationDetail(detail, selected, (id) =>
                  id === viewerId ? viewerName : undefined,
                ),
                planetImage: reportPlanetImage,
              }
            : null,
        campaign:
          detail?.category === "battle"
            ? { ...liveCampaignDetail(detail, viewerId), planetImage: reportPlanetImage }
            : null,
        loading: mailId ? !mail.detail&&!mail.error : selectedLog
          ? false
          : current
            ? current.loading
            : streams.some((s) => s.loading),
        error: mailId ? mail.error : selectedLog ? logError : error||mail.listError,
        onSelect: (id) => {
          if(id.startsWith('mail:')){setSelected(null);setSelectedLog(null);setMailId(id.slice(5));void mail.select(id.slice(5));return;}
          setMailId(null);mail.clear();
          if(id.startsWith('conversation:')){setSelected(null);setSelectedLog(null);setConversation(id.slice('conversation:'.length));return;}
          if (id.startsWith("alliance-log:")) {
            setSelected(null);
            setSelectedLog(id);
            const ids = logEvents.map((e) => e.id);
            void client
              .command("/api/alliance-log-read", { ids })
              .then(() => {setReadLogs((p) => new Set([...p, ...ids]));onReadStateChange?.();})
              .catch(() => setLogError("已读状态保存失败"));
          } else {
            setSelectedLog(null);
            setSelected(summaries.find((s) => s.id === id) ?? null);
          }
        },
        onBack: () => {
          setMailId(null);mail.clear();
          setSelected(null);
          setSelectedLog(null);
        },
        deleteEntries:async(ids)=>{
          const mailIds=ids.filter(id=>id.startsWith('mail:'));if(mailIds.length)await mail.remove(mailIds);setMailId(null);
          const reportIds=ids.filter(id=>!id.startsWith('mail:'));
          for(const batch of reportIdBatches(reportIds))await client.command('/api/reports/delete',{ids:batch});
          setSelected(null);setSelectedLog(null);
          setSocialRefresh(v=>v+1);streams.forEach(s=>s.retry());onReadStateChange?.();
        },
        markEntriesRead:async(ids)=>{
          for(const batch of reportIdBatches(ids))await client.command('/api/reports/read',{ids:batch});
          setLocallyReadIds(previous=>new Set([...previous,...ids]));
          onReadStateChange?.();
        },
        onRetry: () => {
          if(mailId){void mail.select(mailId);return;}
          void mail.refresh();
          setSocialRefresh((v) => v + 1);
          if (current) current.retry();
          else streams.forEach((s) => s.retry());
        },
      }}
    />
  );
}
import {usePlayerMail} from './usePlayerMail.js';
