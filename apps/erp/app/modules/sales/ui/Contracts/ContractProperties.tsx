// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import { TiptapText } from "@carbon/files/markdown";
import {
  DatePicker,
  InputControlled,
  NumberControlled,
  Select
} from "@carbon/form";
import { toastServiceError } from "@carbon/query";
import {
  Button,
  HStack,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { LuCopy, LuLink } from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import { EmployeeAvatar } from "~/components";
import {
  Boolean,
  Currency,
  Customer,
  CustomerContact,
  CustomerLocation,
  Employee,
  PaymentTerm
} from "~/components/Form";
import CustomFormInlineFields from "~/components/Form/CustomFormInlineFields";
import { TermForm } from "~/components/Setup";
import { usePermissions, useRouteData, useSettings } from "~/hooks";
import {
  type ContractDuration,
  contractBillingAlignments,
  contractBillingFrequencies,
  contractBillingTimings,
  contractDurationOf,
  contractDurations,
  contractRenewals,
  type customerContractResearchFields,
  customerContractTypes
} from "~/modules/sales/sales.models";
import { useInvoiceAutomationHint } from "~/modules/sales/ui/useInvoiceAutomationHint";
import { inheritableInvoiceAutomations } from "~/modules/settings/settings.models";
import { path } from "~/utils/path";
import { copyToClipboard } from "~/utils/string";
import ContractProject from "./ContractProject";
import type { Contract, ContractRouteData } from "./types";
import { useContractLabels } from "./useContractLabels";

type Term =
  | "name"
  | "customerId"
  | "invoiceCustomerId"
  | "invoiceCustomerContactId"
  | "invoiceCustomerLocationId"
  | "shipToCustomerLocationId"
  | "salesPersonId"
  | "projectId"
  | "customerReference"
  | "closeDate"
  | "startDate"
  | "duration"
  | "endDate"
  | "renewal"
  | "renewalUplift"
  | "billingFrequency"
  | "billingAlignment"
  | "billingTiming"
  | "firstInvoiceDate"
  | "billedThrough"
  | "recognizeRevenueFrom"
  | "paymentTermId"
  | "currencyCode"
  | "notes";

/** Each property is its own form so a field validates on its own; the save
 *  goes through the update route, which validates the terms as a whole.
 *  Keyed on its value (`TermForm`), so a term the server changed — a
 *  customer change resets the bill-to, contact and addresses — shows the
 *  stored value rather than the form's first one. */
const PropertyForm = (props: {
  name: Term | "invoiceAutomation" | "contractType" | ResearchField;
  value: unknown;
  children: ReactNode;
}) => <TermForm {...props} />;

/** The Select's value for "no override": Radix refuses an empty item value. */
const COMPANY_DEFAULT = "default";

type ResearchField = (typeof customerContractResearchFields)[number];
/** Funded research: the Select's values for the three choices. */
const FUNDED_DEFAULT = "default";
const FUNDED = "funded";
const NOT_FUNDED = "notFunded";

/** The contract's terms, in the properties panel every document with an
 *  explorer has. Editable while Draft. Once confirmed the terms change with
 *  Amend, so they are read only — except the type, invoicing and notes,
 *  which are not terms. */
const ContractProperties = () => {
  const { t } = useLingui();
  const { id } = useParams();
  if (!id) throw new Error("id not found");

  const routeData = useRouteData<ContractRouteData>(path.to.contract(id));
  const contract = routeData?.contract;
  const researchFlags = routeData?.researchFlags;
  // D10: with no stored value, a contract with a Cost Plus or Time &
  // Materials line is funded research.
  const hasCostReimbursedLine = (routeData?.lines ?? []).some(
    (line) => line.billingMethod && line.billingMethod !== "Fixed"
  );
  const permissions = usePermissions();
  const companySettings = useSettings();
  const invoiceAutomationHint = useInvoiceAutomationHint();
  const labels = useContractLabels();

  const storedDuration = contract
    ? contractDurationOf({
        endDate: contract.endDate,
        termMonths: contract.termMonths
      })
    : "12";
  // Choosing Custom saves nothing until an end date is picked.
  const [duration, setDuration] = useState<ContractDuration>(storedDuration);
  useEffect(() => {
    setDuration(storedDuration);
  }, [storedDuration]);

  const fetcher = useFetcher<{ error: { message: string } | null }>();
  useEffect(() => {
    if (fetcher.data?.error) {
      toastServiceError(fetcher.data);
    }
  }, [fetcher.data]);

  const submit = useCallback(
    (fields: Record<string, string>) => {
      const formData = new FormData();
      formData.append("id", id);
      for (const [key, value] of Object.entries(fields)) {
        formData.append(key, value);
      }
      fetcher.submit(formData, {
        method: "post",
        action: path.to.contractUpdate
      });
    },
    // oxlint-disable-next-line react/exhaustive-deps -- fetcher identity is stable
    [id]
  );

  const onUpdate = useCallback(
    (field: Term, value: string | null) => {
      if (field !== "duration" && field !== "notes") {
        const current = contract?.[field as keyof Contract];
        if (
          (current ?? null) === (value ?? null) ||
          String(current) === value
        ) {
          return;
        }
      }
      submit({ field, value: value ?? "" });
    },
    [contract, submit]
  );

  const onUpdateCustomFields = useCallback(
    (value: string) => {
      const formData = new FormData();
      formData.append("ids", id);
      formData.append("table", "customerContract");
      formData.append("value", value);
      fetcher.submit(formData, {
        method: "post",
        action: path.to.customFields
      });
    },
    // oxlint-disable-next-line react/exhaustive-deps -- fetcher identity is stable
    [id]
  );

  if (!contract) return null;

  const companyLabel =
    labels.invoiceAutomation[companySettings.invoiceAutomation];
  const canUpdate = permissions.has(Permissions.Sales.ServiceContracts.Edit);
  const isDisabled = contract.status !== "Draft" || !canUpdate;
  const isEnded = contract.status === "Ended";
  const billTo = contract.invoiceCustomerId ?? contract.customerId ?? "";
  const notesText = TiptapText(contract.notes).toString();
  const renewalUpliftPoints = round(Number(contract.renewalUplift ?? 0) * 100);
  // A project contract has a period of performance instead of a term, and
  // only its billing period is the user's choice: alignment and timing are
  // set by the basis, and it never renews.
  const isProject = contract.billingBasis === "Project";

  return (
    <VStack
      spacing={4}
      className="w-96 bg-background/30 h-full overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent border-l border-border px-4 py-2 text-sm"
    >
      <VStack spacing={4}>
        <HStack className="w-full justify-between">
          <h3 className="text-xxs text-foreground/70 uppercase font-light tracking-wide">
            <Trans>Properties</Trans>
          </h3>
          <HStack spacing={1}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t`Link`}
                  size="sm"
                  className="p-1"
                  onClick={() =>
                    copyToClipboard(
                      window.location.origin + path.to.contractDetails(id)
                    )
                  }
                >
                  <LuLink className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>
                  <Trans>Copy link to contract</Trans>
                </span>
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t`Copy`}
                  size="sm"
                  className="p-1"
                  onClick={() =>
                    copyToClipboard(contract.customerContractId ?? "")
                  }
                >
                  <LuCopy className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>
                  <Trans>Copy contract number</Trans>
                </span>
              </TooltipContent>
            </Tooltip>
          </HStack>
        </HStack>
        <span className="text-sm">{contract.customerContractId}</span>
      </VStack>

      <PropertyForm name="name" value={contract.name}>
        <InputControlled
          name="name"
          label={t`Name`}
          size="sm"
          inline
          isReadOnly={isDisabled}
          value={contract.name ?? ""}
          onBlur={(e) => {
            if (e.target.value.trim()) onUpdate("name", e.target.value.trim());
          }}
        />
      </PropertyForm>
      <PropertyForm name="customerId" value={contract.customerId}>
        <Customer
          name="customerId"
          inline
          isReadOnly={isDisabled}
          onChange={(value) => {
            if (value?.value) onUpdate("customerId", value.value);
          }}
        />
      </PropertyForm>
      <PropertyForm name="invoiceCustomerId" value={contract.invoiceCustomerId}>
        <Customer
          name="invoiceCustomerId"
          label={t`Bill To`}
          inline
          isReadOnly={isDisabled}
          onChange={(value) => {
            onUpdate("invoiceCustomerId", value?.value ?? null);
          }}
        />
      </PropertyForm>
      <PropertyForm
        name="invoiceCustomerContactId"
        value={contract.invoiceCustomerContactId}
      >
        <CustomerContact
          name="invoiceCustomerContactId"
          label={t`Invoice Contact`}
          customer={billTo}
          inline
          isReadOnly={isDisabled}
          onChange={(contact) => {
            if (contact?.id) onUpdate("invoiceCustomerContactId", contact.id);
          }}
        />
      </PropertyForm>
      <PropertyForm
        name="invoiceCustomerLocationId"
        value={contract.invoiceCustomerLocationId}
      >
        <CustomerLocation
          name="invoiceCustomerLocationId"
          label={t`Invoice Address`}
          customer={billTo}
          inline
          isReadOnly={isDisabled}
          onChange={(location) => {
            if (location?.id)
              onUpdate("invoiceCustomerLocationId", location.id);
          }}
        />
      </PropertyForm>
      <PropertyForm
        name="shipToCustomerLocationId"
        value={contract.shipToCustomerLocationId}
      >
        <CustomerLocation
          name="shipToCustomerLocationId"
          label={t`Ship To`}
          customer={contract.customerId ?? ""}
          inline
          isReadOnly={isDisabled}
          onChange={(location) => {
            if (location?.id) onUpdate("shipToCustomerLocationId", location.id);
          }}
        />
      </PropertyForm>
      <PropertyForm name="salesPersonId" value={contract.salesPersonId}>
        <Employee
          name="salesPersonId"
          label={t`Sales Person`}
          inline
          isReadOnly={isDisabled}
          onChange={(employee) => {
            onUpdate("salesPersonId", employee?.value ?? null);
          }}
        />
      </PropertyForm>
      <PropertyForm name="projectId" value={contract.projectId}>
        <ContractProject
          name="projectId"
          label={t`Project`}
          inline
          isReadOnly={isDisabled}
          onChange={(project) => {
            onUpdate("projectId", project?.value ?? null);
          }}
        />
      </PropertyForm>
      <PropertyForm name="customerReference" value={contract.customerReference}>
        <InputControlled
          name="customerReference"
          label={isProject ? t`Contract Number` : t`PO Number`}
          size="sm"
          inline
          isReadOnly={isDisabled}
          value={contract.customerReference ?? ""}
          onBlur={(e) => {
            onUpdate("customerReference", e.target.value || null);
          }}
        />
      </PropertyForm>
      <PropertyForm name="contractType" value={contract.contractType}>
        <Select
          name="contractType"
          label={t`Contract Type`}
          inline={(value) => (
            <span>
              {labels.contractType[
                value as (typeof customerContractTypes)[number]
              ] ?? value}
            </span>
          )}
          isReadOnly={isEnded || !canUpdate}
          options={customerContractTypes.map((type) => ({
            value: type,
            label: labels.contractType[type]
          }))}
          onChange={(option) => {
            if (option?.value && option.value !== contract.contractType) {
              submit({ intent: "contractType", value: option.value });
            }
          }}
        />
      </PropertyForm>

      <VStack spacing={4} className="w-full border-t border-border pt-4">
        <h3 className="text-xxs text-foreground/70 uppercase font-light tracking-wide">
          {isProject ? (
            <Trans>Period of Performance</Trans>
          ) : (
            <Trans>Term</Trans>
          )}
        </h3>
        <PropertyForm name="closeDate" value={contract.closeDate}>
          <DatePicker
            name="closeDate"
            label={t`Contract Close Date`}
            inline
            isDisabled={isDisabled}
            onChange={(date) => {
              if (date) onUpdate("closeDate", date);
            }}
          />
        </PropertyForm>
        <PropertyForm name="startDate" value={contract.startDate}>
          <DatePicker
            name="startDate"
            label={t`Start Date`}
            inline
            isDisabled={isDisabled}
            onChange={(date) => {
              if (date) onUpdate("startDate", date);
            }}
          />
        </PropertyForm>
        {!isProject && (
          <PropertyForm name="duration" value={storedDuration}>
            <Select
              name="duration"
              label={t`Duration`}
              inline={(value) => (
                <span>
                  {labels.duration[value as ContractDuration] ?? value}
                </span>
              )}
              isReadOnly={isDisabled}
              options={contractDurations.map((value) => ({
                value,
                label: labels.duration[value]
              }))}
              onChange={(option) => {
                if (!option?.value) return;
                const next = option.value as ContractDuration;
                setDuration(next);
                if (next !== "custom" && next !== storedDuration) {
                  onUpdate("duration", next);
                }
              }}
            />
          </PropertyForm>
        )}
        <PropertyForm name="endDate" value={contract.endDate}>
          <DatePicker
            name="endDate"
            label={t`End Date`}
            inline
            // Derived from the duration unless the term is custom; a
            // project contract's end date is always its own.
            isDisabled={isDisabled || (!isProject && duration !== "custom")}
            onChange={(date) => {
              if (date) onUpdate("endDate", date);
            }}
          />
        </PropertyForm>
        {!isProject && (
          <>
            <PropertyForm name="renewal" value={contract.renewal}>
              <Select
                name="renewal"
                label={t`Action on Completion`}
                inline={(value) => (
                  <span>
                    {labels.renewal[
                      value as (typeof contractRenewals)[number]
                    ] ?? value}
                  </span>
                )}
                isReadOnly={isDisabled}
                options={contractRenewals.map((value) => ({
                  value,
                  label: labels.renewal[value]
                }))}
                onChange={(option) => {
                  if (option?.value) onUpdate("renewal", option.value);
                }}
              />
            </PropertyForm>
            <PropertyForm name="renewalUplift" value={renewalUpliftPoints}>
              <NumberControlled
                name="renewalUplift"
                label={t`Renewal Uplift (%)`}
                inline
                isReadOnly={isDisabled}
                value={renewalUpliftPoints}
                minValue={0}
                step={INPUT_STEP.percent}
                formatOptions={INPUT_FORMAT.percentPoints}
                onChange={(value) => {
                  const points = Number.isNaN(value) ? 0 : value;
                  if (points !== renewalUpliftPoints) {
                    submit({ field: "renewalUplift", value: String(points) });
                  }
                }}
              />
            </PropertyForm>
          </>
        )}
      </VStack>

      <VStack spacing={4} className="w-full border-t border-border pt-4">
        <h3 className="text-xxs text-foreground/70 uppercase font-light tracking-wide">
          <Trans>Invoicing</Trans>
        </h3>
        <PropertyForm name="billingFrequency" value={contract.billingFrequency}>
          <Select
            name="billingFrequency"
            label={isProject ? t`Billing Period` : t`Billing Frequency`}
            inline={(value) => (
              <span>
                {labels.billingFrequency[
                  value as (typeof contractBillingFrequencies)[number]
                ] ?? value}
              </span>
            )}
            isReadOnly={isDisabled}
            options={contractBillingFrequencies.map((value) => ({
              value,
              label: labels.billingFrequency[value]
            }))}
            onChange={(option) => {
              if (option?.value) onUpdate("billingFrequency", option.value);
            }}
          />
        </PropertyForm>
        {!isProject && (
          <>
            <PropertyForm
              name="billingAlignment"
              value={contract.billingAlignment}
            >
              <Select
                name="billingAlignment"
                label={t`Billing Alignment`}
                inline={(value) => (
                  <span>
                    {labels.billingAlignment[
                      value as (typeof contractBillingAlignments)[number]
                    ] ?? value}
                  </span>
                )}
                isReadOnly={isDisabled}
                options={contractBillingAlignments.map((value) => ({
                  value,
                  label: labels.billingAlignment[value]
                }))}
                onChange={(option) => {
                  if (option?.value) onUpdate("billingAlignment", option.value);
                }}
              />
            </PropertyForm>
            <PropertyForm name="billingTiming" value={contract.billingTiming}>
              <Select
                name="billingTiming"
                label={t`Billing Timing`}
                termId="billing-timing"
                inline={(value) => (
                  <span>
                    {labels.billingTiming[
                      value as (typeof contractBillingTimings)[number]
                    ] ?? value}
                  </span>
                )}
                isReadOnly={isDisabled}
                options={contractBillingTimings.map((value) => ({
                  value,
                  label: labels.billingTiming[value]
                }))}
                onChange={(option) => {
                  if (option?.value) onUpdate("billingTiming", option.value);
                }}
              />
            </PropertyForm>
            <PropertyForm
              name="firstInvoiceDate"
              value={contract.firstInvoiceDate}
            >
              <DatePicker
                name="firstInvoiceDate"
                label={t`First Invoice`}
                inline
                isDisabled={isDisabled}
                onChange={(date) => {
                  onUpdate("firstInvoiceDate", date || null);
                }}
              />
            </PropertyForm>
            <PropertyForm name="billedThrough" value={contract.billedThrough}>
              <DatePicker
                name="billedThrough"
                label={t`Billed Through`}
                inline
                isDisabled={isDisabled}
                onChange={(date) => {
                  onUpdate("billedThrough", date || null);
                }}
              />
            </PropertyForm>
            <PropertyForm
              name="recognizeRevenueFrom"
              value={contract.recognizeRevenueFrom}
            >
              <DatePicker
                name="recognizeRevenueFrom"
                label={t`Recognize Revenue From`}
                inline
                isDisabled={isDisabled}
                onChange={(date) => {
                  onUpdate("recognizeRevenueFrom", date || null);
                }}
              />
            </PropertyForm>
          </>
        )}
        <PropertyForm
          name="invoiceAutomation"
          value={contract.invoiceAutomation ?? COMPANY_DEFAULT}
        >
          <Select
            name="invoiceAutomation"
            label={t`Invoicing`}
            inline={(value) => (
              <span>
                {value === COMPANY_DEFAULT
                  ? t`Company default (${companyLabel})`
                  : (labels.invoiceAutomation[
                      value as (typeof inheritableInvoiceAutomations)[number]
                    ] ?? value)}
              </span>
            )}
            isReadOnly={isEnded || !canUpdate}
            labelHelp={invoiceAutomationHint(
              contract.invoiceAutomation ?? companySettings.invoiceAutomation
            )}
            options={[
              {
                value: COMPANY_DEFAULT,
                label: t`Company default (${companyLabel})`
              },
              ...inheritableInvoiceAutomations.map((mode) => ({
                value: mode,
                label: labels.invoiceAutomation[mode]
              }))
            ]}
            onChange={(option) => {
              const next =
                !option?.value || option.value === COMPANY_DEFAULT
                  ? null
                  : option.value;
              if ((contract.invoiceAutomation ?? null) === next) return;
              submit({ intent: "invoiceAutomation", value: next ?? "" });
            }}
          />
        </PropertyForm>
        <PropertyForm name="paymentTermId" value={contract.paymentTermId}>
          <PaymentTerm
            name="paymentTermId"
            label={t`Payment Terms`}
            inline
            isReadOnly={isDisabled}
            onChange={(term) => {
              onUpdate("paymentTermId", term?.value ?? null);
            }}
          />
        </PropertyForm>
        <PropertyForm name="currencyCode" value={contract.currencyCode}>
          <Currency
            name="currencyCode"
            label={t`Currency`}
            inline
            isReadOnly={isDisabled}
            onChange={(currency) => {
              if (currency?.value) onUpdate("currencyCode", currency.value);
            }}
          />
        </PropertyForm>
      </VStack>

      <VStack spacing={4} className="w-full border-t border-border pt-4">
        <h3 className="text-xxs text-foreground/70 uppercase font-light tracking-wide">
          <Trans>Research (R&D tax)</Trans>
        </h3>
        <ContractResearchFlags
          flags={researchFlags}
          hasCostReimbursedLine={hasCostReimbursedLine}
          isReadOnly={!canUpdate}
          onUpdate={(field, value) =>
            submit({ intent: "researchFlag", field, value })
          }
        />
      </VStack>

      <PropertyForm name="notes" value={notesText}>
        <InputControlled
          name="notes"
          label={t`Notes`}
          size="sm"
          inline
          isReadOnly={isEnded || !canUpdate}
          value={notesText}
          onBlur={(e) => {
            if (e.target.value !== notesText) {
              onUpdate("notes", e.target.value || null);
            }
          }}
        />
      </PropertyForm>

      <VStack spacing={2}>
        <span className="text-xs font-medium text-muted-foreground">
          <Trans>Created By</Trans>
        </span>
        <EmployeeAvatar employeeId={contract.createdBy} />
      </VStack>

      <CustomFormInlineFields
        customFields={(contract.customFields ?? {}) as Record<string, Json>}
        table="customerContract"
        tags={[]}
        onUpdate={onUpdateCustomFields}
      />
    </VStack>
  );
};

/**
 * The R&D tax facts of a contract (Government Contracting 5d): funded
 * research (Default follows decision D10) and the two tests of
 * §41(d)(4)(H). Editable in any status: they are tax facts, not terms.
 */
function ContractResearchFlags({
  flags,
  hasCostReimbursedLine,
  isReadOnly,
  onUpdate
}: {
  flags: ContractRouteData["researchFlags"] | undefined;
  hasCostReimbursedLine: boolean;
  isReadOnly: boolean;
  onUpdate: (field: ResearchField, value: string) => void;
}) {
  const { t } = useLingui();
  const researchFunded = flags?.researchFunded ?? null;
  const contingent = flags?.paymentContingentOnSuccess ?? false;
  const retainsRights = flags?.contractorRetainsRights ?? false;
  const fundedValue =
    researchFunded === null
      ? FUNDED_DEFAULT
      : researchFunded
        ? FUNDED
        : NOT_FUNDED;
  const defaultLabel = hasCostReimbursedLine
    ? t`Default (funded: has a Cost Plus or Time & Materials line)`
    : t`Default (not funded: no Cost Plus or Time & Materials line)`;
  const fundedOptions = [
    { value: FUNDED_DEFAULT, label: defaultLabel },
    { value: FUNDED, label: t`Funded` },
    { value: NOT_FUNDED, label: t`Not funded` }
  ];
  const isFunded = researchFunded ?? hasCostReimbursedLine;

  return (
    <>
      <PropertyForm name="researchFunded" value={fundedValue}>
        <Select
          name="researchFunded"
          label={t`Funded research`}
          termId="funded-research"
          inline={(value) => (
            <span>
              {fundedOptions.find((option) => option.value === value)?.label ??
                value}
            </span>
          )}
          isReadOnly={isReadOnly}
          options={fundedOptions}
          onChange={(option) => {
            const next = option?.value ?? FUNDED_DEFAULT;
            if (next === fundedValue) return;
            onUpdate(
              "researchFunded",
              next === FUNDED ? "true" : next === NOT_FUNDED ? "false" : ""
            );
          }}
        />
      </PropertyForm>
      <PropertyForm name="paymentContingentOnSuccess" value={contingent}>
        <Boolean
          name="paymentContingentOnSuccess"
          label={t`Payment depends on success`}
          variant="small"
          isDisabled={isReadOnly}
          onChange={(value) =>
            onUpdate("paymentContingentOnSuccess", value ? "true" : "false")
          }
        />
      </PropertyForm>
      <PropertyForm name="contractorRetainsRights" value={retainsRights}>
        <Boolean
          name="contractorRetainsRights"
          label={t`We keep substantial rights`}
          variant="small"
          isDisabled={isReadOnly}
          onChange={(value) =>
            onUpdate("contractorRetainsRights", value ? "true" : "false")
          }
        />
      </PropertyForm>
      {contingent && retainsRights && isFunded && (
        <p className="text-xs text-muted-foreground">
          <Trans>Both tests pass; consider Not funded (§41(d)(4)(H))</Trans>
        </p>
      )}
    </>
  );
}

export default ContractProperties;
