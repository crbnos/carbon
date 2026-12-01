// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Heading,
  HStack,
  Table,
  Tbody,
  Td,
  Tr,
  TruncatedTooltipText,
  useViewport,
  VStack,
  MoneyText
} from "@carbon/react";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { LuChevronRight, LuImage } from "react-icons/lu";
import { Link, useParams } from "react-router";
import { DateTime, MethodIcon, SupplierAvatar } from "~/components";
import { useAccounts } from "~/components/Form/Account";
import { useUnitOfMeasure } from "~/components/Form/UnitOfMeasure";
import Money from "~/components/Money";
import { SummaryHeaderTotal } from "~/components/SummaryHeaderTotal";
import { SummaryLineList, SummaryLineRow } from "~/components/SummaryLineRow";
import {
  useCurrencyFormatter,
  usePercentFormatter,
  useRouteData,
  useUser
} from "~/hooks";
import { useItems } from "~/stores";
import { getPrivateUrl, path } from "~/utils/path";
import { isPurchaseInvoiceLocked } from "../../invoicing.models";
import type {
  PurchaseInvoice,
  PurchaseInvoiceDelivery,
  PurchaseInvoiceLine
} from "../../types";

const LineItems = ({
  currencyCode,
  presentationCurrencyFormatter,
  formatter,
  locale,
  purchaseInvoiceLines,
  shouldConvertCurrency
}: {
  currencyCode: string;
  presentationCurrencyFormatter: Intl.NumberFormat;
  formatter: Intl.NumberFormat;
  locale: string;
  purchaseInvoiceLines: PurchaseInvoiceLine[];
  shouldConvertCurrency: boolean;
}) => {
  const { t } = useLingui();
  const { isPhone } = useViewport();
  const [items] = useItems();
  const accounts = useAccounts();
  const { invoiceId } = useParams();
  if (!invoiceId) throw new Error("Could not find invoiceId");

  const percentFormatter = usePercentFormatter();
  const [openItems, setOpenItems] = useState<string[]>([]);
  const unitOfMeasures = useUnitOfMeasure();

  const toggleOpen = (id: string) => {
    setOpenItems((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const rows = purchaseInvoiceLines.map((line) => {
    if (!line.id) return null;

    const isGlAccount = line.invoiceLineType === "G/L Account";
    const isFixedAsset = line.invoiceLineType === "Fixed Asset";
    const isLease = line.invoiceLineType === "Lease";
    const isIndirect = isGlAccount || isFixedAsset || isLease;
    const itemReadableId = isGlAccount
      ? line.description || "Indirect Expense"
      : isFixedAsset
        ? line.assetReadableId || "Fixed Asset"
        : isLease
          ? line.leaseReadableId || "Lease"
          : getItemReadableId(items, line.itemId);
    const lineDescription = isGlAccount
      ? (accounts.find((a) => a.id === line.accountId)?.name ??
        "Indirect Expense")
      : isFixedAsset || isLease
        ? line.description || itemReadableId
        : distinctItemText(itemReadableId, line.description);
    const lineName = itemReadableId ?? "";
    const lineTotal = (line.unitPrice ?? 0) * (line.quantity ?? 0);
    const supplierLineTotal =
      (line.supplierUnitPrice ?? 0) * (line.quantity ?? 0);
    const total = lineTotal + (line.taxAmount ?? 0) + (line.shippingCost ?? 0);
    const supplierTotal =
      supplierLineTotal +
      (line.supplierTaxAmount ?? 0) +
      (line.supplierShippingCost ?? 0);

    // Phones: one row that opens the line page (its Edit link, the
    // badges and the breakdown stay on desktop).
    if (isPhone) {
      return (
        <SummaryLineRow
          key={line.id}
          to={path.to.purchaseInvoiceLine(invoiceId, line.id)}
          title={itemReadableId}
          value={<MoneyText value={total} formatter={formatter} />}
          description={lineDescription}
          meta={
            <>
              {line.quantity} ×{" "}
              <MoneyText value={line.unitPrice ?? 0} formatter={formatter} />{" "}
              {
                unitOfMeasures.find(
                  (uom) => uom.value === line.purchaseUnitOfMeasureCode
                )?.label
              }
            </>
          }
        />
      );
    }

    return (
      <div key={line.id} className="border-b border-input py-6 w-full">
        <HStack spacing={4} className="items-start">
          {line.thumbnailPath ? (
            <img
              alt={itemReadableId ?? ""}
              className="w-24 h-24 shrink-0 bg-gradient-to-bl from-muted to-muted/40 rounded-lg"
              src={getPrivateUrl(line.thumbnailPath)}
            />
          ) : (
            <div className="w-24 h-24 shrink-0 bg-gradient-to-bl from-muted to-muted/40 rounded-lg p-4">
              <LuImage className="w-16 h-16 text-muted-foreground" />
            </div>
          )}

          <VStack spacing={0} className="flex-1 min-w-0">
            {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- pointer-only shortcut so a click anywhere on the header toggles; the chevron button is the keyboard/AT toggle */}
            <div
              className="flex flex-col cursor-pointer w-full"
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("a, button")) return;
                toggleOpen(line.id!);
              }}
            >
              {/* The text column must shrink (flex-1 min-w-0) or a long
                      description shoves the totals out of the card, and its
                      children need w-full because VStack is items-start, which
                      sizes each child to its own content and leaves truncate
                      inert no matter how narrow the column gets. */}
              <div className="flex items-center justify-between w-full">
                <VStack spacing={0} className="flex-1 min-w-0">
                  <HStack spacing={2} className="flex min-w-0 w-full">
                    <Heading className="truncate">{itemReadableId}</Heading>
                    <Button
                      asChild
                      variant="link"
                      size="sm"
                      className="text-muted-foreground flex-shrink-0"
                    >
                      <Link
                        to={path.to.purchaseInvoiceLine(invoiceId, line.id!)}
                      >
                        Edit
                      </Link>
                    </Button>
                  </HStack>
                  {lineDescription && (
                    <TruncatedTooltipText
                      className="text-muted-foreground text-sm truncate w-full"
                      tooltip={lineDescription}
                    >
                      {lineDescription}
                    </TruncatedTooltipText>
                  )}
                </VStack>
                <VStack spacing={2} className="flex-shrink-0 items-end w-auto">
                  <HStack spacing={4}>
                    <VStack spacing={0}>
                      <span className="font-semibold text-xl whitespace-nowrap">
                        <MoneyText value={total} formatter={formatter} />
                      </span>
                      {shouldConvertCurrency && (
                        <span className="text-muted-foreground text-sm">
                          <MoneyText
                            value={supplierTotal}
                            formatter={presentationCurrencyFormatter}
                          />
                        </span>
                      )}
                    </VStack>
                    <motion.button
                      type="button"
                      aria-expanded={openItems.includes(line.id)}
                      aria-controls={
                        openItems.includes(line.id)
                          ? `purchase-invoice-line-details-${line.id}`
                          : undefined
                      }
                      aria-label={
                        openItems.includes(line.id)
                          ? t`Hide details for ${lineName}`
                          : t`Show details for ${lineName}`
                      }
                      className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => toggleOpen(line.id!)}
                      animate={{
                        rotate: openItems.includes(line.id) ? 90 : 0
                      }}
                      transition={{ duration: 0.2 }}
                    >
                      <LuChevronRight size={24} aria-hidden />
                    </motion.button>
                  </HStack>
                  <div className="flex items-center gap-2">
                    {!isIndirect && (
                      <Badge
                        variant="outline"
                        className="flex items-center gap-2"
                      >
                        {line.quantity}
                        <MethodIcon
                          // @ts-expect-error
                          type={line.methodType ?? "Pull from Inventory"}
                        />
                      </Badge>
                    )}
                    <Badge variant="green">
                      <span>
                        <MoneyText
                          value={line.unitPrice ?? 0}
                          formatter={formatter}
                        />{" "}
                        {
                          unitOfMeasures.find(
                            (uom) =>
                              uom.value === line.purchaseUnitOfMeasureCode
                          )?.label
                        }
                      </span>
                    </Badge>
                    {(line.taxPercent ?? 0) > 0 ? (
                      <Badge variant="red">
                        {percentFormatter.format(line.taxPercent ?? 0)} Tax
                      </Badge>
                    ) : null}
                  </div>
                </VStack>
              </div>
            </div>
          </VStack>
        </HStack>

        <AnimatePresence initial={false}>
          {openItems.includes(line.id) ? (
            <motion.div
              id={`purchase-invoice-line-details-${line.id}`}
              key="panel"
              initial={{ opacity: 0, height: 0, marginTop: 0 }}
              animate={{ opacity: 1, height: "auto", marginTop: 16 }}
              exit={{ opacity: 0, height: 0, marginTop: 0 }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
              className="w-full overflow-hidden"
            >
              <div className="w-full">
                <Table>
                  <Tbody>
                    <Tr>
                      <Td>
                        <Trans>Quantity</Trans>
                      </Td>
                      <Td className="text-right">
                        <VStack spacing={0}>
                          <span>
                            {line.quantity}{" "}
                            {
                              unitOfMeasures.find(
                                (uom) =>
                                  uom.value === line.purchaseUnitOfMeasureCode
                              )?.label
                            }
                          </span>
                          {line.conversionFactor !== 1 && (
                            <span className="text-muted-foreground text-xs">
                              {(line.quantity ?? 0) *
                                (line.conversionFactor ?? 1)}{" "}
                              {
                                unitOfMeasures.find(
                                  (uom) =>
                                    uom.value ===
                                    line.inventoryUnitOfMeasureCode
                                )?.label
                              }
                            </span>
                          )}
                        </VStack>
                      </Td>
                    </Tr>
                    <Tr>
                      <Td>
                        <Trans>Unit Price</Trans>
                      </Td>
                      <Td className="text-right">
                        <VStack spacing={0}>
                          <span>
                            <MoneyText
                              value={line.unitPrice ?? 0}
                              formatter={formatter}
                            />
                          </span>
                          {shouldConvertCurrency && (
                            <span className="text-muted-foreground text-xs">
                              <MoneyText
                                value={line.supplierUnitPrice ?? 0}
                                formatter={presentationCurrencyFormatter}
                              />
                            </span>
                          )}
                        </VStack>
                      </Td>
                    </Tr>
                    <Tr>
                      <Td>Shipping Cost</Td>
                      <Td className="text-right">
                        <VStack spacing={0}>
                          <span>
                            <MoneyText
                              value={line.shippingCost ?? 0}
                              formatter={formatter}
                            />
                          </span>
                          {shouldConvertCurrency && (
                            <span className="text-muted-foreground text-xs">
                              <MoneyText
                                value={line.supplierShippingCost ?? 0}
                                formatter={presentationCurrencyFormatter}
                              />
                            </span>
                          )}
                        </VStack>
                      </Td>
                    </Tr>
                    <Tr className="border-b border-border">
                      <Td>
                        <Trans>Extended Price</Trans>
                      </Td>
                      <Td className="text-right">
                        <VStack spacing={0}>
                          <span>
                            <MoneyText
                              value={lineTotal}
                              formatter={formatter}
                            />
                          </span>
                          {shouldConvertCurrency && (
                            <span className="text-muted-foreground text-xs">
                              <MoneyText
                                value={supplierLineTotal}
                                formatter={presentationCurrencyFormatter}
                              />
                            </span>
                          )}
                        </VStack>
                      </Td>
                    </Tr>

                    <Tr key="tax" className="border-b border-border">
                      <Td>
                        Tax ({percentFormatter.format(line.taxPercent ?? 0)})
                      </Td>
                      <Td className="text-right">
                        <VStack spacing={0}>
                          <span>
                            <MoneyText
                              value={line.taxAmount ?? 0}
                              formatter={formatter}
                            />
                          </span>
                          {shouldConvertCurrency && (
                            <span className="text-muted-foreground text-xs">
                              <MoneyText
                                value={line.supplierTaxAmount ?? 0}
                                formatter={presentationCurrencyFormatter}
                              />
                            </span>
                          )}
                        </VStack>
                      </Td>
                    </Tr>

                    <Tr key="total" className="font-semibold">
                      <Td>
                        <Trans>Total</Trans>
                      </Td>
                      <Td className="text-right">
                        <VStack spacing={0}>
                          <span>
                            <MoneyText value={total} formatter={formatter} />
                          </span>
                          {shouldConvertCurrency && (
                            <span className="text-muted-foreground text-xs">
                              <MoneyText
                                value={supplierTotal}
                                formatter={presentationCurrencyFormatter}
                              />
                            </span>
                          )}
                        </VStack>
                      </Td>
                    </Tr>
                  </Tbody>
                </Table>
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    );
  });

  if (isPhone) {
    return <SummaryLineList>{rows}</SummaryLineList>;
  }

  return (
    <VStack spacing={8} className="w-full overflow-hidden">
      {rows}
    </VStack>
  );
};
type PurchaseInvoiceSummaryProps = {
  onEditShippingCost: () => void;
};

const PurchaseInvoiceSummary = ({
  onEditShippingCost
}: PurchaseInvoiceSummaryProps) => {
  const { invoiceId } = useParams();
  if (!invoiceId) throw new Error("Could not find invoiceId");

  const routeData = useRouteData<{
    purchaseInvoice: PurchaseInvoice;
    purchaseInvoiceLines: PurchaseInvoiceLine[];
    purchaseInvoiceDelivery: PurchaseInvoiceDelivery;
  }>(path.to.purchaseInvoice(invoiceId));

  const { locale } = useLocale();
  const { company } = useUser();

  const shouldConvertCurrency =
    routeData?.purchaseInvoice?.currencyCode !== company?.baseCurrencyCode;

  const formatter = useCurrencyFormatter({
    currency: company?.baseCurrencyCode ?? "USD"
  });
  const presentationCurrencyFormatter = useCurrencyFormatter({
    currency: routeData?.purchaseInvoice?.currencyCode ?? "USD"
  });

  const isEditable = !isPurchaseInvoiceLocked(
    routeData?.purchaseInvoice?.status
  );

  // Calculate totals
  const subtotal =
    routeData?.purchaseInvoiceLines?.reduce((acc, line) => {
      const lineTotal =
        (line.unitPrice ?? 0) * (line.quantity ?? 0) + (line.shippingCost ?? 0);
      return acc + lineTotal;
    }, 0) ?? 0;

  const supplierSubtotal =
    routeData?.purchaseInvoiceLines?.reduce((acc, line) => {
      const lineTotal =
        (line.supplierUnitPrice ?? 0) * (line.quantity ?? 0) +
        (line.supplierShippingCost ?? 0);
      return acc + lineTotal;
    }, 0) ?? 0;

  const tax =
    routeData?.purchaseInvoiceLines?.reduce((acc, line) => {
      return acc + (line.taxAmount ?? 0);
    }, 0) ?? 0;

  const supplierTax =
    routeData?.purchaseInvoiceLines?.reduce((acc, line) => {
      return acc + (line.supplierTaxAmount ?? 0);
    }, 0) ?? 0;

  const shippingCost =
    (routeData?.purchaseInvoiceDelivery?.supplierShippingCost ?? 0) /
    (routeData?.purchaseInvoice?.exchangeRate || 1);

  const supplierShippingCost =
    routeData?.purchaseInvoiceDelivery?.supplierShippingCost ?? 0;

  const total = subtotal + tax + shippingCost;
  const supplierTotal = supplierSubtotal + supplierTax + supplierShippingCost;

  return (
    <Card>
      <CardHeader>
        <HStack className="justify-between items-center">
          <div className="flex flex-col gap-1">
            <CardTitle>{routeData?.purchaseInvoice.invoiceId}</CardTitle>
          </div>
          <div className="flex flex-col gap-1 items-end">
            <SupplierAvatar
              supplierId={routeData?.purchaseInvoice.supplierId ?? null}
            />
            {routeData?.purchaseInvoice?.dateDue && (
              <span className="text-xs text-muted-foreground tracking-tight">
                Due{" "}
                <DateTime
                  value={routeData?.purchaseInvoice.dateDue}
                  variant="date"
                />
              </span>
            )}
            <SummaryHeaderTotal
              value={
                <Money
                  value={total}
                  currency={company?.baseCurrencyCode ?? "USD"}
                />
              }
              secondaryValue={
                shouldConvertCurrency ? (
                  <Money
                    value={supplierTotal}
                    currency={routeData?.purchaseInvoice?.currencyCode ?? "USD"}
                  />
                ) : undefined
              }
            />
          </div>
        </HStack>
      </CardHeader>
      <CardContent>
        <LineItems
          currencyCode={company?.baseCurrencyCode ?? "USD"}
          presentationCurrencyFormatter={presentationCurrencyFormatter}
          formatter={formatter}
          locale={locale}
          purchaseInvoiceLines={routeData?.purchaseInvoiceLines ?? []}
          shouldConvertCurrency={shouldConvertCurrency}
        />

        <VStack spacing={2} className="mt-8">
          <HStack className="justify-between text-sm text-muted-foreground w-full">
            <span>Subtotal:</span>
            <VStack spacing={0} className="items-end">
              <span>
                <Money
                  value={subtotal}
                  currency={company?.baseCurrencyCode ?? "USD"}
                />
              </span>
              {shouldConvertCurrency && (
                <span className="text-sm">
                  <Money
                    value={supplierSubtotal}
                    currency={routeData?.purchaseInvoice?.currencyCode ?? "USD"}
                  />
                </span>
              )}
            </VStack>
          </HStack>

          <HStack className="justify-between text-sm text-muted-foreground w-full">
            <span>Tax:</span>
            <VStack spacing={0} className="items-end">
              <span>
                <Money
                  value={tax}
                  currency={company?.baseCurrencyCode ?? "USD"}
                />
              </span>
              {shouldConvertCurrency && (
                <span className="text-sm">
                  <Money
                    value={supplierTax}
                    currency={routeData?.purchaseInvoice?.currencyCode ?? "USD"}
                  />
                </span>
              )}
            </VStack>
          </HStack>

          <HStack className="justify-between text-sm text-muted-foreground w-full">
            {shippingCost > 0 ? (
              <>
                <VStack spacing={0}>
                  <span>Shipping:</span>
                  {isEditable && (
                    <Button
                      variant="link"
                      size="sm"
                      className="text-muted-foreground"
                      onClick={onEditShippingCost}
                    >
                      <Trans>Edit Shipping</Trans>
                    </Button>
                  )}
                </VStack>
                <VStack spacing={0} className="items-end">
                  <span>
                    <Money
                      value={shippingCost}
                      currency={company?.baseCurrencyCode ?? "USD"}
                    />
                  </span>
                  {shouldConvertCurrency && (
                    <span className="text-sm">
                      <Money
                        value={supplierShippingCost}
                        currency={
                          routeData?.purchaseInvoice?.currencyCode ?? "USD"
                        }
                      />
                    </span>
                  )}
                </VStack>
              </>
            ) : isEditable ? (
              <Button
                variant="link"
                size="sm"
                className="text-primary"
                onClick={onEditShippingCost}
              >
                <Trans>Add Shipping</Trans>
              </Button>
            ) : null}
          </HStack>

          <HStack className="justify-between text-xl font-semibold w-full">
            <span>Total:</span>
            <VStack spacing={0} className="items-end">
              <span>
                <Money
                  value={total}
                  currency={company?.baseCurrencyCode ?? "USD"}
                />
              </span>
              {shouldConvertCurrency && (
                <span className="text-sm">
                  <Money
                    value={supplierTotal}
                    currency={routeData?.purchaseInvoice?.currencyCode ?? "USD"}
                  />
                </span>
              )}
            </VStack>
          </HStack>
        </VStack>
      </CardContent>
    </Card>
  );
};

export default PurchaseInvoiceSummary;
