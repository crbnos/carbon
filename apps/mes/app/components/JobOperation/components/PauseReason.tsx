// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComboboxProps } from "@carbon/form";
import { Combobox } from "@carbon/form";
import { useMount } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { useFetcher } from "react-router";
import type { getPauseReasonsList } from "#/services/operations.service";
import { path } from "#/utils/path";

type PauseReasonSelectProps = Omit<ComboboxProps, "options">;

const PauseReason = (props: PauseReasonSelectProps) => {
  const { t } = useLingui();
  const options = usePauseReasons();

  return (
    <Combobox
      options={options}
      autoSelectSingleOption
      {...props}
      label={props?.label ?? t`Pause reason`}
    />
  );
};

PauseReason.displayName = "PauseReason";

export default PauseReason;

export const usePauseReasons = () => {
  const pauseReasonFetcher =
    useFetcher<Awaited<ReturnType<typeof getPauseReasonsList>>>();

  useMount(() => {
    pauseReasonFetcher.load(path.to.pauseReasons);
  });

  const options = useMemo(() => {
    const dataSource = pauseReasonFetcher.data?.data ?? [];

    return dataSource.map((c) => ({
      value: c.id,
      label: c.name
    }));
  }, [pauseReasonFetcher.data?.data]);

  return options;
};
