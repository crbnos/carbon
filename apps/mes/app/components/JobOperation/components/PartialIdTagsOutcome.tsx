// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Spinner,
  VStack
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { LuCircleCheck, LuDownload, LuTriangleAlert } from "react-icons/lu";
import { path } from "#/utils/path";

/** Where the tag save stands, after the quantity is logged. */
export type PartialIdTagsSave =
  | { status: "saving" }
  | { status: "saved"; ids: string[]; printFailed: boolean }
  | { status: "failed"; message: string };

/** What happened to the tags once the quantity is logged. */
export function PartialIdTagsOutcome({
  save,
  printerName,
  onRetry
}: {
  save: PartialIdTagsSave;
  /** The printer the tags went to; null when the operator chose Download. */
  printerName: string | null;
  /** Sends the same tags again, without logging the quantity again. */
  onRetry: () => void;
}) {
  const { t } = useLingui();

  if (save.status === "saving") {
    return (
      <div className="flex w-full items-center gap-3 rounded-lg border bg-card px-4 py-3 text-sm">
        <Spinner className="size-4" />
        <Trans>Saving the partial ID tags...</Trans>
      </div>
    );
  }

  if (save.status === "failed") {
    return (
      <Alert variant="destructive">
        <LuTriangleAlert className="h-4 w-4" />
        <AlertTitle>
          <Trans>The quantity is logged. The tags were not saved.</Trans>
        </AlertTitle>
        <AlertDescription>
          <VStack spacing={2}>
            {save.message && <span>{save.message}</span>}
            <Button variant="secondary" size="lg" onClick={onRetry}>
              <Trans>Try again</Trans>
            </Button>
          </VStack>
        </AlertDescription>
      </Alert>
    );
  }

  const count = save.ids.length;
  if (printerName === null) {
    return (
      <Alert variant="success">
        <LuCircleCheck className="h-4 w-4" />
        <AlertTitle>
          <Plural value={count} one="Saved # tag" other="Saved # tags" />
        </AlertTitle>
        <AlertDescription>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              asChild
              variant="secondary"
              size="lg"
              leftIcon={<LuDownload />}
            >
              <a
                href={path.to.file.partialIdTagLabelsPdf(save.ids)}
                target="_blank"
                rel="noreferrer"
              >
                {t`Download PDF`}
              </a>
            </Button>
            <Button
              asChild
              variant="secondary"
              size="lg"
              leftIcon={<LuDownload />}
            >
              <a
                href={path.to.file.partialIdTagLabelsZpl(save.ids)}
                target="_blank"
                rel="noreferrer"
              >
                {t`Download ZPL`}
              </a>
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  if (save.printFailed) {
    return (
      <Alert variant="warning">
        <LuTriangleAlert className="h-4 w-4" />
        <AlertTitle>
          <Trans>The tags are saved, but printing failed</Trans>
        </AlertTitle>
        <AlertDescription>
          <Trans>Reprint them later from the job's Partial ID Tags.</Trans>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert variant="success">
      <LuCircleCheck className="h-4 w-4" />
      <AlertTitle>
        <Plural
          value={count}
          one={`Sent # tag to ${printerName}`}
          other={`Sent # tags to ${printerName}`}
        />
      </AlertTitle>
    </Alert>
  );
}
