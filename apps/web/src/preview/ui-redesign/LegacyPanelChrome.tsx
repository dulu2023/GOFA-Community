import type { ReactNode } from "react";
import type { Ship } from "lucide-react";
import { LegacyGlyph } from "./LegacyGlyph.js";

export function Circle({ label, children, onClick, className = "", disabled = false }: {
  label: string; children: ReactNode; onClick?: () => void; className?: string; disabled?: boolean;
}) {
  return <button type="button" className={`legacy-circle ${className}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>;
}

export function RowArrow() {
  return <span className="legacy-circle legacy-circle--decorative" aria-hidden="true"><LegacyGlyph kind="arrow" size={30} /></span>;
}

export function Title({ icon: Icon, title, subtitle, onClose, control, closeLabel = "关闭面板",closeIcon }: {
  icon: typeof Ship; title: string; subtitle?: string; onClose(): void; control?: ReactNode; closeLabel?: string;closeIcon?:ReactNode;
}) {
  return <header className={`legacy-panel-title${control ? " legacy-panel-title--with-control" : ""}`}>
    <span className="legacy-title-icon">{title === "任务" ? <LegacyGlyph kind="scan" size={40} /> : title === "星球列表" ? <LegacyGlyph kind="planet" size={40} /> : title === "信息" ? <LegacyGlyph kind="mail" size={36} /> : title === "管理舰队" || title === "派遣舰队" || title === "开始任务" || title.startsWith("航母飞船") ? <LegacyGlyph kind="carrier" size={38} /> : <Icon size={30} />}</span>
    {control}
    <div className="legacy-title-copy"><h2>{title}</h2>{subtitle && <small>{subtitle}</small>}</div>
    <Circle label={closeLabel} onClick={onClose}>{closeIcon??<LegacyGlyph kind="close" size={23} />}</Circle>
  </header>;
}

export function SectionHeading({ children }: { children: ReactNode }) {
  return <h3 className="legacy-campaign-section-title">{children}</h3>;
}
