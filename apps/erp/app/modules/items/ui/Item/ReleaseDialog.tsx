// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction, useLoaderQuery } from "@carbon/query";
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
import type {
  MethodChangeSize,
  MethodCommitEntry
} from "~/modules/items/items.utils";
import {
  useMethodRelease,
  useReleaseAction
} from "~/modules/items/ui/MethodEditor/release-requests";
import { JobImpactNote } from "~/modules/items/ui/MethodEditor/ReleaseRequestsSheet";
import { path } from "~/utils/path";
import { draftReleaseNote } from "./release-note";

/**
 * Make Active for an item's method version, asking what changed and why: the
 * note starts as the notes the Draft was saved with. Under an approval rule,
 * someone who does not approve the item requests the release instead: one
 * request for the whole release, and the Draft locks until an approver
 * decides.
 */
export function ReleaseDialog({
  open,
  mode,
  makeMethodId,
  methodToReplace,
  name,
  nextRelease,
  firstVersion = false,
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
  /** No version is Active: this release is the method's first. */
  firstVersion?: boolean;
  onClose: () => void;
}) {
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent>
        {/* Mounts on each open: the note starts from the Draft's saves. */}
        {open && (
          <ReleaseForm
            mode={mode}
            makeMethodId={makeMethodId}
            methodToReplace={methodToReplace}
            name={name}
            nextRelease={nextRelease}
            firstVersion={firstVersion}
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
  firstVersion,
  onClose
}: Omit<Parameters<typeof ReleaseDialog>[0], "open">) {
  const { t } = useLingui();
  const noteId = useId();
  // The Draft's commits, newest first: its saves since the last release.
  const commits = useLoaderQuery<{ commits: MethodCommitEntry[] }>(
    `${path.to.api.methodCommits("make", makeMethodId)}?limit=100`,
    { refetchOnMount: "always" }
  );
  // null until the user types: until then the note is the saves' notes.
  const [typed, setNote] = useState<string | null>(null);
  const note = typed ?? draftReleaseNote(commits.data?.commits ?? []);
  const activate = useAction<{ success: boolean; message?: string }>({
    onSettled: onClose,
    onError: (data) =>
      toast.error(data.message ?? t`The version was not made Active`)
  });
  const request = useReleaseAction({ onDone: onClose });
  const release = useMethodRelease(makeMethodId);
  const isPending = activate.isPending || request.isPending;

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
      <ReleaseHeading
        mode={mode}
        name={name}
        nextRelease={nextRelease}
        firstVersion={firstVersion}
      />
      <ModalBody className="flex flex-col gap-4">
        {mode === "activate" &&
          release.data?.approval.required &&
          release.data.approval.canApprove && <ApproverNote />}
        {release.data && <JobImpactNote state={release.data} />}
        <div className="flex w-full flex-col gap-1.5">
          <Label htmlFor={noteId}>
            <Trans>What changed and why</Trans>
          </Label>
          <Textarea
            id={noteId}
            value={note}
            placeholder={
              commits.isPending
                ? t`Reading the notes this Draft was saved with…`
                : t`For example: inspect edges before welding`
            }
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          // Not before the note is read: it would go without the saves' notes.
          isDisabled={isPending || commits.isPending}
          isLoading={isPending}
          onClick={submit}
        >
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

type ReleaseHeadingProps = Pick<
  Parameters<typeof ReleaseDialog>[0],
  "mode" | "name" | "nextRelease" | "firstVersion"
>;

/** The dialog's title and what the release does. */
function ReleaseHeading({
  mode,
  name,
  nextRelease,
  firstVersion
}: ReleaseHeadingProps) {
  const { t } = useLingui();
  const sentence = useReleaseSentence(nextRelease, firstVersion);

  // What `releaseLockedMakeMethod` does: the Active version it replaces is
  // archived, and the methods that use this item take this one.
  const effect = name
    ? t`Jobs and quotes made from now on use ${name}. It becomes read-only, and the methods that use this item switch to it.`
    : t`Jobs and quotes made from now on use this version. It becomes read-only, and the methods that use this item switch to it.`;

  return (
    <ModalHeader>
      <ModalTitle>
        <ReleaseTitle mode={mode} name={name} />
      </ModalTitle>
      <ModalDescription>
        {[
          sentence,
          mode === "request"
            ? t`An approver of this item decides. The Draft is read only until then.`
            : effect
        ]
          .filter(Boolean)
          .join(" ")}
      </ModalDescription>
    </ModalHeader>
  );
}

function ReleaseTitle({
  mode,
  name
}: Pick<ReleaseHeadingProps, "mode" | "name">) {
  if (mode === "request") {
    return name ? (
      <Trans>Request release of {name}</Trans>
    ) : (
      <Trans>Request release</Trans>
    );
  }
  return name ? (
    <Trans>Make {name} Active?</Trans>
  ) : (
    <Trans>Make this version Active?</Trans>
  );
}

/** The label the release takes and its size, or null when not known. */
function useReleaseSentence(
  nextRelease: ReleaseHeadingProps["nextRelease"],
  firstVersion: boolean | undefined
) {
  const { t } = useLingui();
  if (!nextRelease) return null;
  // Whole sentences per size, so each translates as one.
  if (firstVersion)
    return t`Releases v${nextRelease.versionLabel}, the first version.`;
  switch (nextRelease.changeSize) {
    case "Major":
      return t`Releases v${nextRelease.versionLabel}, a Major change.`;
    case "Minor":
      return t`Releases v${nextRelease.versionLabel}, a Minor change.`;
    default:
      return t`Releases v${nextRelease.versionLabel}, a Patch.`;
  }
}

/** Without this, an approver sees no gate and takes it for none. */
function ApproverNote() {
  return (
    <p className="flex items-start gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground text-pretty">
      <LuShieldCheck className="mt-px size-3.5 shrink-0" />
      <span>
        <Trans>
          You approve releases of this item, so this releases it now, with no
          request. History records that you released it. Anyone else requests
          the release for an approver to decide.
        </Trans>
      </span>
    </p>
  );
}
