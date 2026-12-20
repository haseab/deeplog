import { createContext, useContext } from "react";

// The owner and viewer share renderers. Only the owner mounts the write controller.
export const TrackerEditing = createContext(true);
export function useTrackerEditing() {
  return useContext(TrackerEditing);
}
