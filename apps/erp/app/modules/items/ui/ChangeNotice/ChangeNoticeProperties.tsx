// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  DatePicker,
  InputControlled,
  Select,
  ValidatedForm
} from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  Copy,
  HStack,
  Separator,
  Subheading,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  toast,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useCallback } from "react";
import { LuKeySquare, LuLink } from "react-icons/lu";
import { Link, useNavigate, useParams } from "react-router";
import { z } from "zod";
import { Assignee, EmployeeAvatar } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { Combobox, CreatableCombobox } from "~/components/Form";
import { usePermissions, useRouteData } from "~/hooks";
import { useResolved } from "~/hooks/useResolved";
import {
  changeNoticePriority,
  isChangeNoticeLocked
} from "~/modules/items/items.models";
import type { ChangeNotice } from "~/modules/items/types";
import type { action } from "~/routes/x+/items+/change-notice+/update";
import type { ListItem } from "~/types";
import { path } from "~/utils/path";
import { copyToClipboard } from "~/utils/string";
import type { AffectedItemListEntry } from "./affectedItem.types";
import ChangeNoticeReleaseMerge from "./ChangeNoticeReleaseMerge";
import ImpactPanel, { type ChangeNoticeImpactItem } from "./ImpactPanel";

// One CO-centric section — the xxs uppercase heading + content used by the
// PurchaseOrder / SalesOrder / Quote property sidebars. Sections are separated by
// the container's VStack spacing (whitespace), matching those sidebars exactly.
function PropertiesSection({
  title,
  accessory,
  children
}: {
  title: ReactNode;
  accessory?: ReactNode;
  children: ReactNode;
}) {
  return (
    <VStack spacing={2} className="w-full">
      <HStack className="w-full justify-between">
        <Subheading as="h3" variant="light">
          {title}
        </Subheading>
        {accessory}
      </HStack>
      {children}
    </VStack>
  );
}

// Properties panel (right panel) of the change-order workspace: all CO-centric
// content (not tied to any single affected item), as one consistent sidebar —
// Release (at Implementation), the editable property fields, and Impact. (Reason
// for change, description, and the action tasks live on the top-level detail
// route.) Self-contained: reads everything from the $id route loader so
// ResizablePanels can render it with only a `key` (mirrors SalesOrderProperties).
// Owns its own width / scroll / border / padding.
const NO_IMPACT: ChangeNoticeImpactItem[] = [];

const ChangeNoticeProperties = () => {
  const { id } = useParams();
  if (!id) throw new Error("id not found");

  const { t } = useLingui();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const routeData = useRouteData<{
    changeNotice: ChangeNotice;
    types: ListItem[];
    affectedItems: AffectedItemListEntry[];
    impactUsedIn: Promise<ChangeNoticeImpactItem[]>;
    nonConformanceOptions: {
      id: string;
      nonConformanceId: string;
      name: string;
    }[];
    linkedNonConformance: {
      id: string;
      nonConformanceId: string;
      name: string;
    } | null;
  }>(path.to.changeNotice(id));

  const changeNotice = routeData?.changeNotice;
  const types = routeData?.types ?? [];
  const affectedItems = routeData?.affectedItems ?? [];
  const impactUsedIn = useResolved(routeData?.impactUsedIn, NO_IMPACT, id);
  const nonConformanceOptions = routeData?.nonConformanceOptions ?? [];
  const linkedNonConformance = routeData?.linkedNonConformance ?? null;
  const isLocked = isChangeNoticeLocked(changeNotice?.status);
  const isImplementation = changeNotice?.status === "Implementation";
  const canUpdate = permissions.has(Permissions.Parts.ChangeNotices.Edit);

  const fetcher = useAction<typeof action>({
    onError: (data) => {
      if (data?.error) {
        toast.error(data.error.message);
      }
    }
  });
  const onUpdate = useCallback(
    (field: string, value: string | null) => {
      const formData = new FormData();
      formData.append("id", id);
      formData.append("field", field);
      formData.append("value", value?.toString() ?? "");
      fetcher.submit(formData, {
        method: "post",
        action: path.to.updateChangeNotice
      });
    },
    // oxlint-disable-next-line react/exhaustive-deps -- id is stable
    [id]
  );

  // The read-only changes shown in the release confirmation dialog.
  const changes = affectedItems.map((a) => ({
    id: a.affectedItem.id,
    label: a.affectedItem.item?.readableIdWithRevision ?? a.affectedItem.itemId,
    changeType: a.affectedItem.changeType,
    version: a.affectedItem.draftVersion,
    diff: a.diff
  }));

  return (
    <VStack
      spacing={4}
      className="w-96 flex-shrink-0 bg-background/30 h-full overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent border-l border-border px-4 pt-2 pb-12 text-sm"
    >
      {/* Release is triggered from the header button (opens this confirmation
          dialog via the release dialog store). The dialog is mounted here — headless
          until opened — so it renders nothing in the panel itself. */}
      {isImplementation && changeNotice && (
        <ChangeNoticeReleaseMerge
          changeOrderId={id}
          status={changeNotice.status}
          changes={changes}
        />
      )}

      <VStack spacing={2}>
        <HStack className="w-full justify-between">
          <Subheading as="h3" variant="light">
            <Trans>Properties</Trans>
          </Subheading>
          <HStack spacing={1}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t`Copy link`}
                  size="sm"
                  className="p-1"
                  onClick={() =>
                    copyToClipboard(
                      window.location.origin + path.to.changeNotice(id)
                    )
                  }
                >
                  <LuLink className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <Trans>Copy link to change notice</Trans>
              </TooltipContent>
            </Tooltip>
            <Copy
              text={id}
              label={t`Copy change notice unique identifier`}
              icon={<LuKeySquare className="size-3" />}
              variant="ghost"
              className="w-auto"
            />
          </HStack>
        </HStack>
        <VStack spacing={1}>
          <span className="text-sm tracking-tight">
            {changeNotice?.changeOrderId}
          </span>
          <ValidatedForm
            defaultValues={{ name: changeNotice?.name ?? undefined }}
            validator={z.object({ name: z.string() })}
            className="w-full"
          >
            <InputControlled
              label=""
              name="name"
              size="sm"
              inline
              isReadOnly={!canUpdate || isLocked}
              value={changeNotice?.name ?? ""}
              onBlur={(e) => {
                onUpdate("name", e.target.value ?? null);
              }}
              className="text-muted-foreground"
            />
          </ValidatedForm>
        </VStack>
      </VStack>

      <VStack spacing={2}>
        <h3 className="text-xs text-muted-foreground">
          <Trans>Category</Trans>
        </h3>
        <ValidatedForm
          defaultValues={{
            changeOrderTypeId: changeNotice?.changeOrderTypeId ?? ""
          }}
          validator={z.object({ changeOrderTypeId: z.string().optional() })}
          className="w-full"
        >
          <Combobox
            name="changeOrderTypeId"
            label=""
            isReadOnly={!canUpdate || isLocked}
            inline={(value) => (
              <Enumerable
                value={types.find((ty) => ty.id === value)?.name ?? null}
              />
            )}
            options={types.map((ty) => ({ value: ty.id, label: ty.name }))}
            onChange={(value) =>
              onUpdate("changeOrderTypeId", value?.value ?? null)
            }
          />
        </ValidatedForm>
      </VStack>

      <VStack spacing={2}>
        <h3 className="text-xs text-muted-foreground">
          <Trans>Owner</Trans>
        </h3>
        <Assignee
          id={id}
          table="changeOrder"
          size="sm"
          value={changeNotice?.assignee ?? ""}
          isReadOnly={!canUpdate || isLocked}
        />
      </VStack>

      <ValidatedForm
        defaultValues={{ openDate: changeNotice?.openDate ?? "" }}
        validator={z.object({ openDate: z.string().optional() })}
        className="w-full"
      >
        <DatePicker
          name="openDate"
          label={t`Open Date`}
          inline
          isDisabled={!canUpdate || isLocked}
          onChange={(date) => onUpdate("openDate", date)}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{ priority: changeNotice?.priority ?? "" }}
        validator={z.object({ priority: z.string().optional() })}
        className="w-full"
      >
        <Select
          name="priority"
          label={t`Priority`}
          inline={(value) => <span>{value}</span>}
          isReadOnly={!canUpdate || isLocked}
          options={changeNoticePriority.map((priority) => ({
            value: priority,
            label: priority
          }))}
          onChange={(value) => onUpdate("priority", value?.value ?? null)}
        />
      </ValidatedForm>

      <VStack spacing={2}>
        <h3 className="text-xs text-muted-foreground">
          <Trans>Linked Issue</Trans>
        </h3>
        <ValidatedForm
          defaultValues={{
            nonConformanceId: changeNotice?.nonConformanceId ?? ""
          }}
          validator={z.object({ nonConformanceId: z.string().optional() })}
          className="w-full"
        >
          <CreatableCombobox
            name="nonConformanceId"
            label=""
            isReadOnly={!canUpdate || isLocked}
            // Typing a new name creates the issue via the full new-issue form
            // (with the name prefilled + this CO passed as context) rather than
            // guessing the required type/location/priority; on save it links the
            // new issue back to this change notice and returns here.
            onCreateOption={(name) =>
              navigate(
                `${path.to.newIssue}?name=${encodeURIComponent(
                  name
                )}&changeOrderId=${id}`
              )
            }
            inline={(value) => {
              // Chip shows just the NCR id/number — the full name is shown in the
              // link below, so repeating it here only overflows the chip.
              const nonConformanceId =
                linkedNonConformance && linkedNonConformance.id === value
                  ? linkedNonConformance.nonConformanceId
                  : (nonConformanceOptions.find((nc) => nc.id === value)
                      ?.nonConformanceId ?? null);
              return (
                <Enumerable
                  value={nonConformanceId}
                  className="max-w-[140px]"
                />
              );
            }}
            options={nonConformanceOptions.map((nc) => ({
              value: nc.id,
              label: `${nc.nonConformanceId} — ${nc.name}`
            }))}
            onChange={(value) =>
              onUpdate("nonConformanceId", value?.value ?? null)
            }
          />
        </ValidatedForm>
        {changeNotice?.nonConformanceId && (
          <Link
            className="text-xs text-primary hover:underline"
            to={path.to.issue(changeNotice.nonConformanceId)}
          >
            {linkedNonConformance
              ? `${linkedNonConformance.nonConformanceId} — ${linkedNonConformance.name}`
              : changeNotice.nonConformanceId}
          </Link>
        )}
      </VStack>

      <VStack spacing={2}>
        <h3 className="text-xs text-muted-foreground">
          <Trans>Created By</Trans>
        </h3>
        <EmployeeAvatar employeeId={changeNotice?.createdBy ?? ""} size="xxs" />
      </VStack>

      <Separator />

      {/* Reason for change, description, and the action tasks now live on the
          top-level detail route ($id.details), not here. */}
      <PropertiesSection title={<Trans>Impact</Trans>}>
        <ImpactPanel embedded items={impactUsedIn} />
      </PropertiesSection>
    </VStack>
  );
};

export default ChangeNoticeProperties;
