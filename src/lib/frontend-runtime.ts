import type { ReactNode } from "react";
import type { AnalyticsEntry } from "./bb-analytics-range";
import type { RefreshTimingReport } from "./refresh-timing-data";

export type FrontendConnection = {
  active: boolean;
  openSettings: boolean;
  status: "idle" | "checking" | "connected" | "error";
  message: string;
  reconnect: (token: string) => Promise<void>;
};
export type DeepLogFrontendHost = {
  saveTogglSession?: (token: string) => Promise<string>;
  useTogglConnection?: (enabled: boolean) => FrontendConnection;
  openAnalytics?: (entry: AnalyticsEntry) => Promise<void>;
  renderAnalyticsSettings?: () => ReactNode;
  reportRefreshTiming?: (value: RefreshTimingReport) => void;
  timelineUrl?: (at: number) => string;
  dashboardUrl?: (start: string, end: string) => string;
};
// Configure once before mounting. Defaults preserve the standalone application.
let host: Readonly<DeepLogFrontendHost> = Object.freeze({});
export function configureDeepLogFrontend(value: DeepLogFrontendHost) {
  host = Object.freeze({ ...value });
}
export function deepLogFrontendHost() { return host; }
export function useFrontendConnection(enabled: boolean): FrontendConnection {
  return host.useTogglConnection?.(enabled) ?? {
    active: false, openSettings: false, status: "idle", message: "", reconnect: async () => {},
  };
}
