// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { richTextToPlain } from "./nc-payload";
import type {
  MountIssue,
  MountNcConfig,
  MountNcDispositionAction,
  MountNcLink,
  MountNcMountState,
  MountNcProblem,
  MountNcReadyCause
} from "./nc-types";
import { MountApiError } from "./types";

export type CarbonNcStatus = "Registered" | "In Progress" | "Closed";

/** What reading one NC asks the caller to do besides saving the link. */
export type MountNcReadEffect =
  | { type: "startInCarbon" }
  | { type: "notify"; title: string; body: string };

/**
 * Mount's status and outcome as Carbon keeps them. A status setup has not
 * matched (added in Mount since) reads as open: Carbon never completes on a
 * status it does not know.
 */
export function readMountState(
  issue: MountIssue,
  config: MountNcConfig
): MountNcMountState {
  const status = config.statuses.find((entry) => entry.id === issue.statusId);
  const fieldValue = (fieldId: string | null) =>
    fieldId ? (issue as Record<string, unknown>)[fieldId] : undefined;
  const dispositionId = asId(fieldValue(config.fields.closureDisposition));
  const disposition = config.dispositions.find(
    (entry) => entry.id === dispositionId
  );
  const comment = fieldValue(config.fields.closingComment);

  return {
    id: issue.id,
    statusId: issue.statusId ?? null,
    statusTitle: status?.title ?? null,
    match: status?.match ?? "open",
    dispositionId,
    dispositionTitle: disposition?.title ?? null,
    closingComment: comment ? richTextToPlain(comment) || null : null,
    completedAt: issue.completedAt ?? null,
    completedById: issue.completedById ?? null,
    updatedAt: issue.updatedAt ?? null
  };
}

/**
 * The next link after reading the NC from Mount, and what else to do.
 * Derived from current state on both sides, never from the change itself,
 * so reading the same NC twice changes nothing the second time.
 */
export function decideMountNcRead({
  link,
  mount,
  config,
  carbonStatus,
  readableId,
  now,
  completeAfterMinutes
}: {
  link: MountNcLink;
  mount: MountNcMountState;
  config: MountNcConfig;
  carbonStatus: CarbonNcStatus;
  readableId: string;
  now: string;
  completeAfterMinutes: number;
}): { link: MountNcLink; effects: MountNcReadEffect[] } {
  const previous = link.mount;
  const next: MountNcLink = { ...link, mount, readAt: now };
  const effects: MountNcReadEffect[] = [];

  if (carbonStatus === "Closed") {
    if (link.completion?.state !== "completed") {
      // The cause stays, so closes that arrived without a disposition can
      // be counted after a person completed them.
      next.completion = {
        state: "completed",
        by: "person",
        ...(link.completion?.cause ? { cause: link.completion.cause } : {}),
        dispositionId: link.completion?.dispositionId ?? null,
        at: now
      };
    }
    const completed = next.completion;
    const reopened = mount.match !== "closed" && previous?.match === "closed";
    const changed =
      mount.match === "closed" &&
      completed?.by === "mount" &&
      completed.dispositionId != null &&
      mount.dispositionId !== completed.dispositionId &&
      previous?.dispositionId !== mount.dispositionId;
    if (reopened && link.flag?.kind !== "reopenedAfterComplete") {
      next.flag = { kind: "reopenedAfterComplete", at: now };
      effects.push({
        type: "notify",
        title: `${readableId} was reopened in Mount`,
        body: "It is already completed in Carbon, so nothing changed there. Raise a follow-up NC if parts need another disposition."
      });
    } else if (changed) {
      next.flag = {
        kind: "dispositionChanged",
        at: now,
        detail: mount.dispositionTitle ?? null
      };
      effects.push({
        type: "notify",
        title: `${readableId}: closure disposition changed in Mount`,
        body: `Carbon completed it with the earlier value and changed nothing. Mount now says ${
          mount.dispositionTitle ?? "nothing"
        }.`
      });
    }
    return { link: next, effects };
  }

  if (mount.match === "rejected") {
    next.completion = null;
    if (link.flag?.kind !== "rejected") {
      next.flag = { kind: "rejected", at: now };
      effects.push({
        type: "notify",
        title: `${readableId} was rejected in Mount`,
        body: `Mount status: ${mount.statusTitle ?? "unknown"}. Carbon changed nothing; decide what happens to the NC in Carbon.`
      });
    }
    return { link: next, effects };
  }

  if (link.flag?.kind === "rejected") next.flag = null;

  if (mount.match === "open") {
    // A close undone in Mount before Carbon completed it: nothing happens.
    if (link.completion && link.completion.state !== "completed") {
      next.completion = null;
    }
    const isInitial = config.statuses.some(
      (status) => status.id === mount.statusId && status.isDefault
    );
    if (!isInitial && carbonStatus === "Registered") {
      effects.push({ type: "startInCarbon" });
    }
    return { link: next, effects };
  }

  // Carbon completes an NC once. One a person reopened in Carbon since is
  // theirs: completing it again would undo their decision.
  if (link.completion?.state === "completed") return { link: next, effects };

  if (carbonStatus === "Registered") effects.push({ type: "startInCarbon" });

  const action = dispositionAction(config, mount.dispositionId);
  const automatic =
    action === "useAsIs" || action === "rework" || action === "scrapSerial";
  const current = link.completion;
  // The same close read again keeps its decision, unless a wait's value no
  // longer completes on its own (setup ran again, or the value was renamed):
  // that one goes to a person rather than wait forever.
  if (
    current &&
    (current.dispositionId ?? null) === (mount.dispositionId ?? null) &&
    (current.state === "ready" || automatic)
  ) {
    return { link: next, effects };
  }

  if (automatic) {
    next.completion = {
      state: "waiting",
      dispositionId: mount.dispositionId,
      dueAt: addMinutes(mount.completedAt ?? now, completeAfterMinutes),
      at: now
    };
    return { link: next, effects };
  }

  const cause: MountNcReadyCause = !mount.dispositionId
    ? "noDisposition"
    : action === "person"
      ? "person"
      : "unmatchedDisposition";
  const reason = readyReason(cause, mount.dispositionTitle);
  next.completion = {
    state: "ready",
    cause,
    reason,
    dispositionId: mount.dispositionId ?? null,
    at: now
  };
  effects.push({
    type: "notify",
    title: `${readableId} is ready to complete`,
    body: [
      `Closed in Mount. ${reason}`,
      mount.closingComment ? `Closing comment: ${mount.closingComment}` : null
    ]
      .filter(Boolean)
      .join("\n")
  });
  return { link: next, effects };
}

export function dispositionAction(
  config: MountNcConfig,
  dispositionId: string | null | undefined
): MountNcDispositionAction | null {
  if (!dispositionId) return null;
  return (
    config.dispositions.find((entry) => entry.id === dispositionId)?.action ??
    null
  );
}

/** The Carbon disposition a completing action sets on every part. */
export function carbonDispositionFor(action: MountNcDispositionAction): {
  disposition: "Use As Is" | "Rework" | "Scrap";
  serialOnly: boolean;
} | null {
  if (action === "useAsIs")
    return { disposition: "Use As Is", serialOnly: false };
  if (action === "rework") return { disposition: "Rework", serialOnly: false };
  if (action === "scrapSerial")
    return { disposition: "Scrap", serialOnly: true };
  return null;
}

function readyReason(
  cause: MountNcReadyCause,
  dispositionTitle: string | null | undefined
): string {
  switch (cause) {
    case "noDisposition":
      return "It was closed without a closure disposition. Set the disposition of each part and complete it.";
    case "unmatchedDisposition":
      return "Its closure disposition is not matched in the Mount integration settings. Set the disposition of each part and complete it.";
    case "person":
      return dispositionTitle
        ? `Closure disposition "${dispositionTitle}" needs a person: set the disposition of each part and complete it.`
        : "Its closure disposition needs a person: set the disposition of each part and complete it.";
    case "refused":
      return "Carbon could not complete it.";
  }
}

/** An instant plus a whole number of minutes, as an instant: no calendar involved. */
export function addMinutes(instant: string, minutes: number): string {
  return new Date(Date.parse(instant) + minutes * 60_000).toISOString();
}

export function isDue(dueAt: string | null | undefined, now: string): boolean {
  if (!dueAt) return false;
  return Date.parse(dueAt) <= Date.parse(now);
}

function asId(value: unknown): string | null {
  if (typeof value === "string" && value) return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  if (value && typeof value === "object" && "id" in value) {
    const id = (value as { id: unknown }).id;
    return typeof id === "string" ? id : null;
  }
  return null;
}

/** How long a send that keeps failing is retried before it waits for a person. */
const MOUNT_NC_RETRY_WINDOW_MINUTES = 24 * 60;

/** Mount statuses that a retry can fix: the credential, a timeout, a rate limit. */
const RETRYABLE_STATUSES = new Set([401, 403, 408, 409, 429]);

/**
 * The problem recorded after a failed send. A temporary failure is retried
 * with a growing wait (1, 2, 4 … up to 60 minutes) for 24 hours; a refusal
 * by Mount, or a record Carbon cannot describe, waits for a person.
 */
export function nextMountNcProblem(
  previous: MountNcProblem | null | undefined,
  error: unknown,
  now: string,
  { permanent = false }: { permanent?: boolean } = {}
): MountNcProblem {
  const attempts = (previous?.attempts ?? 0) + 1;
  const firstAt = previous?.firstAt ?? now;
  const status = error instanceof MountApiError ? error.status : null;
  const refused =
    status !== null &&
    status >= 400 &&
    status < 500 &&
    !RETRYABLE_STATUSES.has(status);
  const expired =
    Date.parse(now) - Date.parse(firstAt) >=
    MOUNT_NC_RETRY_WINDOW_MINUTES * 60_000;
  const final = permanent || refused || expired;
  return {
    reason: error instanceof Error ? error.message : String(error),
    firstAt,
    at: now,
    attempts,
    retryAt: final ? null : addMinutes(now, Math.min(2 ** (attempts - 1), 60)),
    final
  };
}
