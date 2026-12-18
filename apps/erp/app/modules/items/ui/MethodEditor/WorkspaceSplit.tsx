// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  IconButton,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useShortcutKeyMap
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { createContext, useContext, useMemo, useRef, useState } from "react";
import {
  LuChevronLeft,
  LuChevronRight,
  LuPanelLeft,
  LuPanelRight
} from "react-icons/lu";
import type { ImperativePanelHandle } from "react-resizable-panels";
import { getPanelGroupElement } from "react-resizable-panels";
import { METHOD_EDITOR_SHORTCUTS } from "~/shortcuts";
import { setMethodEditorLayout } from "~/utils/resizable-panels";

export type WorkspacePane = "list" | "editor";
/** A pane is shown, shrunk to a slice (`collapsed`) or taken off the page (`hidden`). */
export type PaneState = "open" | "collapsed" | "hidden";

type WorkspaceSplitContext = {
  state: Record<WorkspacePane, PaneState>;
  actions: {
    toggle: (pane: WorkspacePane) => void;
    collapse: (pane: WorkspacePane) => void;
    hide: (pane: WorkspacePane) => void;
    open: (pane: WorkspacePane) => void;
  };
};

const SplitContext = createContext<WorkspaceSplitContext | null>(null);

/** The workspace's panes and what can be done to them; inside `WorkspaceSplit` only. */
export function useWorkspaceSplit() {
  const context = useContext(SplitContext);
  if (!context)
    throw new Error("useWorkspaceSplit is used outside WorkspaceSplit");
  return context;
}

/** About 48 px of a desk-width workspace. */
const SLICE_SIZE = 4;
const OTHER: Record<WorkspacePane, WorkspacePane> = {
  list: "editor",
  editor: "list"
};

/**
 * The operations list beside the editor, split by a handle that drags,
 * collapses each side to a slice, and restores. Sizes are kept per browser by
 * a cookie (`setMethodEditorLayout`), so the server paints them. Phones stack the panes; `focusEditor`
 * shows the editor alone.
 */
const GROUP_ID = "method-editor-split";
/** As long as the panes' slide: `--ease-panel` over 300ms. */
const GLIDE_MS = 300;
let glideTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Lets the panes slide to the sizes the next collapse or open gives them. Only
 * then: a drag on the handle must follow the pointer with no lag.
 */
function glide() {
  const group = getPanelGroupElement(GROUP_ID);
  if (!group) return;
  group.dataset.glide = "";
  clearTimeout(glideTimer);
  glideTimer = setTimeout(() => delete group.dataset.glide, GLIDE_MS);
}

export function WorkspaceSplit({
  list,
  listSlice,
  editor,
  editorSlice,
  focusEditor,
  layout
}: {
  list: ReactNode;
  listSlice: ReactNode;
  editor: ReactNode;
  editorSlice: ReactNode;
  focusEditor: boolean;
  /** The sizes this browser last left (`[list, editor]`): painted from the first frame. */
  layout?: number[];
}) {
  const { t } = useLingui();
  const panels = {
    list: useRef<ImperativePanelHandle>(null),
    editor: useRef<ImperativePanelHandle>(null)
  };
  const saved = layout?.length === 2 ? layout : undefined;
  const isSlice = (size: number | undefined) =>
    size !== undefined && size <= SLICE_SIZE + 0.5;
  const [collapsed, setCollapsed] = useState<Record<WorkspacePane, boolean>>({
    list: isSlice(saved?.[0]),
    editor: isSlice(saved?.[1])
  });
  const [hidden, setHidden] = useState<WorkspacePane | null>(null);

  const context = useMemo<WorkspaceSplitContext>(() => {
    const open = (pane: WorkspacePane) => {
      setHidden((h) => (h === pane ? null : h));
      glide();
      panels[pane].current?.expand();
    };
    const collapse = (pane: WorkspacePane) => {
      // Never both: the other side opens first.
      open(OTHER[pane]);
      glide();
      panels[pane].current?.collapse();
    };
    return {
      state: {
        list:
          hidden === "list" ? "hidden" : collapsed.list ? "collapsed" : "open",
        editor:
          hidden === "editor"
            ? "hidden"
            : collapsed.editor
              ? "collapsed"
              : "open"
      },
      actions: {
        open,
        collapse,
        hide: (pane) => {
          open(OTHER[pane]);
          setHidden(pane);
        },
        toggle: (pane) =>
          panels[pane].current?.isCollapsed() || hidden === pane
            ? open(pane)
            : collapse(pane)
      }
    };
    // The refs are stable; only the pane states change the context.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [collapsed, hidden]);

  useShortcutKeyMap([
    {
      shortcut: METHOD_EDITOR_SHORTCUTS.toggleList,
      action: () => context.actions.toggle("list")
    },
    {
      shortcut: METHOD_EDITOR_SHORTCUTS.toggleEditor,
      action: () => context.actions.toggle("editor")
    }
  ]);

  const pane = (
    which: WorkspacePane,
    content: ReactNode,
    slice: ReactNode,
    defaultSize: number
  ) =>
    hidden === which ? null : (
      <ResizablePanel
        id={which}
        order={which === "list" ? 1 : 2}
        ref={panels[which]}
        defaultSize={defaultSize}
        minSize={which === "list" ? 24 : 26}
        collapsible
        collapsedSize={SLICE_SIZE}
        onCollapse={() => setCollapsed((c) => ({ ...c, [which]: true }))}
        onExpand={() => setCollapsed((c) => ({ ...c, [which]: false }))}
        compactFocus={which === "editor" && focusEditor}
        className="@container flex min-h-0 flex-col"
      >
        {collapsed[which] ? slice : content}
      </ResizablePanel>
    );

  return (
    <SplitContext.Provider value={context}>
      <ResizablePanelGroup
        id={GROUP_ID}
        direction="horizontal"
        onLayout={(sizes) => setMethodEditorLayout(document, sizes)}
        stackOnCompact
        className="relative min-h-0 flex-1 border-t border-border data-[glide]:[&>[data-panel]]:transition-[flex-grow] data-[glide]:[&>[data-panel]]:duration-300 data-[glide]:[&>[data-panel]]:ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:[&>[data-panel]]:transition-none!"
      >
        {hidden === "list" && (
          <EdgeTab side="left" onClick={() => context.actions.open("list")}>
            {t`Operations`}
          </EdgeTab>
        )}
        {pane("list", list, listSlice, saved?.[0] ?? 58)}
        <ResizableHandle
          withHandle
          aria-label={t`Resize the list and the editor`}
          onDoubleClick={() => {
            context.actions.open("list");
            context.actions.open("editor");
          }}
        />
        {pane("editor", editor, editorSlice, saved?.[1] ?? 42)}
        {hidden === "editor" && (
          <EdgeTab side="right" onClick={() => context.actions.open("editor")}>
            {t`Editor`}
          </EdgeTab>
        )}
      </ResizablePanelGroup>
    </SplitContext.Provider>
  );
}

function EdgeTab({
  side,
  onClick,
  children
}: {
  side: "left" | "right";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "animate-in fade-in duration-200 ease-out motion-reduce:animate-none",
        side === "left"
          ? "slide-in-from-left-2 absolute top-1/2 left-0 z-10 flex h-7 -translate-y-1/2 items-center gap-1 rounded-r-lg border border-l-0 border-border bg-card pr-2.5 pl-1.5 text-xs font-medium shadow-sm"
          : "slide-in-from-right-2 absolute top-1/2 right-0 z-10 flex h-7 -translate-y-1/2 items-center gap-1 rounded-l-lg border border-r-0 border-border bg-card pr-1.5 pl-2.5 text-xs font-medium shadow-sm"
      )}
    >
      {side === "left" && <LuChevronRight className="size-3.5" />}
      {children}
      {side === "right" && <LuChevronLeft className="size-3.5" />}
    </button>
  );
}

/** The pane button that shrinks a pane to its slice. */
export function CollapsePaneButton({ pane }: { pane: WorkspacePane }) {
  const { t } = useLingui();
  const { actions } = useWorkspaceSplit();
  const label = pane === "list" ? t`Collapse the list` : t`Collapse the editor`;
  return (
    <IconButton
      variant="ghost"
      aria-label={label}
      icon={pane === "list" ? <LuPanelLeft /> : <LuPanelRight />}
      onClick={() => actions.collapse(pane)}
      className="hidden md:inline-flex"
    />
  );
}

/** A collapsed pane: a restore button on top, the caller's content under it, and a hide button at the foot. */
export function PaneSlice({
  pane,
  children
}: {
  pane: WorkspacePane;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { actions } = useWorkspaceSplit();
  return (
    <div className="flex h-full flex-col items-center gap-1.5 bg-muted/40 py-2 animate-in fade-in duration-200 motion-reduce:animate-none">
      <IconButton
        variant="ghost"
        aria-label={pane === "list" ? t`Show the list` : t`Show the editor`}
        icon={pane === "list" ? <LuPanelLeft /> : <LuPanelRight />}
        onClick={() => actions.open(pane)}
      />
      <div className="my-0.5 w-5 border-t border-border" />
      <div className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-hidden">
        {children}
      </div>
      <IconButton
        variant="ghost"
        size="sm"
        aria-label={pane === "list" ? t`Hide the list` : t`Hide the editor`}
        icon={pane === "list" ? <LuChevronLeft /> : <LuChevronRight />}
        onClick={() => actions.hide(pane)}
      />
    </div>
  );
}
