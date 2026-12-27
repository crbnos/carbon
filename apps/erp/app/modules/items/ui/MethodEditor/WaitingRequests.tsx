// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRevalidator } from "@carbon/query";
import {
  Badge,
  Button,
  toast,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { LuClock, LuTriangleAlert } from "react-icons/lu";
import { useSearchParams } from "react-router";
import type { WaitingRequest } from "~/modules/items/items.utils";
import {
  useMethodEditor,
  useMethodEditorStore,
  useRowWaiting,
  useWaitingRequests
} from "./state/hooks";
import type { RowKey } from "./state/model";
import { fetchWaitingHead } from "./state/reload";
import type { MethodHead } from "./state/store";
import { useTyping } from "./state/typing";

// What an author sees of the requests they sent and no approver has decided:
// a mark on each row they touch, and a strip that opens each one. Only the
// author's editor holds them (`MethodHead.waiting`).

/** `?approved=1`: the method as everyone else sees it, read only. */
export const APPROVED_VIEW_PARAM = "approved";

/** "CR-3" of "FS-1000-CR-3": the item is on screen already. */
const shortId = (readableId: string) =>
  /CR-\d+$/.exec(readableId)?.[0] ?? readableId;

const namesOf = (requests: readonly WaitingRequest[]) =>
  requests.map((r) => r.readableId).join(", ");

/** In the operations list: the row's newest waiting request, all of them on hover. */
export function WaitingMark({ rowKey }: { rowKey: RowKey }) {
  const requests = useRowWaiting(rowKey);
  const last = requests.at(-1);
  if (!last) return null;
  const id = shortId(last.readableId);
  return (
    <span
      className="flex items-center gap-1.5 truncate text-muted-foreground"
      title={namesOf(requests)}
    >
      <LuClock aria-hidden className="size-3 shrink-0" />
      <Trans>Waiting {id}</Trans>
    </span>
  );
}

/** The same mark in the inspector's header. */
export function WaitingBadge({ rowKey }: { rowKey: RowKey }) {
  const requests = useRowWaiting(rowKey);
  const last = requests.at(-1);
  if (!last) return null;
  const id = shortId(last.readableId);
  return (
    <Badge variant="yellow" className="shrink-0" title={namesOf(requests)}>
      <Trans>Waiting {id}</Trans>
    </Badge>
  );
}

const POLL_MS = 60_000;

/** What of a head's waiting requests the editor shows. */
const waitingSignature = (waiting: MethodHead["waiting"]) =>
  (waiting ?? []).map((r) => `${r.id}:${r.problem ?? ""}`).join();

/**
 * Follows the open requests: read again when the user comes back to the page,
 * each minute, and when the route's open count moves. A decided one leaves the
 * marks. The user's unsaved changes stay, less those to a row that only a
 * request no longer waiting held: a message says so. Waits while a field is
 * typed in, which the new head would empty.
 */
function useFollowWaiting(openCount: number) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const root = useMethodEditor((s) => s.root);
  const onWaiting = useMethodEditor((s) => s.onWaiting);
  const shown = waitingSignature(useWaitingRequests());
  const isTyping = useTyping() !== null;
  const { revalidate } = useRevalidator();
  const { data: head } = useQuery({
    // Keyed by what is shown: a read that began before a submit is dropped.
    queryKey: ["methodWaiting", root.type, root.id, shown, openCount],
    enabled: onWaiting && (shown !== "" || openCount > 0),
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: "always",
    gcTime: 0,
    queryFn: () => fetchWaitingHead(root)
  });
  useEffect(() => {
    if (!head || isTyping || waitingSignature(head.waiting) === shown) return;
    const count = () => store.getState().changeset().changes.length;
    const before = count();
    store.getState().refresh(head);
    if (count() < before)
      toast.warning(
        t`A request you built on is no longer waiting. The unsaved changes that needed it were removed.`
      );
    void revalidate();
  }, [head, isTyping, shown, store, revalidate, t]);
}

/**
 * The strip over the panes while the user's requests wait: how many, each one
 * to open (and withdraw), and the way to the method without them.
 */
export function WaitingStrip({ openCount }: { openCount: number }) {
  useFollowWaiting(openCount);
  const { t } = useLingui();
  const requests = useWaitingRequests();
  const store = useMethodEditorStore();
  const [, setSearchParams] = useSearchParams();
  if (requests.length === 0) return null;
  const open = (param: string, value: string) =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set(param, value);
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
  const problems = requests.filter((r) => r.problem !== null);
  return (
    <section
      aria-label={t`Waiting requests`}
      className="flex flex-col gap-1.5 border-b border-border bg-muted/50 px-4 py-1.5 text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="font-medium">
          <Plural
            value={requests.length}
            one="# request waiting for approval."
            other="# requests waiting for approval."
          />
        </span>
        <span className="text-muted-foreground">
          <Trans>
            Only you see these changes here until they are approved.
          </Trans>
        </span>
        <span className="flex min-w-0 flex-wrap gap-1">
          {requests.map((request) => (
            <RequestChip
              key={request.id}
              request={request}
              onOpen={() => open("request", request.id)}
            />
          ))}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          onClick={async () => {
            // The view opens another store: this one's draft is saved first.
            await store.getState().flush();
            open(APPROVED_VIEW_PARAM, "1");
          }}
        >
          <Trans>Show approved version</Trans>
        </Button>
      </div>
      {problems.map(({ id, readableId, problem }) => (
        <p key={id} className="flex items-start gap-1.5">
          <LuTriangleAlert
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-orange-500"
          />
          <span>
            {problem === "unplaced" ? (
              <Trans>
                {readableId} changes something this method no longer has, so it
                is not shown. Open it to see why, or withdraw it.
              </Trans>
            ) : (
              <Trans>
                {readableId} changes a value that someone else changed since.
                The approver picks one, or sends it back to you.
              </Trans>
            )}
          </span>
        </p>
      ))}
    </section>
  );
}

function RequestChip({
  request,
  onOpen
}: {
  request: WaitingRequest;
  onOpen: () => void;
}) {
  const hasProblem = request.problem !== null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="secondary"
          size="sm"
          aria-label={`${request.readableId}: ${request.message}`}
          leftIcon={
            hasProblem ? (
              <LuTriangleAlert className="text-orange-500" />
            ) : (
              <LuClock />
            )
          }
          onClick={onOpen}
        >
          {shortId(request.readableId)}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-pretty">
        {request.message}
      </TooltipContent>
    </Tooltip>
  );
}

/** Why the approved view is read only, with the way back. */
export function ApprovedViewNote() {
  const [, setSearchParams] = useSearchParams();
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span>
        <Trans>
          This is the approved version, without your waiting or unsaved changes.
        </Trans>
      </span>
      <Button
        variant="secondary"
        size="sm"
        onClick={() =>
          setSearchParams(
            (current) => {
              const next = new URLSearchParams(current);
              next.delete(APPROVED_VIEW_PARAM);
              return next;
            },
            { replace: true, preventScrollReset: true }
          )
        }
      >
        <Trans>Show my changes</Trans>
      </Button>
    </span>
  );
}
