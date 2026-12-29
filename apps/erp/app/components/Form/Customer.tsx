// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { CreatableComboboxProps } from "@carbon/form";
import { CreatableCombobox } from "@carbon/form";
import { useLingui } from "@lingui/react/macro";
import { useMemo, useRef } from "react";
import CustomerAvatar from "~/components/CustomerAvatar";
import { useDrawerItem, useUser } from "~/hooks";
import CustomerForm from "~/modules/sales/ui/Customer/CustomerForm";
import { useCustomers } from "~/stores";
import { useEmptyState } from "./emptyStates";

type CustomerSelectProps = Omit<
  CreatableComboboxProps,
  "options" | "inline"
> & {
  inline?: boolean;
  exclude?: string[];
};

const CustomerPreview = (
  value: string,
  options: { value: string; label: string | JSX.Element }[]
) => {
  return <CustomerAvatar customerId={value} />;
};

const Customer = (props: CustomerSelectProps) => {
  const { t } = useLingui();
  const [customers] = useCustomers();
  const create = useDrawerItem<string>();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const options = useMemo(() => {
    const all = customers.map((c) => ({
      value: c.id,
      label: <CustomerAvatar customerId={c.id} />,
      keywords: c.name
    }));
    return props.exclude?.length
      ? all.filter((o) => !props.exclude!.includes(o.value))
      : all;
  }, [customers, props.exclude]);

  const { company } = useUser();

  const emptyMessage = useEmptyState("customer", {
    onCreate: () => create.open("")
  });

  return (
    <>
      <CreatableCombobox
        ref={triggerRef}
        options={options}
        emptyMessage={emptyMessage}
        {...props}
        label={props?.label ?? t`Customer`}
        placeholder={props?.placeholder ?? t`Select`}
        inline={props?.inline ? CustomerPreview : undefined}
        onCreateOption={(option) => {
          create.open(option);
        }}
      />
      {create.item !== null && (
        <CustomerForm
          key={create.key}
          open={create.isOpen}
          type="modal"
          onClose={() => {
            create.close();
            create.afterClose(() => triggerRef.current?.click());
          }}
          initialValues={{
            name: create.item,
            currencyCode: company.baseCurrencyCode,
            taxPercent: 0
          }}
        />
      )}
    </>
  );
};

Customer.displayName = "Customer";

export default Customer;
