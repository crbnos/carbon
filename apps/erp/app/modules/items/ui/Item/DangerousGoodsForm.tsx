// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useControlField, ValidatedForm } from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  ChoiceCardGroup,
  cn,
  Skeleton,
  toast
} from "@carbon/react";
import {
  allowsPackingGroup,
  type DangerousGoodsDraft,
  dangerousGoodsClasses,
  dangerousGoodsCompatibilityGroups,
  dangerousGoodsPackingGroups,
  formatDangerousGoodsDescription,
  MAX_DANGEROUS_GOODS_NAME_LENGTH,
  normalizeUnNumber,
  requiresCompatibilityGroup
} from "@carbon/utils/dangerous-goods";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import {
  Boolean,
  FormGroup,
  Hidden,
  Input,
  MultiSelect,
  Select,
  Submit
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  type DangerousGoodsState,
  dangerousGoodsStates,
  itemDangerousGoodsValidator,
  itemPageGate
} from "~/modules/items/items.models";
import type { loader } from "~/routes/api+/items.$itemId.dangerous-goods";
import type { action } from "~/routes/x+/items+/dangerous-goods.$itemId";
import { path } from "~/utils/path";
import {
  dangerousGoodsClassName,
  dangerousGoodsStateDescription,
  dangerousGoodsStateTitle
} from "./dangerousGoodsLabels";

type ItemType = Parameters<typeof itemPageGate>[0];
type SavedDangerousGoods = NonNullable<
  Awaited<ReturnType<typeof loader>>["dangerousGoods"]
>;

/**
 * The item's dangerous goods classification, on its Details tab. Three
 * states: not assessed, assessed as not dangerous goods, and dangerous goods
 * with the elements a packing slip prints. A revision has its own
 * classification, copied from the revision it was made from.
 */
export default function DangerousGoodsForm({
  itemId,
  type
}: {
  itemId: string;
  /** The item's type: its page is the one a user needs Edit on. */
  type: ItemType;
}) {
  const { t } = useLingui();
  const { data, isError } = useLoaderQuery<typeof loader>(
    path.to.api.itemDangerousGoods(itemId)
  );
  const saved = data?.dangerousGoods;
  // Held here, not in the form: the form starts again from the saved values
  // while the submission is still settling, and would drop the callback.
  const fetcher = useAction<typeof action>({
    onSuccess: () => toast.success(t`Dangerous goods classification saved`)
  });

  return (
    <Card>
      {saved ? (
        // A save changes what was read (a UN number is normalized), and a
        // revision has its own values: either starts the form again from them.
        <DangerousGoodsCardForm
          key={`${itemId}:${saved.classification}:${saved.description}`}
          itemId={itemId}
          type={type}
          saved={saved}
          fetcher={fetcher}
        />
      ) : (
        <>
          <DangerousGoodsCardHeader />
          <CardContent>
            {data === undefined && !isError ? (
              <Skeleton className="h-16 w-full" />
            ) : (
              <p className="text-sm text-muted-foreground">
                <Trans>
                  Failed to load the dangerous goods classification. Reload the
                  page to try again.
                </Trans>
              </p>
            )}
          </CardContent>
        </>
      )}
    </Card>
  );
}

function DangerousGoodsCardHeader() {
  return (
    <CardHeader>
      <CardTitle>
        <Trans>Dangerous Goods</Trans>
      </CardTitle>
      <CardDescription>
        <Trans>
          How this item is classified for transport. Carbon prints the
          description on the packing slip as entered. Your company is
          responsible for the classification.
        </Trans>
      </CardDescription>
    </CardHeader>
  );
}

function DangerousGoodsCardForm({
  itemId,
  type,
  saved,
  fetcher
}: {
  itemId: string;
  type: ItemType;
  saved: SavedDangerousGoods;
  fetcher: ReturnType<typeof useAction<typeof action>>;
}) {
  const { t, i18n } = useLingui();
  const permissions = usePermissions();
  const canEdit = permissions.has(itemPageGate(type, "Edit"));
  const [state, setState] = useState<DangerousGoodsState>(saved.classification);

  return (
    <ValidatedForm
      method="post"
      action={path.to.itemDangerousGoods(itemId)}
      validator={itemDangerousGoodsValidator}
      defaultValues={{
        itemId,
        classification: saved.classification,
        ...(saved.dangerousGoods
          ? {
              ...saved.dangerousGoods,
              technicalName: saved.dangerousGoods.technicalName ?? undefined,
              compatibilityGroup:
                saved.dangerousGoods.compatibilityGroup ?? undefined,
              packingGroup: saved.dangerousGoods.packingGroup ?? undefined
            }
          : {})
      }}
      fetcher={fetcher}
      isDisabled={!canEdit}
    >
      <DangerousGoodsCardHeader />
      <CardContent>
        <Hidden name="itemId" />
        <Hidden name="classification" value={state} />
        <div className="flex flex-col gap-6">
          <ChoiceCardGroup<DangerousGoodsState>
            label={t`Classification`}
            direction="row"
            value={state}
            onChange={(next) => {
              if (canEdit) setState(next);
            }}
            options={dangerousGoodsStates.map((value) => ({
              value,
              title: i18n._(dangerousGoodsStateTitle(value)),
              description: i18n._(dangerousGoodsStateDescription(value)),
              disabled: !canEdit
            }))}
          />
          {/* Hidden, not unmounted, for the two other states: what was typed
              is still there if the user comes back, and the "Prints as" line
              cannot differ from the fields. Those states post no detail: the
              validator drops it. */}
          <div
            className={cn(
              "flex flex-col gap-6",
              state !== "Dangerous Goods" && "hidden"
            )}
          >
            <DangerousGoodsFields saved={saved.dangerousGoods ?? {}} />
          </div>
        </div>
      </CardContent>
      <CardFooter>
        <Submit isDisabled={!canEdit}>
          <Trans>Save</Trans>
        </Submit>
      </CardFooter>
    </ValidatedForm>
  );
}

// The elements of the basic description, and the text they print as.
function DangerousGoodsFields({ saved }: { saved: DangerousGoodsDraft }) {
  const { t, i18n } = useLingui();
  // What is typed so far, for the "Prints as" line. The form owns the values.
  const [draft, setDraft] = useState<DangerousGoodsDraft>(saved);
  const [, setPackingGroup] = useControlField<string | undefined>(
    "packingGroup"
  );
  // Read from the form, not the draft: the form holds the hazards in the
  // order the user chose them, which is the order they are saved and printed.
  const [chosenSubsidiaryHazards, setSubsidiaryHazards] =
    useControlField<string[]>("subsidiaryHazards");
  const subsidiaryHazards = (
    chosenSubsidiaryHazards ??
    saved.subsidiaryHazards ??
    []
  ).filter((hazard) => hazard !== "");
  // Read from the form also: the field is on the page only for Class 1, and
  // the form puts back the saved group each time the field comes back.
  const [chosenCompatibilityGroup] = useControlField<string | undefined>(
    "compatibilityGroup"
  );
  const change = (next: Partial<DangerousGoodsDraft>) =>
    setDraft((current) => ({ ...current, ...next }));

  const hazardClass = draft.hazardClass ?? "";
  const hasCompatibilityGroup = requiresCompatibilityGroup(hazardClass);
  const hasPackingGroup = allowsPackingGroup(hazardClass);
  const description = formatDangerousGoodsDescription({
    ...draft,
    subsidiaryHazards,
    unNumber: normalizeUnNumber(draft.unNumber ?? ""),
    compatibilityGroup: hasCompatibilityGroup
      ? (chosenCompatibilityGroup ?? null)
      : null
  });

  const classOptions = dangerousGoodsClasses.map((value) => ({
    value,
    label: `${value} ${i18n._(dangerousGoodsClassName(value))}`
  }));

  return (
    <>
      <FormGroup
        title={<Trans>Identification</Trans>}
        description={
          <Trans>
            The UN number and the name, as the regulations list them.
          </Trans>
        }
      >
        <Input
          name="unNumber"
          label={t`UN Number`}
          placeholder={t`e.g. UN1263`}
          helperText={t`UN, NA or ID and 4 digits`}
          autoComplete="off"
          onChange={(event) => change({ unNumber: event.target.value })}
        />
        <Input
          name="properShippingName"
          label={t`Proper Shipping Name`}
          placeholder={t`e.g. Paint`}
          maxLength={MAX_DANGEROUS_GOODS_NAME_LENGTH}
          autoComplete="off"
          onChange={(event) =>
            change({ properShippingName: event.target.value })
          }
        />
        <div className="md:col-span-2">
          <Input
            name="technicalName"
            label={t`Technical Name`}
            isOptional
            helperText={t`For a generic name such as "n.o.s.": the substances that make it dangerous`}
            maxLength={MAX_DANGEROUS_GOODS_NAME_LENGTH}
            autoComplete="off"
            onChange={(event) => change({ technicalName: event.target.value })}
          />
        </div>
      </FormGroup>
      <FormGroup
        title={<Trans>Hazard</Trans>}
        description={
          <Trans>The class, its other hazards and the packing group.</Trans>
        }
      >
        <Select
          name="hazardClass"
          label={t`Class or Division`}
          options={classOptions}
          onChange={(option) => {
            const next = option?.value ?? "";
            change({ hazardClass: next });
            // The class is not also one of its own subsidiary hazards.
            if (subsidiaryHazards.includes(next)) {
              setSubsidiaryHazards(
                subsidiaryHazards.filter((hazard) => hazard !== next)
              );
            }
            // A gas has no packing group: one chosen earlier must not post.
            if (!allowsPackingGroup(next)) {
              setPackingGroup("");
              change({ packingGroup: null });
            }
          }}
        />
        {hasCompatibilityGroup && (
          <Select
            name="compatibilityGroup"
            label={t`Compatibility Group`}
            options={dangerousGoodsCompatibilityGroups.map((value) => ({
              value,
              label: value
            }))}
          />
        )}
        <MultiSelect
          name="subsidiaryHazards"
          label={t`Subsidiary Hazards`}
          helperText={t`The other hazards of the item, if it has any`}
          options={classOptions.filter(
            (option) => option.value !== hazardClass
          )}
        />
        <Select
          name="packingGroup"
          label={t`Packing Group`}
          isOptional
          isDisabled={!hasPackingGroup}
          helperText={
            hasPackingGroup
              ? undefined
              : t`Class ${hazardClass} has no packing group`
          }
          options={dangerousGoodsPackingGroups.map((value) => ({
            value,
            label: value
          }))}
          onChange={(option) => change({ packingGroup: option?.value ?? null })}
        />
        <div className="col-span-full grid grid-cols-1 gap-4 md:grid-cols-2">
          <Boolean
            name="limitedQuantity"
            label={t`Limited Quantity`}
            description={t`Ships in limited quantity packaging`}
            bordered
            onChange={(limitedQuantity) => change({ limitedQuantity })}
          />
          <Boolean
            name="marinePollutant"
            label={t`Marine Pollutant`}
            description={t`Environmentally hazardous by sea`}
            bordered
            onChange={(marinePollutant) => change({ marinePollutant })}
          />
        </div>
      </FormGroup>
      <div className="flex flex-col gap-1 rounded-lg border border-border bg-muted/40 p-3">
        <span className="text-xs font-medium text-muted-foreground">
          <Trans>Prints as</Trans>
        </span>
        <span className="text-sm font-medium break-words">
          {description || (
            <span className="font-normal text-muted-foreground">
              <Trans>
                Enter the UN number, the proper shipping name and the class.
              </Trans>
            </span>
          )}
        </span>
      </div>
    </>
  );
}
