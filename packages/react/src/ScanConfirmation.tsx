// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans } from "@lingui/react/macro";
import { Link, useFetcher, useLocation } from "react-router";
import { Button } from "./Button";
import { Heading } from "./Heading";

/**
 * What a printed code's link shows when it was opened from outside Carbon,
 * such as a phone's camera app: nothing has happened yet. The confirm button posts
 * to the route's own action at the same URL, which does what the scan asks.
 */
export function ScanConfirmation({
  title,
  details,
  note,
  confirmLabel,
  cancelTo
}: {
  title: string;
  /** What tells the person it is the right record; empty ones are left out. */
  details: Array<string | number | null>;
  /** What confirming does beyond the label: how much it records, a timer it starts. */
  note?: string | null;
  confirmLabel: string;
  cancelTo: string;
}) {
  const fetcher = useFetcher();
  const { pathname, search } = useLocation();
  const busy = fetcher.state !== "idle";
  const shownDetails = details
    .filter((detail) => detail !== null && detail !== "")
    .join(" · ");

  return (
    <div className="flex w-full flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <Heading as="h1" size="h2" className="text-balance">
        {title}
      </Heading>
      {shownDetails && (
        <p className="text-muted-foreground text-pretty">{shownDetails}</p>
      )}
      {note && <p className="text-pretty font-medium">{note}</p>}
      <fetcher.Form
        method="post"
        action={`${pathname}${search}`}
        className="flex gap-2 pt-4"
      >
        <Button size="lg" variant="secondary" asChild>
          <Link to={cancelTo}>
            <Trans>Cancel</Trans>
          </Link>
        </Button>
        <Button size="lg" type="submit" isLoading={busy} isDisabled={busy}>
          {confirmLabel}
        </Button>
      </fetcher.Form>
    </div>
  );
}
