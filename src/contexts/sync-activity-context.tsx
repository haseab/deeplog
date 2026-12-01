"use client";
import * as React from "react";
export type SyncActivity = "pending" | "saving" | "failed" | null;
export const SyncActivityContext = React.createContext<SyncActivity>(null);
export const SyncActivityActionContext = React.createContext<(() => void) | null>(null);
