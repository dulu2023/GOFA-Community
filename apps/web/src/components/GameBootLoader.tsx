import { Download, LoaderCircle } from "lucide-react";

export function GameBootLoader({
  label = "正在下载银河资料",
  ariaLabel,
  detail = "正在准备游戏界面",
  progress,
  actionLabel,
  onAction
}: {
  label?: string;
  ariaLabel?: string;
  detail?: string;
  progress?: number;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="game-boot-loader" role="status" aria-label={ariaLabel ?? label} aria-live="polite">
      <div className="game-boot-loader__content">
        <div className="game-boot-loader__signal" aria-hidden="true">
          <span className="game-boot-loader__orbit" />
          <Download />
        </div>
        <strong>{label}</strong>
        <small>{detail}</small>
        <div className="game-boot-loader__track" aria-hidden="true">
          <span className={progress === undefined ? "" : "is-determinate"} style={progress === undefined ? undefined : { width: `${Math.round(progress * 100)}%` }} />
        </div>
        {actionLabel && onAction
          ? <button type="button" className="game-boot-loader__action" onClick={onAction}>{actionLabel}</button>
          : <LoaderCircle className="game-boot-loader__spinner" aria-hidden="true" />}
      </div>
    </div>
  );
}
