// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  cn,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  HStack,
  IconButton,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useMemo, useState } from "react";
import { LuEye, LuFilePen, LuPlus } from "react-icons/lu";
import { Link } from "react-router";
import { DateTime, Hyperlink } from "~/components";
import { useDocumentEditModal } from "~/components/DocumentEditModal";
import Money from "~/components/Money";
import PdfPreview from "~/components/PdfPreview";
import { useBaseCurrency, usePermissions } from "~/hooks";
import SalesInvoiceStateBadge from "~/modules/invoicing/ui/SalesInvoice/SalesInvoiceStateBadge";
import type { RentalNextInvoice as NextInvoice } from "~/modules/sales/sales.service";
import { initialInvoicePeriods } from "~/modules/sales/sales.utils";
import { path } from "~/utils/path";
import { useInvoiceAutomationHint } from "../useInvoiceAutomationHint";
import RentalInvoiceModal from "./RentalInvoiceModal";
import type {
  RentalAgreement,
  RentalAgreementCharge,
  RentalAgreementLine,
  RentalBillingPeriod,
  RentalInvoiceLinks
} from "./types";

type Issued = RentalInvoiceLinks[string];

/** What the side panel shows: an issued invoice, or one the run will draft. */
type Previewed =
  | { type: "issued"; invoice: Issued; covers: Covers }
  | {
      type: "upcoming";
      role: InvoiceRole;
      asOf: string;
      covers: Covers;
    };

/** The service dates an invoice bills; null when it bills charges alone. */
type Covers = { from: string; to: string } | null;

type RentalInvoicesProps = {
  rentalAgreement: RentalAgreement;
  lines: RentalAgreementLine[];
  periods: RentalBillingPeriod[];
  charges: RentalAgreementCharge[];
  invoiceLinks: RentalInvoiceLinks;
  nextInvoice: NextInvoice | null;
};

/**
 * Every invoice of the agreement in one place: what the daily run drafts
 * next, then each invoice already drafted, newest first, each with its PDF
 * in a side panel. The template every invoice copies is edited from here.
 */
export default function RentalInvoices({
  rentalAgreement,
  lines,
  periods,
  charges,
  invoiceLinks,
  nextInvoice
}: RentalInvoicesProps) {
  const { t } = useLingui();
  const baseCurrency = useBaseCurrency();
  const permissions = usePermissions();
  const automationHint = useInvoiceAutomationHint();
  const roleLabel = useRoleLabel();
  const id = rentalAgreement.id!;
  const currency = rentalAgreement.currencyCode ?? baseCurrency;
  const isActive = rentalAgreement.status === "Active";
  const isManual = rentalAgreement.effectiveInvoiceAutomation === "Manual";
  const canInvoice =
    permissions.has({ "sales.rentalAgreements": "Edit" }) &&
    permissions.has({ "invoicing.salesInvoices": "Create" });
  const canViewPdf = permissions.has({ "invoicing.salesInvoices": "View" });

  const newInvoice = useDisclosure();
  const [previewed, setPreviewed] = useState<Previewed | null>(null);
  // Bumped when the template editor closes: an open preview reloads.
  const [templateVersion, setTemplateVersion] = useState(0);
  const template = useDocumentEditModal("rentalAgreementInvoice", id, () =>
    setTemplateVersion((v) => v + 1)
  );

  const issued = useMemo(
    () => issuedInvoices(periods, charges, invoiceLinks),
    [periods, charges, invoiceLinks]
  );
  const upcoming =
    nextInvoice && isActive && !isManual ? nextInvoice.invoices : [];

  return (
    <Card>
      <HStack className="w-full items-start justify-between">
        <CardHeader>
          <CardTitle>
            <Trans>Invoices</Trans>
          </CardTitle>
          {isActive && isManual && (
            <CardDescription>{automationHint("Manual")}</CardDescription>
          )}
        </CardHeader>
        <CardAction className="py-6">
          <HStack spacing={2}>
            {template.canEdit && (
              <EditTemplateButton onClick={template.openEditor} />
            )}
            {isActive && (
              <Button
                variant="secondary"
                leftIcon={<LuPlus />}
                isDisabled={!canInvoice}
                onClick={newInvoice.onOpen}
              >
                <Trans>New Invoice</Trans>
              </Button>
            )}
          </HStack>
        </CardAction>
      </HStack>
      <CardContent>
        {upcoming.length + issued.length === 0 ? (
          <NoInvoices isDraft={rentalAgreement.status === "Draft"} />
        ) : (
          <Table>
            <InvoicesHead />
            <Tbody>
              {upcoming.map((invoice) => (
                <UpcomingInvoiceRow
                  key={invoice.role}
                  invoice={invoice}
                  asOf={nextInvoice!.asOf}
                  currency={currency}
                  canPreview={canViewPdf}
                  previewLabel={t`Preview ${roleLabel(invoice.role)}`}
                  onPreview={setPreviewed}
                />
              ))}
              {issued.map(({ invoice, covers }) => (
                <IssuedInvoiceRow
                  key={invoice.id}
                  invoice={invoice}
                  covers={covers}
                  currency={currency}
                  canPreview={canViewPdf}
                  previewLabel={t`Preview ${invoice.invoiceId ?? ""}`}
                  onPreview={setPreviewed}
                />
              ))}
            </Tbody>
          </Table>
        )}
      </CardContent>

      <InvoicePreviewDrawer
        agreementId={id}
        previewed={previewed}
        templateVersion={templateVersion}
        onClose={() => setPreviewed(null)}
        onEditTemplate={template.canEdit ? template.openEditor : undefined}
      />
      {isActive && (
        <RentalInvoiceModal
          open={newInvoice.isOpen}
          onClose={newInvoice.onClose}
          rentalAgreement={rentalAgreement}
          initialPeriods={initialInvoicePeriods(lines, periods)}
        />
      )}
      {template.modal}
    </Card>
  );
}

type InvoiceRole = NextInvoice["invoices"][number]["role"];

function useRoleLabel() {
  const { t } = useLingui();
  return (role: InvoiceRole) => {
    switch (role) {
      case "rent":
        return t`Next rent invoice`;
      case "charges":
        return t`Next charges invoice`;
      default:
        return t`Next invoice`;
    }
  };
}

function EditTemplateButton({ onClick }: { onClick: () => void }) {
  const { t } = useLingui();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconButton
          variant="ghost"
          icon={<LuFilePen />}
          aria-label={t`Edit invoice template`}
          onClick={onClick}
        />
      </TooltipTrigger>
      <TooltipContent>
        <Trans>Edit invoice template</Trans>
      </TooltipContent>
    </Tooltip>
  );
}

function NoInvoices({ isDraft }: { isDraft: boolean }) {
  return (
    <p className="text-sm text-muted-foreground">
      {isDraft ? (
        <Trans>Invoices are drafted once the agreement is active.</Trans>
      ) : (
        <Trans>No invoices yet.</Trans>
      )}
    </p>
  );
}

function InvoicesHead() {
  return (
    <Thead>
      <Tr>
        <Th>
          <Trans>Invoice</Trans>
        </Th>
        <Th>
          <Trans>Covers</Trans>
        </Th>
        <Th>
          <Trans>Date</Trans>
        </Th>
        <Th className="text-right">
          <Trans>Total</Trans>
        </Th>
        <Th>
          <Trans>State</Trans>
        </Th>
        <Th className="w-10">
          <span className="sr-only">
            <Trans>Preview</Trans>
          </span>
        </Th>
      </Tr>
    </Thead>
  );
}

type RowProps = {
  currency: string;
  canPreview: boolean;
  previewLabel: string;
  onPreview: (previewed: Previewed) => void;
};

function UpcomingInvoiceRow({
  invoice,
  asOf,
  currency,
  canPreview,
  previewLabel,
  onPreview
}: RowProps & { invoice: NextInvoice["invoices"][number]; asOf: string }) {
  const roleLabel = useRoleLabel();
  const covers = coversOf(invoice.lines);
  return (
    <PreviewRow
      canPreview={canPreview}
      label={previewLabel}
      onPreview={() =>
        onPreview({ type: "upcoming", role: invoice.role, asOf, covers })
      }
    >
      <Td>
        <span className="text-muted-foreground">{roleLabel(invoice.role)}</span>
      </Td>
      <Td>
        <CoversText covers={covers} />
      </Td>
      <Td>
        <DateTime value={asOf} variant="date" />
      </Td>
      <Td className="text-right">
        <Money value={invoice.totalAmount} currency={currency} />
      </Td>
      <Td>
        <HStack spacing={2} className="flex-wrap">
          <Badge variant="secondary">
            <Trans>Upcoming</Trans>
          </Badge>
          {invoice.holdReason && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="orange">
                  <Trans>Needs Review</Trans>
                </Badge>
              </TooltipTrigger>
              <TooltipContent>{invoice.holdReason}</TooltipContent>
            </Tooltip>
          )}
        </HStack>
      </Td>
    </PreviewRow>
  );
}

function IssuedInvoiceRow({
  invoice,
  covers,
  currency,
  canPreview,
  previewLabel,
  onPreview
}: RowProps & { invoice: Issued; covers: Covers }) {
  const { t } = useLingui();
  return (
    <PreviewRow
      canPreview={canPreview}
      label={previewLabel}
      onPreview={() => onPreview({ type: "issued", invoice, covers })}
    >
      <Td>
        <Hyperlink to={path.to.salesInvoiceDetails(invoice.id)}>
          {invoice.invoiceId ?? t`Invoice`}
        </Hyperlink>
      </Td>
      <Td>
        <CoversText covers={covers} />
      </Td>
      <Td>
        {invoice.dateIssued && (
          <DateTime value={invoice.dateIssued} variant="date" />
        )}
      </Td>
      <Td className="text-right">
        <Money value={invoice.totalAmount ?? 0} currency={currency} />
      </Td>
      <Td>
        <SalesInvoiceStateBadge state={invoice.state} invoice={invoice} />
      </Td>
    </PreviewRow>
  );
}

/** A row that opens its invoice's PDF in the side panel when clicked. */
function PreviewRow({
  children,
  canPreview,
  label,
  onPreview
}: {
  children: ReactNode;
  canPreview: boolean;
  label: string;
  onPreview: () => void;
}) {
  return (
    <Tr
      className={cn("whitespace-nowrap", canPreview && "cursor-pointer")}
      onClick={
        canPreview
          ? // A link in the row opens its record; the rest of the row previews.
            (event) => {
              if (!(event.target as Element).closest("a")) onPreview();
            }
          : undefined
      }
    >
      {children}
      <Td>
        {canPreview && (
          <IconButton
            variant="ghost"
            size="sm"
            icon={<LuEye />}
            aria-label={label}
            onClick={(e) => {
              e.stopPropagation();
              onPreview();
            }}
          />
        )}
      </Td>
    </Tr>
  );
}

function CoversText({ covers }: { covers: Covers }) {
  if (!covers) {
    return (
      <span className="text-muted-foreground">
        <Trans>Charges</Trans>
      </span>
    );
  }
  // In one year, the year is said once: "1 Nov – 30 Nov 2026".
  const sameYear = covers.from.slice(0, 4) === covers.to.slice(0, 4);
  return (
    <span className="whitespace-nowrap tabular-nums">
      <DateTime
        value={covers.from}
        variant="date"
        dateOptions={sameYear ? { day: "numeric", month: "short" } : undefined}
      />{" "}
      – <DateTime value={covers.to} variant="date" />
    </span>
  );
}

function InvoicePreviewDrawer({
  agreementId,
  previewed,
  templateVersion,
  onClose,
  onEditTemplate
}: {
  agreementId: string;
  previewed: Previewed | null;
  templateVersion: number;
  onClose: () => void;
  onEditTemplate?: () => void;
}) {
  const { t } = useLingui();
  const roleLabel = useRoleLabel();
  const title = !previewed
    ? ""
    : previewed.type === "issued"
      ? (previewed.invoice.invoiceId ?? t`Invoice`)
      : roleLabel(previewed.role);
  const src = previewed
    ? pdfSrc(agreementId, previewed, templateVersion)
    : null;
  // An issued invoice prints as it was drafted; only what the run will draft
  // follows the template.
  const followsTemplate = previewed?.type === "upcoming";

  return (
    <Drawer open={!!previewed} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent size="xl">
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
          {previewed && (
            <DrawerDescription>
              {previewed.type === "upcoming" ? (
                <Trans>
                  Drafted by the daily run on{" "}
                  <DateTime value={previewed.asOf} variant="date" />. Nothing is
                  saved until then.
                </Trans>
              ) : (
                <CoversText covers={previewed.covers} />
              )}
            </DrawerDescription>
          )}
        </DrawerHeader>
        <DrawerBody className="p-0">
          {src && <PdfPreview file={src} label={t`Invoice preview`} />}
        </DrawerBody>
        <DrawerFooter>
          {followsTemplate && onEditTemplate && (
            <Button
              variant="secondary"
              leftIcon={<LuFilePen />}
              onClick={onEditTemplate}
            >
              <Trans>Edit Template</Trans>
            </Button>
          )}
          {previewed?.type === "issued" && (
            <Button variant="secondary" asChild>
              <Link to={path.to.salesInvoiceDetails(previewed.invoice.id)}>
                <Trans>Open Invoice</Trans>
              </Link>
            </Button>
          )}
          <Button onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

/** The PDF in the panel. What the run drafts
 *  follows the template, so it reloads when the template changes. */
function pdfSrc(agreementId: string, previewed: Previewed, version: number) {
  if (previewed.type === "issued") {
    return path.to.file.salesInvoice(previewed.invoice.id);
  }
  const base = path.to.file.rentalNextInvoice(
    agreementId,
    previewed.role === "charges" ? "charges" : undefined
  );
  return `${base}${base.includes("?") ? "&" : "?"}v=${version}`;
}

/** The service dates of an invoice's lines; null when none has any. */
function coversOf(
  lines: { serviceStartDate: string | null; serviceEndDate: string | null }[]
): Covers {
  const starts = lines.flatMap((l) => l.serviceStartDate ?? []).sort();
  const ends = lines.flatMap((l) => l.serviceEndDate ?? []).sort();
  if (starts.length === 0 || ends.length === 0) return null;
  return { from: starts[0], to: ends[ends.length - 1] };
}

/** Each distinct invoice the agreement's periods and charges were billed on,
 *  with the periods it covers, newest first. */
function issuedInvoices(
  periods: RentalBillingPeriod[],
  charges: RentalAgreementCharge[],
  invoiceLinks: RentalInvoiceLinks
): { invoice: Issued; covers: Covers }[] {
  const byId = new Map<string, { invoice: Issued; dates: Covers[] }>();
  const add = (lineId: string | null, covers: Covers) => {
    const invoice = lineId ? invoiceLinks[lineId] : undefined;
    if (!invoice) return;
    const entry = byId.get(invoice.id) ?? { invoice, dates: [] };
    entry.dates.push(covers);
    byId.set(invoice.id, entry);
  };
  for (const period of periods) {
    add(period.salesInvoiceLineId, {
      from: period.periodStart,
      to: period.periodEnd
    });
  }
  for (const charge of charges) add(charge.salesInvoiceLineId, null);

  return [...byId.values()]
    .map(({ invoice, dates }) => {
      const spans = dates.filter((d): d is NonNullable<Covers> => !!d);
      return {
        invoice,
        covers:
          spans.length > 0
            ? {
                from: spans.map((s) => s.from).sort()[0],
                to: spans
                  .map((s) => s.to)
                  .sort()
                  .at(-1)!
              }
            : null
      };
    })
    .sort(
      (a, b) =>
        (b.invoice.dateIssued ?? "").localeCompare(
          a.invoice.dateIssued ?? ""
        ) ||
        (b.invoice.invoiceId ?? "").localeCompare(a.invoice.invoiceId ?? "")
    );
}
