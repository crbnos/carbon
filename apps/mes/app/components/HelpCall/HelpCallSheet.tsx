// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Button,
  cn,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  ModalTitle,
  Spinner,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuX } from "react-icons/lu";
import { useNow } from "#/hooks/useNow";
import type { loader as mineLoader } from "#/routes/api+/help-call.mine";
import type { loader as reasonsLoader } from "#/routes/api+/help-call.reasons";
import type { action as cancelAction } from "#/routes/x+/help-call.$helpCallId.cancel";
import type { action as newAction } from "#/routes/x+/help-call.new";
import { path } from "#/utils/path";
import { helpCallColor, helpCallIcon } from "./icons";
import { formatWait } from "./WaitTime";

type HelpCallReasonAction = Database["public"]["Enums"]["helpCallReasonAction"];

/** A reason that opens an existing flow instead of making a help call. */
export type HelpCallForward = Exclude<HelpCallReasonAction, "Call">;

/** What the screen behind the sheet can serve. */
export type HelpCallContext = {
  operationId: string | null;
  workCenter: { id: string; isBlocked: boolean | null } | null;
};

type HelpCallSheetProps = {
  isOpen: boolean;
  onClose: () => void;
  context: HelpCallContext;
  onForward: (action: HelpCallForward) => void;
};

/** The help sheet: a tile per reason, then the caller's active calls. */
export function HelpCallSheet({
  isOpen,
  onClose,
  context,
  onForward
}: HelpCallSheetProps) {
  return (
    <Modal
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <HelpCallBody context={context} onForward={onForward} />
      </ModalContent>
    </Modal>
  );
}

// A hint only: each flow's own route checks its inputs.
function canServe(action: HelpCallReasonAction, context: HelpCallContext) {
  switch (action) {
    case "Call":
      return true;
    case "Material":
    case "Quality":
      return context.operationId !== null;
    case "Maintenance":
      return context.workCenter !== null && !context.workCenter.isBlocked;
  }
}

function HelpCallBody({
  context,
  onForward
}: Pick<HelpCallSheetProps, "context" | "onForward">) {
  const { t } = useLingui();
  const reasons = useLoaderQuery<typeof reasonsLoader>(
    path.to.api.helpCallReasons
  );
  const call = useAction<typeof newAction>({
    onSuccess: (data) => toast.success(data.message),
    onError: (data) => toast.error(data.message ?? t`Failed to call for help`)
  });
  const tiles = (reasons.data?.reasons ?? []).filter((reason) =>
    canServe(reason.action, context)
  );
  const pendingReasonId = call.pending?.get("reasonId");

  const raise = (reasonId: string) => {
    const form: Record<string, string> = { reasonId };
    if (context.operationId) form.jobOperationId = context.operationId;
    if (context.workCenter) form.workCenterId = context.workCenter.id;
    call.submit(form, { method: "post", action: path.to.helpCallNew });
  };

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Call for help</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        {reasons.isPending ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : reasons.error ? (
          <p className="text-sm text-destructive">
            <Trans>Failed to load the reasons</Trans>
          </p>
        ) : tiles.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <Trans>No reasons are set up for this screen.</Trans>
          </p>
        ) : (
          <div className="grid w-full grid-cols-2 gap-2">
            {tiles.map((reason) => {
              const Icon = helpCallIcon(reason.icon, reason.action);
              const { action } = reason;
              return (
                <button
                  key={reason.id}
                  type="button"
                  disabled={call.isPending}
                  className={cn(
                    "flex min-h-24 flex-col items-center justify-center gap-2 rounded-lg px-3 py-4 text-center ring-1 ring-black/5 transition-transform active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50",
                    helpCallColor(reason.color)
                  )}
                  onClick={() =>
                    action === "Call" ? raise(reason.id) : onForward(action)
                  }
                >
                  {pendingReasonId === reason.id ? (
                    <Spinner className="size-7" />
                  ) : (
                    <Icon className="size-7 shrink-0" aria-hidden />
                  )}
                  <span className="text-base/6 font-medium text-balance">
                    {reason.name}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <MyActiveCalls />
      </ModalBody>
    </>
  );
}

type MyCall = NonNullable<
  ReturnType<typeof useLoaderQuery<typeof mineLoader>>["data"]
>["calls"][number];

/** The caller's open and acknowledged calls. Renders nothing when there is none. */
function MyActiveCalls() {
  const { t } = useLingui();
  const mine = useLoaderQuery<typeof mineLoader>(path.to.api.helpCallMine);
  const now = useNow();
  const cancel = useAction<typeof cancelAction>({
    onSuccess: (data) => toast.success(data.message),
    onError: (data) =>
      toast.error(data.message ?? t`Failed to cancel the help call`)
  });
  const calls = mine.data?.calls ?? [];
  if (calls.length === 0) return null;

  return (
    <section className="mt-4 flex w-full flex-col gap-2">
      <h3 className="text-sm font-medium text-muted-foreground">
        <Trans>Your calls</Trans>
      </h3>
      <ul className="flex flex-col gap-2">
        {calls.map((helpCall) => {
          const cancelPath = path.to.helpCallCancel(helpCall.id);
          const reason = helpCall.helpCallReason?.name ?? "";
          return (
            <li
              key={helpCall.id}
              className="flex items-center gap-3 rounded-lg border p-2 pl-3"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base/6 font-medium">
                  {reason}
                </span>
                <span className="text-sm text-muted-foreground tabular-nums">
                  <CallProgress helpCall={helpCall} now={now} />
                </span>
              </span>
              <Button
                type="button"
                variant="secondary"
                leftIcon={<LuX />}
                aria-label={t`Cancel the help call for ${reason}`}
                isDisabled={cancel.isPending}
                isLoading={cancel.isPending && cancel.formAction === cancelPath}
                onClick={() =>
                  cancel.submit(null, { method: "post", action: cancelPath })
                }
              >
                <Trans>Cancel</Trans>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function CallProgress({ helpCall, now }: { helpCall: MyCall; now: number }) {
  const { t } = useLingui();
  if (helpCall.status === "Acknowledged") {
    const name = helpCall.acknowledger?.fullName;
    return name ? t`${name} is coming` : t`Someone is coming`;
  }
  const wait = formatWait(helpCall.createdAt, now);
  return t`Waiting ${wait}`;
}
