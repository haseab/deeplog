import React from "react";
import { onAppBackground } from "./app-background";
import { toast as sonnerToast } from "sonner";
import { recordToastDiagnostic } from "./toast-diagnostics";

// Simple global deduplication for toasts
let lastToast: { message: string; timestamp: number } | null = null;

type ToastId = string | number;

type ActiveToastActions = {
  undo: ((event?: React.MouseEvent<HTMLButtonElement>) => void) | null;
  submit: (() => boolean | void) | null;
  backgroundSubmit: (() => boolean | void) | null;
};

// Actions are owned by their toast. Keep the most recent actionable toast as
// the keyboard target without allowing unrelated informational toasts to
// erase an operation that is waiting to be submitted or undone.
const activeToastActions = new Map<ToastId, ActiveToastActions>();
let currentToastId: ToastId | null = null;
const actionListeners = new Set<() => void>();
let stopBackground: (() => void) | undefined;
const submitBackgroundActions = () => {
  // Snapshot ownership: a submit can synchronously replace or remove a toast.
  for (const [id, actions] of [...activeToastActions]) {
    if (activeToastActions.get(id) !== actions || !actions.backgroundSubmit) continue;
    try {
      if (actions.backgroundSubmit() === false) continue;
      if (activeToastActions.get(id) === actions) activeToastActions.delete(id);
      sonnerToast.dismiss(id);
    } catch {
      sonnerToast.error("Could not start saving. Reopen DeepLog to review the pending change.");
    }
  }
  refreshCurrentToastId();
};
const publishActions = () => {
  if (activeToastActions.size && !stopBackground) stopBackground = onAppBackground(submitBackgroundActions);
  else if (!activeToastActions.size && stopBackground) { stopBackground(); stopBackground = undefined; }
  for (const listener of actionListeners) listener();
};
export const subscribeUndo = (listener: () => void) => { actionListeners.add(listener); return () => { actionListeners.delete(listener); }; };

const findLatestToastId = (
  predicate: (actions: ActiveToastActions) => boolean
): ToastId | null => {
  let latestToastId: ToastId | null = null;
  for (const [toastId, actions] of activeToastActions) {
    if (predicate(actions)) latestToastId = toastId;
  }
  return latestToastId;
};

const refreshCurrentToastId = () => {
  currentToastId = findLatestToastId(
    (actions) => actions.undo !== null || actions.submit !== null
  );
  publishActions();
};

type ToastOptions = NonNullable<Parameters<typeof sonnerToast>[1]> & {
  submitAction?: () => boolean | void;
  // Bulk review can opt into background submission without changing Cmd+Enter.
  backgroundSubmitAction?: () => boolean | void;
};

export const toast: ((message: string, options?: ToastOptions) => ToastId | undefined) & Pick<typeof sonnerToast, "success" | "error" | "info" | "warning" | "loading" | "dismiss" | "promise"> = (
  message: string,
  options?: ToastOptions
) => {
  const now = Date.now();
  const hasUndoAction =
    options?.action &&
    typeof options.action === "object" &&
    "onClick" in options.action &&
    typeof options.action.onClick === "function";
  const isActionableToast = Boolean(options?.submitAction || options?.backgroundSubmitAction || hasUndoAction);

  // Prevent duplicate informational toasts within 300ms. Every actionable
  // mutation must retain its own toast so repeated Cmd/Ctrl+Z can undo it.
  if (
    !isActionableToast &&
    lastToast &&
    lastToast.message === message &&
    now - lastToast.timestamp < 300
  ) {
    return;
  }

  lastToast = { message, timestamp: now };

  const { submitAction, backgroundSubmitAction, ...toastOptions } = options || {};
  if (isActionableToast) toastOptions.className = [toastOptions.className, "mobile-quiet-toast"].filter(Boolean).join(" ");
  const ownedSubmitAction = submitAction || null;
  let shouldSubmitOnDismiss = ownedSubmitAction !== null || backgroundSubmitAction !== undefined;
  const runAction = (action: (() => boolean | void) | null | undefined) => {
    if (!shouldSubmitOnDismiss) return false;
    const result = action?.();
    if (result === false) return false;
    shouldSubmitOnDismiss = false;
    return true;
  };

  const runSubmitAction = () => runAction(ownedSubmitAction);
  const runBackgroundAction = () => runAction(backgroundSubmitAction ?? ownedSubmitAction);

  let wrappedUndoAction:
    | ((event?: React.MouseEvent<HTMLButtonElement>) => void)
    | null = null;

  // Store undo action if present
  if (toastOptions.action && typeof toastOptions.action === 'object' && 'onClick' in toastOptions.action && typeof toastOptions.action.onClick === 'function') {
    const originalOnClick = toastOptions.action.onClick;
    wrappedUndoAction = (event?: React.MouseEvent<HTMLButtonElement>) => {
      // Undo and submit are mutually exclusive.
      shouldSubmitOnDismiss = false;
      activeToastActions.delete(toastId);
      if (currentToastId === toastId) refreshCurrentToastId();
      originalOnClick(event as React.MouseEvent<HTMLButtonElement>);
    };

    toastOptions.action = {
      ...toastOptions.action,
      onClick: wrappedUndoAction,
    };

    // Clear undo action when toast is dismissed
    const originalOnDismiss = toastOptions.onDismiss;
    const originalOnAutoClose = toastOptions.onAutoClose;

    toastOptions.onDismiss = (toast) => {
      recordToastDiagnostic({ event: "toast.dismissed", toastId, reason: "user-dismiss" });
      activeToastActions.delete(toastId);
      if (currentToastId === toastId) refreshCurrentToastId();
      if (ownedSubmitAction) runSubmitAction();
      originalOnDismiss?.(toast);
    };

    toastOptions.onAutoClose = (toast) => {
      recordToastDiagnostic({ event: "toast.dismissed", toastId, reason: "auto-close" });
      shouldSubmitOnDismiss = false;
      activeToastActions.delete(toastId);
      if (currentToastId === toastId) refreshCurrentToastId();
      originalOnAutoClose?.(toast);
    };
  }

  const toastId: ToastId = sonnerToast(message, toastOptions);
  recordToastDiagnostic({ event: "toast.rendered", toastId, active: isActionableToast });
  if (wrappedUndoAction || ownedSubmitAction || backgroundSubmitAction) {
    activeToastActions.set(toastId, {
      undo: wrappedUndoAction,
      submit: ownedSubmitAction ? runSubmitAction : null,
      backgroundSubmit: backgroundSubmitAction || ownedSubmitAction ? runBackgroundAction : null,
    });
    currentToastId = toastId;
    publishActions();
  }
  return toastId;
};

// Export function to trigger undo via keyboard
export const triggerUndo = () => {
  const toastId = findLatestToastId((actions) => actions.undo !== null);
  if (toastId === null) return false;
  const actions = activeToastActions.get(toastId);
  if (!actions?.undo) return false;

  activeToastActions.delete(toastId);
  refreshCurrentToastId();
  actions.undo();
  sonnerToast.dismiss(toastId);
  return { toastId };
};

export const getLatestUndoToastId = () =>
  findLatestToastId((actions) => actions.undo !== null);

/** A submitted write cannot be undone. Retire only this toast's actions. */
export const markToastSaving = (toastId: ToastId, message: string) => {
  activeToastActions.delete(toastId);
  refreshCurrentToastId();
  // Sonner merges updates by ID; an omitted action retains the old Undo.
  sonnerToast.loading(message, { id: toastId, action: null, className: "mobile-quiet-toast" });
};

// Submit the operation behind the active undo toast immediately.
export const triggerToastSubmit = (event?: KeyboardEvent) => {
  // The table listens in capture, before React's editor handlers. Let the
  // focused editor save its current draft before considering a pending toast.
  if (event) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return false;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [data-row-editor-content="true"]')) return false;
  }
  const toastId = findLatestToastId((actions) => actions.submit !== null);
  if (toastId === null) return false;
  const actions = activeToastActions.get(toastId);
  if (!actions?.submit) return false;

  if (actions.submit() === false) return false;
  activeToastActions.delete(toastId);
  refreshCurrentToastId();
  sonnerToast.dismiss(toastId);
  return true;
};

// Export function to clear undo action without dismissing toast
export const clearUndoAction = () => {
  activeToastActions.clear();
  currentToastId = null;
  publishActions();
};

// Export function to check if there's an active toast
export const hasActiveToast = () => {
  return activeToastActions.size > 0;
};

// Re-export other toast methods
toast.success = sonnerToast.success;
toast.error = sonnerToast.error;
toast.info = sonnerToast.info;
toast.warning = sonnerToast.warning;
toast.loading = sonnerToast.loading;
toast.dismiss = (toastId?: ToastId) => {
  recordToastDiagnostic({ event: "toast.dismissed", toastId, reason: "programmatic" });
  // Programmatic dismissal (including the end of an undo window) must also
  // retire its keyboard actions. Sonner doesn't call onDismiss for this path.
  if (toastId === undefined) activeToastActions.clear();
  else activeToastActions.delete(toastId);
  refreshCurrentToastId();
  return sonnerToast.dismiss(toastId);
};
toast.promise = sonnerToast.promise;
