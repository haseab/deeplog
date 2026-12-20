"use client";

import { hasSelectedText, useTrackerEditing } from "./tracker-editing";

import { recordToastDiagnostic } from "@/lib/toast-diagnostics";
import { useDescriptionDrafts } from "@/contexts/description-drafts-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import Link from "@tiptap/extension-link";
import { Editor, EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import * as React from "react";
import { flushSync } from "react-dom";
import ReactMarkdown from "react-markdown";
import {
  descriptionHtmlToMarkdown,
  descriptionMarkdownToHtml,
} from "@/lib/description-markdown";
import { RecentTimersPopover } from "./recent-timers-popover";
import { resetRecentTimerRanking } from "@/lib/recent-timers-cache";
import { recordDescriptionItemSelection } from "@/lib/description-item-cache";
import { documentDescriptionCompletion } from "@/lib/description-completions";
import { parseDescription, type DescriptionCompletion } from "@/lib/description-sections";

const MARKDOWN_LINK_DETECTION_REGEX = /\[[^\]]+\]\([^)]+\)/;
const MARKDOWN_LIST_DETECTION_REGEX = /^\s*(?:[-+*]|\d+[.)])\s+/m;

type Project = {
  id: number;
  name: string;
  color: string;
};

type Tag = {
  id: number;
  name: string;
};

interface ExpandableDescriptionProps {
  entryId?: number;
  description: string;
  onSave?: (newDescription: string, notify?: boolean, undoDescription?: string) => void;
  onEditingChange?: (isEditing: boolean, instanceId: string) => void;
  onNavigateNext?: () => void;
  onNavigateVertical?: (direction: "up" | "down" | "left" | "right") => void;
  projects?: Project[];
  availableTags?: Tag[];
  onRecentTimerSelect?: (entry: {
    section?: "context";
    description: string;
    projectId: number | null;
    tagIds: number[];
  }) => void;
  "data-testid"?: string;
}

// Every draft change publishes a new context value. Resolve just this row
// here so unrelated drafts never rebuild its editor or Markdown preview.
export function ExpandableDescription(props: ExpandableDescriptionProps) {
  const drafts = useDescriptionDrafts();
  const { entryId, description } = props;
  if (!useTrackerEditing()) return <DescriptionPreview description={description} />;
  return <DescriptionEditor
    {...props}
    description={entryId === undefined ? description : drafts?.getDescription(entryId, description) ?? description}
    getDescription={drafts?.getDescription}
    hasPendingDescriptionToast={drafts?.hasPendingDescriptionToast}
    offlineDrafting={!!entryId && entryId > 0 && !!drafts}
  />;
}

const DescriptionEditor = React.memo(function DescriptionEditor({
  entryId,
  description: snapshot,
  getDescription,
  offlineDrafting,
  hasPendingDescriptionToast,
  onSave,
  onEditingChange,
  onNavigateNext,
  onNavigateVertical,
  projects = [],
  availableTags = [],
  onRecentTimerSelect,
  "data-testid": dataTestId,
}: ExpandableDescriptionProps & {
  getDescription?: (id: number, fallback: string) => string;
  offlineDrafting: boolean;
  hasPendingDescriptionToast?: (id: number) => boolean;
}) {
  // Closing and immediately reopening can precede the draft publication.
  const description = entryId === undefined ? snapshot : getDescription?.(entryId, snapshot) ?? snapshot;
  const autosaveRef = React.useRef(onSave);
  autosaveRef.current = onSave;
  React.useEffect(() => {
    recordToastDiagnostic({ event: "editor.mounted", entryId, editor: "description" });
    return () => recordToastDiagnostic({ event: "editor.unmounted", entryId, editor: "description" });
  }, [entryId]);
  const editorInstanceId = React.useId();
  const [isEditing, setIsEditing] = React.useState(false);
  const [showLinkDialog, setShowLinkDialog] = React.useState(false);
  const [linkUrl, setLinkUrl] = React.useState("");
  const [linkText, setLinkText] = React.useState("");
  const [triggerPosition, setTriggerPosition] = React.useState({ x: 0, y: 0 });
  const [currentCharCount, setCurrentCharCount] = React.useState(0);
  const [isCaretOnFirstLine, setIsCaretOnFirstLine] = React.useState(true);
  const [showRecentTimers, setShowRecentTimers] = React.useState(false);
  const [completionContext, setCompletionContext] = React.useState<DescriptionCompletion | null>(null);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);
  const [recentTimersRevision, setRecentTimersRevision] = React.useState(0);
  const justSelectedTimerRef = React.useRef(false);
  const recentTimersRef = React.useRef<Array<{
    description: string;
    projectId: number | null;
    tagIds: number[];
  }>>([]);

  const handleTimersChange = React.useCallback((timers: typeof recentTimersRef.current) => {
    recentTimersRef.current = timers;
  }, []);

  const handleRecentTimersOpenChange = React.useCallback((open: boolean) => {
    console.debug("[ExpandableDescription] Recent timers open changed", {
      open,
    });
    setShowRecentTimers(open);
  }, []);

  const MAX_CHARS = 3000;

  const markdownToHtml = descriptionMarkdownToHtml;

  // Create a ref for the editor to avoid dependency issues
  const editorRef = React.useRef<Editor>(null);
  const editorContainerRef = React.useRef<HTMLDivElement>(null);
  const isEditingRef = React.useRef(false);
  const hasLocalEditsRef = React.useRef(false);
  const editStartDescriptionRef = React.useRef(description);
  const isApplyingExternalContentRef = React.useRef(false);
  const closedSelectionRef = React.useRef<{
    entryId: number | undefined;
    description: string;
    from: number;
    to: number;
  } | null>(null);

  // ProseMirror documents are immutable. Selection, update, autosave and
  // explicit save can all read the same document in a single keystroke.
  const markdown = React.useRef<{ doc: Editor["state"]["doc"]; value: string } | null>(null);
  const pendingFocus = React.useRef<{ from: number; to: number } | "end" | null>(null);
  const getMarkdownContent = React.useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return "";
    const doc = editor.state.doc;
    if (markdown.current?.doc !== doc) {
      markdown.current = { doc, value: descriptionHtmlToMarkdown(editor.getHTML()) };
    }
    return markdown.current.value;
  }, []);

  const rememberSelection = React.useCallback(() => {
    const currentEditor = editorRef.current;
    if (!currentEditor) return;
    const { from, to } = currentEditor.state.selection;
    closedSelectionRef.current = { entryId, description: getMarkdownContent(), from, to };
  }, [entryId, getMarkdownContent]);

  // Notify parent of editing state changes
  React.useEffect(() => {
    isEditingRef.current = isEditing;
    onEditingChange?.(isEditing, editorInstanceId);
  }, [isEditing, onEditingChange, editorInstanceId]);

  // The row can disappear without going through the normal close path (for
  // example, while an optimistic entry is reconciled). Always release the
  // parent's editor registration when this instance unmounts.
  const onEditingChangeRef = React.useRef(onEditingChange);
  React.useEffect(() => {
    onEditingChangeRef.current = onEditingChange;
  }, [onEditingChange]);
  React.useEffect(
    () => () => {
      onEditingChangeRef.current?.(false, editorInstanceId);
    },
    [editorInstanceId]
  );

  // Handle click outside to save and close editor
  React.useEffect(() => {
    if (!isEditing || !editorRef.current) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;

      // Use this editor's container. A split can briefly leave more than one
      // row editor mounted, so a document-wide query can select another row.
      const editorContainer = editorContainerRef.current;
      if (!editorContainer) return;

      // Check if click is outside the editor container
      if (!editorContainer.contains(target)) {
        // Also check if it's not the link dialog
        const popoverContent = document.querySelector('[role="dialog"]');
        if (popoverContent && popoverContent.contains(target)) {
          return; // Clicked in dialog, don't close
        }

        // Save and close
        rememberSelection();
        const newContent = getMarkdownContent();
        if (newContent !== description || (hasLocalEditsRef.current && newContent !== editStartDescriptionRef.current)) {
          onSave?.(newContent, true, editStartDescriptionRef.current);
        }
        setIsEditing(false);
      }
    };

    // Add listener
    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isEditing, description, getMarkdownContent, onSave, rememberSelection]);

  // Update character count when editor content changes
  const completionInput = React.useRef<{ doc: Editor["state"]["doc"]; from: number } | null>(null);
  const updateCharCount = React.useCallback(() => {
    if (editorRef.current) {
      const { doc, selection: { from } } = editorRef.current.state;
      if (completionInput.current?.doc === doc && completionInput.current.from === from) return;
      completionInput.current = { doc, from };
      const content = getMarkdownContent();
      setCurrentCharCount(content.length);
      const completion = documentDescriptionCompletion(doc, from);
      setCompletionContext(completion);
      setSearchQuery(completion?.section === "activity" ? completion.activity : completion?.query ?? "");
    }
  }, [getMarkdownContent]);

  const isOverLimit = currentCharCount > MAX_CHARS;
  const remainingChars = MAX_CHARS - currentCharCount;

  const updateCaretLine = React.useCallback((currentEditor: Editor) => {
    const { selection } = currentEditor.state;

    // A selection is not a typing caret, so keep the counter available while
    // the user is selecting text.
    if (!selection.empty) {
      setIsCaretOnFirstLine(false);
      return;
    }

    try {
      const editorElement = currentEditor.view.dom;
      const domSelection = window.getSelection();
      const anchorNode = domSelection?.anchorNode;

      if (
        !domSelection?.rangeCount ||
        !anchorNode ||
        !editorElement.contains(anchorNode)
      ) {
        setIsCaretOnFirstLine(true);
        return;
      }

      const editorStyles = window.getComputedStyle(editorElement);
      const caretRect = domSelection.getRangeAt(0).getBoundingClientRect();
      const editorRect = editorElement.getBoundingClientRect();
      const computedLineHeight = Number.parseFloat(editorStyles.lineHeight);
      const lineHeight = Number.isFinite(computedLineHeight)
        ? computedLineHeight
        : 20;
      const paddingTop = Number.parseFloat(editorStyles.paddingTop) || 0;
      const firstLineTop = editorRect.top + paddingTop;

      setIsCaretOnFirstLine(
        Math.abs(caretRect.top - firstLineTop) < lineHeight / 2
      );
    } catch {
      // Hide the counter until TipTap has mounted enough DOM to measure the
      // caret. Selection updates will recalculate it immediately afterward.
      setIsCaretOnFirstLine(true);
    }
  }, []);

  const initialContent = React.useMemo(() => markdownToHtml(description), [description, markdownToHtml]);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        horizontalRule: false,
        codeBlock: false,
        // Keep the existing explicit link configuration and v2 document behavior.
        link: false,
        listKeymap: false,
        underline: false,
        trailingNode: false,
      }),
      Link.configure({
        openOnClick: false,
        autolink: false,
        HTMLAttributes: {
          class: "text-blue-500 hover:underline transition-colors",
        },
      }),
    ],
    content: initialContent,
    editorProps: {
      attributes: {
        class: `description-editor prose prose-sm dark:prose-invert max-w-none focus:outline-none min-h-[24px] p-3 border rounded-md resize-none leading-tight transition-all duration-200 ${
          isOverLimit
            ? "border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20"
            : "border-border/60 focus:border-primary/50 focus:ring-2 focus:ring-primary/10"
        }`,
      },
      handlePaste: (_view, event) => {
        const pastedText = event.clipboardData?.getData("text/plain");

        if (
          !editor ||
          !pastedText ||
          (!MARKDOWN_LINK_DETECTION_REGEX.test(pastedText.trim()) &&
            !MARKDOWN_LIST_DETECTION_REGEX.test(pastedText))
        ) {
          return false;
        }

        event.preventDefault();
        editor.chain().focus().insertContent(markdownToHtml(pastedText)).run();
        setTimeout(() => {
          updateCharCount();
        }, 0);
        return true;
      },
      handleKeyDown: (view, event) => {
        if (event.isComposing || view.composing) return false;
        if (
          (event.metaKey || event.ctrlKey) &&
          !event.shiftKey &&
          !event.altKey &&
          ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(
            event.key
          )
        ) {
          event.preventDefault();
          event.stopPropagation();
          setShowRecentTimers(false);
          setHighlightedIndex(0);
          saveAndExit(true);
          setTimeout(() => {
            onNavigateVertical?.(
              event.key === "ArrowDown"
                ? "down"
                : event.key === "ArrowUp"
                  ? "up"
                  : event.key === "ArrowRight"
                    ? "right"
                    : "left"
            );
          }, 0);
          return true;
        }

        if (event.key === "Escape") {
          console.debug("[ExpandableDescription] TipTap received Escape", {
            showRecentTimers,
            showLinkDialog,
            isEditing,
          });
        }

        // Dismiss suggestions before a later Escape cancels the edit session.
        if (event.key === "Escape" && showRecentTimers && completionContext && recentTimersRef.current.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setShowRecentTimers(false);
          setHighlightedIndex(0);
          return true;
        }

        // Handle arrow keys when recent timers popover is open
        if (showRecentTimers && completionContext) {
          // Handle Cmd/Ctrl + Enter to save and exit even when popover is open
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.stopPropagation();
            setShowRecentTimers(false);
            setHighlightedIndex(0);
            saveAndExit(true);
            return true;
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setHighlightedIndex((prev) => {
              // Need to get count from the popover, but we'll handle it there
              return prev + 1;
            });
            return true;
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setHighlightedIndex((prev) => Math.max(0, prev - 1));
            return true;
          } else if (completionContext?.section === "activity" && event.key.toLowerCase() === "d" && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            const selectedTimer = recentTimersRef.current[highlightedIndex];
            if (selectedTimer) {
              resetRecentTimerRanking(selectedTimer.description, selectedTimer.projectId, selectedTimer.tagIds);
              setHighlightedIndex(0);
              setRecentTimersRevision((revision) => revision + 1);
            }
            return true;
          } else if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
            const selectedTimer = recentTimersRef.current[highlightedIndex];
            if (!selectedTimer || !documentDescriptionCompletion(view.state.doc, view.state.selection.from)) return false;
            event.preventDefault();
            selectSuggestion(selectedTimer);
            return true;
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancelEditing();
            return true;
          } else if (event.key === "Tab") {
            event.preventDefault();
            event.stopPropagation();
            // Close popover first
            setShowRecentTimers(false);
            setHighlightedIndex(0);
            // Then navigate to next cell (same as normal Tab behavior)
            saveAndExit(true);
            onNavigateNext?.();
            return true;
          }
          // For any other key when popover is open, let it through to the editor
          // so user can continue typing
          return false;
        }

        // Handle Space to show recent timers
        if (event.key === " " && !showRecentTimers) {
          setShowRecentTimers(true);
          setHighlightedIndex(0);
          // Maintain focus on the editor after popover opens
          setTimeout(() => {
            if (document.activeElement?.closest('[role="dialog"]')) return;
            editor?.commands.focus();
          }, 0);
          // Don't prevent default - let the space be typed
          return false;
        }

        // Handle Command/Ctrl + Enter to save and exit
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();

          saveAndExit(true);

          // Add a subtle flash effect for the keyboard shortcut
          const editorElement = view.dom.closest(".editor-container");
          editorElement?.classList.add("flash-success");
          setTimeout(() => {
            editorElement?.classList.remove("flash-success");
          }, 300);

          return true; // Handled
        }

        // Handle Command/Ctrl + K for link dialog
        if (event.key === "k" && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();

          // Get selected text to pre-fill link text
          const { from, to } = view.state.selection;
          const selectedText = view.state.doc.textBetween(from, to);
          if (selectedText) {
            setLinkText(selectedText);
          }

          // Set position for the dialog trigger
          const rect = view.dom.getBoundingClientRect();
          setTriggerPosition({
            x: rect.left + 20,
            y: rect.top - 10,
          });
          setShowLinkDialog(true);

          return true; // Handled
        }

        // Handle Command/Ctrl + Shift + K to remove link
        if (event.key === "k" && (event.metaKey || event.ctrlKey) && event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();

          editor?.chain().focus().unsetLink().run();

          return true; // Handled
        }

        // Handle Escape key
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();

          if (showLinkDialog) {
            setShowLinkDialog(false);
            setLinkUrl("");
            setLinkText("");
          } else {
            cancelEditing();
          }

          return true; // Handled
        }

        // Handle Tab to navigate to next cell
        if (event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();

          saveAndExit(true);
          onNavigateNext?.();

          return true; // Handled
        }

        return false; // Not handled, let editor process normally
      },
    },
    onSelectionUpdate: () => {
      updateCharCount();
      setHighlightedIndex(0);
      setShowRecentTimers(!!editorRef.current?.state.selection.empty);
    },
    onUpdate: () => {
      if (
        isEditingRef.current &&
        !isApplyingExternalContentRef.current
      ) {
        hasLocalEditsRef.current = true;
        recordToastDiagnostic({ event: "description.edit", entryId });
        if (offlineDrafting) autosaveRef.current?.(getMarkdownContent());
      }
      updateCharCount();
      if (isEditingRef.current && !isApplyingExternalContentRef.current) {
        setShowRecentTimers(true);
        setHighlightedIndex(0);
      }
    },
    // Remove onBlur - we handle closing via click outside detection now
  });

  React.useEffect(() => {
    if (!editor || !isEditing) return;

    let animationFrame: number | null = null;
    const scheduleMeasurement = () => {
      if (animationFrame !== null) return;
      animationFrame = window.requestAnimationFrame(() => {
        animationFrame = null;
        updateCaretLine(editor);
      });
    };

    // TipTap's transaction callbacks run before soft-wrapped text has its
    // final layout. Native selection/input events plus an animation frame give
    // us the caret's rendered line after layout settles.
    document.addEventListener("selectionchange", scheduleMeasurement);
    editor.view.dom.addEventListener("input", scheduleMeasurement);
    scheduleMeasurement();

    return () => {
      document.removeEventListener("selectionchange", scheduleMeasurement);
      editor.view.dom.removeEventListener("input", scheduleMeasurement);
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
      }
    };
  }, [editor, isEditing, updateCaretLine]);

  // Handle refocusing when popover closes
  React.useEffect(() => {
    // If popover closes due to no results, refocus the editor ONLY if still in editing mode
    // But don't refocus if we just selected a timer (we want to exit editing mode)
    if (!showRecentTimers && isEditing && editor && !justSelectedTimerRef.current) {
      setTimeout(() => {
        if (document.activeElement?.closest('[role="dialog"]')) return;
        editor.commands.focus();
      }, 0);
    }
    // Reset the flag after a delay to allow the click handler to check it
    if (!showRecentTimers && justSelectedTimerRef.current) {
      setTimeout(() => {
        justSelectedTimerRef.current = false;
      }, 300);
    }
  }, [showRecentTimers, isEditing, editor]);

  React.useEffect(() => {
    // Set the editor ref for markdown conversion
    editorRef.current = editor;

    const currentContent = getMarkdownContent();
    const contentMismatch = description !== currentContent;

    // Split reconciliation can update a row while its editor stays mounted.
    // Accept that external value while the editor is still pristine, but do
    // not overwrite text the user has actually changed locally.
    if (
      editor &&
      contentMismatch &&
      (!isEditing || !hasLocalEditsRef.current)
    ) {
      // Convert markdown to HTML before setting content
      isApplyingExternalContentRef.current = true;
      editor.commands.setContent(markdownToHtml(description), { emitUpdate: false });
      isApplyingExternalContentRef.current = false;
      hasLocalEditsRef.current = false;
      // Update character count after setting content
      setTimeout(() => {
        updateCharCount();
      }, 0);
    }
  }, [
    description,
    editor,
    isEditing,
    getMarkdownContent,
    markdownToHtml,
    updateCharCount,
  ]);

  const handleClick = () => {
    // Don't reopen if we just selected a timer
    if (justSelectedTimerRef.current) {
      return;
    }

    if (!isEditing) {
      const previousSelection = closedSelectionRef.current;
      const resumeSelection = entryId !== undefined &&
        hasPendingDescriptionToast?.(entryId) &&
        previousSelection?.entryId === entryId &&
        previousSelection.description === description
          ? previousSelection
          : null;
      const currentContent = getMarkdownContent();
      if (editor && currentContent !== description) {
        isApplyingExternalContentRef.current = true;
        editor.commands.setContent(markdownToHtml(description), { emitUpdate: false });
        isApplyingExternalContentRef.current = false;
      }
      editStartDescriptionRef.current = description;
      hasLocalEditsRef.current = false;
      isEditingRef.current = true;
      setIsEditing(true);
      setCurrentCharCount(description.length);

      // Opening the editor should always offer matching recent timers. The
      // popover remains hidden when the cache has no matching entries.
      setSearchQuery(description);
      setShowRecentTimers(true);
      setHighlightedIndex(0);

      completionInput.current = null;
      pendingFocus.current = resumeSelection ?? "end";
    }
  };

  React.useLayoutEffect(() => {
    if (!isEditing || !editor || !pendingFocus.current) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (document.activeElement?.closest('[role="dialog"]') || editor.isDestroyed) return;
    // EditorContent has attached its view. Set the caret before the first
    // paint, without a delayed callback that could steal the next click.
    editor.commands.setTextSelection(target === "end" ? editor.state.doc.content.size : target);
    editor.view.focus();
    updateCharCount();
  }, [isEditing, editor, updateCharCount]);

  const saveAndExit = async (synchronous = false) => {
    if (editor) {
      rememberSelection();
      const currentContent = getMarkdownContent();

      // Only save if content has actually changed
      if (currentContent !== description || (hasLocalEditsRef.current && currentContent !== editStartDescriptionRef.current)) {
        onSave?.(currentContent, true, editStartDescriptionRef.current);
      }
      if (synchronous) {
        // Cmd/Ctrl+Enter is commonly followed immediately by Tab. Flush both
        // editing states now so the table can handle that next key instead of
        // allowing native focus to fall through to the page body.
        flushSync(() => {
          isEditingRef.current = false;
          hasLocalEditsRef.current = false;
          setIsEditing(false);
          onEditingChange?.(false, editorInstanceId);
        });
      } else {
        isEditingRef.current = false;
        hasLocalEditsRef.current = false;
        setIsEditing(false);
      }
    }
  };

  const cancelEditing = () => {
    closedSelectionRef.current = null;
    console.debug("[ExpandableDescription] Cancelling editor and dropdown", {
      isEditing,
      showRecentTimers,
    });
    const hadLocalEdits = hasLocalEditsRef.current;
    const originalDescription = hadLocalEdits ? editStartDescriptionRef.current : description;
    isEditingRef.current = false;
    hasLocalEditsRef.current = false;
    // Typing persists offline drafts immediately. Restore the edit-session
    // snapshot through the same revision-aware path so an in-flight upload
    // cannot acknowledge or overwrite the cancellation.
    if (offlineDrafting && hadLocalEdits) {
      autosaveRef.current?.(originalDescription);
    }
    setIsEditing(false);
    setCurrentCharCount(originalDescription.length);
    isApplyingExternalContentRef.current = true;
    editor?.commands.setContent(markdownToHtml(originalDescription), { emitUpdate: false });
    isApplyingExternalContentRef.current = false;
    // setContent can synchronously run onUpdate while the previous editing
    // state is still visible, so close the recent-timers UI after the reset.
    setShowRecentTimers(false);
    setHighlightedIndex(0);
  };

  const selectSuggestion = (entry: (typeof recentTimersRef.current)[number]) => {
    if (!editor || !editor.state.selection.empty) return;
    const completion = documentDescriptionCompletion(editor.state.doc, editor.state.selection.from);
    if (!completion) return;
    if (completion.section === "activity") {
      recordDescriptionItemSelection(parseDescription(entry.description).activity, "activity");
      justSelectedTimerRef.current = true;
      if (onRecentTimerSelect) onRecentTimerSelect(entry);
      else onSave?.(entry.description, true, editStartDescriptionRef.current);
      setShowRecentTimers(false);
      setIsEditing(false);
      setHighlightedIndex(0);
      return;
    }
    const preceding = editor.state.doc.textBetween(Math.max(0, completion.from - 1), completion.from);
    const insertion = preceding === "-" ? ` ${entry.description}` : entry.description;
    const inserted = editor.chain().focus().insertContentAt(
      { from: completion.from, to: completion.to },
      { type: "text", text: insertion }
    ).run();
    if (inserted) {
      recordDescriptionItemSelection(entry.description, completion.section);
      if (completion.section === "context" && projects.some(project => project.id === entry.projectId) && onRecentTimerSelect) {
        justSelectedTimerRef.current = true;
        onRecentTimerSelect({ ...entry, description: getMarkdownContent(), section: "context" });
        setIsEditing(false);
      }
    }
    setShowRecentTimers(false);
    setHighlightedIndex(0);
  };

  const handleInsertLink = () => {
    if (!editor || !linkUrl.trim()) return;

    let url = linkUrl.trim();

    // Convert relative URLs to absolute URLs
    if (!url.match(/^https?:\/\//)) {
      url = `https://${url}`;
    }

    const text = linkText.trim() || linkUrl.trim(); // Use original input for display text

    // Get current selection or insert at cursor
    const { from, to } = editor.state.selection;
    const selectedText = editor.state.doc.textBetween(from, to);

    if (selectedText) {
      // Replace selected text with link
      editor
        .chain()
        .focus()
        .deleteSelection()
        .insertContent(`<a href="${url}">${text || selectedText}</a>`)
        .run();
    } else {
      // Insert link at cursor position
      editor
        .chain()
        .focus()
        .insertContent(`<a href="${url}">${text}</a>`)
        .run();
    }

    // Reset dialog state
    setLinkUrl("");
    setLinkText("");
    setShowLinkDialog(false);

    // Focus back to editor
    setTimeout(() => {
      editor.commands.focus();
      updateCharCount();
    }, 100);
  };

  if (!description && !isEditing) {
    return (
      <div
        onClick={handleClick}
        data-testid={dataTestId}
        className="text-muted-foreground italic cursor-pointer p-2 hover:bg-accent/50 rounded-md transition-all duration-200 hover:text-accent-foreground group min-w-0 max-w-full overflow-hidden"
      >
        <span className="group-hover:translate-x-0.5 transition-transform duration-200 inline-block truncate text-ellipsis whitespace-nowrap w-full">
          Click to add description
        </span>
      </div>
    );
  }

  if (isEditing && editor) {
    return (
      <RecentTimersPopover
        open={showRecentTimers && !!completionContext}
        onOpenChange={handleRecentTimersOpenChange}
        searchQuery={searchQuery}
        projects={projects}
        availableTags={availableTags}
        completionContext={completionContext?.section === "activity" ? null : completionContext}
        refreshRevision={recentTimersRevision}
        onSelect={selectSuggestion}
        highlightedIndex={highlightedIndex}
        onHighlightedIndexChange={setHighlightedIndex}
        onTimersChange={handleTimersChange}
        onEscapeKeyDown={(event) => {
          console.debug(
            "[ExpandableDescription] Received Escape from recent timers portal",
            {
              isEditing,
              showRecentTimers,
              defaultPrevented: event.defaultPrevented,
            }
          );
          event.stopPropagation();
          setShowRecentTimers(false);
          setHighlightedIndex(0);
        }}
      >
        <div
          ref={editorContainerRef}
          className="w-full min-w-0 max-w-full editor-container"
          data-row-editor-content="true"
          data-testid={dataTestId}
        >
          <div className="relative min-w-0 max-w-full">
            <EditorContent
              editor={editor}
              className="w-full min-w-0 max-w-full"
            />

          {/* Character Counter */}
          {!isCaretOnFirstLine && (
            <div
              data-testid="description-character-counter"
              className={`absolute top-2 right-2 text-xs px-2 py-1 rounded-md backdrop-blur-sm pointer-events-none ${
                isOverLimit
                  ? "text-red-600 bg-red-50/90 dark:bg-red-900/20 dark:text-red-400"
                  : remainingChars < 100
                  ? "text-amber-600 bg-amber-50/90 dark:bg-amber-900/20 dark:text-amber-400"
                  : "text-muted-foreground bg-background/90"
              }`}
            >
              {remainingChars}
            </div>
          )}

          {/* Link Dialog */}
          <Popover open={showLinkDialog} onOpenChange={setShowLinkDialog}>
            <PopoverTrigger asChild>
              <div
                className="absolute pointer-events-none"
                style={{
                  left: triggerPosition.x,
                  top: triggerPosition.y,
                  width: 1,
                  height: 1,
                }}
              />
            </PopoverTrigger>
            <PopoverContent className="w-80 p-4" side="top" align="start">
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="link-url">URL</Label>
                  <Input
                    id="link-url"
                    placeholder="https://example.com"
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleInsertLink();
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setShowLinkDialog(false);
                        setLinkUrl("");
                        setLinkText("");
                      }
                    }}
                    autoFocus
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="link-text">Link Text (optional)</Label>
                  <Input
                    id="link-text"
                    placeholder="Link text"
                    value={linkText}
                    onChange={(e) => setLinkText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleInsertLink();
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setShowLinkDialog(false);
                        setLinkUrl("");
                        setLinkText("");
                      }
                    }}
                  />
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={handleInsertLink}
                    disabled={!linkUrl.trim()}
                  >
                    Insert Link
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => {
                      editor?.chain().focus().unsetLink().run();
                      setShowLinkDialog(false);
                      setLinkUrl("");
                      setLinkText("");
                    }}
                  >
                    Remove Link
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setShowLinkDialog(false);
                      setLinkUrl("");
                      setLinkText("");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                <div className="text-xs text-muted-foreground">
                  Press Enter to insert, Esc to cancel
                </div>
              </div>
            </PopoverContent>
          </Popover>
          </div>
        </div>
      </RecentTimersPopover>
    );
  }

  return <DescriptionPreview description={description} handleClick={handleClick} dataTestId={dataTestId} />;
});

function DescriptionPreview({ description, handleClick, dataTestId }: {
  description: string;
  handleClick?: () => void;
  dataTestId?: string;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const toggleExpanded = () => setExpanded(value => !value);
  if (!description) return <div className="p-2 italic text-muted-foreground">No description</div>;
  return (
    <div
      onClick={handleClick ?? (event => {
        if (expanded && hasSelectedText(event.currentTarget)) return;
        toggleExpanded();
      })}
      role={handleClick ? undefined : "button"}
      tabIndex={handleClick ? undefined : 0}
      aria-expanded={handleClick ? undefined : expanded}
      onKeyDown={handleClick ? undefined : event => {
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        toggleExpanded();
      }}
      data-testid={dataTestId}
      className="cursor-pointer hover:bg-accent/30 rounded-md p-2 transition-transform duration-200 hover:scale-[1.01] group active:scale-[0.99] w-full min-w-0 max-w-full overflow-hidden"
    >
      <div className={expanded ? "cursor-text select-text whitespace-pre-wrap [overflow-wrap:anywhere] text-sm" : "w-full overflow-hidden text-ellipsis text-base md:text-sm group-hover:text-accent-foreground transition-colors min-w-0 max-w-full md:truncate md:whitespace-nowrap break-words"}>
        <ReactMarkdown
          components={{
            p: ({ children }) => <span>{children}</span>,
            a: ({ href, children }) => (
              <a
                href={href}
                className="text-blue-500 hover:underline transition-colors"
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
              >
                {children}
              </a>
            ),
            strong: ({ children }) => (
              <strong className="font-semibold">{children}</strong>
            ),
            em: ({ children }) => <em className="italic">{children}</em>,
            ul: ({ children }) => (
              <ul className="list-disc list-inside">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="list-decimal list-inside">{children}</ol>
            ),
          }}
        >
          {expanded ? description : description.split("\n")[0]}
        </ReactMarkdown>
      </div>
    </div>
  );
}
