// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import { getLogger } from "@carbon/logger";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Combobox,
  HStack,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  toastError,
  VStack
} from "@carbon/react";
import { INPUT_FORMAT } from "@carbon/utils/format";
import type { TaxPair } from "@carbon/utils/tax";
import {
  taxableBase,
  taxPairFromAmount,
  taxPairFromPercent
} from "@carbon/utils/tax";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router";
import EditableNumberCell from "~/components/EditableNumberCell";
import { Enumerable } from "~/components/Enumerable";
import {
  useIsReverseCharge,
  useTaxCodeRateOn
} from "~/components/Form/RecoverableTax";
import { useTaxCodes } from "~/components/Form/TaxCode";
import { useUnitOfMeasure } from "~/components/Form/UnitOfMeasure";
import Money from "~/components/Money";
import {
  useCurrencyDecimals,
  usePermissions,
  useRouteData,
  useUser,
  useOwnEdits,
  useSaveQueue
} from "~/hooks";
import type { LineTaxDecision } from "~/modules/accounting/accounting.utils";
import type {
  SupplierQuote,
  SupplierQuoteLine,
  SupplierQuoteLinePrice
} from "~/modules/purchasing/types";
import { path } from "~/utils/path";

const logger = getLogger("erp", "supplierquotelinepricing");

type PriceInsert =
  Database["public"]["Tables"]["supplierQuoteLinePrice"]["Insert"];
type PriceUpdate =
  Database["public"]["Tables"]["supplierQuoteLinePrice"]["Update"];

const SupplierQuoteLinePricing = ({
  line,
  pricesByQuantity,
  exchangeRate = 1
}: {
  line: SupplierQuoteLine;
  pricesByQuantity: Record<number, SupplierQuoteLinePrice>;
  exchangeRate?: number;
}) => {
  const { t } = useLingui();
  const permissions = usePermissions();

  const quantities = line.quantity ?? [1];

  const { id, lineId } = useParams();
  if (!id) throw new Error("Could not find id");
  if (!lineId) throw new Error("Could not find lineId");

  // Consolidated state for all editable fields
  const [editableFields, setEditableFields] = useState({
    prices: pricesByQuantity
  });

  // The page's prices can be older than one typed here.
  const { keep: keepEdit, merge: mergeLoaded } =
    useOwnEdits<SupplierQuoteLinePrice>(lineId);
  useEffect(() => {
    setEditableFields((prev) => ({
      ...prev,
      prices: mergeLoaded(pricesByQuantity)
    }));
  }, [pricesByQuantity, mergeLoaded]);

  const routeData = useRouteData<{
    quote: SupplierQuote;
    presentationCurrency: { decimalPlaces: number } | null;
    resolvedTax: LineTaxDecision | null;
    taxDate: string;
  }>(path.to.supplierQuote(id));
  // A new break takes the supplier's tax code, else its bare percent.
  const defaultTaxCodeId = routeData?.resolvedTax?.taxCodeId ?? null;
  const defaultTaxPercent = round(routeData?.resolvedTax?.taxPercent ?? 0);
  const taxCodeOptions = useTaxCodes();
  const taxCodeRateOn = useTaxCodeRateOn(
    routeData?.taxDate ?? routeData?.quote?.quotedDate ?? ""
  );
  const isReverseCharge = useIsReverseCharge();
  const isEditable =
    permissions.has(Permissions.Purchasing.SupplierQuotes.Edit) &&
    ["Draft"].includes(routeData?.quote?.status ?? "");

  const { carbon } = useCarbon();
  const { save, isSaving } = useSaveQueue();
  const { id: userId, company } = useUser();
  const baseCurrency = company?.baseCurrencyCode ?? "USD";
  // The loader's currency row first — correct on first paint; the hook covers
  // the case where it isn't loaded, and carries the one documented fallback.
  const quoteCurrency = routeData?.quote?.currencyCode ?? baseCurrency;
  const configuredDecimals = useCurrencyDecimals(quoteCurrency);
  const currencyDecimals =
    routeData?.presentationCurrency?.decimalPlaces ?? configuredDecimals;

  /** One writer for every price-break field. The optimistic patch, the
   *  insert-or-update branch and the rollback are identical whichever field
   *  moved, so they live here once; callers say WHAT changed, not how to save
   *  it. */
  const onUpdateFields = useCallback(
    async (quantity: number, patch: PriceUpdate) => {
      const hasPrice = !!editableFields.prices[quantity];

      const oldPrices = { ...editableFields.prices };
      const newPrices = { ...oldPrices };
      // The new break's own columns: the database computes the rest (the
      // extended price, the converted amounts) and refuses a value for them.
      const created: PriceInsert = {
        supplierQuoteId: id,
        supplierQuoteLineId: lineId,
        quantity,
        leadTime: 0,
        exchangeRate: exchangeRate ?? 1,
        supplierUnitPrice: 0,
        supplierShippingCost: 0,
        supplierTaxAmount: 0,
        taxCodeId: defaultTaxCodeId,
        taxPercent: defaultTaxPercent,
        createdBy: userId,
        ...patch,
        companyId: company.id
      };
      if (!hasPrice) {
        newPrices[quantity] = created as unknown as SupplierQuoteLinePrice;
      }
      newPrices[quantity] = { ...newPrices[quantity], ...patch };
      // A supplier charges no tax on a reverse charge; posting refuses it.
      if (
        isReverseCharge(newPrices[quantity].taxCodeId) &&
        (newPrices[quantity].supplierTaxAmount ?? 0) !== 0
      ) {
        toastError(
          t`This price break has a Reverse Charge tax code. A supplier charges no tax on a reverse charge, so its tax amount must be 0.`
        );
        return;
      }
      if (!hasPrice && !("supplierTaxAmount" in patch)) {
        // The new break's amount follows its rate, so the pair agrees.
        const created = newPrices[quantity];
        newPrices[quantity] = {
          ...created,
          supplierTaxAmount: taxPairFromPercent(
            taxableBase(
              created.supplierUnitPrice ?? 0,
              quantity,
              created.supplierShippingCost ?? 0
            ),
            created.taxPercent ?? 0,
            currencyDecimals
          ).amount
        };
      }

      setEditableFields((prev) => ({
        ...prev,
        prices: newPrices
      }));
      keepEdit(quantity, newPrices[quantity]);

      if (hasPrice) {
        const update = await save(async () =>
          carbon
            ?.from("supplierQuoteLinePrice")
            .update({
              ...patch,
              supplierQuoteLineId: lineId,
              quantity,
              updatedBy: userId
            })
            .eq("supplierQuoteLineId", lineId)
            .eq("quantity", quantity)
        );

        if (update?.error) {
          logger.error("Failed to update a supplier quote line price", {
            lineId,
            quantity,
            error: update.error
          });
          toastError(t`Failed to update supplier quote line`, update.error);
          keepEdit(quantity, oldPrices[quantity]);
          setEditableFields((prev) => ({ ...prev, prices: oldPrices }));
        }
      } else {
        const insert = await save(async () =>
          carbon?.from("supplierQuoteLinePrice").insert({
            ...created,
            supplierTaxAmount: newPrices[quantity].supplierTaxAmount,
            supplierQuoteLineId: lineId,
            quantity
          })
        );

        if (insert?.error) {
          logger.error("Failed to insert a supplier quote line price", {
            lineId,
            quantity,
            error: insert.error
          });
          toastError(t`Failed to insert supplier quote line`, insert.error);
          keepEdit(quantity, undefined);
          setEditableFields((prev) => ({ ...prev, prices: oldPrices }));
        }
      }
    },
    [
      editableFields.prices,
      id,
      lineId,
      exchangeRate,
      userId,
      company.id,
      carbon,
      save,
      keepEdit,
      t,
      defaultTaxCodeId,
      defaultTaxPercent,
      currencyDecimals,
      isReverseCharge
    ]
  );

  const onUpdatePrice = useCallback(
    (
      key:
        | "leadTime"
        | "supplierUnitPrice"
        | "supplierShippingCost"
        | "supplierTaxAmount",
      quantity: number,
      value: number
    ) => onUpdateFields(quantity, { [key]: value }),
    [onUpdateFields]
  );

  // The tax value pair: any edit writes BOTH the rate and the amount.
  // NOTE: unlike the line forms, editing unit price or shipping here does NOT
  // re-derive the amount for that break. That divergence is deliberate and
  // predates this refactor — closing it is a product decision, not a cleanup.
  const onUpdateTaxPair = useCallback(
    (quantity: number, pair: TaxPair) =>
      onUpdateFields(quantity, {
        taxPercent: pair.percent,
        supplierTaxAmount: pair.amount
      }),
    [onUpdateFields]
  );

  // Picking a code sets the break's rate, and the amount follows it.
  // Clearing it keeps the rate.
  const onUpdateTaxCode = useCallback(
    (quantity: number, taxCodeId: string) => {
      if (!taxCodeId) {
        onUpdateFields(quantity, { taxCodeId: null });
        return;
      }
      const price = editableFields.prices[quantity];
      const rate =
        taxCodeRateOn(taxCodeId) ??
        round(
          taxCodeOptions.find((option) => option.value === taxCodeId)?.rate ?? 0
        );
      const pair = taxPairFromPercent(
        taxableBase(
          price?.supplierUnitPrice ?? 0,
          quantity,
          price?.supplierShippingCost ?? 0
        ),
        rate,
        currencyDecimals
      );
      onUpdateFields(quantity, {
        taxCodeId,
        taxPercent: pair.percent,
        supplierTaxAmount: pair.amount
      });
    },
    [
      editableFields.prices,
      onUpdateFields,
      taxCodeRateOn,
      taxCodeOptions,
      currencyDecimals
    ]
  );

  const unitOfMeasures = useUnitOfMeasure();

  return (
    <Card aria-busy={isSaving || undefined}>
      <CardHeader>
        <CardTitle>
          <Trans>Prices</Trans>
        </CardTitle>
      </CardHeader>

      <CardContent>
        <Table>
          <Thead>
            <Tr>
              <Th className="w-[300px]" />
              {quantities.map((quantity) => (
                <Th key={quantity.toString()}>{quantity}</Th>
              ))}
            </Tr>
          </Thead>
          <Tbody>
            <Tr>
              <Td className="border-r border-border group-hover:bg-muted/50">
                <HStack className="w-full justify-between ">
                  <span>Lead Time</span>
                </HStack>
              </Td>
              {quantities.map((quantity) => {
                const leadTime = editableFields.prices[quantity]?.leadTime ?? 0;
                return (
                  <Td
                    key={quantity.toString()}
                    className="group-hover:bg-muted/50"
                  >
                    <EditableNumberCell
                      aria-label={t`Lead time for quantity ${quantity}`}
                      value={leadTime}
                      formatOptions={{
                        style: "unit",
                        unit: "day",
                        unitDisplay: "long"
                      }}
                      minValue={0}
                      isEditable={isEditable}
                      onChange={(value) =>
                        onUpdatePrice("leadTime", quantity, value)
                      }
                    />
                  </Td>
                );
              })}
            </Tr>

            <Tr>
              <Td className="border-r border-border">
                <HStack className="w-full justify-between ">
                  <span>Supplier Unit Price</span>

                  <Enumerable
                    value={
                      unitOfMeasures.find(
                        (uom) => uom.value === line.purchaseUnitOfMeasureCode
                      )?.label ?? null
                    }
                  />
                </HStack>
              </Td>
              {quantities.map((quantity) => {
                const price =
                  editableFields.prices[quantity]?.supplierUnitPrice ?? 0;
                return (
                  <Td key={quantity.toString()}>
                    <EditableNumberCell
                      aria-label={t`Unit price for quantity ${quantity}`}
                      value={price}
                      formatOptions={INPUT_FORMAT.rate(
                        quoteCurrency,
                        currencyDecimals
                      )}
                      minValue={0}
                      isEditable={isEditable}
                      onChange={(value) =>
                        onUpdatePrice("supplierUnitPrice", quantity, value)
                      }
                    />
                  </Td>
                );
              })}
            </Tr>

            <Tr className="[&>td]:bg-muted/60">
              <Td className="border-r border-border group-hover:bg-muted/50">
                <HStack className="w-full justify-between ">
                  <span>Unit Price</span>
                  <Enumerable
                    value={
                      unitOfMeasures.find(
                        (uom) => uom.value === line.inventoryUnitOfMeasureCode
                      )?.label ?? null
                    }
                  />
                </HStack>
              </Td>
              {quantities.map((quantity, index) => {
                const price = editableFields.prices[quantity]?.unitPrice ?? 0;
                return (
                  <Td key={index} className="group-hover:bg-muted/50">
                    <VStack spacing={0}>
                      <span>
                        <Money
                          value={price / (line.conversionFactor ?? 1)}
                          currency={baseCurrency}
                          rate
                        />
                      </span>
                    </VStack>
                  </Td>
                );
              })}
            </Tr>

            <Tr>
              <Td className="border-r border-border">
                <HStack className="w-full justify-between ">
                  <span>Shipping Cost</span>
                </HStack>
              </Td>
              {quantities.map((quantity) => {
                const shippingCost =
                  editableFields.prices[quantity]?.supplierShippingCost ?? 0;
                return (
                  <Td key={quantity.toString()}>
                    <EditableNumberCell
                      aria-label={t`Shipping cost for quantity ${quantity}`}
                      value={shippingCost}
                      formatOptions={INPUT_FORMAT.money(
                        quoteCurrency,
                        currencyDecimals
                      )}
                      minValue={0}
                      isEditable={isEditable}
                      onChange={(value) =>
                        onUpdatePrice("supplierShippingCost", quantity, value)
                      }
                    />
                  </Td>
                );
              })}
            </Tr>

            <Tr>
              <Td className="border-r border-border group-hover:bg-muted/50">
                <HStack className="w-full justify-between ">
                  <span>
                    <Trans>Tax Code</Trans>
                  </span>
                </HStack>
              </Td>
              {quantities.map((quantity, index) => (
                <Td key={index} className="group-hover:bg-muted/50">
                  <Combobox
                    size="sm"
                    options={taxCodeOptions}
                    value={editableFields.prices[quantity]?.taxCodeId ?? ""}
                    isClearable
                    isReadOnly={!isEditable}
                    placeholder={t`None`}
                    onChange={(taxCodeId) =>
                      onUpdateTaxCode(quantity, taxCodeId)
                    }
                  />
                </Td>
              ))}
            </Tr>

            <Tr>
              <Td className="border-r border-border group-hover:bg-muted/50">
                <HStack className="w-full justify-between ">
                  <span>Tax Amount</span>
                </HStack>
              </Td>
              {quantities.map((quantity, index) => {
                const price = editableFields.prices[quantity];
                const taxAmount = price?.supplierTaxAmount ?? 0;
                const taxPercent = price?.taxPercent ?? 0;
                const breakSubtotal = taxableBase(
                  price?.supplierUnitPrice ?? 0,
                  quantity,
                  price?.supplierShippingCost ?? 0
                );
                return (
                  <Td key={index} className="group-hover:bg-muted/50">
                    <EditableNumberCell
                      aria-label={t`Tax amount for quantity ${quantity}`}
                      value={taxAmount}
                      formatOptions={INPUT_FORMAT.money(
                        quoteCurrency,
                        currencyDecimals
                      )}
                      minValue={0}
                      isEditable={isEditable}
                      onChange={(value) =>
                        // Two-way: an amount edit restates the rate for this
                        // break, so the stored pair stays consistent
                        onUpdateTaxPair(
                          quantity,
                          taxPairFromAmount(breakSubtotal, value, taxPercent)
                        )
                      }
                    />
                  </Td>
                );
              })}
            </Tr>

            <Tr>
              <Td className="border-r border-border group-hover:bg-muted/50">
                <HStack className="w-full justify-between ">
                  <span>Tax Percent</span>
                </HStack>
              </Td>
              {quantities.map((quantity, index) => {
                const price = editableFields.prices[quantity];
                const taxPercent = price?.taxPercent ?? 0;
                const breakSubtotal = taxableBase(
                  price?.supplierUnitPrice ?? 0,
                  quantity,
                  price?.supplierShippingCost ?? 0
                );
                return (
                  <Td key={index} className="group-hover:bg-muted/50">
                    <EditableNumberCell
                      aria-label={t`Tax percent for quantity ${quantity}`}
                      value={taxPercent}
                      formatOptions={INPUT_FORMAT.percent}
                      minValue={0}
                      maxValue={1}
                      isEditable={isEditable}
                      onChange={(value) =>
                        onUpdateTaxPair(
                          quantity,
                          taxPairFromPercent(
                            breakSubtotal,
                            value,
                            currencyDecimals
                          )
                        )
                      }
                    />
                  </Td>
                );
              })}
            </Tr>
            <Tr className="font-bold [&>td]:bg-muted/60">
              <Td className="border-r border-border group-hover:bg-muted/50">
                <HStack className="w-full justify-between ">
                  <span>Supplier Total Price</span>
                </HStack>
              </Td>
              {quantities.map((quantity, index) => {
                const subtotal =
                  (editableFields.prices[quantity]?.supplierUnitPrice ?? 0) *
                    quantity +
                  (editableFields.prices[quantity]?.supplierShippingCost ?? 0);
                const tax =
                  editableFields.prices[quantity]?.supplierTaxAmount ?? 0;
                const price = subtotal + tax;

                return (
                  <Td key={index} className="group-hover:bg-muted/50">
                    <VStack spacing={0}>
                      <span>
                        <Money value={price} currency={quoteCurrency} />
                      </span>
                    </VStack>
                  </Td>
                );
              })}
            </Tr>
            {quoteCurrency !== baseCurrency && (
              <>
                <Tr className="[&>td]:bg-muted/60">
                  <Td className="border-r border-border group-hover:bg-muted/50">
                    <HStack className="w-full justify-between ">
                      <span>Exchange Rate</span>
                    </HStack>
                  </Td>
                  {quantities.map((quantity, index) => {
                    const rate =
                      editableFields.prices[quantity]?.exchangeRate ??
                      exchangeRate ??
                      1;
                    return (
                      <Td key={index} className="group-hover:bg-muted/50">
                        <VStack spacing={0}>
                          <span>{rate ?? 1}</span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
                <Tr className="font-bold [&>td]:bg-muted/60">
                  <Td className="border-r border-border group-hover:bg-muted/50">
                    <HStack className="w-full justify-between ">
                      <span>Total Price</span>
                    </HStack>
                  </Td>
                  {quantities.map((quantity, index) => {
                    const subtotal =
                      ((editableFields.prices[quantity]?.supplierUnitPrice ??
                        0) *
                        quantity +
                        (editableFields.prices[quantity]
                          ?.supplierShippingCost ?? 0)) /
                      (editableFields.prices[quantity]?.exchangeRate ?? 1);
                    const tax =
                      (editableFields.prices[quantity]?.supplierTaxAmount ??
                        0) /
                      (editableFields.prices[quantity]?.exchangeRate ?? 1);
                    const price = subtotal + tax;

                    return (
                      <Td key={index} className="group-hover:bg-muted/50">
                        <VStack spacing={0}>
                          <span>
                            <Money value={price} currency={baseCurrency} />
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
              </>
            )}
          </Tbody>
        </Table>
      </CardContent>
    </Card>
  );
};

export default SupplierQuoteLinePricing;
