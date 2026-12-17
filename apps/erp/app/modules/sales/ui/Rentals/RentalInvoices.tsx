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
import { path } from "~/utils/path";
import { useInvoiceAutomationHint } from "../useInvoiceAutomationHint";
import RentalInvoiceModal, {
  initialInvoicePeriods
} from "./RentalInvoiceModal";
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
      role: NextInvoice["invoices"][number]["role"];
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
  const upcoming = isActive && !isManual ? (nextInvoice?.invoices ?? []) : [];

  const roleLabel = (role: NextInvoice["invoices"][number]["role"]) => {
    switch (role) {
      case "rent":
        return t`Next rent invoice`;
      case "charges":
        return t`Next charges invoice`;
      default:
        return t`Next invoice`;
    }
  };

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
              <Tooltip>
                <TooltipTrigger asChild>
                  <IconButton
                    variant="ghost"
                    icon={<LuFilePen />}
                    aria-label={t`Edit invoice template`}
                    onClick={template.openEditor}
                  />
                </TooltipTrigger>
                <TooltipContent>
                  <Trans>Edit invoice template</Trans>
                </TooltipContent>
              </Tooltip>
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
        {upcoming.length === 0 && issued.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {rentalAgreement.status === "Draft" ? (
              <Trans>Invoices are drafted once the agreement is active.</Trans>
            ) : (
              <Trans>No invoices yet.</Trans>
            )}
          </p>
        ) : (
          <Table>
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
            <Tbody>
              {upcoming.map((invoice) => {
                const covers = coversOf(invoice.lines);
                return (
                  <PreviewRow
                    key={invoice.role}
                    canPreview={canViewPdf}
                    label={t`Preview ${roleLabel(invoice.role)}`}
                    onPreview={() =>
                      setPreviewed({
                        type: "upcoming",
                        role: invoice.role,
                        asOf: nextInvoice!.asOf,
                        covers
                      })
                    }
                    cells={[
                      <span key="i" className="text-muted-foreground">
                        {roleLabel(invoice.role)}
                      </span>,
                      <CoversText key="c" covers={covers} />,
                      <DateTime
                        key="d"
                        value={nextInvoice!.asOf}
                        variant="date"
                      />,
                      <Money
                        key="t"
                        value={invoice.totalAmount}
                        currency={currency}
                      />,
                      <HStack key="s" spacing={2} className="flex-wrap">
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
                            <TooltipContent>
                              {invoice.holdReason}
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </HStack>
                    ]}
                  />
                );
              })}
              {issued.map(({ invoice, covers }) => (
                <PreviewRow
                  key={invoice.id}
                  canPreview={canViewPdf}
                  label={t`Preview ${invoice.invoiceId ?? ""}`}
                  onPreview={() =>
                    setPreviewed({ type: "issued", invoice, covers })
                  }
                  cells={[
                    <Hyperlink
                      key="i"
                      to={path.to.salesInvoiceDetails(invoice.id)}
                    >
                      {invoice.invoiceId ?? t`Invoice`}
                    </Hyperlink>,
                    <CoversText key="c" covers={covers} />,
                    invoice.dateIssued ? (
                      <DateTime
                        key="d"
                        value={invoice.dateIssued}
                        variant="date"
                      />
                    ) : null,
                    <Money
                      key="t"
                      value={invoice.totalAmount ?? 0}
                      currency={currency}
                    />,
                    <SalesInvoiceStateBadge
                      key="s"
                      state={invoice.state}
                      invoice={invoice}
                    />
                  ]}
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
        title={
          previewed?.type === "issued"
            ? (previewed.invoice.invoiceId ?? t`Invoice`)
            : previewed
              ? roleLabel(previewed.role)
              : ""
        }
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

/** A row that opens its invoice's PDF in the side panel when clicked. */
function PreviewRow({
  cells,
  canPreview,
  label,
  onPreview
}: {
  cells: ReactNode[];
  canPreview: boolean;
  label: string;
  onPreview: () => void;
}) {
  return (
    <Tr
      className={canPreview ? "cursor-pointer" : undefined}
      onClick={
        canPreview
          ? // A link in the row opens its record; the rest of the row previews.
            (event) => {
              if (!(event.target as Element).closest("a")) onPreview();
            }
          : undefined
      }
    >
      {cells.map((cell, index) => (
        <Td
          key={index}
          className={cn("whitespace-nowrap", index === 3 && "text-right")}
        >
          {cell}
        </Td>
      ))}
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
  title,
  onClose,
  onEditTemplate
}: {
  agreementId: string;
  previewed: Previewed | null;
  templateVersion: number;
  title: string;
  onClose: () => void;
  onEditTemplate?: () => void;
}) {
  const { t } = useLingui();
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
