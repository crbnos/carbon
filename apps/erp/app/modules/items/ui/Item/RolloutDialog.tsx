// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getClientCache,
  loaderQuery,
  loaderQueryKey,
  loaderRetry
} from "@carbon/query";
import {
  Badge,
  Button,
  Checkbox,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  Switch,
  toast
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import type {
  MethodRolloutJob,
  MethodRolloutState,
  UpgradeConflict
} from "~/modules/items/items.utils";
import type { jobStatus } from "~/modules/production/production.models";
import JobStatus from "~/modules/production/ui/Jobs/JobStatus";
import { path } from "~/utils/path";

type RolloutPage = {
  target: {
    makeMethodId: string;
    itemId: string;
    version: number;
    versionLabel: string | null;
  };
  jobs: MethodRolloutJob[];
  nextAfter: string | null;
};

type JobStatusValue = (typeof jobStatus)[number];

const STATE_VARIANT: Record<
  MethodRolloutState,
  "green" | "blue" | "orange" | "gray"
> = {
  ready_unstarted: "green",
  ready: "blue",
  needs_review: "orange",
  no_base: "gray"
};

/** A job is chosen until the user says otherwise when nothing was made on it yet. */
const chosenByDefault = (job: MethodRolloutJob) =>
  job.state === "ready_unstarted";

const canPick = (job: MethodRolloutJob) => job.state !== "no_base";

/**
 * The open jobs of a released version's item, with where each stands against
 * it, a page at a time. The upgrades of the chosen jobs are queued in one
 * request; each job's state is read again after.
 */
export function RolloutDialog({
  open,
  makeMethodId,
  versionLabel,
  canUpgrade,
  onClose
}: {
  open: boolean;
  makeMethodId: string;
  /** The released version's label (`1.2.0`): screens name versions by it. */
  versionLabel?: string | null;
  canUpgrade: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  // The cursor of every page shown: the first page has none.
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  // Only what the user changed; every other job keeps its default.
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [keepJobOnConflict, setKeepJobOnConflict] = useState(false);

  const base = path.to.api.methodRollout(makeMethodId);
  const urls = pages.map((after) =>
    after ? `${base}?${new URLSearchParams({ after })}` : base
  );
  const results = useQueries({
    queries: urls.map((url) => ({
      ...loaderQuery<RolloutPage>(url),
      retry: loaderRetry
    }))
  });
  const isChosen = (job: MethodRolloutJob) =>
    picked.get(job.jobId) ?? chosenByDefault(job);

  const pickable = canUpgrade
    ? results.flatMap((r) => r.data?.jobs.filter(canPick) ?? [])
    : [];
  const chosen = pickable.filter(isChosen);
  const allChosen = pickable.length > 0 && chosen.length === pickable.length;

  const pick = (jobs: readonly MethodRolloutJob[], value: boolean) =>
    setPicked((current) => {
      const next = new Map(current);
      for (const job of jobs) next.set(job.jobId, value);
      return next;
    });

  const refresh = () => {
    const cache = getClientCache();
    for (const url of urls) {
      cache?.invalidateQueries({ queryKey: loaderQueryKey(url) });
    }
  };

  const upgrade = useMutation({
    mutationFn: async (jobs: { jobId: string; expectedRevision: number }[]) => {
      const response = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobs, keepJobOnConflict })
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(body.error?.message ?? t`The upgrades were not queued`);
      return (body.queued as string[]).length;
    },
    onSuccess: (queued) => {
      toast.success(t`${queued} job upgrades queued`);
      setPicked(new Map());
      refresh();
    },
    onError: (error) => toast.error(error.message)
  });

  const count = chosen.length;

  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="xlarge">
        <ModalHeader>
          <ModalTitle>
            {versionLabel ? (
              <Trans>Roll Out v{versionLabel} to Jobs</Trans>
            ) : (
              <Trans>Roll Out to Jobs</Trans>
            )}
          </ModalTitle>
          <ModalDescription>
            <Trans>
              Upgrade open jobs made from an older version. An upgrade keeps
              what the job changed and the work already recorded on it.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <div className="flex w-full flex-col rounded-lg border border-border">
            <div className="flex items-center gap-3 border-b border-border bg-muted/40 px-3 py-2 text-sm">
              <Checkbox
                aria-label={t`Select all loaded jobs`}
                isChecked={allChosen}
                isIndeterminate={count > 0 && !allChosen}
                disabled={pickable.length === 0}
                onCheckedChange={() => pick(pickable, !allChosen)}
              />
              <span className="text-muted-foreground">
                <Trans>{count} selected</Trans>
              </span>
            </div>
            <ul className="flex w-full flex-col divide-y divide-border">
              {results.map((result, index) => (
                <Page
                  key={urls[index]}
                  page={result.data}
                  isPending={result.isPending}
                  isError={!!result.error}
                  isLast={index === urls.length - 1}
                  isChosen={isChosen}
                  isDisabled={!canUpgrade}
                  onPick={(job, value) => pick([job], value)}
                  onMore={(after) => setPages((current) => [...current, after])}
                />
              ))}
            </ul>
          </div>
        </ModalBody>
        <ModalFooter className="justify-between">
          <Switch
            variant="small"
            label={t`Keep the job's side of a conflict`}
            checked={keepJobOnConflict}
            onCheckedChange={setKeepJobOnConflict}
            disabled={!canUpgrade}
          />
          <div className="flex gap-2">
            <Button variant="secondary" onClick={refresh}>
              <Trans>Refresh</Trans>
            </Button>
            <Button
              onClick={() =>
                upgrade.mutate(
                  chosen.map(({ jobId, revision }) => ({
                    jobId,
                    expectedRevision: revision
                  }))
                )
              }
              isLoading={upgrade.isPending}
              isDisabled={count === 0 || upgrade.isPending}
            >
              <Trans>
                Upgrade <Plural value={count} one="# job" other="# jobs" />
              </Trans>
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function Page({
  page,
  isPending,
  isError,
  isLast,
  isChosen,
  isDisabled,
  onPick,
  onMore
}: {
  page: RolloutPage | undefined;
  isPending: boolean;
  isError: boolean;
  isLast: boolean;
  isChosen: (job: MethodRolloutJob) => boolean;
  isDisabled: boolean;
  onPick: (job: MethodRolloutJob, chosen: boolean) => void;
  onMore: (after: string) => void;
}) {
  if (isPending) {
    return (
      <li className="p-4">
        <Spinner className="size-4" />
      </li>
    );
  }
  if (isError || !page) {
    return (
      <li className="p-4 text-sm text-red-600 dark:text-red-400">
        <Trans>The jobs could not be read</Trans>
      </li>
    );
  }
  const { jobs, nextAfter } = page;
  return (
    <>
      {jobs.length === 0 && isLast && (
        <li className="p-4 text-sm text-muted-foreground">
          <Trans>No open job was made from an older version</Trans>
        </li>
      )}
      {jobs.map((job) => (
        <RolloutRow
          key={job.jobId}
          job={job}
          isChosen={isChosen(job)}
          isDisabled={isDisabled || !canPick(job)}
          onPick={(chosen) => onPick(job, chosen)}
        />
      ))}
      {isLast && nextAfter !== null && (
        <li className="p-2">
          <Button variant="ghost" onClick={() => onMore(nextAfter)}>
            <Trans>Load More</Trans>
          </Button>
        </li>
      )}
    </>
  );
}

function RolloutRow({
  job,
  isChosen,
  isDisabled,
  onPick
}: {
  job: MethodRolloutJob;
  isChosen: boolean;
  isDisabled: boolean;
  onPick: (chosen: boolean) => void;
}) {
  const { t } = useLingui();
  const [isOpen, setIsOpen] = useState(false);
  const stateLabel: Record<MethodRolloutState, string> = {
    ready_unstarted: t`Ready`,
    ready: t`Ready, work recorded`,
    needs_review: t`Needs review`,
    no_base: t`No upgrade base`
  };
  const conflicts = job.conflicts.length;
  const changes = job.changeCount;

  return (
    <li className="flex flex-col gap-2 p-3 text-sm">
      <div className="flex items-center gap-3">
        <Checkbox
          aria-label={t`Upgrade ${job.readableId}`}
          isChecked={isChosen && !isDisabled}
          disabled={isDisabled}
          onCheckedChange={(checked) => onPick(checked === true)}
        />
        <Link
          to={path.to.jobDetails(job.jobId)}
          className="shrink-0 font-medium whitespace-nowrap hover:underline"
        >
          {job.readableId}
        </Link>
        <JobStatus status={job.status as JobStatusValue} />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {job.fromVersionLabel ? (
            <Trans>
              From v{job.fromVersionLabel} ·{" "}
              <Plural value={changes} one="# change" other="# changes" />
            </Trans>
          ) : job.fromVersion !== null ? (
            <Trans>
              From a Draft version ·{" "}
              <Plural value={changes} one="# change" other="# changes" />
            </Trans>
          ) : (
            <Trans>Not made from a released version</Trans>
          )}
        </span>
        {conflicts > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setIsOpen(!isOpen)}>
            <Plural value={conflicts} one="# conflict" other="# conflicts" />
          </Button>
        )}
        <Badge variant={STATE_VARIANT[job.state]} className="shrink-0">
          {stateLabel[job.state]}
        </Badge>
      </div>
      {isOpen && (
        <ul className="ml-7 flex flex-col gap-1 text-xs text-muted-foreground">
          {job.conflicts.map((conflict) => (
            <li
              key={`${conflict.entity}:${conflict.lineageId}:${conflict.field}`}
            >
              <ConflictText conflict={conflict} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function ConflictText({ conflict }: { conflict: UpgradeConflict }) {
  const { entity, field } = conflict;
  switch (conflict.reason) {
    case "both_changed":
      return (
        <Trans>
          The job and the version both changed the {entity}'s {field}
        </Trans>
      );
    case "changed_here_deleted_upstream":
      return <Trans>The version removes a {entity} the job changed</Trans>;
    case "deleted_here_changed_upstream":
      return <Trans>The version changes a {entity} the job removed</Trans>;
    default:
      return (
        <Trans>
          The {entity} cannot be upgraded ({conflict.reason})
        </Trans>
      );
  }
}
