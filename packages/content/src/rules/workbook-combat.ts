/** Community workbook: 战斗原始数据; 战斗模拟器 S115:AF123.
 * Hit values multiply attack directly because durability is hp * shield. */
export const workbookCombatModels = ["fighter", "interceptor", "bomber", "fighterMk2", "interceptorMk2", "bomberMk2"] as const;
export type WorkbookCombatModel = typeof workbookCombatModels[number];
export const workbookCombatStats = {
  fighter: { hp: 2000, shield: 50, attack: 200, hits: [50,15,5,40,12,3] },
  interceptor: { hp: 250, shield: 100, attack: 100, hits: [24,50,75,24,45,70] },
  bomber: { hp: 1125, shield: 30, attack: 150, hits: [100,7,15,85,5,15] },
  fighterMk2: { hp: 2100, shield: 60, attack: 220, hits: [60,27,6,60,21,5] },
  interceptorMk2: { hp: 275, shield: 120, attack: 120, hits: [24,60,90,30,55,95] },
  bomberMk2: { hp: 1250, shield: 35, attack: 175, hits: [100,9,20,95,9,20] }
} as const;
export const workbookFiringOrder = ["bomberMk2", "bomber", "interceptorMk2", "interceptor", "fighterMk2", "fighter"] as const;
