import type { DesktopShellBridge } from "../shared/shell-contract.js";

declare global {
  interface Window {
    readonly zhibiShell: DesktopShellBridge;
  }
}

export {};
