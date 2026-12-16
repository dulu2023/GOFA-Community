// UI-only examples. These never read or write the playtest inbox or reports.
export type InformationTab = "信息" | "联盟" | "报告" | "战役";
export type InformationFilter = "inbox" | "outbox" | "server" | "alliance" | "protocol" | "report" | "spy" | "task";
export type InformationEntry = {
  id: string; tab: Exclude<InformationTab, "战役">; filter: InformationFilter;
  replyTo?: string; sender: string; subject: string; time: string; unread?: boolean;
  planetId?: string | null;
  planetImage?: string | null;
  // Retain backend extensions while their visual placement awaits reference verification.
  catalog?: import("@gofa/contracts").MissionReport["catalog"];
  mothership?: import("@gofa/contracts").EspionageReport["mothership"];
} & (
  | { kind: "summary" }
  | { kind: "letter" | "server"; body: string }
  | { kind: "alliance-log"; entries: { time: string; body: string }[] }
  | { kind: "mission"; planet: string; success: boolean; result?: string; status?: string; image?: string | null; body: string; overflow?:string; rewards: { label: string; value: string; icon?: LegacyRewardIcon;stone?:'redGodstone'|'yellowGodstone'|'blueGodstone' }[] }
  | { kind: "transport"; planet: string; senderName: string; outcome: "delivered" | "capacity-blocked" | "permission-lost"; cargo: { metal: number; gas: number; crystal: number; troops: number; spyDrones: number } }
  | { kind: "spy"; planet: string; blocked?: boolean; resources: { metal?: IntelCount; gas?: IntelCount; crystal?: IntelCount }; troops?: IntelCount; carriers?: IntelCount; ships?: IntelCount; units: { label: string; image?:string; icon?: "carrier" | "fighter" | "bomber" | "interceptor" | "freighter"; tier?: number; count?: IntelCount }[]; buildingsUnknown?: boolean; buildings: { name: string; glyph?: import("./LegacyGlyph.js").LegacyGlyphKind; level?: IntelCount }[] }
  | { kind: "spy-alert"; planet: string; intruder?: string; leaked: string[] }
);
type LegacyRewardIcon = import("./LegacyGlyph.js").LegacyGlyphKind;
export type IntelCount = number | string;

export const informationExamples: InformationEntry[] = [];
