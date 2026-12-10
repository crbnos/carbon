// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComboboxProps } from "@carbon/form";
import { Combobox } from "@carbon/form";
import { useLoaderQuery } from "@carbon/query";
import { useMemo } from "react";
import { useRouteData } from "~/hooks";
import type { getPauseReasonsList } from "~/modules/production/production.service";
import type { PauseReason as PauseReasonType } from "~/modules/production/types";
import { path } from "~/utils/path";

type PauseReasonSelectProps = Omit<ComboboxProps, "options">;

const PauseReason = (props: PauseReasonSelectProps) => {
  const options = usePauseReasons();

  return (
    <Combobox
      options={options}
      {...props}
      label={props?.label ?? "Pause Reason"}
    />
  );
};

PauseReason.displayName = "PauseReason";

export default PauseReason;

export const usePauseReasons = () => {
  const sharedProductionData = useRouteData<{
    pauseReasons: PauseReasonType[];
  }>(path.to.production);

  const hasPauseReasonData = sharedProductionData?.pauseReasons;

  const pauseReasonFetcher = useLoaderQuery<
    Awaited<ReturnType<typeof getPauseReasonsList>>
  >(!hasPauseReasonData ? path.to.api.pauseReasons : null);

  const options = useMemo(() => {
    const dataSource =
      (hasPauseReasonData
        ? sharedProductionData.pauseReasons
        : pauseReasonFetcher.data?.data) ?? [];

    return dataSource.map((c) => ({
      value: c.id,
      label: c.name
    }));
  }, [
    pauseReasonFetcher.data?.data,
    hasPauseReasonData,
    sharedProductionData?.pauseReasons
  ]);

  return options;
};
