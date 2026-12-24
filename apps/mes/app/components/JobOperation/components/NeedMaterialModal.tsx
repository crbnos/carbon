// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Result } from "@carbon/auth";
import {
  Hidden,
  Number,
  Submit,
  TextArea,
  useField,
  ValidatedForm
} from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  cn,
  HStack,
  Input,
  InputGroup,
  InputLeftElement,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  toast,
  useDebounce,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode, RefObject } from "react";
import { useId, useState } from "react";
import {
  LuCheck,
  LuInfo,
  LuMessageSquarePlus,
  LuSearch,
  LuX
} from "react-icons/lu";
import { DateTime } from "#/components";
import ItemThumbnail from "#/components/ItemThumbnail";
import { useReturnFocus } from "#/components/JobOperation/hooks/useReturnFocus";
import type { loader as catalogLoader } from "#/routes/api+/material-request.catalog";
import type { loader as jobItemsLoader } from "#/routes/api+/material-request.job-items";
import type { loader as mineLoader } from "#/routes/api+/material-request.mine";
import type { RequestableItem } from "#/services/material-request.service";
import { materialRequestValidator } from "#/services/models";
import { path } from "#/utils/path";

export function NeedMaterialModal({
  operationId,
  unitId,
  item,
  returnFocusRef,
  isOpen,
  onClose
}: {
  operationId: string;
  /** The part to ask for, chosen up front (a work instruction's mention). */
  item?: PresetItem;
  /**
   * The unit on the operator's screen: a serial or batch part asked for goes
   * into it when delivered. The server checks it (`material-request.new`).
   */
  unitId: string | undefined;
  // Where focus goes on close when the control that opened the modal is gone
  // (an item in a sheet that closed as the modal opened).
  returnFocusRef?: RefObject<HTMLElement | null>;
  isOpen: boolean;
  onClose: () => void;
}) {
  const focus = useReturnFocus(returnFocusRef);
  return (
    <Modal
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent
        onOpenAutoFocus={focus.onOpenAutoFocus}
        onCloseAutoFocus={focus.onCloseAutoFocus}
      >
        <NeedMaterialBody
          operationId={operationId}
          unitId={unitId}
          item={item}
          onClose={onClose}
        />
      </ModalContent>
    </Modal>
  );
}

export type PresetItem = { id: string; name: string };

function NeedMaterialBody({
  operationId,
  unitId,
  item,
  onClose
}: {
  operationId: string;
  unitId: string | undefined;
  item: PresetItem | undefined;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const fetcher = useAction<Result>({
    onSuccess: (data) => {
      if (data?.success) {
        toast.success(t`Material requested`);
        onClose();
      }
    }
  });

  return (
    <ValidatedForm
      method="post"
      action={path.to.materialRequestNew}
      validator={materialRequestValidator}
      defaultValues={{
        jobOperationId: operationId,
        itemId: "",
        jobMaterialId: "",
        quantity: 1,
        note: ""
      }}
      fetcher={fetcher}
      data-testid={getTestId("form", "materialRequest")}
    >
      <Hidden name="parentTrackedEntityId" value={unitId ?? ""} />
      <ModalHeader>
        <ModalTitle>
          <Trans>Need material</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <MyOpenRequests operationId={operationId} />
        <RequestFields operationId={operationId} preset={item} />
      </ModalBody>
      <ModalFooter>
        <HStack>
          <Button variant="secondary" size="lg" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Submit size="lg" isLoading={fetcher.state !== "idle"}>
            <Trans>Request material</Trans>
          </Submit>
        </HStack>
      </ModalFooter>
    </ValidatedForm>
  );
}

/**
 * What the operator already asked for here and is still waiting on, so they do
 * not ask twice, and can cancel what they no longer need. Renders nothing
 * when there is none.
 */
function MyOpenRequests({ operationId }: { operationId: string }) {
  const { t } = useLingui();
  const mine = useLoaderQuery<typeof mineLoader>(
    path.to.api.materialRequestMine(operationId)
  );
  const cancel = useAction<Result>({
    onSuccess: (data) => {
      if (data.success) toast.success(t`Request cancelled`);
      else toast.error(data.message ?? t`Failed to cancel the request`);
    },
    onError: (data) =>
      toast.error(data.message ?? t`Failed to cancel the request`)
  });
  const requests = mine.data?.requests ?? [];
  if (requests.length === 0) return null;

  return (
    <section className="mb-4 flex w-full flex-col gap-2">
      <h3 className="text-sm font-medium text-muted-foreground">
        <Trans>Waiting on</Trans>
      </h3>
      <ul className="flex flex-col gap-2">
        {requests.map((request) => {
          const what =
            request.item?.readableIdWithRevision ??
            request.item?.name ??
            request.note ??
            t`Something else`;
          return (
            <li
              key={request.id}
              className="flex items-center gap-3 rounded-lg border p-2 pl-3"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base/6 font-medium">
                  {what}
                  {request.quantity != null && (
                    <span className="ml-2 tabular-nums text-muted-foreground">
                      × {request.quantity} {request.item?.unitOfMeasureCode}
                    </span>
                  )}
                </span>
                <span className="text-sm text-muted-foreground">
                  <DateTime value={request.createdAt} variant="relative" />
                </span>
              </span>
              <Button
                type="button"
                variant="secondary"
                leftIcon={<LuX />}
                aria-label={t`Cancel the request for ${what}`}
                isDisabled={cancel.isPending}
                isLoading={
                  cancel.isPending &&
                  cancel.formAction ===
                    path.to.materialRequestCancel(request.id)
                }
                onClick={() =>
                  cancel.submit(null, {
                    method: "post",
                    action: path.to.materialRequestCancel(request.id)
                  })
                }
              >
                <Trans>Cancel request</Trans>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Inside the form: what is asked for, and the note that goes with it. */
function RequestFields({
  operationId,
  preset
}: {
  operationId: string;
  preset: PresetItem | undefined;
}) {
  const { t } = useLingui();
  const { clearError } = useField("note");
  // A preset part is searched for, so it is found in the catalog too when
  // the job does not list it.
  const [search, setSearch] = useState(preset?.name ?? "");
  const onSearch = useDebounce(setSearch, 300);
  // The job's own items load once; only the catalog follows the search.
  const jobQuery = useLoaderQuery<typeof jobItemsLoader>(
    path.to.api.materialRequestJobItems(operationId)
  );
  const catalogQuery = useLoaderQuery<typeof catalogLoader>(
    path.to.api.materialRequestCatalog(search),
    { keepPreviousData: true }
  );
  // No item is a request for something off the list, told in the note.
  // Undefined until the operator chooses: the preset, once it loads.
  const [chosen, setSelected] = useState<RequestableItem | null>();

  const jobItems = jobQuery.data?.items ?? [];
  const jobItemIds = new Set(jobItems.map((item) => item.id));
  const term = search.trim().toLowerCase();
  const found = [
    ...jobItems.filter(
      (item) =>
        item.name.toLowerCase().includes(term) ||
        (item.readableIdWithRevision ?? "").toLowerCase().includes(term)
    ),
    ...(catalogQuery.data?.items ?? []).filter(
      (item) => !jobItemIds.has(item.id)
    )
  ];
  const selected =
    chosen !== undefined
      ? chosen
      : ((preset && found.find((option) => option.id === preset.id)) ?? null);
  // The choice stays in sight when the search moves on from it.
  const options =
    selected && !found.some((option) => option.id === selected.id)
      ? [selected, ...found]
      : found;

  return (
    <>
      <Hidden name="jobOperationId" value={operationId} />
      <Hidden name="itemId" value={selected?.id ?? ""} />
      <Hidden name="jobMaterialId" value={selected?.jobMaterialId ?? ""} />
      <VStack spacing={4}>
        <InputGroup size="lg">
          <InputLeftElement>
            {jobQuery.isFetching || catalogQuery.isFetching ? (
              <Spinner className="size-4" />
            ) : (
              <LuSearch className="size-4 text-muted-foreground" />
            )}
          </InputLeftElement>
          <Input
            type="search"
            defaultValue={preset?.name}
            placeholder={t`Search parts, consumables and tools`}
            aria-label={t`Search parts, consumables and tools`}
            onChange={(event) => onSearch(event.target.value)}
            // Enter (a scanner sends one) searches: it must not send the request.
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </InputGroup>
        <div
          role="radiogroup"
          aria-label={t`What do you need?`}
          className="flex max-h-[40vh] w-full flex-col gap-2 overflow-y-auto scrollbar-thin scrollbar-thumb-accent scrollbar-track-transparent"
        >
          <Option
            isSelected={selected === null}
            onSelect={() => setSelected(null)}
            media={
              <div className="flex size-11 items-center justify-center rounded-lg bg-muted">
                <LuMessageSquarePlus className="size-6 text-muted-foreground" />
              </div>
            }
            title={<Trans>Something else</Trans>}
            description={<Trans>Not on the list: describe it below</Trans>}
          />
          {options.map((option) => (
            <Option
              key={option.id}
              isSelected={selected?.id === option.id}
              onSelect={() => {
                setSelected(option);
                // The note was only required without an item.
                clearError();
              }}
              media={
                <ItemThumbnail
                  size="lg"
                  thumbnailPath={option.thumbnailPath}
                  type={option.type}
                />
              }
              title={option.readableIdWithRevision ?? option.name}
              description={option.name}
              badge={
                jobItemIds.has(option.id) && (
                  <Badge variant="secondary">
                    <Trans>This job</Trans>
                  </Badge>
                )
              }
            />
          ))}
          {(jobQuery.isError || catalogQuery.isError) && (
            <p className="px-1 text-sm text-muted-foreground">
              <Trans>
                The list failed to load. You can still describe what you need.
              </Trans>
            </p>
          )}
        </div>
        {selected && (
          <>
            <DeliveryHint item={selected} />
            <Number
              name="quantity"
              label={
                selected.unitOfMeasureCode
                  ? `${t`How many?`} (${selected.unitOfMeasureCode})`
                  : t`How many?`
              }
              minValue={0}
              size="lg"
            />
          </>
        )}
        <TextArea
          name="note"
          label={selected ? t`Note` : t`What do you need?`}
          placeholder={
            selected
              ? t`Anything the feeder should know`
              : t`Describe it: what, how many, where`
          }
          size="lg"
          // A hint: without an item, the note is the request.
          isOptional={selected !== null}
        />
      </VStack>
    </>
  );
}

/**
 * What delivering the chosen item will do, where it is not simply issued to
 * the job's line for it: the same rule the feeder's delivery follows.
 */
function DeliveryHint({ item }: { item: RequestableItem }) {
  const { delivery } = item;
  if (delivery !== "extra" && delivery !== "bring") return null;
  const lent = item.type === "Tool" || item.type === "Fixture";
  return (
    <p className="flex w-full items-start gap-2 text-sm text-muted-foreground">
      <LuInfo aria-hidden className="mt-0.5 size-4 shrink-0" />
      {delivery === "extra" ? (
        <Trans>
          This job does not list it. When it is delivered, it is added to the
          job as an extra part.
        </Trans>
      ) : lent ? (
        <Trans>
          Tools and fixtures are lent: the feeder brings it, and nothing is
          issued to the job.
        </Trans>
      ) : item.itemTrackingType !== "Inventory" &&
        item.itemTrackingType !== "Non-Inventory" ? (
        <Trans>
          The feeder brings it, and nothing is issued from a bin. Scan it in
          when it arrives.
        </Trans>
      ) : (
        <Trans>The feeder brings it, and nothing is issued from a bin.</Trans>
      )}
    </p>
  );
}

function Option({
  isSelected,
  onSelect,
  media,
  title,
  description,
  badge
}: {
  isSelected: boolean;
  onSelect: () => void;
  media: ReactNode;
  title: ReactNode;
  description: ReactNode;
  badge?: ReactNode;
}) {
  // Named by its title alone; the rest describes it, so the part number is
  // what a screen reader, and a test, picks it by.
  const id = useId();
  return (
    <button
      type="button"
      role="radio"
      aria-checked={isSelected}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onClick={onSelect}
      className={cn(
        "flex w-full shrink-0 items-center gap-3 rounded-lg border p-2 text-left",
        isSelected ? "border-primary bg-accent" : "border-border"
      )}
    >
      {media}
      <span className="flex min-w-0 flex-1 flex-col">
        <span id={`${id}-title`} className="truncate text-base/6 font-medium">
          {title}
        </span>
        <span
          id={`${id}-description`}
          className="truncate text-sm text-muted-foreground"
        >
          {description}
        </span>
      </span>
      {badge}
      <LuCheck
        aria-hidden
        className={cn("size-5 shrink-0", !isSelected && "invisible")}
      />
    </button>
  );
}
