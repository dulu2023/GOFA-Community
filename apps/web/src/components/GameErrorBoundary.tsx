import { Component, type ErrorInfo, type ReactNode } from "react";
import { GameBootLoader } from "./GameBootLoader.js";

export class GameErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Game interface failed to render", error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return <GameBootLoader label="页面加载遇到问题" detail="请重新加载页面后再试" actionLabel="重新加载" onAction={() => window.location.reload()} />;
    }
    return this.props.children;
  }
}
