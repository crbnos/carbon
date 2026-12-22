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
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import type { z } from "zod";
import {
  CostCenter,
  CustomFormFields,
  Employee,
  Hidden,
  Input,
  Submit
} from "~/components/Form";
import { usePermissions, useRouteData } from "~/hooks";
import { costCenterValidator } from "~/modules/accounting/accounting.models";
import { path } from "~/utils/path";

type CostCenterFormProps = {
  initialValues: z.infer<typeof costCenterValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: () => void;
};

const CostCenterForm = ({
  initialValues,
  open = true,
  type = "drawer",
  onClose
}: CostCenterFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const routeData = useRouteData<{
    purchaseOrderApprovalsActive: boolean;
  }>(path.to.costCenters);
  const approvalsActive = routeData?.purchaseOrderApprovalsActive ?? false;

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  // A failed save shows the route's flash, so there is no onError.
  const fetcher = useAction<PostgrestResponse<{ id: string }>>({
    onSuccess: () => {
      if (type !== "modal" || !open) return;
      onClose?.();
      toast.success(t`Created cost center`);
    }
  });

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Accounting.CostCenters.Edit)
    : !permissions.has(Permissions.Accounting.CostCenters.Create);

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
            validator={costCenterValidator}
            method="post"
            action={
              isEditing
                ? path.to.costCenter(initialValues.id!)
                : path.to.newCostCenter
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? (
                  <Trans>Edit Cost Center</Trans>
                ) : (
                  <Trans>New Cost Center</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Input name="name" label={t`Cost Center Name`} />
                <CostCenter
                  name="parentCostCenterId"
                  label={t`Parent Cost Center`}
                  termId="parent-cost-center"
                />
                <Employee
                  name="ownerId"
                  label={t`Owner`}
                  termId="cost-center-owner"
                  isOptional={!approvalsActive}
                />
                <CustomFormFields table="costCenter" />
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

export default CostCenterForm;
