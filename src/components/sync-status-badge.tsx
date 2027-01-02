"use client";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  AlertCircle,
  CheckCircle2,
  HardDrive,
  RefreshCw,
  Square,
  WifiOff,
} from "lucide-react";
import React from "react";
import { canCompare, comparisonFor, readPair, setPair, sharedReviews, subscribePair } from "@/lib/together";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import { offlineWriteCount, subscribeOfflineWrites } from "@/lib/offline-writes";
import { TrackingFreshnessContext, SyncActivityContext, SyncActivityActionContext } from "@/contexts/sync-activity-context";

type SyncStatus =
  | "synced"
  | "syncing"
  | "error"
  | "session_expired"
  | "offline";

interface SyncStatusBadgeProps {
  status: SyncStatus;
  lastSyncTime?: Date;
  onReauthenticate?: () => void;
  onRetry?: () => void;
  onCancelSync?: () => void;
  className?: string;
  compact?: boolean;
}

export function SyncStatusBadge({
  status,
  lastSyncTime,
  onReauthenticate,
  onRetry,
  onCancelSync,
  className,
  compact = false,
}: SyncStatusBadgeProps) {
  const pair = React.useSyncExternalStore(subscribePair, readPair, () => null);
  const expired = pair?.connected && (pair.reauthenticate || (status === "session_expired" && browserTrackingBackend() === "toggl"));
  const review = pair?.connected && sharedReviews(pair).some(item => canCompare(pair, item) && comparisonFor(item));
  const freshness = React.useContext(TrackingFreshnessContext);
  const activity = React.useContext(SyncActivityContext);
  const activityAction = React.useContext(SyncActivityActionContext);
  const waitingWrites = React.useSyncExternalStore(subscribeOfflineWrites, offlineWriteCount, () => 0);
  const [online, setOnline] = React.useState(true);
  React.useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update(); window.addEventListener("online", update); window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  const [isHovered, setIsHovered] = React.useState(false);
  if (expired || review) return <button type="button" className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-medium text-amber-700 dark:text-amber-300" onClick={()=>{
    if (expired && pair && !pair.reauthenticate) setPair({...pair,reauthenticate:true});
    window.dispatchEvent(new Event("deeplog-shared-session"));
  }}><AlertCircle className="size-4"/>{expired ? "Reauthenticate" : "Review sharing"}</button>;
  const getStatusConfig = () => {
    if (activity === "local") return {
      icon: HardDrive, text: compact ? "Local" : "Saved locally",
      color: "text-muted-foreground", bgColor: "bg-muted/30", borderColor: "border-border",
      description: "Changes are on this device. Keep this tab open while DeepLog checks for a connection.",
      animate: false,
    };
    if ((!online || waitingWrites) && activity !== "failed" && activity !== "review") return {
      icon: WifiOff, text: waitingWrites ? "Waiting to sync" : "Offline",
      color: "text-amber-700 dark:text-amber-400", bgColor: "bg-amber-50 dark:bg-amber-900/20", borderColor: "border-amber-200 dark:border-amber-800",
      description: "Local changes are kept in this open tab and sync when the connection returns. Keep the tab open until saved.", animate: false,
    };
    if (activity === "checking" || activity === "review") {
      const reviewNeeded = activity === "review";
      return {
        icon: reviewNeeded ? AlertCircle : RefreshCw,
        text: reviewNeeded ? "Needs review" : "Checking save…",
        color: "text-amber-700 dark:text-amber-400", bgColor: "bg-amber-50 dark:bg-amber-900/20",
        borderColor: "border-amber-200 dark:border-amber-800",
        description: reviewNeeded ? "Compare the pending change with saved entries." : "Checking whether the server already saved this change.",
        actionable: Boolean(activityAction), animate: !reviewNeeded,
      };
    }
    if (activity) return {
      icon: activity === "failed" ? AlertCircle : RefreshCw,
      text: activity === "failed" ? "Not saved" : activity === "saving" ? "Saving…" : compact ? "Pending" : "Pending changes",
      color: "text-amber-700 dark:text-amber-400", bgColor: "bg-amber-50 dark:bg-amber-900/20", borderColor: "border-amber-200 dark:border-amber-800",
      description: activity === "failed" ? "An entry change could not be saved. Click to retry it." : activity === "saving" ? "Waiting for server confirmation" : "Local changes are waiting to be saved.",
      actionable: Boolean(activityAction),
      animate: activity === "saving",
    };
    if (freshness) {
      const unavailable = freshness.state === "error" || freshness.state === "offline";
      return {
        icon: unavailable ? AlertCircle : freshness.state === "checking" ? RefreshCw : CheckCircle2,
        text: freshness.state === "offline" ? "Offline" : freshness.state === "error" ? "Refresh unavailable" : freshness.state === "checking" ? "Checking changes" : "Changes checked",
        color: unavailable ? "text-amber-700 dark:text-amber-400" : "text-green-600 dark:text-green-400",
        bgColor: "bg-muted/30", borderColor: "border-border", actionable: true, animate: freshness.state === "checking",
        description: unavailable ? "Saved data may have changed on another device. Click to refresh." : freshness.checkedAt ? `Last checked for changes: ${freshness.checkedAt.toLocaleTimeString()}` : "Checking for changes from other devices.",
      };
    }
    switch (status) {
      case "synced":
        return {
          icon: CheckCircle2,
          text: "In Sync",
          color: "text-green-600 dark:text-green-400",
          bgColor: "bg-green-50 dark:bg-green-900/20",
          borderColor: "border-green-200 dark:border-green-800",
          description: lastSyncTime
            ? `Last synced: ${new Date(lastSyncTime).toLocaleTimeString()}`
            : "Data is up to date",
        };
      case "syncing":
        return {
          icon: RefreshCw,
          text: "Syncing...",
          color: "text-blue-600 dark:text-blue-400 ",
          bgColor: "bg-blue-50 dark:bg-blue-900/20",
          borderColor: "border-blue-200 dark:border-blue-800",
          description: "Fetching latest data from Toggl",
          animate: true,
        };
      case "session_expired":
        return {
          icon: AlertCircle,
          text: "Reauthenticate",
          color: "text-amber-600 dark:text-amber-400",
          bgColor: "bg-amber-50 dark:bg-amber-900/20",
          borderColor: "border-amber-200 dark:border-amber-800",
          description: "Session expired - click to refresh token",
          actionable: true,
        };
      case "error":
        return {
          icon: AlertCircle,
          text: "Sync Error",
          color: "text-red-600 dark:text-red-400",
          bgColor: "bg-red-50 dark:bg-red-900/20",
          borderColor: "border-red-200 dark:border-red-800",
          description: "Failed to sync - click to retry",
          actionable: true,
        };
      case "offline":
        return {
          icon: WifiOff,
          text: "Offline",
          color: "text-gray-600 dark:text-gray-400",
          bgColor: "bg-gray-50 dark:bg-gray-900/20",
          borderColor: "border-gray-200 dark:border-gray-800",
          description: "No internet connection",
        };
      default:
        return {
          icon: CheckCircle2,
          text: "Unknown",
          color: "text-gray-600",
          bgColor: "bg-gray-50",
          borderColor: "border-gray-200",
          description: "Status unknown",
        };
    }
  };

  const config = getStatusConfig();
  const Icon = config.icon;

  const handleClick = () => {
    if (activity) { activityAction?.(); return; }
    if (freshness) { onRetry?.(); return; }
    if (status === "syncing" && onCancelSync) {
      onCancelSync();
    } else if (status === "session_expired" && onReauthenticate) {
      onReauthenticate();
    } else if (status === "error" && onRetry) {
      onRetry();
    } else if (status === "synced" && onRetry) {
      onRetry();
    }
  };

  const showRefreshOnHover = !activity && status === "synced";
  const showStopOnHover = !activity && status === "syncing" && Boolean(onCancelSync);
  const isClickable = config.actionable || showRefreshOnHover || showStopOnHover;

  const badge = (
    <div
      className={cn(
        "inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-medium border transition-all duration-200 relative overflow-hidden min-w-[120px] justify-center",
        config.bgColor,
        config.borderColor,
        config.color,
        isClickable && "cursor-pointer hover:scale-105 hover:shadow-sm",
        showRefreshOnHover &&
          isHovered &&
          "bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400",
        compact && !activity && status === "synced" && "min-w-0 h-11 w-11 p-0 border-0 bg-transparent",
        className,
        compact && activity && "min-w-0 w-auto whitespace-nowrap",
      )}
      onClick={isClickable ? handleClick : undefined}
      role={isClickable ? "button" : undefined}
      tabIndex={isClickable ? 0 : undefined}
      onKeyDown={isClickable ? (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); handleClick(); }
      } : undefined}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div
        className={cn(
          "flex items-center gap-2 transition-all duration-200",
          (showRefreshOnHover || showStopOnHover) &&
            isHovered &&
            "blur-sm opacity-0"
        )}
      >
        <Icon className={cn("w-4 h-4", config.animate && "animate-spin")} />
        <span className={compact && !activity && status === "synced" ? "sr-only" : undefined}>{config.text}</span>
      </div>

      {showRefreshOnHover && (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-center gap-2 transition-all duration-200",
            isHovered ? "opacity-100" : "opacity-0 pointer-events-none"
          )}
        >
          <RefreshCw className="w-4 h-4" />
          {!compact && <span>Refresh (R)</span>}
        </div>
      )}

      {showStopOnHover && (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-center gap-2 transition-all duration-200",
            isHovered ? "opacity-100" : "opacity-0 pointer-events-none"
          )}
        >
          <Square className="w-3.5 h-3.5 fill-current" />
          <span>Stop (Esc)</span>
        </div>
      )}
    </div>
  );

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{badge}</TooltipTrigger>
        <TooltipContent side="top" className="text-xs">
          <p>{config.description}</p>
          {config.actionable && !activity && (
            <p className="text-xs text-muted-foreground mt-1">
              Click to{" "}
              {status === "session_expired" ? "reauthenticate" : "retry"}
            </p>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
