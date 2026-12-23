// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComboboxProps } from "@carbon/form";
import { CreatableCombobox, useControlField } from "@carbon/form";
import { useLoaderQuery } from "@carbon/query";
import { useLingui } from "@lingui/react/macro";
import { useMemo, useRef } from "react";
import { Enumerable } from "~/components/Enumerable";
import { useDrawerItem } from "~/hooks";
import { batchRuleInitialValues } from "~/modules/resources/resources.models";
import type { getProcessesList } from "~/modules/resources/resources.service";
import ProcessForm from "~/modules/resources/ui/Processes/ProcessForm";
import { path } from "~/utils/path";
import { useEmptyState } from "./emptyStates";

type ProcessSelectProps = Omit<ComboboxProps, "options" | "inline"> & {
  isConfigured?: boolean;
  onConfigure?: () => void;
  inline?: boolean;
  /**
   * Optional override for the option list. When omitted the picker shows
   * every process in the company. Pass a scoped subset (e.g. processes used
   * by an item's recipe) to constrain selection. `undefined` means "still
   * loading" — picker stays empty until data arrives.
   */
  options?: { value: string; label: string }[];
};

const ProcessPreview = (
  value: string,
  options: { value: string; label: string | JSX.Element }[]
) => {
  const process = options.find((o) => o.value === value);
  return process?.label ?? null;
};

const Process = ({
  options: optionsOverride,
  ...props
}: ProcessSelectProps) => {
  const { t } = useLingui();
  const create = useDrawerItem<string>();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const [fieldValue] = useControlField<string | undefined>(props.name);
  // An inactive process leaves the list, but one the record already names stays.
  const fetched = useProcesses(props.value ?? fieldValue);
  const sourceOptions = optionsOverride ?? fetched;

  const emptyMessage = useEmptyState("process", {
    onCreate: () => create.open("")
  });

  return (
    <>
      <CreatableCombobox
        ref={triggerRef}
        options={sourceOptions.map((o) => ({
          value: o.value,
          label: <Enumerable value={o.label} />
        }))}
        emptyMessage={emptyMessage}
        {...props}
        inline={props.inline ? ProcessPreview : undefined}
        label={props?.label ?? t`Process`}
        onCreateOption={(option) => {
          create.open(option);
        }}
      />
      {create.item !== null && (
        <ProcessForm
          key={create.key}
          open={create.isOpen}
          type="modal"
          onClose={() => {
            create.close();
            create.afterClose(() => triggerRef.current?.click());
          }}
          initialValues={newProcessValues(create.item)}
        />
      )}
    </>
  );
};

Process.displayName = "Process";

/** A new process named `name`, as the create modal starts it. */
export const newProcessValues = (name: string) => ({
  name,
  processType: "Process" as const,
  defaultStandardFactor: "Minutes/Piece" as const,
  completeAllOnScan: false,
  batchable: false,
  batchType: "Sequential" as const,
  requiresAbility: false,
  workCenters: [],
  ...batchRuleInitialValues(null)
});

export default Process;

/** The active processes, plus `keepId` when it names an inactive one. */
export const useProcesses = (keepId?: string | null) => {
  const fetcher = useLoaderQuery<Awaited<ReturnType<typeof getProcessesList>>>(
    path.to.api.processes
  );

  const options = useMemo(
    () =>
      (fetcher.data?.data ?? [])
        .filter((c) => c.active || c.id === keepId)
        .map((c) => ({
          value: c.id,
          label: c.name
        })),
    [fetcher.data, keepId]
  );

  return options;
};

/** Each process's type, by process id: an operation starts as the type of its process. */
export const useProcessTypes = () => {
  const fetcher = useLoaderQuery<Awaited<ReturnType<typeof getProcessesList>>>(
    path.to.api.processes
  );

  return useMemo(
    () =>
      new Map<string, string | null>(
        (fetcher.data?.data ?? []).map((c) => [c.id, c.processType])
      ),
    [fetcher.data]
  );
};
