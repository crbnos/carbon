// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import { useControlField, ValidatedForm } from "@carbon/form";
import {
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  useDisclosure
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { z } from "zod";
import {
  CustomFormFields,
  Hidden,
  ItemPostingGroup,
  Number,
  Select,
  Submit
} from "~/components/Form";
import { Confirm } from "~/components/Modals";
import { useCurrencyDecimals, usePermissions, useUser } from "~/hooks";
import {
  itemCostingMethods,
  itemCostValidator
} from "~/modules/items/items.models";
import { useItems } from "~/stores/items";
import { path } from "~/utils/path";

type ItemCostingFormProps = {
  initialValues: z.infer<typeof itemCostValidator>;
};

const ItemCostingForm = ({ initialValues }: ItemCostingFormProps) => {
  const [items] = useItems();
  const item = items.find((item) => item.id === initialValues.itemId);

  const replenishmentSystem = item?.replenishmentSystem ?? "Buy";
  const permissions = usePermissions();
  const { t } = useLingui();
  const { company } = useUser();
  const baseCurrency = company?.baseCurrencyCode ?? "USD";
  const currencyDecimals = useCurrencyDecimals(baseCurrency);

  const recalculateModal = useDisclosure();

  return (
    <Card>
      <ValidatedForm
        method="post"
        data-testid={getTestId("form", "part.costing")}
        validator={itemCostValidator}
        defaultValues={initialValues}
        key={`${initialValues.itemId}-${initialValues.unitCost}`}
      >
        <CardHeader>
          <CardTitle>
            <Trans>Costing & Posting</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Hidden name="itemId" />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-x-8 gap-y-4 w-full items-start">
            <ItemPostingGroup
              name="itemPostingGroupId"
              label={t`Item Group`}
              termId="item-group"
              helperText={t`Used to categorize items for reporting and analysis`}
              isClearable
            />
            <Select
              name="costingMethod"
              label={t`Costing Method`}
              termId="costing-method"
              options={itemCostingMethods
                // Standard costing isn't implemented yet — hidden until the
                // standard-costing work ships
                .filter((method) => method !== "Standard")
                .map((method) => ({
                  label: method,
                  value: method
                }))}
            />

            <UnitCostField
              replenishmentSystem={replenishmentSystem}
              formatOptions={INPUT_FORMAT.rate(baseCurrency, currencyDecimals)}
            />

            {/* <Boolean name="costIsAdjusted" label={t`Cost Is Adjusted`} /> */}
            <CustomFormFields table="itemCost" />
          </div>
        </CardContent>
        <CardFooter>
          <Submit isDisabled={!permissions.has(anyOf(ITEM_PAGES, "Edit"))}>
            <Trans>Save</Trans>
          </Submit>
          {replenishmentSystem !== "Buy" && (
            <Button variant="secondary" onClick={recalculateModal.onOpen}>
              <Trans>Recalculate</Trans>
            </Button>
          )}
        </CardFooter>
      </ValidatedForm>
      <Confirm
        action={path.to.api.itemCostRecalculate(initialValues.itemId)}
        title={t`Recalculate Unit Cost`}
        text={t`This will recalculate the unit cost from the active make method's bill of materials and processes using the batch size. The current cost will be overwritten. Do you want to continue?`}
        confirmText={t`Recalculate`}
        isOpen={recalculateModal.isOpen}
        onCancel={recalculateModal.onClose}
        onSubmit={recalculateModal.onClose}
      />
    </Card>
  );
};

function UnitCostField({
  replenishmentSystem,
  formatOptions
}: {
  replenishmentSystem: Database["public"]["Enums"]["itemReplenishmentSystem"];
  formatOptions: ReturnType<typeof INPUT_FORMAT.rate>;
}) {
  const { t } = useLingui();
  const [costingMethod] =
    useControlField<Database["public"]["Enums"]["itemCostingMethod"]>(
      "costingMethod"
    );

  // Postings keep an Average item's cost as a moving average. For the other
  // methods, a bought item's cost is rewritten from a year of purchase
  // history (updatePurchasedPrices), which skips Average items.
  const helperText =
    costingMethod === "Average"
      ? t`Moving average of stock on hand. Receipts, purchase invoices and job completions update it.`
      : replenishmentSystem === "Make"
        ? undefined
        : t`Weighted average purchase cost over the last year. Purchasing settings decide when it updates.`;

  return (
    <Number
      name="unitCost"
      label={t`Unit Cost`}
      formatOptions={formatOptions}
      helperText={helperText}
    />
  );
}

export default ItemCostingForm;
