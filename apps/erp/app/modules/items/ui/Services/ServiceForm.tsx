// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  cn,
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
import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import type { z } from "zod";
import {
  CustomFormFields,
  Hidden,
  Input,
  ItemPostingGroup,
  Select,
  Submit,
  TextArea
} from "~/components/Form";
import { ReplenishmentSystemIcon } from "~/components/Icons";
import { usePermissions } from "~/hooks";
import { path } from "~/utils/path";
import {
  EACH_UNIT_OF_MEASURE_CODE,
  SERVICE_NAME_MAX_LENGTH,
  serviceReplenishmentSystems,
  serviceValidator
} from "../../items.models";

type ServiceFormProps = {
  initialValues: z.infer<typeof serviceValidator> & { tags: string[] };
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
};

const ServiceForm = ({
  initialValues,
  type = "card",
  open = true,
  onClose
}: ServiceFormProps) => {
  const fetcher = useFetcher<PostgrestResponse<{ id: string }>>();
  const { t } = useLingui();

  useEffect(() => {
    // Stays mounted while it animates closed: close and toast once.
    if (type !== "modal" || !open) return;

    if (fetcher.state === "loading" && fetcher.data?.data) {
      onClose?.();
      toast.success(t`Created service`);
    } else if (fetcher.state === "idle" && fetcher.data?.error) {
      toast.error(t`Failed to create service: ${fetcher.data.error.message}`);
    }
  }, [fetcher.data, fetcher.state, onClose, open, type, t]);

  const permissions = usePermissions();
  const isEditing = !!initialValues.id;

  const [replenishmentSystem, setReplenishmentSystem] = useState<string>(
    initialValues.replenishmentSystem ?? "Buy"
  );
  // Services are Non-Inventory, so the method type is fully determined by the
  // replenishment system — never "Pull from Inventory".
  const defaultMethodType =
    replenishmentSystem === "Make" ? "Make to Order" : "Purchase to Order";

  const itemReplenishmentSystemOptions = serviceReplenishmentSystems.map(
    (itemReplenishmentSystem) => ({
      label: (
        <span className="flex items-center gap-2">
          <ReplenishmentSystemIcon type={itemReplenishmentSystem} />
          {itemReplenishmentSystem === "Buy" ? t`Buy` : t`Make`}
        </span>
      ),
      value: itemReplenishmentSystem
    })
  );

  return (
    <ModalCardProvider type={type}>
      <ModalCard open={open} onClose={onClose}>
        <ModalCardContent size="large">
          <ValidatedForm
            data-testid={getTestId("form", "service")}
            action={isEditing ? undefined : path.to.newService}
            method="post"
            validator={serviceValidator}
            defaultValues={initialValues}
            fetcher={fetcher}
          >
            <ModalCardHeader>
              <ModalCardTitle
                aria-level={type === "card" && !isEditing ? 1 : undefined}
              >
                {isEditing ? t`Service Details` : t`New Service`}
              </ModalCardTitle>
              {!isEditing && (
                <ModalCardDescription>
                  {t`A service is a billable activity that is bought or performed — it is never shipped, received, or stocked`}
                </ModalCardDescription>
              )}
            </ModalCardHeader>
            <ModalCardBody>
              <Hidden name="type" value={type} />
              <Hidden name="itemTrackingType" value="Non-Inventory" />
              <Hidden name="defaultMethodType" value={defaultMethodType} />
              {/* A service is always counted in Each — see upsertService. */}
              <Hidden
                name="unitOfMeasureCode"
                value={EACH_UNIT_OF_MEASURE_CODE}
              />
              {isEditing && <Hidden name="id" />}
              <div
                className={cn(
                  "grid w-full gap-x-8 gap-y-4",
                  isEditing
                    ? "grid-cols-1 md:grid-cols-3"
                    : "grid-cols-1 md:grid-cols-2"
                )}
              >
                <div className="md:col-span-2">
                  <Input
                    name="name"
                    label={t`Name`}
                    characterLimit={SERVICE_NAME_MAX_LENGTH}
                    autoFocus={!isEditing}
                  />
                </div>
                <Select
                  name="replenishmentSystem"
                  label={t`Replenishment System`}
                  termId="replenishment-system"
                  options={itemReplenishmentSystemOptions}
                  onChange={(newValue) =>
                    setReplenishmentSystem(newValue?.value ?? "Buy")
                  }
                />
                {!isEditing && (
                  <ItemPostingGroup
                    name="postingGroupId"
                    label={t`Item Group`}
                    termId="item-group"
                    isClearable
                  />
                )}
                <CustomFormFields table="service" tags={initialValues.tags} />
              </div>
              <div className="mt-4 w-full">
                <TextArea name="description" label={t`Long Description`} />
              </div>
            </ModalCardBody>
            <ModalCardFooter>
              <Submit
                isLoading={fetcher.state !== "idle"}
                isDisabled={
                  isEditing
                    ? !permissions.has({ "parts.services": "Edit" })
                    : !permissions.has({ "parts.services": "Create" })
                }
              >
                <Trans>Save</Trans>
              </Submit>
            </ModalCardFooter>
          </ValidatedForm>
        </ModalCardContent>
      </ModalCard>
    </ModalCardProvider>
  );
};

export default ServiceForm;
