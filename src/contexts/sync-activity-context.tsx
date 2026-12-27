"use client";
import * as React from "react";
export const LocalSavesContext = React.createContext<{ ids: ReadonlySet<number>; copies: ReadonlySet<string> }>({ ids: new Set(), copies: new Set() });
export type SyncActivity = "local" | "pending" | "saving" | "checking" | "review" | "failed" | null;
export const SyncActivityContext = React.createContext<SyncActivity>(null);
export const SyncActivityActionContext = React.createContext<(() => void) | null>(null);

export const TrackingFreshnessContext = React.createContext<{ state: "checking" | "current" | "offline" | "error"; checkedAt?: Date } | null>(null);
