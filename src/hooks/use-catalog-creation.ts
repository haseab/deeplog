import * as React from "react";
import { apiFetch } from "@/lib/api-fetch";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import { undoWindow } from "@/lib/undo-window";

// Preview only in the initiating picker. Other entries must never send a
// temporary project/tag ID or depend on a creation that can still be undone.
export function useCatalogCreation(kind: "project" | "tag") {
  const [preview, setPreview] = React.useState<{name:string; color?:string} | null>(null);
  const active = React.useRef(false);
  function create(item: {name:string; color?:string}, apply: (saved: {id:number;name:string;color:string}) => void) {
    if (active.current) return;
    active.current = true;
    setPreview(item);
    const token = localStorage.getItem("toggl_session_token");
    const backend = browserTrackingBackend();
    undoWindow(kind === "tag" ? "New tag" : "New project", {
      failure: "Could not confirm the new " + kind + ". Check the list before trying again.",
      undo: () => setPreview(null),
      finish: () => { active.current = false; setPreview(null); },
      commit: async () => {
        const response = await apiFetch("/api/" + kind + "s", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-toggl-session-token": token || "" },
          body: JSON.stringify(item),
        });
        if (!response.ok) throw Error("Creation rejected");
        const saved = await response.json();
        if (!Number.isSafeInteger(saved?.id) || saved.id <= 0 || typeof saved.name !== "string")
          throw Error("Invalid creation response");
        if (backend === browserTrackingBackend() && token === localStorage.getItem("toggl_session_token"))
          apply({ id:saved.id, name:saved.name, color:saved.color ?? item.color });
      },
    });
  }
  return { preview, create };
}
