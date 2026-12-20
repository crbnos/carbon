// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  HStack,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  toast,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import { useState } from "react";
import type { z } from "zod";
import {
  CustomFormFields,
  Hidden,
  Input,
  Number,
  Select,
  Submit
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  paymentTermsCalculationMethod,
  paymentTermValidator
} from "~/modules/accounting/accounting.models";
import type { PaymentTermCalculationMethod } from "~/modules/accounting/types";
import { path } from "~/utils/path";

type PaymentTermFormProps = {
  initialValues: z.infer<typeof paymentTermValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: (data?: { id: string; name: string }) => void;
};

const PaymentTermForm = ({
  initialValues,
  open = true,
  type = "drawer",
  onClose
}: PaymentTermFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const [selectedCalculationMethod, setSelectedCalculationMethod] =
    useState<PaymentTermCalculationMethod>(initialValues.calculationMethod);

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  // A failed save comes back as {} with the route's flash: no new row means it
  // failed, and the flash is its one toast, so there is no onError.
  const fetcher = useAction<PostgrestResponse<{ id: string }>>({
    onSuccess: (data) => {
      if (type !== "modal" || !open || !data.data) return;
      onClose?.();
      toast.success(t`Created payment term`);
    }
  });

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Accounting.PaymentTerms.Edit)
    : !permissions.has(Permissions.Accounting.PaymentTerms.Create);

  const calculationMethodOptions = paymentTermsCalculationMethod.map((v) => ({
    label: v,
    value: v
  }));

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
            validator={paymentTermValidator}
            method="post"
            action={
              isEditing
                ? path.to.paymentTerm(initialValues.id!)
                : path.to.newPaymentTerm
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? (
                  <Trans>Edit Payment Term</Trans>
                ) : (
                  <Trans>New Payment Term</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Input name="name" label={t`Name`} />
                <Select
                  name="calculationMethod"
                  label={t`After`}
                  termId="payment-term-calculation-method"
                  options={calculationMethodOptions}
                  onChange={(value) => {
                    setSelectedCalculationMethod(
                      value?.value as PaymentTermCalculationMethod
                    );
                  }}
                />
                <Number
                  name="daysDue"
                  label={t`Due Days after ${selectedCalculationMethod}`}
                  termId="payment-term-due-days"
                  minValue={0}
                  helperText={t`The amount of days after the calculation method that the payment is due`}
                />
                <Number
                  name="daysDiscount"
                  label={t`Discount Days after ${selectedCalculationMethod}`}
                  termId="payment-term-discount-days"
                  minValue={0}
                  helperText={t`The amount of days after the calculation method that the cash discount is available`}
                />
                <Number
                  name="discountPercentage"
                  label={t`Discount Percent`}
                  termId="payment-term-discount-percent"
                  minValue={0}
                  maxValue={100}
                  helperText={t`The percentage of the cash discount. Use 0 for no discount.`}
                />
                <CustomFormFields table="paymentTerm" />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit isDisabled={isDisabled}>
                  <Trans>Save</Trans>
                </Submit>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default PaymentTermForm;
