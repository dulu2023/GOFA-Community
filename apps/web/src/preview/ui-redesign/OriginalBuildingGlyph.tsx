import type {BuildingType} from './planet-building-state.js';
import {Shield} from 'lucide-react';

type Kind = BuildingType | 'planetType' | 'rank' | 'slots' | 'efficiency' | 'wrench';
export function OriginalBuildingGlyph({kind, size = 32}: {kind: Kind; size?: number}) {
  // Retain the existing defense insignia until its source crop is verified.
  if (kind === 'planetaryDefense') return <Shield size={size} fill="currentColor" />;
  return <img className="original-building-glyph" src={`/assets/preview-ui/building-glyphs/${kind}.png`} width={size} height={size} alt="" />;
}
