// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  cn,
  Button,
  Heading,
  IconButton,
  Kbd,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useShortcutKeyMap
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore
} from "react";
import { LuListTree, LuMonitorPlay, LuRedo2, LuUndo2 } from "react-icons/lu";
import { useBeforeUnload } from "react-router";
import { METHOD_EDITOR_SHORTCUTS } from "~/shortcuts";
import {
  type AddRowTarget,
  AddRowPicker,
  AddRowProvider
} from "./AddRowPicker";
import { Inspector } from "./Inspector";
import { INSPECTOR_ID, MethodTree, TreeSlice } from "./MethodTree";
import { type MethodApproval, ReviewSheet } from "./ReviewSheet";
import { useSelection, useShopFloorView } from "./selection";
import { ShopFloorPane } from "./ShopFloorPreview";
import {
  type AddOperation,
  AddOperationProvider,
  useChangeCounts,
  useChildren,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import { type RowKey, totalChanges } from "./state/model";
import {
  type MethodEditorPanels,
  MethodEditorPanelsProvider
} from "./state/panels";
import { TypingProvider } from "./state/typing";
import { WaitingStrip } from "./WaitingRequests";
import {
  CollapsePaneButton,
  PaneSlice,
  WorkspaceSplit
} from "./WorkspaceSplit";

const NO_PANELS: MethodEditorPanels = {};

/**
 * The method editor page: what the method is and its state on top, unsaved
 * changes under it, then the operations list beside the editor for the
 * selected row. Every edit stays in the draft until it is saved or submitted.
 */
export function Workspace({
  title,
  status,
  isDisabled,
  lockReason,
  notice,
  actions,
  back,
  layout,
  panels = NO_PANELS,
  approval,
  firstVersion = false
}: {
  /** The record's readable id and the name of what it makes. */
  title: string;
  /** "v1.1.0 · Draft", from the route that knows the root's lifecycle. */
  status: ReactNode;
  /** Leaves the editor for the record it belongs to: the first thing in the title row. */
  back?: ReactNode;
  /** The pane sizes this browser last left, from its cookie. */
  layout?: number[];
  isDisabled: boolean;
  /** Why the method cannot be edited, shown when `isDisabled`: a sentence, or one with its way out (Withdraw). */
  lockReason?: ReactNode;
  /** What the method belongs to beyond its root, shown under the header in every state, one line each: the change notice that owns a Draft, the version new jobs use. */
  notice?: ReactNode;
  /** Extra header actions (History, ⋯). */
  actions?: ReactNode;
  /** What the root type adds under saved rows: a job's shop floor. */
  panels?: MethodEditorPanels;
  /** Set when the changes go to an approver: a rule covers the method, or a returned request is open. */
  approval?: MethodApproval;
  /** No version of the item is Active: the review names no change size. */
  firstVersion?: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const { primary, select } = useSelection();
  const [adding, setAdding] = useState<AddRowTarget | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [previewing, setPreviewing] = useShopFloorView();
  const operations = useChildren(null, "operation");
  const counts = useChangeCounts();
  const changes = totalChanges(counts);
  const previewOperation = useMethodEditor((s) =>
    primary === null || primary.startsWith("operation:")
      ? primary
      : (s.model.parent.get(primary) ?? null)
  );

  const selectOperation = useCallback(
    (operation: RowKey) => select([operation]),
    [select]
  );

  useBeforeUnload(() => void store.getState().flush());
  useShortcutKeyMap(
    [
      {
        shortcut: METHOD_EDITOR_SHORTCUTS.undo,
        action: () => store.getState().undo()
      },
      {
        shortcut: METHOD_EDITOR_SHORTCUTS.redo,
        action: () => store.getState().redo()
      },
      {
        shortcut: METHOD_EDITOR_SHORTCUTS.review,
        action: () => changes > 0 && setReviewing(true)
      }
    ],
    { disabled: isDisabled }
  );

  const added = (key: RowKey) => {
    const linked = adding && adding.entity !== "operation" && adding.linkTo;
    setAdding(null);
    // A tool or part made for a step is linked there: the step stays open.
    if (linked) return;
    select([key]);
    requestAnimationFrame(() => document.getElementById(INSPECTOR_ID)?.focus());
  };
  // Stable, so the rows that read it do not render again with the workspace.
  const addOperation = useCallback<AddOperation>(
    (at) =>
      setAdding({
        entity: "operation",
        parent: at?.parent,
        after: at?.after,
        operationOrder: at?.operationOrder
      }),
    []
  );

  return (
    <TypingProvider>
      <AddOperationProvider value={addOperation}>
        <AddRowProvider value={setAdding}>
          <div className="flex h-full min-h-0 flex-col bg-card">
            {/* One row in a wide pane, where the title truncates; in a narrow one the actions take a second row. */}
            <header className="@container border-b border-border py-2.5 pr-4 pl-3.5">
              <div className="flex flex-col gap-2 @min-[44rem]:flex-row @min-[44rem]:items-center @min-[44rem]:gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-x-2">
                  {back}
                  <Heading
                    size="h3"
                    className="min-w-0 truncate whitespace-nowrap"
                    title={title}
                  >
                    {title}
                  </Heading>
                  <span className="shrink-0">{status}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {actions}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <IconButton
                        variant={previewing ? "active" : "secondary"}
                        icon={<LuMonitorPlay />}
                        aria-label={t`Shop floor preview`}
                        aria-pressed={previewing}
                        isDisabled={operations.length === 0}
                        onClick={() => setPreviewing(!previewing)}
                      />
                    </TooltipTrigger>
                    <TooltipContent>
                      <Trans>Shop floor preview</Trans>
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        className="ml-auto"
                        isDisabled={isDisabled || changes === 0}
                        onClick={() => setReviewing(true)}
                      >
                        {changes === 0 ? (
                          <Trans>No changes</Trans>
                        ) : approval ? (
                          <Trans>Review and submit</Trans>
                        ) : (
                          <Trans>Review and save</Trans>
                        )}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      <Kbd>⌘</Kbd>
                      <Kbd>↵</Kbd>
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>
            </header>

            {notice && (
              // One line per notice (the owning change notice, the version new jobs use).
              // A notice may render nothing (the new-jobs line, off a Draft): no empty strip then.
              <div className="flex flex-col gap-1 border-b border-border bg-muted/50 px-4 py-2 text-sm text-muted-foreground empty:hidden">
                {notice}
              </div>
            )}
            <WaitingStrip openCount={approval?.openCount ?? 0} />
            {isDisabled ? (
              <div className="border-b border-border bg-muted/50 px-4 py-2 text-sm text-muted-foreground">
                {lockReason ?? t`This method is read only.`}
              </div>
            ) : (
              <ChangesBarReveal counts={counts} total={changes} />
            )}

            <div className="min-h-0 flex-1">
              <WorkspaceSplit
                layout={layout}
                focusEditor={primary !== null}
                list={
                  previewing ? (
                    <ShopFloorPane
                      operation={previewOperation}
                      onOperation={selectOperation}
                      toolbar={
                        <>
                          <CollapsePaneButton pane="list" />
                          <Button
                            variant="ghost"
                            leftIcon={<LuListTree />}
                            onClick={() => setPreviewing(false)}
                          >
                            <Trans>Operations</Trans>
                          </Button>
                        </>
                      }
                    />
                  ) : (
                    <MethodTree
                      isDisabled={isDisabled}
                      onAddOperation={(parent) => addOperation({ parent })}
                      // No parent: the add of the "Parts on no operation" section. An
                      // operation's part is added from the operation.
                      onAddMaterial={(parent) =>
                        setAdding({
                          entity: "material",
                          parent: parent ?? null
                        })
                      }
                      toolbar={<CollapsePaneButton pane="list" />}
                    />
                  )
                }
                listSlice={
                  <PaneSlice pane="list">
                    <TreeSlice />
                  </PaneSlice>
                }
                editor={
                  <MethodEditorPanelsProvider value={panels}>
                    <Inspector
                      isDisabled={isDisabled}
                      onPreview={(operation) => {
                        if (primary === null) select([operation]);
                        setPreviewing(true);
                      }}
                    />
                  </MethodEditorPanelsProvider>
                }
                editorSlice={<PaneSlice pane="editor">{null}</PaneSlice>}
              />
            </div>

            <AddRowPicker
              target={adding}
              onClose={() => setAdding(null)}
              onAdded={added}
            />
            <ReviewSheet
              open={reviewing}
              onOpenChange={setReviewing}
              approval={approval}
              firstVersion={firstVersion}
            />
          </div>
        </AddRowProvider>
      </AddOperationProvider>
    </TypingProvider>
  );
}

/**
 * The changes bar, sliding open and shut so the panes below move smoothly
 * instead of jumping. While it closes it keeps showing the last counts it had.
 */
function ChangesBarReveal({
  counts,
  total
}: {
  counts: ReturnType<typeof useChangeCounts>;
  total: number;
}) {
  const open = total > 0;
  const [last, setLast] = useState(open ? { counts, total } : null);
  const reducedMotion = usePrefersReducedMotion();
  useEffect(() => {
    if (open) setLast({ counts, total });
  }, [open, counts, total]);
  // No transition runs under reduced motion, so nothing would clear it.
  const shown = open ? { counts, total } : reducedMotion ? null : last;
  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
      )}
      aria-hidden={!open}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget) setLast(null);
      }}
    >
      <div className="min-h-0 overflow-hidden">
        {shown && <ChangesBar counts={shown.counts} total={shown.total} />}
      </div>
    </div>
  );
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const subscribeReducedMotion = (onChange: () => void) => {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false
  );
}

function ChangesBar({
  counts,
  total
}: {
  counts: ReturnType<typeof useChangeCounts>;
  total: number;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const canUndo = useMethodEditor((s) => s.canUndo);
  const canRedo = useMethodEditor((s) => s.canRedo);
  const draftState = useMethodEditor((s) => s.draftState);
  const [confirming, setConfirming] = useState(false);
  const { edited, created, moved, deleted, linked, unlinked } = counts;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-blue-200 bg-blue-50 px-4 py-1.5 text-sm dark:border-blue-900 dark:bg-blue-950/40">
      <span className="font-medium">
        <Plural
          value={total}
          one="# unsaved change."
          other="# unsaved changes."
        />
      </span>
      <span className="text-muted-foreground">
        <Trans>Nothing changes on the shop floor until you save.</Trans>
      </span>
      <span className="flex flex-wrap gap-1.5">
        {edited > 0 && (
          <Badge variant="blue">
            <Plural value={edited} one="# edited" other="# edited" />
          </Badge>
        )}
        {created > 0 && (
          <Badge variant="green">
            <Plural value={created} one="# new" other="# new" />
          </Badge>
        )}
        {moved > 0 && (
          <Badge variant="purple">
            <Plural value={moved} one="# moved" other="# moved" />
          </Badge>
        )}
        {deleted > 0 && (
          <Badge variant="red">
            <Plural value={deleted} one="# removed" other="# removed" />
          </Badge>
        )}
        {linked > 0 && (
          <Badge variant="green">
            <Plural value={linked} one="# linked" other="# linked" />
          </Badge>
        )}
        {unlinked > 0 && (
          <Badge variant="orange">
            <Plural value={unlinked} one="# unlinked" other="# unlinked" />
          </Badge>
        )}
      </span>
      <span className="ml-auto flex items-center gap-1">
        <span className="mr-2 text-xs text-muted-foreground" aria-live="polite">
          {draftState === "saving" || draftState === "pending"
            ? t`Saving draft…`
            : draftState === "error"
              ? t`Draft not saved. Your changes are still here.`
              : draftState === "saved"
                ? t`Draft saved`
                : null}
        </span>
        <IconButton
          variant="ghost"
          size="sm"
          aria-label={t`Undo last change`}
          icon={<LuUndo2 />}
          isDisabled={!canUndo}
          onClick={() => store.getState().undo()}
        />
        <IconButton
          variant="ghost"
          size="sm"
          aria-label={t`Redo`}
          icon={<LuRedo2 />}
          isDisabled={!canRedo}
          onClick={() => store.getState().redo()}
        />
        <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
          <Trans>Discard all changes</Trans>
        </Button>
      </span>
      <Modal open={confirming} onOpenChange={setConfirming}>
        <ModalContent>
          <ModalHeader>
            <ModalTitle>
              <Trans>Discard all changes?</Trans>
            </ModalTitle>
            <ModalDescription>
              <Plural
                value={total}
                one="# unsaved change and its draft are removed. This cannot be undone."
                other="# unsaved changes and their draft are removed. This cannot be undone."
              />
            </ModalDescription>
          </ModalHeader>
          <ModalBody />
          <ModalFooter>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              <Trans>Keep editing</Trans>
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                store.getState().discard();
                setConfirming(false);
              }}
            >
              <Trans>Discard all changes</Trans>
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
