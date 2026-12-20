// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  HStack,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  toast,
  toastError,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import { useState } from "react";
import type { z } from "zod";
import {
  Account,
  Hidden,
  Input,
  Number,
  Select,
  Submit
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  depreciationMethods,
  fixedAssetClassValidator,
  macrsConventions,
  macrsPropertyClasses,
  taxDepreciationMethods
} from "~/modules/accounting/accounting.models";
import { path } from "~/utils/path";

type AssetClassFormProps = {
  initialValues: z.infer<typeof fixedAssetClassValidator>;
  taxDepreciationEnabled: boolean;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: () => void;
};

const AssetClassForm = ({
  initialValues,
  taxDepreciationEnabled,
  type = "drawer",
  open = true,
  onClose
}: AssetClassFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  const fetcher = useAction<PostgrestResponse<{ id: string }>>({
    onSuccess: () => {
      if (type !== "modal" || !open) return;
      onClose?.();
      toast.success(t`Created asset class`);
    },
    onError: (data) => {
      if (type !== "modal" || !open) return;
      toastError(t`Failed to create asset class`, data.error);
    }
  });

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Accounting.AssetClasses.Edit)
    : !permissions.has(Permissions.Accounting.AssetClasses.Create);

  const [taxMethod, setTaxMethod] = useState<string>(
    initialValues.taxDepreciationMethod ?? ""
  );

  return (
    <ModalDrawerProvider type={type}>
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            validator={fixedAssetClassValidator}
            method="post"
            action={
              isEditing
                ? path.to.assetClass(initialValues.id!)
                : path.to.newAssetClass
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? (
                  <Trans>Edit Asset Class</Trans>
                ) : (
                  <Trans>New Asset Class</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Input name="name" label={t`Name`} />
                <Input name="description" label={t`Description`} />
                <Select
                  name="depreciationMethod"
                  label={t`Depreciation Method`}
                  termId="asset-class-default-depreciation-method"
                  options={depreciationMethods.map((m) => ({
                    label: m,
                    value: m
                  }))}
                />
                <Number
                  name="usefulLifeMonths"
                  label={t`Useful Life (Months)`}
                  termId="asset-class-default-useful-life"
                  minValue={1}
                />
                <Number
                  name="residualValuePercent"
                  label={t`Residual Value %`}
                  termId="residual-value"
                  minValue={0}
                  maxValue={100}
                />
                <Account
                  name="assetAccountId"
                  label={t`Asset Account`}
                  termId="asset-class-asset-account"
                  classes={["Asset"]}
                />
                <Account
                  name="accumulatedDepreciationAccountId"
                  label={t`Accumulated Depreciation Account`}
                  termId="asset-class-accumulated-depreciation-account"
                  classes={["Asset"]}
                />
                <Account
                  name="depreciationExpenseAccountId"
                  label={t`Depreciation Expense Account`}
                  termId="asset-class-depreciation-expense-account"
                  classes={["Expense"]}
                />
                <Account
                  name="writeOffAccountId"
                  label={t`Write-Off Account`}
                  termId="asset-class-write-off-account"
                  classes={["Expense"]}
                />
                <Account
                  name="writeDownAccountId"
                  label={t`Write-Down Account`}
                  termId="asset-class-write-down-account"
                  classes={["Expense"]}
                />
                <Account
                  name="gainOnDisposalAccountId"
                  label={t`Gain on Disposal Account`}
                  termId="asset-class-gain-on-disposal-account"
                  classes={["Revenue", "Expense"]}
                />
                <Account
                  name="lossOnDisposalAccountId"
                  label={t`Loss on Disposal Account`}
                  termId="asset-class-loss-on-disposal-account"
                  classes={["Expense"]}
                />

                {taxDepreciationEnabled && (
                  <>
                    <div className="border-t pt-4 mt-2 w-full">
                      <h4 className="text-sm font-medium mb-4">
                        <Trans>Tax Depreciation</Trans>
                      </h4>
                    </div>
                    <Select
                      name="taxDepreciationMethod"
                      label={t`Tax Method`}
                      termId="asset-class-default-tax-method"
                      placeholder={t`Same as Book`}
                      isOptional
                      options={taxDepreciationMethods.map((m) => ({
                        label: m,
                        value: m
                      }))}
                      onChange={(value) => setTaxMethod(value?.value ?? "")}
                    />

                    {taxMethod === "MACRS" && (
                      <>
                        <Select
                          name="macrsPropertyClass"
                          label={t`Recovery Period`}
                          termId="macrs-property-class"
                          options={macrsPropertyClasses.map((c) => ({
                            label: `${c}-Year Property`,
                            value: c
                          }))}
                        />
                        <Select
                          name="macrsConvention"
                          label={t`Convention`}
                          termId="macrs-convention"
                          options={macrsConventions.map((c) => ({
                            label: c,
                            value: c
                          }))}
                        />
                        <Number
                          name="bonusDepreciationPercent"
                          label={t`Bonus Depreciation %`}
                          termId="bonus-depreciation"
                          minValue={0}
                          maxValue={100}
                        />
                      </>
                    )}

                    {(taxMethod === "Straight Line" ||
                      taxMethod === "Declining Balance") && (
                      <>
                        <Number
                          name="taxUsefulLifeMonths"
                          label={t`Tax Useful Life (Months)`}
                          termId="asset-class-default-tax-useful-life"
                          minValue={1}
                        />
                        <Number
                          name="taxResidualValuePercent"
                          label={t`Tax Residual Value %`}
                          termId="residual-value"
                          minValue={0}
                          maxValue={100}
                        />
                      </>
                    )}
                  </>
                )}
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit isDisabled={isDisabled}>
                  <Trans>Save</Trans>
                </Submit>
                <Button size="md" variant="solid" onClick={() => onClose?.()}>
                  <Trans>Cancel</Trans>
                </Button>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default AssetClassForm;
