// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JobPhase } from "@carbon/jobs/backups";
import { useRevalidator } from "@carbon/query";
import {
  BarProgress,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from "@carbon/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { LuCheck, LuLoaderCircle, LuTriangleAlert } from "react-icons/lu";
import { useFetcher } from "react-router";
import type { loader as exportStatusLoader } from "~/routes/api+/settings.backup-export-status";
import type { loader as restoreStatusLoader } from "~/routes/api+/settings.backup-restore-status.$restoreRunId";
import { path } from "~/utils/path";
import { formatElapsed, JOB_POLL } from "./format";

type JobMode = "export" | "restore" | "revert";

// The job reports progress as a stable phase key + done/total; these order the
// keys and label them per mode (display copy stays out of the job).
const PHASES: Record<JobMode, [JobPhase, MessageDescriptor][]> = {
  export: [
    ["tables", msg`Collecting records`],
    ["files", msg`Bundling files`]
  ],
  restore: [
    ["snapshot", msg`Snapshotting current data`],
    ["wipe", msg`Clearing existing data`],
    ["load", msg`Loading backup`],
    ["files", msg`Restoring files`]
  ],
  revert: [
    ["wipe", msg`Clearing restored data`],
    ["load", msg`Restoring your snapshot`],
    ["files", msg`Restoring files`]
  ]
};

const TITLES: Record<
  JobMode,
  Record<"working" | "failed" | "done", MessageDescriptor>
> = {
  export: {
    working: msg`Creating backup…`,
    failed: msg`Backup failed`,
    done: msg`Backup ready`
  },
  restore: {
    working: msg`Restoring…`,
    failed: msg`Restore failed`,
    done: msg`Restore complete`
  },
  revert: {
    working: msg`Reverting…`,
    failed: msg`Revert failed`,
    done: msg`Reverted`
  }
};

// The animated step checklist. Completed steps get a check that pops in
// (ease-out), the active step spins (constant motion → linear), pending steps sit
// dim. A thin bar fills as steps advance. All motion respects reduced-motion.
function StepChecklist({
  steps,
  step,
  fraction,
  done,
  detail
}: {
  steps: string[];
  step: number;
  /** 0..1 bar fill. Real for restore/revert (phase + intra-phase done/total),
   *  synthetic for export. */
  fraction: number;
  done: boolean;
  /** Optional line under the list, e.g. "23 / 50 · 4s". */
  detail?: string;
}) {
  const f = done ? 1 : Math.max(0, Math.min(1, fraction));
  return (
    <div className="flex w-full flex-col gap-4 py-2">
      <BarProgress progress={f} max={1} activeClassName="bg-primary" />
      <div className="flex flex-col gap-2.5">
        {steps.map((label, i) => {
          const state =
            done || i < step ? "done" : i === step ? "active" : "pending";
          return (
            <div key={label} className="flex items-center gap-2.5 text-sm">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                {state === "done" ? (
                  <LuCheck className="h-4 w-4 text-emerald-500 duration-200 animate-in fade-in zoom-in-75 motion-reduce:animate-none" />
                ) : state === "active" ? (
                  <LuLoaderCircle className="h-4 w-4 animate-spin text-primary motion-reduce:animate-none" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/30" />
                )}
              </span>
              <span
                className={`transition-colors duration-300 ${
                  state === "pending"
                    ? "text-muted-foreground/40"
                    : state === "active"
                      ? "text-foreground"
                      : "text-muted-foreground"
                }`}
              >
                {label}
              </span>
            </div>
          );
        })}
      </div>
      {detail ? (
        <p className="text-xs tabular-nums text-muted-foreground">{detail}</p>
      ) : null}
    </div>
  );
}

/**
 * Stepped progress for export / restore / revert. Restore & revert track the real
 * job via the status poll; export polls the backup list (via `completed`, set by
 * the parent once the new backup actually appears). Shows working → success | failed.
 */
export function JobProgressModal({
  mode,
  runId,
  completed,
  onClose
}: {
  mode: JobMode;
  runId?: string;
  /** Export only: true once the new backup has actually landed in the list. */
  completed?: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const isExport = mode === "export";
  const isRevert = mode === "revert";
  const revalidator = useRevalidator();

  const statusFetcher = useFetcher<typeof restoreStatusLoader>();
  // Export reports progress via a separate company-scoped marker (no run id).
  const exportFetcher = useFetcher<typeof exportStatusLoader>();
  const raw = statusFetcher.data?.status;
  const exportFailed = isExport && exportFetcher.data?.status === "failed";
  const failed = (!isExport && raw === "failed") || exportFailed;
  const restoreReady = mode === "restore" && raw === "ready";
  const revertDone = isRevert && raw === "gone";

  const success = restoreReady || revertDone || (isExport && !!completed);
  const done = success || failed;

  const rows = statusFetcher.data?.rows ?? 0;
  const error = isExport
    ? exportFetcher.data?.error
    : statusFetcher.data?.error;
  const progress = isExport
    ? (exportFetcher.data?.progress ?? null)
    : (statusFetcher.data?.progress ?? null);
  const startedAt = isExport
    ? (exportFetcher.data?.startedAt ?? null)
    : (statusFetcher.data?.startedAt ?? null);
  const [openedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (done) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [done]);
  const elapsedMs = startedAt ? now - Date.parse(startedAt) : 0;
  const slow = !done && now - openedAt > JOB_POLL.slowMs;

  // Pre-heartbeat watchdog: if a restore never writes its first marker (the job
  // failed to start / never reached Inngest), the status stays "gone" forever.
  // Surface it instead of spinning indefinitely.
  const [sawMarker, setSawMarker] = useState(false);
  useEffect(() => {
    if (raw && raw !== "gone" && raw !== "unreadable") setSawMarker(true);
  }, [raw]);
  const stalled =
    mode === "restore" &&
    !done &&
    !sawMarker &&
    now - openedAt > JOB_POLL.noStartMs;

  const load = statusFetcher.load;
  useEffect(() => {
    if (isExport || !runId) return;
    if (done) {
      revalidator.revalidate();
      return;
    }
    const href = path.to.api.backupRestoreStatus(runId);
    load(href);
    const id = setInterval(() => load(href), JOB_POLL.statusMs);
    return () => clearInterval(id);
  }, [isExport, runId, done, load, revalidator]);

  // Export: poll the marker fast for smooth live counts, but revalidate the (much
  // heavier) backup list slower — completion is just the new backup appearing.
  const loadExport = exportFetcher.load;
  useEffect(() => {
    if (!isExport || done) return;
    const href = path.to.api.backupExportStatus;
    loadExport(href);
    const poll = setInterval(() => loadExport(href), JOB_POLL.statusMs);
    const reval = setInterval(() => revalidator.revalidate(), JOB_POLL.listMs);
    return () => {
      clearInterval(poll);
      clearInterval(reval);
    };
  }, [isExport, done, revalidator, loadExport]);

  // Checklist + bar from the real phase + done/total. Before the first heartbeat
  // we hold phase 1 rather than fake-advancing (which would snap backward once
  // real progress arrives).
  const order = PHASES[mode].map(([key]) => key);
  const checklist = (() => {
    const labels = PHASES[mode].map(([, label]) => t(label));
    const elapsed = startedAt ? formatElapsed(elapsedMs) : null;
    if (progress) {
      const idx = order.indexOf(progress.phase);
      const activeStep = idx >= 0 ? idx : 0;
      const sub = progress.total > 0 ? progress.done / progress.total : 0;
      const fraction = done ? 1 : (activeStep + sub) / order.length;
      const counts =
        progress.total > 1
          ? `${progress.done.toLocaleString()} / ${progress.total.toLocaleString()}`
          : null;
      const detail = [counts, elapsed].filter(Boolean).join(" · ") || undefined;
      return { steps: labels, step: activeStep, fraction, detail };
    }
    return {
      steps: labels,
      step: 0,
      fraction: done ? 1 : 0,
      detail: elapsed ?? undefined
    };
  })();

  const title = t(
    TITLES[mode][failed ? "failed" : success ? "done" : "working"]
  );

  // The modal just reports progress — keep/revert is decided from the review
  // card, so any terminal (or slow/stalled) state is dismissable. Export is
  // dismissable from the start: the run is fully server-side, and the list
  // shows an in-progress row that reopens this modal.
  const dismissable = done || slow || stalled || isExport;

  return (
    <Modal
      open
      onOpenChange={(o) => {
        if (!o && dismissable) onClose();
      }}
    >
      <ModalContent withCloseButton={dismissable}>
        <ModalHeader>
          <ModalTitle>{title}</ModalTitle>
        </ModalHeader>
        <ModalBody>
          {success ? (
            <div className="flex flex-col items-center gap-3 py-4">
              <LuCheck className="h-8 w-8 text-emerald-500 duration-300 animate-in fade-in zoom-in-75 motion-reduce:animate-none" />
              <p className="text-center text-sm text-muted-foreground">
                {isExport ? (
                  <Trans>Your backup is ready — it's in the list below.</Trans>
                ) : isRevert ? (
                  <Trans>
                    Your previous data is back, exactly as it was before the
                    restore.
                  </Trans>
                ) : (
                  <Trans>
                    Loaded {rows.toLocaleString()} rows. Review it below — keep
                    the restore, or revert to what was here before.
                  </Trans>
                )}
              </p>
            </div>
          ) : failed ? (
            <div className="flex flex-col items-center gap-3 py-4">
              <LuTriangleAlert className="h-8 w-8 text-destructive duration-300 animate-in fade-in zoom-in-75 motion-reduce:animate-none" />
              {isExport ? (
                <>
                  <p className="text-center text-sm text-muted-foreground">
                    <Trans>This backup could not be completed.</Trans>
                  </p>
                  {error ? (
                    <p className="max-w-full break-words text-center text-xs text-muted-foreground">
                      {error}
                    </p>
                  ) : null}
                </>
              ) : (
                <>
                  <p className="text-center text-sm text-muted-foreground">
                    {isRevert ? (
                      <Trans>This revert could not be completed.</Trans>
                    ) : (
                      <Trans>This restore could not be completed.</Trans>
                    )}
                  </p>
                  {error ? (
                    <details className="max-w-full text-xs text-muted-foreground">
                      <summary className="cursor-pointer text-center">
                        <Trans>Technical details</Trans>
                      </summary>
                      <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[0.6875rem]">
                        {error}
                      </pre>
                    </details>
                  ) : null}
                  {!isRevert && (
                    <p className="text-center text-xs text-muted-foreground">
                      <Trans>
                        Your data was not changed — the restore stops before
                        touching anything if it can't complete.
                      </Trans>
                    </p>
                  )}
                </>
              )}
            </div>
          ) : (
            <>
              <StepChecklist
                steps={checklist.steps}
                step={checklist.step}
                fraction={checklist.fraction}
                done={done}
                detail={checklist.detail}
              />
              {stalled ? (
                <p className="text-center text-xs text-muted-foreground">
                  <Trans>
                    Couldn't confirm the restore started. It may still be
                    running — close this and check the list in a moment.
                  </Trans>
                </p>
              ) : slow ? (
                <p className="text-center text-xs text-muted-foreground">
                  <Trans>
                    Still working — this is a large dataset. You can close this
                    and check back in a bit.
                  </Trans>
                </p>
              ) : null}
            </>
          )}
        </ModalBody>
        <ModalFooter>
          {dismissable && (
            <Button onClick={onClose}>
              {success ? <Trans>Done</Trans> : <Trans>Close</Trans>}
            </Button>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
