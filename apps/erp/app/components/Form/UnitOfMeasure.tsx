// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComboboxProps } from "@carbon/form";
import { CreatableCombobox, useControlField } from "@carbon/form";
import { useLoaderQuery } from "@carbon/query";
import { useMemo, useRef } from "react";
import { Enumerable } from "~/components/Enumerable";
import { useDrawerItem, useRouteData } from "~/hooks";
import { selectableUnitsOfMeasure } from "~/modules/items/items.utils";
import type { UnitOfMeasureListItem } from "~/modules/items/types";
import UnitOfMeasureForm from "~/modules/items/ui/UnitOfMeasure/UnitOfMeasureForm";
import { path } from "~/utils/path";
import { useEmptyState } from "./emptyStates";

type UnitOfMeasureSelectProps = Omit<ComboboxProps, "options" | "inline"> & {
  inline?: boolean;
  isConfigured?: boolean;
  onConfigure?: () => void;
};

const UnitOfMeasurePreview = (
  value: string,
  options: { value: string; label: string | JSX.Element }[]
) => {
  const uom = options.find((o) => o.value === value);
  // @ts-expect-error TS2322 - TODO: fix type
  return <Enumerable value={uom?.label ?? null} />;
};

const UnitOfMeasure = (props: UnitOfMeasureSelectProps) => {
  const units = useUnitOfMeasure();
  const [fieldValue, setFieldValue] = useControlField<string | undefined>(
    props.name
  );
  const selected = props.value ?? fieldValue;
  const options = useMemo(
    () => selectableUnitsOfMeasure(units, selected),
    [units, selected]
  );

  const create = useDrawerItem<string>();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const emptyMessage = useEmptyState("unitOfMeasure", {
    onCreate: () => create.open("")
  });

  return (
    <>
      <CreatableCombobox
        ref={triggerRef}
        options={options}
        {...props}
        inline={props.inline ? UnitOfMeasurePreview : undefined}
        label={props?.label ?? "Unit of Measure"}
        emptyMessage={emptyMessage}
        onCreateOption={(option) => {
          create.open(option);
        }}
      />
      {create.item !== null && (
        <UnitOfMeasureForm
          key={create.key}
          open={create.isOpen}
          type="modal"
          onCreated={(unit) => {
            // The new unit is the choice: select it, as a pick would.
            setFieldValue(unit.code);
            props.onChange?.({ value: unit.code, label: unit.name });
          }}
          onClose={(created) => {
            create.close();
            // Cancelled: back to the list to pick another.
            if (!created) create.afterClose(() => triggerRef.current?.click());
          }}
          initialValues={{
            name: create.item,
            code: "",
            active: true
          }}
        />
      )}
    </>
  );
};

UnitOfMeasure.displayName = "UnitOfMeasure";

export default UnitOfMeasure;

export const useUnitOfMeasure = () => {
  const sharedPartData = useRouteData<{
    unitOfMeasures: UnitOfMeasureListItem[];
  }>(path.to.partRoot);

  const hasSharedPartData = sharedPartData?.unitOfMeasures?.length;

  // What `api/items/uoms` sends: the operation's `{ data, error }`.
  const uomFetcher = useLoaderQuery<{ data: UnitOfMeasureListItem[] | null }>(
    !hasSharedPartData ? path.to.api.unitOfMeasures : null
  );

  const options = useMemo(() => {
    const dataSource =
      (hasSharedPartData
        ? sharedPartData?.unitOfMeasures
        : uomFetcher.data?.data) ?? [];

    return dataSource.map((c) => ({
      value: c.code,
      label: c.name,
      active: c.active
    }));
  }, [
    hasSharedPartData,
    sharedPartData?.unitOfMeasures,
    uomFetcher.data?.data
  ]);

  return options;
};
