// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { SelectProps } from "@carbon/form";
import { SelectControlled } from "@carbon/form";
import { Trans } from "@lingui/react/macro";
import { MethodIcon } from "~/components/Icons";
import { getValidMethodTypes } from "~/modules/shared/shared.models";

export type DefaultMethodTypeSelectProps = Omit<SelectProps, "options"> & {
  replenishmentSystem: string;
};

const DefaultMethodType = ({
  replenishmentSystem,
  ...props
}: DefaultMethodTypeSelectProps) => {
  const options = getValidMethodTypes(replenishmentSystem).map((t) => ({
    value: t,
    label: (
      <span className="flex min-w-0 items-center gap-2 [&>svg]:shrink-0">
        <MethodIcon type={t} />
        <span className="min-w-0 truncate">
          {t === "Purchase to Order" ? (
            <Trans>Purchase to Order</Trans>
          ) : t === "Pull from Inventory" ? (
            <Trans>Pull from Inventory</Trans>
          ) : t === "Make to Order" ? (
            <Trans>Make to Order</Trans>
          ) : (
            t
          )}
        </span>
      </span>
    )
  }));

  return <SelectControlled {...props} options={options} />;
};

export default DefaultMethodType;
