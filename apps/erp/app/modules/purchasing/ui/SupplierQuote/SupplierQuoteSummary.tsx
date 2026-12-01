// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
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
  Th,
  Thead,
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
import { useMemo, useState } from "react";
import { LuChevronRight, LuImage } from "react-icons/lu";
import { Link, useParams } from "react-router";
import { DateTime, SupplierAvatar } from "~/components";
import { useAccounts } from "~/components/Form/Account";
import { useUnitOfMeasure } from "~/components/Form/UnitOfMeasure";
import { SummaryLineList, SummaryLineRow } from "~/components/SummaryLineRow";
import { useCurrencyFormatter, useRouteData, useUser } from "~/hooks";
import { useItems } from "~/stores";
import { getPrivateUrl, path } from "~/utils/path";
import type {
  PurchaseOrderLine,
  SupplierQuote,
  SupplierQuoteLine,
  SupplierQuoteLinePrice
} from "../../types";

const LineItems = ({
  currencyCode,
  formatter,
  locale
}: {
  currencyCode: string;
  formatter: Intl.NumberFormat;
  locale: string;
}) => {
  const { t } = useLingui();
  const { company } = useUser();
  const { isPhone } = useViewport();
  const accounts = useAccounts();
  const { id } = useParams();
  if (!id) throw new Error("Could not find quote id");

  const [items] = useItems();
  const routeData = useRouteData<{
    quote: SupplierQuote;
    lines: SupplierQuoteLine[];
    prices: SupplierQuoteLinePrice[];
  }>(path.to.supplierQuote(id));

  const [openItems, setOpenItems] = useState<string[]>(
    routeData?.lines.map((line) => line.id!) ?? []
  );

  const pricingByLine = useMemo(
    () =>
      routeData?.lines?.reduce<Record<string, SupplierQuoteLinePrice[]>>(
        (acc, line) => {
          if (!line.id) {
            return acc;
          }
          acc[line.id!] =
            routeData?.prices?.filter(
              (p) => p.supplierQuoteLineId === line.id
            ) ?? [];
          return acc;
        },
        {}
      ) ?? {},
    [routeData?.lines, routeData?.prices]
  );

  const toggleOpen = (id: string) => {
    setOpenItems((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const shouldConvertCurrency =
    routeData?.quote.currencyCode !== company?.baseCurrencyCode;

  const rows = routeData?.lines?.map((line) => {
    const prices = pricingByLine[line.id!];

    const isGlAccount = line.supplierQuoteLineType === "G/L Account";
    const itemReadableId = isGlAccount
      ? line.description || "Indirect Expense"
      : getItemReadableId(items, line.itemId);
    const lineDescription = isGlAccount
      ? (accounts.find((a) => a.id === line.accountId)?.name ?? "G/L Account")
      : distinctItemText(itemReadableId, line.description);
    if (!line || !prices || !line.id) {
      return null;
    }

    const lineName = itemReadableId ?? "";
    const pricingOptions = (
      <AnimatePresence initial={false}>
        {openItems.includes(line.id) ? (
          <motion.div
            key="panel"
            id={`supplier-quote-line-details-${line.id}`}
            initial={{ opacity: 0, height: 0, marginTop: 0 }}
            animate={{ opacity: 1, height: "auto", marginTop: 16 }}
            exit={{ opacity: 0, height: 0, marginTop: 0 }}
            transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
            className="w-full overflow-hidden"
          >
            <LinePricingOptions
              formatter={formatter}
              line={line}
              options={pricingByLine[line.id!]}
              quoteCurrency={routeData?.quote.currencyCode ?? "USD"}
              quoteExchangeRate={routeData?.quote.exchangeRate ?? 1}
              shouldConvertCurrency={shouldConvertCurrency}
              locale={locale}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    );

    // Phones: a text row (no image or Edit link) that opens the prices.
    if (isPhone) {
      return (
        <div key={line.id} className="w-full">
          <SummaryLineRow
            expanded={openItems.includes(line.id)}
            onClick={() => toggleOpen(line.id!)}
            title={itemReadableId}
            value={null}
            trailing={
              <motion.span
                className="self-center text-muted-foreground"
                animate={{ rotate: openItems.includes(line.id) ? 90 : 0 }}
                transition={{ duration: 0.2 }}
              >
                <LuChevronRight className="size-4" />
              </motion.span>
            }
            description={lineDescription}
          />
          {pricingOptions}
        </div>
      );
    }

    return (
      <div key={line.id} className="py-6 w-full">
        <HStack spacing={4} className="items-start">
          {line.thumbnailPath ? (
            <img
              alt={itemReadableId!}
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
              <div className="flex items-center gap-x-4 justify-between flex-grow">
                <HStack spacing={2} className="min-w-0 flex-shrink">
                  <Heading className="truncate">{itemReadableId}</Heading>
                  <Button
                    asChild
                    variant="link"
                    size="sm"
                    className="text-muted-foreground flex-shrink-0"
                  >
                    <Link to={path.to.supplierQuoteLine(id, line.id!)}>
                      <Trans>Edit</Trans>
                    </Link>
                  </Button>
                </HStack>
                <HStack spacing={4}>
                  <motion.button
                    type="button"
                    aria-expanded={openItems.includes(line.id)}
                    aria-controls={
                      openItems.includes(line.id)
                        ? `supplier-quote-line-details-${line.id}`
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
              </div>
              {lineDescription && (
                <TruncatedTooltipText
                  className="text-muted-foreground text-sm truncate"
                  tooltip={lineDescription}
                >
                  {lineDescription}
                </TruncatedTooltipText>
              )}
            </div>
          </VStack>
        </HStack>

        {pricingOptions}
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

type LinePricingOptionsProps = {
  line: SupplierQuoteLine;
  options: SupplierQuoteLinePrice[];
  quoteCurrency: string;
  shouldConvertCurrency: boolean;
  quoteExchangeRate: number;
  locale: string;
  formatter: Intl.NumberFormat;
};

const LinePricingOptions = ({
  line,
  options,
  locale,
  formatter
}: LinePricingOptionsProps) => {
  const { id } = useParams();
  if (!id) throw new Error("Could not find quote id");
  const unitOfMeasures = useUnitOfMeasure();
  const rateFormatter = useCurrencyFormatter({ rate: true });

  return (
    <VStack spacing={4} className="w-full">
      <Table>
        <Thead>
          <Tr>
            <Th>Quantity</Th>
            <Th>Unit Price</Th>
            <Th>Shipping</Th>
            <Th>Tax</Th>
            <Th>Lead Time</Th>

            <Th className="text-right">Total</Th>
          </Tr>
        </Thead>
        <Tbody>
          {!Array.isArray(options) || options.length === 0 ? (
            <Tr>
              <Td colSpan={6} className="text-center py-8">
                No pricing options found
              </Td>
            </Tr>
          ) : (
            options.map(
              (option, index) =>
                (line?.quantity?.includes(option.quantity) ||
                  option.quantity === 0) && (
                  <Tr key={index}>
                    <Td>
                      <div className="flex items-center gap-x-2 justify-between">
                        <VStack spacing={0}>
                          <span>
                            {option.quantity}{" "}
                            {
                              unitOfMeasures.find(
                                (uom) =>
                                  uom.value === line.purchaseUnitOfMeasureCode
                              )?.label
                            }
                          </span>
                          {line.conversionFactor !== 1 && (
                            <span className="text-muted-foreground text-xs">
                              {option.quantity * (line.conversionFactor ?? 1)}{" "}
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
                      </div>
                    </Td>
                    <Td>
                      <VStack spacing={0}>
                        <MoneyText
                          value={option.unitPrice ?? 0}
                          formatter={rateFormatter}
                          rate
                        />
                        {line.conversionFactor !== 1 && (
                          <span className="text-muted-foreground text-xs">
                            <MoneyText
                              value={
                                (option.unitPrice ?? 0) /
                                (line.conversionFactor ?? 1)
                              }
                              formatter={rateFormatter}
                              rate
                            />
                          </span>
                        )}
                      </VStack>
                    </Td>

                    <Td>
                      <MoneyText
                        value={option.shippingCost ?? 0}
                        formatter={formatter}
                      />
                    </Td>
                    <Td>
                      <MoneyText
                        value={option.taxAmount ?? 0}
                        formatter={formatter}
                      />
                    </Td>

                    <Td>
                      {new Intl.NumberFormat(locale, {
                        style: "unit",
                        unit: "day"
                      }).format(option.leadTime)}
                    </Td>

                    {/* All three in base: supplierTaxAmount is in the
                        supplier's currency, taxAmount is its base value. */}
                    <Td className="text-right">
                      <MoneyText
                        value={
                          (option.unitPrice ?? 0) * option.quantity +
                          (option.shippingCost ?? 0) +
                          (option.taxAmount ?? 0)
                        }
                        formatter={formatter}
                      />
                    </Td>
                  </Tr>
                )
            )
          )}
        </Tbody>
      </Table>
    </VStack>
  );
};

const SupplierQuoteSummary = () => {
  const { id } = useParams();
  if (!id) throw new Error("Could not find quote id");
  const routeData = useRouteData<{
    quote: SupplierQuote;
    lines: SupplierQuoteLine[];
    prices: SupplierQuoteLinePrice[];
    purchaseOrderLines: PurchaseOrderLine[];
  }>(path.to.supplierQuote(id));

  const { locale } = useLocale();
  const formatter = useCurrencyFormatter();

  return (
    <Card>
      <CardHeader>
        <HStack className="justify-between items-center">
          <div className="flex flex-col gap-1">
            <CardTitle>{routeData?.quote.supplierQuoteId}</CardTitle>
          </div>
          <div className="flex flex-col gap-1 items-end">
            <SupplierAvatar supplierId={routeData?.quote.supplierId ?? null} />
            {routeData?.quote?.expirationDate && (
              <span className="text-xs text-muted-foreground tracking-tight">
                Expires{" "}
                <DateTime
                  value={routeData?.quote.expirationDate}
                  variant="date"
                />
              </span>
            )}
          </div>
        </HStack>
      </CardHeader>
      <CardContent>
        <LineItems
          currencyCode={routeData?.quote.currencyCode ?? "USD"}
          locale={locale}
          formatter={formatter}
        />
      </CardContent>
    </Card>
  );
};

export default SupplierQuoteSummary;
