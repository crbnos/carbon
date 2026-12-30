// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  DatePicker,
  FormControl,
  FormHelperText,
  FormLabel,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { formatDate } from "@carbon/utils/date";
import type { CalendarDate } from "@internationalized/date";
import { parseDate } from "@internationalized/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { useId, useState } from "react";
import {
  isDeliveryAfterDueBy,
  isOpenGoodsLine
} from "~/modules/sales/sales.utils";
import type { SalesOrder, SalesOrderLine } from "~/modules/sales/types";
import { useSalesOrder } from "./useSalesOrder";

type ShipDueByModalProps = {
  open: boolean;
  salesOrder: Pick<SalesOrder, "id" | "salesOrderId">;
  /** The loader's default (`shipDueBy`), `YYYY-MM-DD`. */
  defaultDueBy: string | null;
  /** The order's lines: the dialog counts the deliveries a date takes. */
  lines: Pick<
    SalesOrderLine,
    | "deliveryScheduleId"
    | "promisedDate"
    | "saleQuantity"
    | "quantitySent"
    | "salesOrderLineType"
    | "sentComplete"
  >[];
  onClose: () => void;
};

/**
 * Ships a scheduled sales order: the shipment holds only the deliveries due by
 * the chosen date. The server applies the same rule and its own default when
 * no date is sent, so this only picks the date.
 */
const ShipDueByModal = ({ open, onClose, ...props }: ShipDueByModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) onClose();
    }}
  >
    <ModalContent>
      <ShipDueByBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

const ShipDueByBody = ({
  salesOrder,
  defaultDueBy,
  lines,
  onClose
}: Omit<ShipDueByModalProps, "open">) => {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { ship } = useSalesOrder();
  const fieldId = useId();
  const [dueBy, setDueBy] = useState<CalendarDate | null>(() =>
    defaultDueBy ? parseDate(defaultDueBy) : null
  );

  // The server's rules (`sales.utils`): goods lines with quantity left, and
  // fixed assets not yet sent, which ship whatever the date.
  const openLines = lines.filter(
    (line) =>
      isOpenGoodsLine(line) ||
      (line.salesOrderLineType === "Fixed Asset" &&
        !line.sentComplete &&
        (line.saleQuantity ?? 0) > (line.quantitySent ?? 0))
  );
  const openDeliveries = openLines.filter((line) => line.deliveryScheduleId);
  const othersCount = openLines.length - openDeliveries.length;
  const othersOpen = othersCount > 0;
  const dueByText = dueBy?.toString() ?? null;
  const laterDeliveries = openDeliveries.filter((line) =>
    isDeliveryAfterDueBy(line, dueByText)
  );
  const dueCount = openDeliveries.length - laterDeliveries.length;
  const nextDate = laterDeliveries
    .map((line) => line.promisedDate!.slice(0, 10))
    .sort()[0];
  const nextDateText = nextDate ? formatDate(nextDate, undefined, locale) : "";

  return (
    <>
      <ModalHeader>
        <ModalTitle>{t`Ship ${salesOrder.salesOrderId}`}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <FormControl id={fieldId} data-testid={getTestId("field", "dueBy")}>
          <FormLabel>
            <Trans>Ship deliveries due by</Trans>
          </FormLabel>
          <DatePicker
            aria-label={t`Ship deliveries due by`}
            closeOnSelect
            value={dueBy}
            onChange={setDueBy}
          />
          <FormHelperText>
            <Trans>
              Deliveries due later stay on the order. Past-due deliveries are
              always included. A Make to Order line ships what its jobs have
              finished.
            </Trans>
          </FormHelperText>
        </FormControl>
        {dueBy && (
          <p className="mt-4 text-sm tabular-nums">
            <Plural
              value={dueCount}
              _0="No delivery is due by this date."
              one="# delivery is due."
              other="# deliveries are due."
            />{" "}
            {nextDate && <Trans>The next is due on {nextDateText}.</Trans>}
            {othersOpen && (
              <>
                {" "}
                <Plural
                  value={othersCount}
                  one="# other line is open, whatever its date."
                  other="# other lines are open, whatever their date."
                />
              </>
            )}
          </p>
        )}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          data-testid={getTestId("action", "submit")}
          isDisabled={!dueBy || (dueCount === 0 && !othersOpen)}
          onClick={() => {
            if (!dueBy) return;
            ship(salesOrder, dueBy.toString());
            onClose();
          }}
        >
          <Trans>Ship</Trans>
        </Button>
      </ModalFooter>
    </>
  );
};

export default ShipDueByModal;
