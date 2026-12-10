// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  SHORTCUTS,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import {
  LuEllipsisVertical,
  LuHistory,
  LuPackage,
  LuPlus,
  LuTrash,
  LuUndo2
} from "react-icons/lu";
import { useBlocker } from "react-router";
import type { MethodRoot } from "../../items.models";
import {
  type MethodDocumentJson,
  type MethodDraftState,
  methodDocumentFromJson
} from "../../items.utils";
import { AddRowDialog, type NewRowTarget } from "./AddRowDialog";
import {
  type MethodEditorPanels,
  MethodEditorPanelsProvider,
  MethodEditorProvider,
  NO_PANELS,
  useMethodEditor,
  useMethodEditorApi
} from "./context";
import { HistoryPanel } from "./HistoryPanel";
import { MoveToOperationDialog } from "./MoveToOperationDialog";
import { Outline } from "./Outline";
import { ReviewDialog } from "./ReviewDialog";
import type { DraftState } from "./store";
import { WhereUsedMatrix } from "./WhereUsedMatrix";

type MethodEditorProps = {
  root: MethodRoot;
  document: MethodDocumentJson;
  draft: MethodDraftState["draft"];
  /** A hint only: the commit refuses a method that does not take changes. */
  isDisabled: boolean;
  title: string;
  /** Panels this root type adds under saved rows. */
  panels?: MethodEditorPanels;
};

/**
 * The whole method in one place: edits gather as a private draft and are
 * saved together, on review, as one commit.
 */
export function MethodEditor({
  root,
  document,
  draft,
  isDisabled,
  title,
  panels = NO_PANELS
}: MethodEditorProps) {
  const head = useMemo(() => methodDocumentFromJson(document), [document]);
  return (
    <MethodEditorProvider
      key={`${root.type}:${root.id}`}
      root={root}
      head={head}
      draft={draft}
    >
      <MethodEditorPanelsProvider value={panels}>
        <MethodEditorCard isDisabled={isDisabled} title={title} />
      </MethodEditorPanelsProvider>
    </MethodEditorProvider>
  );
}

// Undo in a text field is the field's own.
const outsideTextFields = (event: KeyboardEvent) => {
  const target = event.target as HTMLElement | null;
  return !(
    target?.isContentEditable ||
    target?.tagName === "INPUT" ||
    target?.tagName === "TEXTAREA"
  );
};

function MethodEditorCard({
  isDisabled,
  title
}: {
  isDisabled: boolean;
  title: string;
}) {
  const { t } = useLingui();
  const store = useMethodEditorApi();
  const count = useMethodEditor((s) => s.changes.length);
  const canUndo = useMethodEditor((s) => s.history.length > 0);
  const draftState = useMethodEditor((s) => s.draftState);
  const [adding, setAdding] = useState<NewRowTarget | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  return (
    <>
      <Card className="@container">
        <HStack className="flex-wrap justify-between gap-y-0">
          <CardHeader className="min-w-48 flex-1">
            <CardTitle>{title}</CardTitle>
            <CardDescription>
              {count > 0 ? (
                <>
                  <Plural
                    value={count}
                    one="# unsaved change"
                    other="# unsaved changes"
                  />
                  <DraftStatus state={draftState} />
                </>
              ) : (
                <Trans>All changes saved</Trans>
              )}
            </CardDescription>
          </CardHeader>
          <CardAction>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <IconButton
                aria-label={t`Undo`}
                variant="secondary"
                icon={<LuUndo2 />}
                isDisabled={isDisabled || !canUndo}
                shortcut={SHORTCUTS.undo}
                shortcutGuard={outsideTextFields}
                onClick={() => store.getState().undo()}
              />
              <Button
                variant="secondary"
                leftIcon={<LuPlus />}
                isDisabled={isDisabled}
                aria-label={t`Add Operation`}
                onClick={() => setAdding({ entity: "operation" })}
              >
                <span className="@max-md:sr-only">
                  <Trans>Add Operation</Trans>
                </span>
              </Button>
              <Button
                isDisabled={isDisabled || count === 0}
                shortcut={SHORTCUTS.save}
                onClick={() => setReviewing(true)}
              >
                <Trans>Review & Save</Trans>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    aria-label={t`More method actions`}
                    variant="secondary"
                    icon={<LuEllipsisVertical />}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[200px]">
                  <DropdownMenuItem onClick={() => setShowHistory(true)}>
                    <DropdownMenuIcon icon={<LuHistory />} />
                    <Trans>History</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={isDisabled}
                    onClick={() => setAdding({ entity: "material" })}
                  >
                    <DropdownMenuIcon icon={<LuPackage />} />
                    <Trans>Add Part to the Whole Method</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    destructive
                    disabled={isDisabled || count === 0}
                    onClick={() => store.getState().discard()}
                  >
                    <DropdownMenuIcon icon={<LuTrash />} />
                    <Trans>Discard Changes</Trans>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </CardAction>
        </HStack>
        <CardContent>
          <Tabs defaultValue="outline" className="flex flex-col gap-3">
            <TabsList className="self-start">
              <TabsTrigger value="outline">
                <Trans>Outline</Trans>
              </TabsTrigger>
              <TabsTrigger value="where-used">
                <Trans>Where Used</Trans>
              </TabsTrigger>
            </TabsList>
            <TabsContent value="outline">
              <Outline
                isDisabled={isDisabled}
                onAdd={setAdding}
                onMoveToOperation={setMoving}
              />
            </TabsContent>
            <TabsContent value="where-used">
              <WhereUsedMatrix isDisabled={isDisabled} />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
      <AddRowDialog target={adding} onClose={() => setAdding(null)} />
      <MoveToOperationDialog rowKey={moving} onClose={() => setMoving(null)} />
      <ReviewDialog open={reviewing} onClose={() => setReviewing(false)} />
      <HistoryPanel open={showHistory} onClose={() => setShowHistory(false)} />
      <LeaveGuard />
      <span className="sr-only" aria-live="polite">
        {draftState === "error" ? t`The draft could not be saved` : ""}
      </span>
    </>
  );
}

function DraftStatus({ state }: { state: DraftState }) {
  switch (state) {
    case "pending":
    case "saving":
      return (
        <>
          {" · "}
          <Trans>Saving draft…</Trans>
        </>
      );
    case "saved":
      return (
        <>
          {" · "}
          <Trans>Draft saved</Trans>
        </>
      );
    case "error":
      return (
        <span className="text-red-600 dark:text-red-400">
          {" · "}
          <Trans>Draft not saved</Trans>
        </span>
      );
    default:
      return null;
  }
}

/**
 * Asks before leaving while the latest changes are not yet in the saved
 * draft; once they are, leaving loses nothing and is not asked about.
 */
function LeaveGuard() {
  const store = useMethodEditorApi();
  const unsafe = useMethodEditor(
    (s) => s.changes.length > 0 && s.draftState !== "saved"
  );
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      unsafe && currentLocation.pathname !== nextLocation.pathname
  );
  const blocked = blocker.state === "blocked";
  return (
    <Modal
      open={blocked}
      onOpenChange={(open) => {
        if (!open && blocked) blocker.reset();
      }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Leave the method?</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>
              Your latest changes are not in your draft yet. Save the draft to
              keep them for later.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <Button
            variant="secondary"
            onClick={() => blocked && blocker.proceed()}
          >
            <Trans>Leave without saving</Trans>
          </Button>
          <Button
            onClick={async () => {
              await store.getState().flushDraft();
              if (store.getState().draftState === "saved" && blocked) {
                blocker.proceed();
              }
            }}
          >
            <Trans>Save draft and leave</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
