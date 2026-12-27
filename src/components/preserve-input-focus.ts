import type { MouseEvent, RefObject } from "react";

// A touch tap can still send a compatibility mousedown after pointerdown.
// Cancel the focus transfer while leaving click and keyboard activation intact.
export function preserveInputFocus(scope: RefObject<HTMLElement | null>) {
  function preventFocusTransfer(event: MouseEvent<HTMLButtonElement>) {
    const active = event.currentTarget.ownerDocument.activeElement;
    if (active?.matches("input, textarea") && scope.current?.contains(active)) {
      event.preventDefault();
    }
  }
  return { onPointerDown: preventFocusTransfer, onMouseDown: preventFocusTransfer };
}
