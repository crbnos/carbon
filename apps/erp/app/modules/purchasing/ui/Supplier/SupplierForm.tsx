// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  cn,
  HStack,
  ModalCard,
  ModalCardBody,
  ModalCardContent,
  ModalCardDescription,
  ModalCardFooter,
  ModalCardHeader,
  ModalCardProvider,
  ModalCardTitle,
  toast
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import { Fragment } from "react";
import type { z } from "zod";
import {
  Currency,
  CustomFormFields,
  Employee,
  Hidden,
  Input,
  PartNumberDisplay,
  SequenceOrCustomId,
  Submit,
  SupplierContact,
  SupplierStage,
  SupplierStatus,
  SupplierType
} from "~/components/Form";
import {
  useCompanySettings,
  usePermissions,
  useSupplierApprovalRequired
} from "~/hooks";
import {
  supplierApprovalValidator,
  supplierValidator
} from "~/modules/purchasing/purchasing.models";
import type { Supplier } from "~/modules/purchasing/types";
import { upsertIntoListStore, useSuppliers } from "~/stores";
import { path } from "~/utils/path";

type SupplierFormProps = {
  initialValues: z.infer<typeof supplierValidator>;
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
};

const SupplierForm = ({
  initialValues,
  type = "card",
  open = true,
  onClose
}: SupplierFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const companySettings = useCompanySettings();
  const showSupplierReadableId =
    companySettings?.showSupplierReadableId ?? false;
  const supplierApprovalRequired = useSupplierApprovalRequired();
  const [, setSuppliers] = useSuppliers();

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  // A failed save shows the route's flash, so there is no onError.
  const fetcher = useAction<PostgrestResponse<Supplier>>({
    onSuccess: (data) => {
      if (type !== "modal" || !open) return;
      // Add the new supplier to the store immediately rather than waiting for
      // the Supabase Realtime INSERT event to arrive — the realtime round-trip
      // is best-effort and can be missed, which would leave the just-created
      // supplier absent from the select's option list. Dedupe by id so a late
      // realtime event doesn't double-add it.
      // `.single()` returns one row at runtime; the fetcher generic annotates
      // `data` as the view type, so cast through `unknown` to the inserted shape.
      const created = data.data as unknown as {
        id: string;
        name: string;
        website?: string | null;
        supplierStatus?: string | null;
        readableId?: string | null;
      };
      setSuppliers((prev) =>
        upsertIntoListStore(prev, {
          id: created.id,
          name: created.name,
          website: created.website ?? undefined,
          supplierStatus: created.supplierStatus ?? undefined,
          readableId: created.readableId ?? undefined
        })
      );
      onClose?.();
      toast.success(t`Created supplier: ${created.name}`);
    }
  });

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Purchasing.Suppliers.Edit)
    : !permissions.has(Permissions.Purchasing.Suppliers.Create);

  const Wrapper = type === "card" ? "div" : Fragment;

  return (
    <Wrapper>
      <ModalCardProvider type={type}>
        <ModalCard open={open} onClose={onClose}>
          <ModalCardContent size="medium">
            <ValidatedForm
              key={initialValues.supplierStatus}
              method="post"
              action={isEditing ? undefined : path.to.newSupplier}
              data-testid={getTestId("form", "supplier")}
              validator={
                supplierApprovalRequired
                  ? supplierApprovalValidator
                  : supplierValidator
              }
              defaultValues={initialValues}
              fetcher={fetcher}
            >
              <ModalCardHeader>
                <ModalCardTitle
                  aria-level={type === "card" && !isEditing ? 1 : undefined}
                >
                  {isEditing ? (
                    <Trans>Supplier Overview</Trans>
                  ) : (
                    <Trans>New Supplier</Trans>
                  )}
                </ModalCardTitle>
                {!isEditing && (
                  <ModalCardDescription>
                    <Trans>
                      {" "}
                      A supplier is a business or person who sells you parts or
                      services.
                    </Trans>
                  </ModalCardDescription>
                )}
              </ModalCardHeader>
              <ModalCardBody>
                <Hidden name="id" />
                <Hidden name="type" value={type} />
                <div
                  className={cn(
                    "grid w-full gap-x-8 gap-y-4",
                    type === "modal"
                      ? "grid-cols-1"
                      : isEditing
                        ? "grid-cols-1 lg:grid-cols-3"
                        : "grid-cols-1 md:grid-cols-2"
                  )}
                >
                  {showSupplierReadableId &&
                    (isEditing ? (
                      <Input
                        name="readableId"
                        label={t`Supplier ID`}
                        isReadOnly
                        helperText={t`Supplier ID cannot be changed after creation`}
                      />
                    ) : (
                      <SequenceOrCustomId
                        name="readableId"
                        label={t`Supplier ID`}
                        table="supplier"
                      />
                    ))}
                  <Input autoFocus={!isEditing} name="name" label={t`Name`} />
                  <SupplierStatus
                    name="supplierStatus"
                    label={t`Supplier Status`}
                    placeholder={t`Select Supplier Status`}
                    isReadOnly={supplierApprovalRequired}
                    termId="supplier-status"
                  />
                  <SupplierStage
                    name="supplierStageId"
                    label={t`Supplier Stage`}
                    placeholder={t`Select Supplier Stage`}
                    termId="supplier-stage"
                  />
                  <SupplierType
                    name="supplierTypeId"
                    label={t`Supplier Type`}
                    placeholder={t`Select Supplier Type`}
                    termId="supplier-type-field"
                  />
                  <Employee
                    name="accountManagerId"
                    label={t`Account Manager`}
                    termId="supplier-account-manager"
                  />
                  {isEditing && (
                    <>
                      <SupplierContact
                        supplier={initialValues.id}
                        name="purchasingContactId"
                        label={t`Purchasing Contact`}
                      />
                    </>
                  )}
                  <Currency name="currencyCode" label={t`Currency`} />
                  <PartNumberDisplay
                    party="supplier"
                    name="partNumberDisplay"
                    label={t`Part Numbers on Documents`}
                    isOptional
                    placeholder={t`Company default`}
                  />
                  <Input name="website" label={t`Website`} />

                  {/* <EmailRecipients name="defaultCc" label={t`Default CC`} /> */}
                  <CustomFormFields table="supplier" />
                </div>
              </ModalCardBody>
              <ModalCardFooter sticky={type === "card" && !isEditing}>
                <HStack>
                  <Submit isDisabled={isDisabled}>
                    <Trans>Save</Trans>
                  </Submit>
                </HStack>
              </ModalCardFooter>
            </ValidatedForm>
          </ModalCardContent>
        </ModalCard>
      </ModalCardProvider>
    </Wrapper>
  );
};

export default SupplierForm;
