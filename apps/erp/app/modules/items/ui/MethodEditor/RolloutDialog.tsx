// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cachedApiQuery,
  getClientCache,
  loaderQueryKey,
  useLoaderQuery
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
import { useState } from "react";
import { Link } from "react-router";
import type { jobStatus } from "~/modules/production/production.models";
import JobStatus from "~/modules/production/ui/Jobs/JobStatus";
import { path } from "~/utils/path";
import type {
  MethodRolloutJob,
  MethodRolloutState,
  UpgradeConflict
} from "../../items.utils";

type RolloutPage = {
  target: { makeMethodId: string; itemId: string; version: number };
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

/**
 * The open jobs of a released version's item, with where each stands against
 * it, a page at a time. The upgrades of the chosen jobs are queued in one
 * request; each job's state is read again after.
 */
export function RolloutDialog({
  open,
  makeMethodId,
  version,
  canUpgrade,
  onClose
}: {
  open: boolean;
  makeMethodId: string;
  version: number;
  canUpgrade: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  // The cursor of every page shown: the first page has none.
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  // Only what the user changed; every other job keeps its default.
  const [picked, setPicked] = useState<Map<string, boolean>>(new Map());
  const [keepJobOnConflict, setKeepJobOnConflict] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const base = path.to.api.methodRollout(makeMethodId);
  const urls = pages.map((after) =>
    after ? `${base}?${new URLSearchParams({ after })}` : base
  );
  const isChosen = (job: MethodRolloutJob) =>
    picked.get(job.jobId) ?? chosenByDefault(job);

  const refresh = () => {
    const cache = getClientCache();
    for (const url of urls) {
      cache?.invalidateQueries({ queryKey: loaderQueryKey(url) });
    }
  };

  const upgrade = async () => {
    setIsSubmitting(true);
    try {
      // The pages are cached; this reads none of them again.
      const loaded = await Promise.all(
        urls.map((url) => cachedApiQuery<RolloutPage>(url))
      );
      const jobs = loaded
        .flatMap((page) => page.jobs)
        .filter((job) => job.state !== "no_base" && isChosen(job))
        .map(({ jobId, revision }) => ({ jobId, expectedRevision: revision }));
      if (jobs.length === 0) return;
      const response = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobs, keepJobOnConflict })
      });
      const body = await response.json();
      if (!response.ok) {
        toast.error(body.error?.message ?? t`The upgrades were not queued`);
        return;
      }
      const queued = (body.queued as string[]).length;
      toast.success(t`${queued} job upgrades queued`);
      setPicked(new Map());
      refresh();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="xlarge">
        <ModalHeader>
          <ModalTitle>
            <Trans>Roll Out Version {version} to Jobs</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>
              Upgrade open jobs made from an older version. An upgrade keeps
              what the job changed and the work already recorded on it.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <ul className="flex w-full flex-col divide-y divide-border rounded-lg border border-border">
            {urls.map((url, index) => (
              <Page
                key={url}
                url={url}
                isLast={index === urls.length - 1}
                isChosen={isChosen}
                isDisabled={!canUpgrade}
                onPick={(jobId, chosen) =>
                  setPicked((current) => new Map(current).set(jobId, chosen))
                }
                onMore={(after) => setPages((current) => [...current, after])}
              />
            ))}
          </ul>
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
              onClick={upgrade}
              isLoading={isSubmitting}
              isDisabled={!canUpgrade || isSubmitting}
            >
              <Trans>Upgrade Selected</Trans>
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function Page({
  url,
  isLast,
  isChosen,
  isDisabled,
  onPick,
  onMore
}: {
  url: string;
  isLast: boolean;
  isChosen: (job: MethodRolloutJob) => boolean;
  isDisabled: boolean;
  onPick: (jobId: string, chosen: boolean) => void;
  onMore: (after: string) => void;
}) {
  const query = useLoaderQuery<RolloutPage>(url);
  if (query.isPending) {
    return (
      <li className="p-4">
        <Spinner className="size-4" />
      </li>
    );
  }
  if (query.error || !query.data) {
    return (
      <li className="p-4 text-sm text-red-600 dark:text-red-400">
        <Trans>The jobs could not be read</Trans>
      </li>
    );
  }
  const { jobs, nextAfter } = query.data;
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
          isDisabled={isDisabled || job.state === "no_base"}
          onPick={(chosen) => onPick(job.jobId, chosen)}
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
          {job.fromVersion !== null ? (
            <Trans>
              From version {job.fromVersion} ·{" "}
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
