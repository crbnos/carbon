// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Combobox, useDebounce } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import type { loader } from "~/routes/x+/workflow+/$id.test-run";
import { path } from "~/utils/path";
import type { RecordPickerProps } from "./recordPickers";

type SearchRecordPickerProps = RecordPickerProps & {
  workflowId: string;
  entity: string;
  "aria-label"?: string;
};

/** The entity's recent records, the ones matching `search`, and the chosen one. */
function useRecordOptions(
  workflowId: string,
  entity: string,
  search: string,
  selected: string | undefined
) {
  const fetcher = useFetcher<typeof loader>();
  const load = fetcher.load;

  useEffect(() => {
    const params = new URLSearchParams({ entity });
    if (search) params.set("q", search);
    if (selected) params.set("selected", selected);
    load(`${path.to.workflowTestRun(workflowId)}?${params.toString()}`);
  }, [load, workflowId, entity, search, selected]);

  return {
    options:
      fetcher.data && "options" in fetcher.data ? fetcher.data.options : [],
    isLoading: fetcher.state !== "idle",
    error: fetcher.data?.ok === false ? fetcher.data.error : undefined
  };
}

/**
 * The picker for a record with no store-backed selector (a job, an order, a
 * quote): lists records by the number a person reads, and searches the server
 * as they type, so a record older than the first page can still be found.
 */
export function SearchRecordPicker({
  workflowId,
  entity,
  value,
  onChange,
  isDisabled,
  "aria-label": ariaLabel
}: SearchRecordPickerProps) {
  const { t } = useLingui();
  const [search, setSearch] = useState("");
  const onSearchChange = useDebounce(setSearch, 250);
  const { options, isLoading, error } = useRecordOptions(
    workflowId,
    entity,
    search,
    value
  );

  return (
    <Combobox
      aria-label={ariaLabel ?? t`Record`}
      options={options}
      value={value}
      isClearable
      isLoading={isLoading}
      isReadOnly={isDisabled}
      placeholder={t`Search records…`}
      emptyMessage={error}
      onChange={(id) => onChange(id || undefined)}
      onSearchChange={onSearchChange}
    />
  );
}
