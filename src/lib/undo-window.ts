import { markToastSaving, toast } from "./toast";
import { browserTrackingBackend } from "./tracking-backend";

// The caller owns the preview. Undo and submission are mutually exclusive,
// including dismissal, keyboard shortcuts and background submission.
export function undoWindow(message: string, options: {
  undo: () => void;
  commit?: () => Promise<void>;
  finish?: () => void;
  failure?: string;
}) {
  const backend = browserTrackingBackend();
  const token = localStorage.getItem("toggl_session_token");
  let pending = true;
  function finish() {
    if (id !== undefined) toast.dismiss(id);
    options.finish?.();
  }
  function cancel() {
    if (!pending) return;
    pending = false;
    clearTimeout(timer);
    options.undo();
    finish();
  }
  function submit() {
    if (!pending) return;
    pending = false;
    clearTimeout(timer);
    if (!options.commit) return finish();
    if (id !== undefined) markToastSaving(id, "Saving changes…");
    const sameAccount = () => backend === browserTrackingBackend() &&
      token === localStorage.getItem("toggl_session_token");
    if (!sameAccount()) {
      options.undo();
      finish();
      return;
    }
    void options.commit().catch(() => {
      options.undo();
      toast.error(options.failure ?? "Could not save this change. Check the entry and try again.");
    }).finally(finish);
  }
  const id = toast(message + " · Undo available", {
    duration: Infinity, submitAction: submit,
    action: { label: "Undo (⌘Z)", onClick: cancel },
  });
  const timer = setTimeout(submit, parseInt(localStorage.getItem("toast_duration") ?? "4000", 10));
  return { cancel, submit };
}
