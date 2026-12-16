export type PreviewPlanet = {
  id: string;
  name: string;
  systemName: string;
  kind: string;
  image: string;
  owner: string;
  npcFaction?:"void"|null;
  inactive?:boolean;
  own: boolean;
  slots: number;
  abundance: readonly [number, number, number];
  fleets: number|null;
  affiliation?:import('@gofa/contracts').ViewerAffiliation|null;
  mothershipAnchor?:boolean;
  liveStats?: {speciesBonus:number;efficiency:number;headquartersLevel:number|null;alliedFleets:number|null};
};

const appearances = [
  ["海洋星球", "ocean"], ["沙漠星球", "desert"], ["丛林星球", "forest"],
  ["冰原星球", "ice"], ["火山星球", "volcanic"], ["岩石星球", "rocky"], ["海洋星球", "ocean"],
] as const;

// Preview fixtures only. Real topology, ownership and statistics remain server-owned.
export function previewSystemPlanets(systemName: string): PreviewPlanet[] {
  const specialCount = systemName === "NOTITI" ? 4 : systemName === "CHAGEA" ? 5 : null;
  // Stable per-system fixture randomness: the preview looks like a real
  // sector while refreshes never reshuffle planets. Citadels are deliberately
  // uncommon (roughly 3%), matching their rare strategic role.
  let hash = 2166136261;
  for (const char of systemName) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const next = () => { hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0; return hash / 4294967296; };
  const count = specialCount ?? 4 + Math.floor(next() * 5);
  const prefix = systemName[0] + systemName.slice(1).toLowerCase();
  return Array.from({ length: count }, (_, index) => {
    const citadel = next() < .03;
    const [kind, image] = citadel ? ["堡垒星球", "barren"] as const : appearances[index % appearances.length]!;
    return {
    id: `${systemName.toLowerCase()}-${index + 1}`,
    name: `${prefix}${index + 1}`,
    systemName,
    kind,
    image,
    owner: ["Pilot 7", "Pilot 8", "Pilot 1", "Pilot 9"][index]??'',
    affiliation:index===0?'self':index===1?'sameAlliance':index===2?'diplomaticFriend':'neutral',
    own: index === 0,
    slots: 12,
    abundance: [1.4, 1, 1.4],
    fleets: index === 0 ? 3 : 0,
    };
  });
}

export function previewListPlanet(name: string, kind: string, image: string): PreviewPlanet {
  const systemName = name.startsWith("HOME") ? "LOUHKAL" : name.replace(/\d+$/, "");
  const index = Number(name.match(/\d+$/)?.[0] ?? 1) - 1;
  const base = previewSystemPlanets(systemName)[index] ?? previewSystemPlanets(systemName)[0]!;
  return { ...base, name, kind, image, owner: "Pilot 7", own: true };
}
