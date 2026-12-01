"use client";
import * as React from "react";
export type SyncActivity = "pending" | "saving" | "failed" | "conflict" | null;
export const SyncActivityContext = React.createContext<SyncActivity>(null);
export const SyncActivityActionContext = React.createContext<(() => void) | null>(null);
