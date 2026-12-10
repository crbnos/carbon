// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MaterialRequestDelivery } from "@carbon/database/material-request";
import { actionOutcome, useAction } from "@carbon/query";
import { Button, Modal, ModalContent, toast } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { LuCheck, LuPackageCheck, LuX } from "react-icons/lu";
import { useFetcher } from "react-router";
import { path } from "#/utils/path";
import { DeliverBody } from "./DeliverDialog";
import { ACTION_KEYS, type MaterialRequestTarget, type Result } from "./dialog";
import { DismissBody } from "./DismissDialog";

type Dialog = "deliver" | "dismiss";

const ActionsContext = createContext<{
  actions: { open: (dialog: Dialog, target: MaterialRequestTarget) => void };
} | null>(null);

/**
 * Hosts a page's material request dialogs and toasts their answers. The
 * dialogs live here rather than in a card: when realtime takes a request off
 * the board while a second feeder has it open, the dialog stays and says what
 * became of it.
 */
export function MaterialRequestActions({ children }: { children: ReactNode }) {
  useMaterialRequestToasts();
  // The target stays after a dialog closes, so it closes with its content.
  const [target, setTarget] = useState<MaterialRequestTarget | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const value = useMemo(
    () => ({
      actions: {
        open: (next: Dialog, request: MaterialRequestTarget) => {
          setTarget(request);
          setDialog(next);
        }
      }
    }),
    []
  );
  const close = () => setDialog(null);

  return (
    <ActionsContext.Provider value={value}>
      {children}
      {target && (
        <>
          <Modal
            open={dialog === "deliver"}
            onOpenChange={(open) => !open && close()}
          >
            {/* Wide on a desk, so the bins sit in a grid, not a tall column. */}
            <ModalContent size="xlarge">
              <DeliverBody target={target} onClose={close} />
            </ModalContent>
          </Modal>
          <Modal
            open={dialog === "dismiss"}
            onOpenChange={(open) => !open && close()}
          >
            <ModalContent>
              <DismissBody target={target} onClose={close} />
            </ModalContent>
          </Modal>
        </>
      )}
    </ActionsContext.Provider>
  );
}

function useMaterialRequestActions() {
  const context = useContext(ActionsContext);
  if (!context) {
    throw new Error(
      "Render material request buttons inside MaterialRequestActions"
    );
  }
  return context.actions;
}

/** Toasts the answers to a page's material request actions. */
function useMaterialRequestToasts() {
  const { t } = useLingui();
  useAnswers(ACTION_KEYS.deliver, (data, ok) =>
    ok
      ? toast.success(data.message ?? t`Delivered`)
      : toast.error(data.message ?? t`Failed to deliver`)
  );
  useAnswers(ACTION_KEYS.close, (data, ok) =>
    ok
      ? toast.success(data.message ?? t`Request closed`)
      : toast.error(data.message ?? t`Failed to close the request`)
  );
  useAnswers(ACTION_KEYS.dismiss, (data, ok) =>
    ok
      ? toast.success(data.message ?? t`Request dismissed`)
      : toast.error(data.message ?? t`Failed to dismiss the request`)
  );
}

/**
 * Calls `onAnswer` once for each answer the keyed fetcher gets, wherever it
 * was submitted, as `useAction` judges it; field errors are the form's to
 * show. Each answer is a new object, so a new identity is a new answer; the
 * one already there when the page mounts is not.
 */
function useAnswers(
  key: string,
  onAnswer: (data: Result, ok: boolean) => void
) {
  const { data } = useFetcher<Result>({ key });
  const shown = useRef(data);
  const latest = useRef(onAnswer);
  // Declared first, so the answer below reads this render's callback.
  useEffect(() => {
    latest.current = onAnswer;
  });
  useEffect(() => {
    if (data === shown.current) return;
    shown.current = data;
    const outcome = actionOutcome(data);
    if (outcome) latest.current(data as Result, outcome === "success");
  }, [data]);
}

/**
 * A request's actions on the boards. A request for a part opens the delivery:
 * pick or scan the bin, confirm how many, deliver. One the feeder only brings
 * opens the same dialog to resolve it. A note-only request only closes. Any
 * can be dismissed with a reason. Needs `MaterialRequestActions` around it.
 */
export function ResolveMaterialRequestButton({
  request
}: {
  request: MaterialRequestTarget & { delivery: MaterialRequestDelivery };
}) {
  const { open } = useMaterialRequestActions();
  return (
    <div className="flex w-full gap-2">
      {request.delivery === "close" ? (
        <CloseRequestButton materialRequestId={request.id} />
      ) : (
        <Button
          variant="primary"
          size="lg"
          leftIcon={<LuPackageCheck />}
          className="flex-1"
          onClick={() => open("deliver", request)}
        >
          {request.delivery === "bring" ? (
            <Trans>Bring</Trans>
          ) : (
            <Trans>Deliver</Trans>
          )}
        </Button>
      )}
      <Button
        variant="secondary"
        size="lg"
        leftIcon={<LuX />}
        onClick={() => open("dismiss", request)}
      >
        <Trans>Dismiss</Trans>
      </Button>
    </div>
  );
}

function CloseRequestButton({
  materialRequestId
}: {
  materialRequestId: string;
}) {
  const action = path.to.lineFeedResolve(materialRequestId);
  // Shared by every card, so it is busy only for its own request. The page
  // toasts the answer (`useMaterialRequestToasts`).
  const fetcher = useAction<Result>({
    key: ACTION_KEYS.close
  });
  const isPending = fetcher.isPending && fetcher.formAction === action;
  return (
    <fetcher.Form method="post" action={action} className="flex-1">
      <Button
        type="submit"
        variant="primary"
        size="lg"
        leftIcon={<LuCheck />}
        isLoading={isPending}
        isDisabled={isPending}
        className="w-full"
      >
        <Trans>Resolve</Trans>
      </Button>
    </fetcher.Form>
  );
}
