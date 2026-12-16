import type { ReactNode } from "react";
import { OriginalGlyph, type OriginalGlyphKind } from "./OriginalGlyph.js";

export function OriginalRoundButton({ label, glyph, onClick, disabled, className = "" }: {
  label: string; glyph: OriginalGlyphKind; onClick(): void; disabled?: boolean; className?: string;
}) {
  return <button type="button" className={`original-round-button ${className}`} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <span><OriginalGlyph kind={glyph} size={30} /></span>
  </button>;
}

// Chinese retail screenshots: 002.starlist, 003.shiplist, 008.information.
// Presentation only: live data and commands stay in each feature controller.
export function OriginalPanelHeader({ glyph, title, onClose, children }: {
  glyph: OriginalGlyphKind; title: string; onClose(): void; children?: ReactNode;
}) {
  return <header className="original-panel-header">
    <span className="original-panel-header__glyph"><OriginalGlyph kind={glyph} size={44} /></span>
    {children}
    <h2>{title}</h2>
    <OriginalRoundButton label="关闭" glyph="close" onClick={onClose} />
  </header>;
}
