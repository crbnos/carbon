// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useFetchers, useSubmit } from "react-router";
import type { JobOperationStep } from "#/services/types";
import { path } from "#/utils/path";

const COMPLETE_TASK_FETCHER = "complete-task-step:";

/**
 * The Task step's "Complete": records it done for the shown record set. One
 * fetcher per step, so two steps can be completed at once; `pendingStepIds`
 * names the ones still saving.
 */
export function useCompleteTaskStep({
  index,
  unitId
}: {
  index: number;
  /** The serial unit the record is for; the server keys the record by it. */
  unitId?: string;
}) {
  const submit = useSubmit();
  const fetchers = useFetchers();
  const pendingStepIds = new Set(
    fetchers.flatMap((fetcher) =>
      fetcher.key.startsWith(COMPLETE_TASK_FETCHER) && fetcher.state !== "idle"
        ? [fetcher.key.slice(COMPLETE_TASK_FETCHER.length)]
        : []
    )
  );
  const onComplete = (step: { id: string }) => {
    const formData = new FormData();
    formData.set("index", String(index));
    if (unitId) formData.set("trackedEntityId", unitId);
    formData.set("jobOperationStepId", step.id);
    formData.set("booleanValue", "true");
    submit(formData, {
      method: "post",
      action: path.to.record,
      navigate: false,
      fetcherKey: `${COMPLETE_TASK_FETCHER}${step.id}`
    });
  };
  return { onComplete, pendingStepIds };
}

/** The steps' records in one record set, by step id. */
export function recordsAtIndex(steps: JobOperationStep[], index: number) {
  const records = new Map<
    string,
    JobOperationStep["jobOperationStepRecord"][number]
  >();
  for (const step of steps) {
    const record = step.jobOperationStepRecord.find((r) => r.index === index);
    if (record) records.set(step.id, record);
  }
  return records;
}
