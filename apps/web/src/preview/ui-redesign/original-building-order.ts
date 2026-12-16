import type {StructureType} from '@gofa/contracts';

// Presentation only: never reorder persistent building slots.
export const originalBuildingOrder:readonly StructureType[]=[
  'citadelRelicCenter','headquarters','metalExtractor','gasExtractor','crystalExtractor',
  'shipyard','barracks','scanningArray','laboratory','storageTradeCenter',
  'planetaryDefense',
];
