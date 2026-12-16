import { Flag } from "lucide-react";
import {type ReactNode} from "react";

export type LegacyGlyphKind = "resources" | "colonize" | "citadel" | "planet" | "planetAttack" | "battle" | "carrier" | "carrierBadge" | "fleetGroup" | "run" | "attackStat" | "defenseStat" | "speedStat" | "mail" | "social" | "bookmark" | "alliance" | "settings" | "metal" | "gas" | "crystal" | "troops" | "spyDrones" | "cargo" | "hq" | "lab" | "scan" | "arrow" | "back" | "upgrade" | "accelerate" | "close" | "credit" | "rank";

const glyphs: Record<LegacyGlyphKind, ReactNode> = {
  resources: <path d="M4 23h10v19H4Zm14-11h11v32H18Zm15-8h11v37H33Z" />,
  colonize: <Flag width={48} height={48} />,
  citadel: <><path d="m21 4 7 10-8 11-9-7L21 4Zm9 13 10 17-17 7-9-9 16-15Z"/><path d="M4 32h8l8 10H4V32Z"/></>,
  planet: <><ellipse cx="24" cy="24" rx="17" ry="10" transform="rotate(-28 24 24)" fill="none" stroke="currentColor" strokeWidth="4" /><path d="M10 25c-1-10 6-18 16-18 5 0 9 2 12 5-7 8-17 13-28 13Zm2 5c9-2 20-8 28-15 5 12-4 26-17 26-5 0-10-2-13-5 10-2 21-8 29-15-8 5-17 8-27 9Z" /></>,
  planetAttack: <><path d="m2 25 9-5-8-8 12 5-5-15 12 13 9-10-4 13-8 5-6 7-11-1 7-3-7-1Z" /><ellipse cx="29" cy="30" rx="10.5" ry="20" transform="rotate(43 29 30)" /><path d="M13 45C27 47 47 27 45 13" fill="none" stroke="currentColor" strokeWidth="1.5" /></>,
  battle: <path d="m3 39 8-5-8-10 15 9L9 4l16 23L35 2l-3 27 14-13-9 19 8-4-5 11-9 2-2-9-3 6-3-9-3 9-4-5v8l-7-3-6-2Z" />,
  carrier: <path d="m21 4-5 7-1 15-5 7-3-19-4 18 2 10 10 2 5-8h8l5 8 10-2 2-10-4-18-3 19-5-7-1-15-5-7v21h-6V4Zm0 28h6v12h-6Z" />,
  // The orange faction mark and three-node group mark are separate from the
  // generic battle/social glyphs used elsewhere in the preview.
  carrierBadge: <><path d="M7 6h34l5 18-22 19L2 24 7 6Z" fill="#ff9700" /><path d="m24 12 4 7 8 1-6 5 2 8-8-4-8 4 2-8-6-5 8-1 4-7Z" fill="#073445" /><path d="m7 20 9 2-6 8-6-6 3-4Zm34 0-9 2 6 8 6-6-3-4Z" fill="#073445" /></>,
  fleetGroup: <><circle cx="24" cy="9" r="6" /><circle cx="11" cy="37" r="6" /><circle cx="37" cy="37" r="6" /><path d="M24 15v10M11 31v-7h26v7" fill="none" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" /></>,
  run: <><circle cx="31" cy="9" r="4" /><path d="m28 14-8 9 7 4-4 9 5 2 6-11-6-4 7-5Z" /><path d="m18 23-8 3 2 4 8-2Zm-4 9-7 7 4 3 8-7Z" /></>,
  attackStat: <><path d="m4 35 9-20 8 5-5 20Z" /><path d="m16 38 9-28 8 6-6 26Z" /><path d="m29 39 7-20 8 5-5 17Z" /></>,
  defenseStat: <><path d="m4 35 9-20 8 5-5 20Z" /><path d="m16 38 9-28 8 6-6 26Z" /><path d="m29 39 7-20 8 5-5 17Z" /></>,
  speedStat: <><path d="m4 35 9-20 8 5-5 20Z" /><path d="m16 38 9-28 8 6-6 26Z" /><path d="m29 39 7-20 8 5-5 17Z" /></>,
  mail: <><path d="M5 13h38L24 29 5 13Zm-1 5 13 11L4 40V18Zm40 0v22L31 29l13-11ZM8 42l12-11 4 4 4-4 12 11H8Z" /><path d="M10 7h28v3H10Z" /></>,
  social: <><circle cx="24" cy="12" r="8" /><circle cx="9" cy="16" r="6" /><circle cx="39" cy="16" r="6" /><path d="M14 28c0-7 20-7 20 0v16H14V28ZM3 28c0-5 8-7 11-3-3 4-3 10-3 17H3V28Zm42 0c0-5-8-7-11-3 3 4 3 10 3 17h8V28Z" /></>,
  bookmark: <path d="m24 3 6.3 13.4L45 18.5l-10.7 10.4L37 44l-13-7.2L11 44l2.7-15.1L3 18.5l14.7-2.1L24 3Z" />,
  alliance: <><path d="m13 5 7 5 4-8 4 8 7-5-2 13H15L13 5Z" /><circle cx="24" cy="25" r="6" /><circle cx="10" cy="27" r="5" /><circle cx="38" cy="27" r="5" /><path d="M16 36c1-6 15-6 16 0v10H16V36ZM3 36c0-4 7-6 11-2-2 4-2 8-2 12H3V36Zm42 0c0-4-7-6-11-2 2 4 2 8 2 12h9V36Z" /></>,
  settings: <><path d="m28 3 1 5 5 2 4-3 5 5-3 4 2 5 5 1v7l-5 1-2 5 3 4-5 5-4-3-5 2-1 5h-7l-1-5-5-2-4 3-5-5 3-4-2-5-5-1v-7l5-1 2-5-3-4 5-5 4 3 5-2 1-5h7Zm-3 12a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z" transform="translate(7 -2) scale(.78)" /><path d="m12 28 1 4 4 1 3-2 3 4-2 3 1 3 4 1v5l-4 1-1 3 2 3-3 3-3-2-4 1-1 4H7l-1-4-3-1-3 2-3-3 2-3-1-3-4-1v-5l4-1 1-3-2-3 3-4 3 2 3-1 1-4h5Zm-2 10a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z" transform="translate(7 2) scale(.75)" /></>,
  metal: <path d="m13 12-4 8h24l-4-8H13ZM3 24l-3 9h21l-2-9H3Zm22 0 2 9h21l-4-9H25Z" />,
  gas: <><path d="M24 4C19 14 11 24 11 32a13 13 0 0 0 26 0C37 24 29 14 24 4Z" fill="none" stroke="currentColor" strokeWidth="3.5" /><path d="M23 19c-4 6-6 11-6 15 0 5 4 8 8 7-5-5-3-14-2-22Z" /></>,
  crystal: <path d="m17 8 8-5 9 9-5 31H18L14 17l3-9ZM2 23l8-7 3 27H5L2 23Zm36-4 9 5-4 19H34l4-24Z" />,
  troops: <><path d="M11 20h26l-3 22H14L11 20Z" /><path d="M16 20v-5c0-10 16-10 16 0v5" fill="none" stroke="currentColor" strokeWidth="4" /><path d="M18 29h12" stroke="#06202c" strokeWidth="3" /></>,
  spyDrones: <><circle cx="24" cy="24" r="12" fill="none" stroke="currentColor" strokeWidth="3" /><circle cx="24" cy="24" r="4" /><path d="M24 4v8M24 36v8M4 24h8M36 24h8" stroke="currentColor" strokeWidth="3" /></>,
  cargo: <><path d="m6 15 18-9 18 9-18 9L6 15Z" /><path d="M6 15v18l18 9 18-9V15" fill="none" stroke="currentColor" strokeWidth="3" /><path d="M24 24v18" stroke="currentColor" strokeWidth="3" /></>,
  hq: <><path d="M6 12h5v10h8V12h5v27h-5V27h-8v12H6V12Z" /><path d="M31 12h9l4 4v18l-3 3 4 6h-6l-3-5h-5l-4-4V16l4-4Zm1 5v16h7V17h-7Z" /></>,
  lab: <><path d="M17 4h14v4h-3v12l11 19c2 3 0 6-4 6H13c-4 0-6-3-4-6l11-19V8h-3V4Zm7 18-8 14h16l-8-14Z" /><path d="M15 31h18v4H15Z" /></>,
  scan: <><path d="M28 5a23 23 0 0 0 17 22l-8 8a35 35 0 0 1-17-17l8-13ZM28 31l-2 9h10l2 5H13l2-5h6l2-12 5 3Z" /><circle cx="11" cy="14" r="8" fill="none" stroke="currentColor" strokeWidth="3" /><path d="M10 9h3v7h-3zm0 9h3v3h-3zM34 4h3v9h-3zM40 12h7v3h-7z" /></>,
  arrow: <path d="M13 6h10l16 18-16 18H13l15-18L13 6Z" />,
  back: <path d="M35 6H25L9 24l16 18h10L20 24 35 6Z" />,
  upgrade: <><path d="m13 12 17 29 17-29H13Z" /><path d="m1 18 10 18 4-7-6-11H1Zm8 0 10 18 4-7-6-11H9Z" opacity=".6" /></>,
  accelerate: <path d="M2 10h10l14 14-14 14H2l14-14L2 10Zm19 0h10l14 14-14 14H21l14-14-14-14Z" />,
  close: <path d="m10 6 14 14L38 6l4 4-14 14 14 14-4 4-14-14L10 42l-4-4 14-14L6 10l4-4Z" />,
  credit: <path d="m17 7 6 1-2 9h26l-3 6H20l-3 15h13l4-9h7l-7 15H8l5-21H1l2-6h11l3-10Zm12 0h13l-4 6H27l2-6Z" />,
  rank: <><path d="m23 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1 3-6Z" /><path d="m8 14 15 16 15-16 4 4-19 20L4 18l4-4Zm0 14 15 16 15-16 4 4-19 20L4 32l4-4Z" transform="translate(0 -2) scale(1 .88)" /></>
};

export function LegacyGlyph({ kind, size = 32, className = "" }: { kind: LegacyGlyphKind; size?: number; className?: string }) {
  return <svg className={`legacy-glyph ${className}`} width={size} height={size} viewBox="0 0 48 48" fill="currentColor" aria-hidden="true" focusable="false">{glyphs[kind]}</svg>;
}
