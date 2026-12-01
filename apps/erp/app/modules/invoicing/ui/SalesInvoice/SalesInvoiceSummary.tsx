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
import { distinctItemText } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { LuChevronRight, LuImage } from "react-icons/lu";
import { Link, useParams } from "react-router";
import { CustomerAvatar, DateTime, MethodIcon } from "~/components";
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
import { getPrivateUrl, path } from "~/utils/path";
import {
  isItemlessServiceLine,
  isSalesInvoiceLocked
} from "../../invoicing.models";
import { salesInvoiceLineAmounts } from "../../invoicing.utils";
import type {
  SalesInvoice,
  SalesInvoiceLine,
  SalesInvoiceShipment
} from "../../types";
import { useSalesInvoiceLineName } from "./useSalesInvoiceLineName";
import { useSalesInvoiceTotals } from "./useSalesInvoiceTotals";

const LineItems = ({
  currencyCode,
  presentationCurrencyFormatter,
  formatter,
  locale,
  salesInvoiceLines,
  shouldConvertCurrency
}: {
  currencyCode: string;
  presentationCurrencyFormatter: Intl.NumberFormat;
  formatter: Intl.NumberFormat;
  locale: string;
  salesInvoiceLines: SalesInvoiceLine[];
  shouldConvertCurrency: boolean;
}) => {
  const { invoiceId } = useParams();
  if (!invoiceId) throw new Error("Could not find invoiceId");

  const { t } = useLingui();
  const { isPhone } = useViewport();
  const percentFormatter = usePercentFormatter();
  const getLineName = useSalesInvoiceLineName();
  const [openItems, setOpenItems] = useState<string[]>([]);
  const unitOfMeasures = useUnitOfMeasure();

  const toggleOpen = (id: string) => {
    setOpenItems((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const rows = salesInvoiceLines.map((line) => {
    if (!line.id) return null;

    const itemReadableId = getLineName(line);
    const lineName = itemReadableId ?? "";
    const description = distinctItemText(itemReadableId, line.description);
    // The discount reduces the merchandise only (the generated net
    // prices); add-ons and shipping are not discounted.
    const discountPercent = line.discountPercent ?? 0;
    const discount = percentFormatter.format(discountPercent);
    const amounts = salesInvoiceLineAmounts(line);
    const lineSubtotal = amounts.merchandise;
    const customerSubtotal = amounts.customerMerchandise;
    const total = amounts.total;
    const customerTotal = amounts.customerTotal;
    const lineTaxAmount = amounts.tax;
    const customerLineTaxAmount = amounts.customerTax;

    // Phones: one row that opens the line page (its Edit link, the
    // badges and the breakdown stay on desktop).
    if (isPhone) {
      return (
        <SummaryLineRow
          key={line.id}
          to={path.to.salesInvoiceLine(invoiceId, line.id)}
          title={itemReadableId}
          value={<MoneyText value={total} formatter={formatter} />}
          description={description}
          meta={
            <>
              {line.quantity} ×{" "}
              <MoneyText value={line.unitPrice ?? 0} formatter={formatter} />{" "}
              {
                unitOfMeasures.find(
                  (uom) => uom.value === line.unitOfMeasureCode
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
                      <Link to={path.to.salesInvoiceLine(invoiceId, line.id!)}>
                        Edit
                      </Link>
                    </Button>
                  </HStack>
                  {description && (
                    <TruncatedTooltipText
                      className="text-muted-foreground text-sm truncate w-full"
                      tooltip={description}
                    >
                      {description}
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
                            value={customerTotal}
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
                          ? `sales-invoice-line-details-${line.id}`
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
                    <Badge
                      variant="outline"
                      className="flex items-center gap-2"
                    >
                      {line.quantity}
                      {line.invoiceLineType !== "Fixed Asset" &&
                        line.invoiceLineType !== "Rental" &&
                        !isItemlessServiceLine(line) && (
                          <MethodIcon
                            type={line.methodType ?? "Pull from Inventory"}
                          />
                        )}
                    </Badge>
                    <Badge variant="green">
                      <span>
                        <MoneyText
                          value={line.unitPrice ?? 0}
                          formatter={formatter}
                        />{" "}
                        {
                          unitOfMeasures.find(
                            (uom) => uom.value === line.unitOfMeasureCode
                          )?.label
                        }
                      </span>
                    </Badge>
                    {discountPercent > 0 ? (
                      <Badge variant="secondary">
                        <Trans>{discount} off</Trans>
                      </Badge>
                    ) : null}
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
              id={`sales-invoice-line-details-${line.id}`}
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
                                (uom) => uom.value === line.unitOfMeasureCode
                              )?.label
                            }
                          </span>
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
                                value={line.convertedUnitPrice ?? 0}
                                formatter={presentationCurrencyFormatter}
                              />
                            </span>
                          )}
                          {discountPercent > 0 && (
                            <span className="text-muted-foreground text-xs">
                              <Trans>{discount} off</Trans>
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
                                value={line.convertedShippingCost ?? 0}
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
                              value={lineSubtotal}
                              formatter={formatter}
                            />
                          </span>
                          {shouldConvertCurrency && (
                            <span className="text-muted-foreground text-xs">
                              <MoneyText
                                value={customerSubtotal}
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
                              value={lineTaxAmount}
                              formatter={formatter}
                            />
                          </span>
                          {shouldConvertCurrency && (
                            <span className="text-muted-foreground text-xs">
                              <MoneyText
                                value={customerLineTaxAmount}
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
                                value={customerTotal}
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
type SalesInvoiceSummaryProps = {
  onEditShippingCost: () => void;
};

const SalesInvoiceSummary = ({
  onEditShippingCost
}: SalesInvoiceSummaryProps) => {
  const { invoiceId } = useParams();
  if (!invoiceId) throw new Error("Could not find invoiceId");

  const routeData = useRouteData<{
    salesInvoice: SalesInvoice;
    salesInvoiceLines: SalesInvoiceLine[];
    salesInvoiceShipment: SalesInvoiceShipment;
    expectedLiquidation: number | null;
  }>(path.to.salesInvoice(invoiceId));

  const { locale } = useLocale();
  const { company } = useUser();

  const formatter = useCurrencyFormatter({
    currency: company?.baseCurrencyCode ?? "USD"
  });
  const presentationCurrencyFormatter = useCurrencyFormatter({
    currency: routeData?.salesInvoice?.currencyCode ?? "USD"
  });

  const isEditable = !isSalesInvoiceLocked(routeData?.salesInvoice?.status);

  const {
    subtotal,
    customerSubtotal,
    tax,
    customerTax,
    shippingCost,
    customerShippingCost,
    total,
    customerTotal,
    shouldConvertCurrency
  } = useSalesInvoiceTotals(invoiceId);

  return (
    <Card>
      <CardHeader>
        <HStack className="justify-between items-center">
          <div className="flex flex-col gap-1">
            <CardTitle>{routeData?.salesInvoice.invoiceId}</CardTitle>
          </div>
          <div className="flex flex-col gap-1 items-end">
            <CustomerAvatar
              customerId={routeData?.salesInvoice.customerId ?? null}
            />
            {routeData?.salesInvoice?.dateDue && (
              <span className="text-xs text-muted-foreground tracking-tight">
                Due{" "}
                <DateTime
                  value={routeData?.salesInvoice.dateDue}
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
                    value={customerTotal}
                    currency={routeData?.salesInvoice?.currencyCode ?? "USD"}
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
          salesInvoiceLines={routeData?.salesInvoiceLines ?? []}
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
                    value={customerSubtotal}
                    currency={routeData?.salesInvoice?.currencyCode ?? "USD"}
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
                    value={customerTax}
                    currency={routeData?.salesInvoice?.currencyCode ?? "USD"}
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
                        value={customerShippingCost}
                        currency={
                          routeData?.salesInvoice?.currencyCode ?? "USD"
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
                    value={customerTotal}
                    currency={routeData?.salesInvoice?.currencyCode ?? "USD"}
                  />
                </span>
              )}
            </VStack>
          </HStack>

          {routeData?.expectedLiquidation ? (
            <HStack className="justify-between text-sm text-muted-foreground w-full">
              <span>
                <Trans>Progress payment liquidation expected</Trans>
              </span>
              <span>
                <Money
                  value={routeData.expectedLiquidation}
                  currency={company?.baseCurrencyCode ?? "USD"}
                />
              </span>
            </HStack>
          ) : null}
        </VStack>
      </CardContent>
    </Card>
  );
};

export default SalesInvoiceSummary;
