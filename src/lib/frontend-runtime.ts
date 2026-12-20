import type { TrackingNotification } from "./tracking-notification";
import type {TrackerPerformanceReport} from "./tracker-performance";
import type { ReactNode } from "react";
import type { AnalyticsEntry } from "./bb-analytics-range";
import type { SyncDiagnostic } from "./sync-diagnostics";
import type { RefreshTimingReport } from "./refresh-timing-data";
import type { EntryKeyboardReport } from "./deferred-entry-focus";
import type { EntryOpenReport } from "./entry-open-timing";

export type FrontendConnection = {
  active: boolean;
  openSettings: boolean;
  status: "idle" | "checking" | "connected" | "error";
  message: string;
  reconnect: (token: string) => Promise<void>;
};
export type DeepLogFrontendHost = {
  hideAppTitle?: boolean;
  verifyAutomationAccess?: () => Promise<boolean>;
  diagnosticBuild?: string;
  reportTrackerPerformance?: (value:TrackerPerformanceReport)=>void;
  viewport?: "window" | "container";
  subscribeRefreshShortcut?: (refresh: () => void) => (() => void);
  isActive?: () => boolean;
  isTrackingVisible?: () => boolean;
  subscribeTrackingVisibility?: (listener: () => void) => (() => void);
  subscribeTrackingNotifications?: (listener: (event: TrackingNotification) => void) => (() => void);
  getPortalContainer?: () => HTMLElement | undefined;
  enterMobileEditor?: () => (() => void);
  saveTogglSession?: (token: string) => Promise<string>;
  useTogglConnection?: (enabled: boolean) => FrontendConnection;
  openAnalytics?: (entry: AnalyticsEntry) => Promise<void>;
  openPendant?: (url: string) => void;
  renderAnalyticsSettings?: () => ReactNode;
  reportSyncDiagnostic?: (value: SyncDiagnostic) => void;
  reportRefreshTiming?: (value: RefreshTimingReport) => void;
  reportEntryKeyboardTiming?: (value: EntryKeyboardReport) => void;
  reportEntryOpenTiming?: (value: EntryOpenReport) => void;
  timelineUrl?: (at: number) => string;
  dashboardUrl?: (start: string, end: string) => string;
};
// Configure once before mounting. Defaults preserve the standalone application.
let host: Readonly<DeepLogFrontendHost> = Object.freeze({});
export function configureDeepLogFrontend(value: DeepLogFrontendHost) {
  host = Object.freeze({ ...value });
}
export function deepLogFrontendHost() { return host; }
/** Let embedded hosts translate the standalone Pendant route before opening it. */
export function openPendant(url: string) {
  if (host.openPendant) return host.openPendant(url);
  window.open(url, "_blank");
}
export function useFrontendConnection(enabled: boolean): FrontendConnection {
  return host.useTogglConnection?.(enabled) ?? {
    active: false, openSettings: false, status: "idle", message: "", reconnect: async () => {},
  };
}
