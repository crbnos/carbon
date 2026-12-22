// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Button,
  Label,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Textarea,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { LuShieldCheck } from "react-icons/lu";
import type { MethodChangeSize } from "~/modules/items/items.utils";
import {
  useMethodRelease,
  useReleaseAction
} from "~/modules/items/ui/MethodEditor/release-requests";
import { JobImpactNote } from "~/modules/items/ui/MethodEditor/ReleaseRequestsSheet";
import { path } from "~/utils/path";

/**
 * Make Active for an item's method version, asking what changed and why. Under
 * an approval rule, someone who does not approve the item requests the release
 * instead: one request for the whole release, and the Draft locks until an
 * approver decides.
 */
export function ReleaseDialog({
  open,
  mode,
  makeMethodId,
  methodToReplace,
  name,
  nextRelease,
  onClose
}: {
  open: boolean;
  /** `request`: the user does not approve the item's releases. */
  mode: "activate" | "request";
  makeMethodId: string;
  /** The version the page shows: Make Active redirects to the one made Active. */
  methodToReplace: string;
  /** The version's name (`v1.1.0`). */
  name: string | null;
  /** A Draft's label and size if made Active now. */
  nextRelease?: { versionLabel: string; changeSize: MethodChangeSize } | null;
  onClose: () => void;
}) {
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent>
        {/* Mounts on each open: the note starts empty. */}
        {open && (
          <ReleaseForm
            mode={mode}
            makeMethodId={makeMethodId}
            methodToReplace={methodToReplace}
            name={name}
            nextRelease={nextRelease}
            onClose={onClose}
          />
        )}
      </ModalContent>
    </Modal>
  );
}

function ReleaseForm({
  mode,
  makeMethodId,
  methodToReplace,
  name,
  nextRelease,
  onClose
}: Omit<Parameters<typeof ReleaseDialog>[0], "open">) {
  const { t } = useLingui();
  const noteId = useId();
  const [note, setNote] = useState("");
  const activate = useAction<{ success: boolean; message?: string }>({
    onSettled: onClose,
    onError: (data) =>
      toast.error(data.message ?? t`The version was not made Active`)
  });
  const request = useReleaseAction({ onDone: onClose });
  const release = useMethodRelease(makeMethodId);
  const isPending = activate.isPending || request.isPending;

  // Whole sentences per size, so each translates as one.
  const sentence = !nextRelease
    ? null
    : nextRelease.changeSize === "Major"
      ? t`Releases v${nextRelease.versionLabel}, a Major change.`
      : nextRelease.changeSize === "Minor"
        ? t`Releases v${nextRelease.versionLabel}, a Minor change.`
        : t`Releases v${nextRelease.versionLabel}, a Patch.`;

  const submit = () => {
    const trimmed = note.trim();
    if (mode === "request") {
      request.run(makeMethodId, "request", { note: trimmed });
      return;
    }
    const body = new FormData();
    if (trimmed) body.set("releaseNote", trimmed);
    void activate.submit(body, {
      method: "post",
      action: `${path.to.activeMethodVersion(makeMethodId)}?methodToReplace=${methodToReplace}`
    });
  };

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          {mode === "request" ? (
            name ? (
              <Trans>Request release of {name}</Trans>
            ) : (
              <Trans>Request release</Trans>
            )
          ) : name ? (
            <Trans>Make {name} Active?</Trans>
          ) : (
            <Trans>Make this version Active?</Trans>
          )}
        </ModalTitle>
        <ModalDescription>
          {[
            sentence,
            mode === "request"
              ? t`An approver of this item decides. The Draft is read only until then.`
              : t`This will make this version read-only and replace any material make methods with this version.`
          ]
            .filter(Boolean)
            .join(" ")}
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-4">
        {mode === "activate" &&
          release.data?.approval.required &&
          release.data.approval.canApprove && (
            // Without this, an approver sees no gate and takes it for none.
            <p className="flex items-start gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground text-pretty">
              <LuShieldCheck className="mt-px size-3.5 shrink-0" />
              <span>
                <Trans>
                  You approve releases of this item, so this releases it now,
                  with no request. History records that you released it. Anyone
                  else requests the release for an approver to decide.
                </Trans>
              </span>
            </p>
          )}
        {release.data && <JobImpactNote state={release.data} />}
        <div className="flex w-full flex-col gap-1.5">
          <Label htmlFor={noteId}>
            <Trans>What changed and why</Trans>
          </Label>
          <Textarea
            id={noteId}
            value={note}
            placeholder={t`For example: inspect edges before welding`}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button isDisabled={isPending} isLoading={isPending} onClick={submit}>
          {mode === "request" ? (
            <Trans>Request release</Trans>
          ) : (
            <Trans>Make Active</Trans>
          )}
        </Button>
      </ModalFooter>
    </>
  );
}
