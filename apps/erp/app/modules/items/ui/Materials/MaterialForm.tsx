// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { useUpdateControlledField, ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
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
import { INPUT_FORMAT } from "@carbon/utils/format";
import { getMaterialDescription, getMaterialId } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import type { MutableRefObject } from "react";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { TrackingTypeIcon } from "~/components";
import {
  Array,
  CustomFormFields,
  DefaultMethodType,
  Hidden,
  InputControlled,
  ItemPostingGroup,
  Number,
  Select,
  Submit,
  TextArea,
  UnitOfMeasure
} from "~/components/Form";
import MaterialDimension from "~/components/Form/MaterialDimension";
import MaterialFinish from "~/components/Form/MaterialFinish";
import MaterialGrade from "~/components/Form/MaterialGrade";
import MaterialType, { useMaterialTypes } from "~/components/Form/MaterialType";
import Shape, { useShape } from "~/components/Form/Shape";
import Substance, { useSubstance } from "~/components/Form/Substance";
import {
  useCurrencyDecimals,
  useNextItemId,
  usePermissions,
  useUser
} from "~/hooks";
import { useSettings } from "~/hooks/useSettings";
import {
  itemTrackingTypes,
  materialValidator,
  materialValidatorWithGeneratedIds
} from "~/modules/items/items.models";
import ItemStorageFields from "~/modules/items/ui/Item/ItemStorageFields";
import { path } from "~/utils/path";

type MaterialFormProps = {
  initialValues: z.infer<typeof materialValidator> & { tags?: string[] };
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
};

function startsWithLetter(value: string) {
  return /^[A-Za-z]/.test(value);
}

type FieldSetter = (name: string, value: unknown) => void;

/** Rendered inside the form: puts the form's field setter in `setterRef`. */
function FormFieldSetter({
  setterRef
}: {
  setterRef: MutableRefObject<FieldSetter | null>;
}) {
  const setField = useUpdateControlledField();
  useEffect(() => {
    setterRef.current = setField;
  }, [setField, setterRef]);
  return null;
}

const MaterialForm = ({
  initialValues,
  type = "card",
  open = true,
  onClose
}: MaterialFormProps) => {
  const { t } = useLingui();
  const [materialId, setMaterialId] = useState(initialValues.id ?? "");
  // Holds the auto-generated material short description (persisted to `name`),
  // composed from the selected substance/grade/shape/dimensions/finish/type.
  const [generatedName, setGeneratedName] = useState(initialValues.name ?? "");

  const [properties, setProperties] = useState<{
    substance?: string;
    substanceCode?: string;
    shape?: string;
    shapeCode?: string;
    grade?: string;
    dimensions?: string;
    finish?: string;
    materialType?: string;
    materialTypeCode?: string;
  }>({});
  const [substanceId, setSubstanceId] = useState<string | undefined>();
  const [formId, setFormId] = useState<string | undefined>();

  // A new substance or shape clears the picks that belong to the old one, as
  // the properties panel does; their pickers would otherwise hide them. The
  // pickers' handlers run here, outside the form, so FormFieldSetter (inside
  // it) hands over the form's setter.
  const formFieldSetter = useRef<FieldSetter | null>(null);
  const setField: FieldSetter = (name, value) =>
    formFieldSetter.current?.(name, value);

  const { company } = useUser();
  const baseCurrency = company?.baseCurrencyCode ?? "USD";
  const currencyDecimals = useCurrencyDecimals(baseCurrency);

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  // A failed save shows the route's flash, so there is no onError.
  const fetcher = useAction<PostgrestResponse<{ id: string }>>({
    onSuccess: () => {
      if (type !== "modal" || !open) return;
      onClose?.();
      toast.success(t`Created material`);
    }
  });
  const materialTypes = useMaterialTypes(substanceId, formId);
  const substance = useSubstance();
  const shape = useShape();

  useEffect(() => {
    setMaterialId(getMaterialId(properties));
    setGeneratedName(getMaterialDescription(properties));
  }, [properties]);

  const { id, onIdChange, loading } = useNextItemId("Material");

  useEffect(() => {
    if (id) {
      setMaterialId(id);
    }
  }, [id]);

  const permissions = usePermissions();
  const companySettings = useSettings();
  const useCustomId = companySettings.materialGeneratedIds === false;
  const allowLowercaseItemIds = companySettings.allowLowercaseItemIds === true;

  const [defaultMethodType, setDefaultMethodType] = useState<string>(
    initialValues.defaultMethodType ?? "Purchase to Order"
  );

  const translateItemTrackingType = (v: string) =>
    v === "Inventory"
      ? t`Inventory`
      : v === "Non-Inventory"
        ? t`Non-Inventory`
        : v === "Serial"
          ? t`Serial`
          : t`Batch`;

  const itemTrackingTypeOptions = itemTrackingTypes.map((itemTrackingType) => ({
    label: (
      <span className="flex items-center gap-2">
        <TrackingTypeIcon type={itemTrackingType} />
        {translateItemTrackingType(itemTrackingType)}
      </span>
    ),
    value: itemTrackingType
  }));

  return (
    <ModalCardProvider type={type}>
      <ModalCard open={open} onClose={onClose}>
        <ModalCardContent>
          <ValidatedForm
            action={path.to.newMaterial}
            method="post"
            validator={
              useCustomId
                ? materialValidator
                : materialValidatorWithGeneratedIds
            }
            defaultValues={initialValues}
            fetcher={fetcher}
          >
            <FormFieldSetter setterRef={formFieldSetter} />
            <ModalCardHeader>
              <ModalCardTitle aria-level={type === "card" ? 1 : undefined}>
                <Trans>New Material</Trans>
              </ModalCardTitle>
              <ModalCardDescription>
                <Trans>
                  A material is a physical item used to make a part that can be
                  used across multiple jobs
                </Trans>
              </ModalCardDescription>
            </ModalCardHeader>
            <ModalCardBody>
              <Hidden name="type" value={type} />
              <Hidden name="replenishmentSystem" value="Buy" />
              {!useCustomId && (
                <>
                  <Hidden name="id" value={materialId} />
                  <Hidden name="name" value={generatedName} />
                </>
              )}
              <div
                className={cn(
                  "grid w-full gap-x-8 gap-y-4 items-start",
                  "grid-cols-1 md:grid-cols-2"
                )}
              >
                {useCustomId && (
                  <>
                    <InputControlled
                      name="id"
                      label={t`Material ID`}
                      helperText={
                        startsWithLetter(id)
                          ? t`Use ... to get the next material ID`
                          : undefined
                      }
                      value={id}
                      onChange={onIdChange}
                      isReadOnly={loading}
                      isUppercase={!allowLowercaseItemIds}
                      autoFocus
                    />

                    <InputControlled
                      name="name"
                      label={t`Short Description`}
                      value={generatedName}
                      onChange={(value) => {
                        setGeneratedName(value ?? "");
                      }}
                    />
                  </>
                )}
                <Substance
                  name="materialSubstanceId"
                  label={t`Substance`}
                  onChange={(value) => {
                    const newSubstanceId = value?.value as string | undefined;
                    const changed = newSubstanceId !== substanceId;
                    if (changed) {
                      setField("gradeId", "");
                      setField("finishId", "");
                      setField("materialTypeId", "");
                    }
                    setSubstanceId(newSubstanceId);
                    setProperties((prev) => ({
                      ...prev,
                      ...(changed
                        ? {
                            grade: "",
                            finish: "",
                            materialType: "",
                            materialTypeCode: ""
                          }
                        : {}),
                      substance: (value?.label as string) ?? "",
                      substanceCode:
                        substance.find((s) => s.value === value?.value)?.code ??
                        ""
                    }));
                  }}
                />
                <MaterialGrade
                  name="gradeId"
                  label={t`Grade`}
                  substanceId={substanceId}
                  onChange={(value) => {
                    setProperties((prev) => ({
                      ...prev,
                      grade: value?.name ?? ""
                    }));
                  }}
                />
                <Shape
                  name="materialFormId"
                  label={t`Shape`}
                  onChange={(value) => {
                    const newFormId = value?.value as string | undefined;
                    const changed = newFormId !== formId;
                    if (changed) {
                      setField("dimensionId", "");
                      setField("materialTypeId", "");
                    }
                    setFormId(newFormId);
                    setProperties((prev) => ({
                      ...prev,
                      ...(changed
                        ? {
                            dimensions: "",
                            materialType: "",
                            materialTypeCode: ""
                          }
                        : {}),
                      shape: (value?.label as string) ?? "",
                      shapeCode:
                        shape.find((s) => s.value === value?.value)?.code ?? ""
                    }));
                  }}
                />
                <MaterialType
                  name="materialTypeId"
                  label={t`Type`}
                  substanceId={substanceId}
                  formId={formId}
                  onChange={(value) => {
                    const code = materialTypes.find(
                      (m) => m.value === value?.value
                    )?.code;
                    setProperties((prev) => ({
                      ...prev,
                      materialType: value?.label ?? "",
                      materialTypeCode: code
                    }));
                  }}
                />
                <MaterialFinish
                  name="finishId"
                  label={t`Finish`}
                  substanceId={substanceId}
                  onChange={(value) => {
                    setProperties((prev) => ({
                      ...prev,
                      finish: value?.name ?? ""
                    }));
                  }}
                />
                <MaterialDimension
                  name="dimensionId"
                  label={t`Dimensions`}
                  formId={formId}
                  onChange={(value) => {
                    setProperties((prev) => ({
                      ...prev,
                      dimensions: value?.name ?? ""
                    }));
                  }}
                />

                <Select
                  name="itemTrackingType"
                  label={t`Tracking Type`}
                  termId="item-tracking-type"
                  options={itemTrackingTypeOptions}
                />

                <DefaultMethodType
                  name="defaultMethodType"
                  label={t`Default Method Type`}
                  termId="item-default-method-type"
                  replenishmentSystem="Buy"
                  value={defaultMethodType}
                  onChange={(newValue) =>
                    setDefaultMethodType(newValue?.value ?? "Buy")
                  }
                />
                <UnitOfMeasure
                  name="unitOfMeasureCode"
                  label={t`Inventory Unit of Measure`}
                />

                <Number
                  name="unitCost"
                  label={t`Unit Cost`}
                  formatOptions={INPUT_FORMAT.rate(
                    baseCurrency,
                    currencyDecimals
                  )}
                  minValue={0}
                />

                <ItemPostingGroup
                  name="postingGroupId"
                  label={t`Item Group`}
                  termId="item-group"
                  isOptional
                  isClearable
                />
                <Array name="sizes" label={t`Sizes`} termId="material-sizes" />

                <ItemStorageFields />

                <CustomFormFields table="material" tags={initialValues.tags} />
              </div>
              <div className="mt-4 w-full">
                <TextArea
                  name="description"
                  label={t`Long Description`}
                  isOptional
                />
              </div>
            </ModalCardBody>
            <ModalCardFooter>
              <Submit
                isLoading={fetcher.state !== "idle"}
                isDisabled={
                  !permissions.has(Permissions.Parts.Materials.Create)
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

export default MaterialForm;
