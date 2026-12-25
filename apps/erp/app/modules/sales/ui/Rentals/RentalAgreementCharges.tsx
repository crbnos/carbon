// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  HStack,
  IconButton,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuPlus, LuTrash } from "react-icons/lu";
import { DateTime } from "~/components";
import { ConfirmDelete } from "~/components/Modals";
import Money from "~/components/Money";
import {
  useCompanyToday,
  useDrawerItem,
  usePercentFormatter,
  usePermissions,
  useBaseCurrency
} from "~/hooks";
import SalesInvoiceLink from "~/modules/invoicing/ui/SalesInvoice/SalesInvoiceLink";
import { path } from "~/utils/path";
import RentalAgreementChargeForm from "./RentalAgreementChargeForm";
import type {
  RentalAgreement,
  RentalAgreementCharge,
  RentalAgreementLine,
  RentalInvoiceLinks
} from "./types";
import { rentalUnitLabel } from "./useRentalLineActions";

type RentalAgreementChargesProps = {
  rentalAgreement: RentalAgreement;
  charges: RentalAgreementCharge[];
  lines: RentalAgreementLine[];
  invoiceLinks: RentalInvoiceLinks;
  /** On a unit's page: only that unit's charges, and new ones are for it. */
  lineId?: string;
};

const RentalAgreementCharges = ({
  rentalAgreement,
  charges: allCharges,
  lines,
  invoiceLinks,
  lineId
}: RentalAgreementChargesProps) => {
  const baseCurrency = useBaseCurrency();
  const { t } = useLingui();
  const permissions = usePermissions();
  const percentFormatter = usePercentFormatter();
  const companyToday = useCompanyToday();
  const {
    item: deleting,
    isOpen: isDeleting,
    open: openDelete,
    close: closeDelete
  } = useDrawerItem<RentalAgreementCharge>();
  const [adding, setAdding] = useState(false);

  const charges = lineId
    ? allCharges.filter((charge) => charge.rentalAgreementLineId === lineId)
    : allCharges;
  const hasLines = lines.length > 0;
  const lineOptions = lines.map((line) => ({
    value: line.id,
    label: rentalUnitLabel(line) || line.id
  }));

  const id = rentalAgreement.id!;
  const isOpen =
    rentalAgreement.status === "Draft" || rentalAgreement.status === "Active";

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <Trans>Charges</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {charges.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <Trans>
                No charges. Mileage, damage, delivery or cleaning charges ride
                the next invoice.
              </Trans>
            </p>
          ) : (
            <Table>
              <Thead>
                <Tr>
                  <Th>
                    <Trans>Date</Trans>
                  </Th>
                  <Th>
                    <Trans>Description</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>Amount</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>Tax</Trans>
                  </Th>
                  <Th>
                    <Trans>Invoice</Trans>
                  </Th>
                  <Th />
                </Tr>
              </Thead>
              <Tbody>
                {charges.map((charge) => {
                  const invoice = charge.salesInvoiceLineId
                    ? invoiceLinks[charge.salesInvoiceLineId]
                    : undefined;
                  const unitId =
                    charge.rentalAgreementLine?.fixedAsset?.fixedAssetId;
                  return (
                    <Tr key={charge.id} className="whitespace-nowrap">
                      <Td>
                        <DateTime value={charge.chargeDate} variant="date" />
                      </Td>
                      <Td className="max-w-96">
                        <HStack spacing={2} className="min-w-0">
                          <span className="truncate" title={charge.description}>
                            {charge.description}
                          </span>
                          {unitId && (
                            <span className="shrink-0 text-xs text-muted-foreground">
                              {unitId}
                            </span>
                          )}
                          {charge.invoiceSeparately && (
                            <Badge variant="secondary" className="shrink-0">
                              <Trans>Invoiced separately</Trans>
                            </Badge>
                          )}
                        </HStack>
                      </Td>
                      <Td className="text-right">
                        <Money
                          value={charge.amount}
                          currency={
                            rentalAgreement.currencyCode ?? baseCurrency
                          }
                        />
                      </Td>
                      <Td className="text-right tabular-nums">
                        {percentFormatter.format(Number(charge.taxPercent))}
                      </Td>
                      <Td>
                        {invoice ? (
                          <SalesInvoiceLink invoice={invoice} />
                        ) : charge.salesInvoiceLineId ? (
                          <Trans>Invoiced</Trans>
                        ) : (
                          <span className="text-muted-foreground">
                            <Trans>Unbilled</Trans>
                          </span>
                        )}
                      </Td>
                      <Td className="text-right">
                        {isOpen && !charge.salesInvoiceLineId && (
                          <IconButton
                            aria-label={t`Delete charge`}
                            icon={<LuTrash />}
                            variant="ghost"
                            size="sm"
                            isDisabled={
                              !permissions.has(
                                Permissions.Sales.RentalAgreements.Full
                              )
                            }
                            onClick={() => openDelete(charge)}
                          />
                        )}
                      </Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
          )}
        </CardContent>
        {isOpen && (
          <CardFooter>
            <Button
              variant="secondary"
              leftIcon={<LuPlus />}
              isDisabled={
                !hasLines ||
                !permissions.has(Permissions.Sales.RentalAgreements.Create)
              }
              onClick={() => setAdding(true)}
            >
              <Trans>Add Charge</Trans>
            </Button>
          </CardFooter>
        )}
      </Card>

      <RentalAgreementChargeForm
        open={adding}
        action={path.to.newRentalAgreementCharge(id)}
        initialValues={{
          rentalAgreementLineId:
            lineId ?? (lines.length === 1 ? lines[0].id : ""),
          chargeDate: companyToday,
          description: "",
          amount: 0,
          taxPercent: rentalAgreement.taxPercent ?? 0,
          taxCodeId: rentalAgreement.taxCodeId ?? undefined,
          invoiceSeparately: false
        }}
        currencyCode={rentalAgreement.currencyCode ?? ""}
        lineOptions={lineOptions}
        onClose={() => setAdding(false)}
      />

      {deleting && (
        <ConfirmDelete
          action={path.to.deleteRentalAgreementCharge(id, deleting.id)}
          isOpen={isDeleting}
          name={deleting.description}
          text={t`Are you sure you want to delete the charge "${deleting.description}"?`}
          onCancel={closeDelete}
          onSubmit={closeDelete}
        />
      )}
    </>
  );
};

export default RentalAgreementCharges;
