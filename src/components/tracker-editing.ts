import { createContext, useContext } from "react";

// The owner and viewer share renderers. Only the owner mounts the write controller.
export const TrackerEditing = createContext(true);
export function useTrackerEditing() {
  return useContext(TrackerEditing);
}

// A drag can end with a click. Keep the preview open while its text is selected.
export function hasSelectedText(element: HTMLElement) {
  const selection = element.ownerDocument.getSelection();
  return !!selection && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(element);
}
