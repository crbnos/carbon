// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  Button,
  cn,
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  NumberDecrementStepper,
  NumberField,
  NumberIncrementStepper,
  NumberInput,
  NumberInputGroup,
  useDebounce
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { invoiceAutomationPosts } from "@carbon/utils/rental-invoice-plan";
import { parseDate } from "@internationalized/date";
import { SelectOrdinal, Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { LuFilePen, LuMinus, LuPlus, LuTriangleAlert } from "react-icons/lu";
import { useSpinDelay } from "spin-delay";
import { useDocumentEditModal } from "~/components/DocumentEditModal";
import { Hidden, Submit } from "~/components/Form";
import Money from "~/components/Money";
import PdfPreview from "~/components/PdfPreview";
import SegmentedControl from "~/components/SegmentedControl";
import { useBaseCurrency, useCompanyToday } from "~/hooks";
import { isAutomateDayHere } from "~/modules/invoicing/invoicing.utils";
import {
  RENTAL_EARLY_INVOICE_MAX_PERIODS,
  rentalEarlyInvoiceValidator
} from "~/modules/sales/sales.models";
import type { loader } from "~/routes/api+/rental-agreement.$id.invoice-preview";
import { path } from "~/utils/path";
import type { RentalAgreement } from "./types";

// A preview still loading after this long dims, as the delivery date check
// does, so a fast answer never flickers.
const SPINNER_DELAY_MS = 300;
// Stepping through N renders one PDF, for where the stepping stops.
const PDF_DEBOUNCE_MS = 400;
// − and + sit inside the field's border, full height, square.
const STEPPER_BUTTON =
  "w-9 flex-none rounded-none border-0 text-muted-foreground hover:bg-muted hover:text-foreground max-md:w-11";

type Outcome = "Draft" | "Schedule";

type RentalInvoiceModalProps = {
  open: boolean;
  onClose: () => void;
  rentalAgreement: RentalAgreement;
  /** 1 when a Pending period is left, else 0 (the due charges alone). */
  initialPeriods: number;
};

/** Invoice the next N periods of an Active agreement as one invoice: a draft
 *  a person posts, or scheduled for the daily run to post on its due date.
 *  The body sits inside `ModalContent`, so it starts over on each open. */
export default function RentalInvoiceModal({
  open,
  onClose,
  ...props
}: RentalInvoiceModalProps) {
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()}>
      <ModalOverlay />
      <ModalContent
        size="xxlarge"
        className="flex h-[min(88dvh,860px)] max-w-6xl flex-col gap-0 overflow-hidden p-0"
      >
        <RentalInvoiceBody {...props} onClose={onClose} />
      </ModalContent>
    </Modal>
  );
}

function RentalInvoiceBody({
  rentalAgreement,
  initialPeriods,
  onClose
}: Omit<RentalInvoiceModalProps, "open">) {
  const baseCurrency = useBaseCurrency();
  const today = useCompanyToday();
  const { t } = useLingui();
  const id = rentalAgreement.id!;
  const readableId = rentalAgreement.rentalAgreementId ?? "";
  const currency = rentalAgreement.currencyCode ?? baseCurrency;
  const [periods, setPeriods] = useState(initialPeriods);
  const [pdfPeriods, setPdfPeriods] = useState(initialPeriods);
  const showPdfFor = useDebounce(setPdfPeriods, PDF_DEBOUNCE_MS);
  const choosePeriods = (n: number) => {
    setPeriods(n);
    showPdfFor(n);
  };
  // Bumped when the template editor closes: the PDF reloads with its edits.
  const [templateVersion, setTemplateVersion] = useState(0);
  const template = useDocumentEditModal("rentalAgreementInvoice", id, () =>
    setTemplateVersion((v) => v + 1)
  );

  // A read keyed by its URL: a new N loads a new preview, and the last one
  // stays on screen while it loads.
  const preview = useLoaderQuery<typeof loader>(
    path.to.api.rentalAgreementInvoicePreview(id, periods),
    { keepPreviousData: true }
  );
  // The shown preview may be for an earlier N; Create waits until it is for
  // this N, so the posted N and fromPeriodStart are the ones on screen.
  const isUpdating = preview.isFetching || preview.isPlaceholderData;
  const showSpinner = useSpinDelay(isUpdating, { delay: SPINNER_DELAY_MS });
  const invoice = preview.data?.data ?? null;
  const errorMessage = preview.data?.error?.message;
  // Null on an open-ended agreement, which bills at most 12 periods ahead.
  const remainingPeriods = invoice?.remainingPeriods;

  // The run posts it only under a mode that posts, and only without a hold.
  const canSchedule = !!invoice?.postsOn;
  const [chosen, setChosen] = useState<Outcome>("Schedule");
  const outcome: Outcome = canSchedule ? chosen : "Draft";

  const pdfSrc = `${path.to.file.rentalInvoicePreview(id, pdfPeriods)}&v=${templateVersion}`;

  return (
    <>
      <ValidatedForm
        validator={rentalEarlyInvoiceValidator}
        method="post"
        action={path.to.rentalAgreementInvoice(id)}
        defaultValues={{ periods: initialPeriods, schedule: true }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <ModalHeader className="border-b border-border px-6 py-4">
          <ModalTitle>
            <Trans>Invoice {readableId}</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>One invoice for the next periods of every unit.</Trans>
          </ModalDescription>
        </ModalHeader>
        <Hidden
          name="fromPeriodStart"
          value={invoice?.firstPeriodStart ?? ""}
        />
        <Hidden name="schedule" value={String(outcome === "Schedule")} />
        <Hidden name="periods" value={String(periods)} />
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[320px_1fr]">
          <aside className="flex min-h-0 flex-col gap-6 overflow-y-auto border-border p-6 md:border-r">
            <Field label={t`Periods`}>
              <div className="flex items-center gap-2">
                <NumberField
                  aria-label={t`Periods to invoice`}
                  value={periods}
                  onChange={(value) => {
                    if (!Number.isNaN(value)) choosePeriods(value);
                  }}
                  minValue={initialPeriods === 0 ? 0 : 1}
                  maxValue={
                    remainingPeriods ?? RENTAL_EARLY_INVOICE_MAX_PERIODS
                  }
                  className="w-auto"
                >
                  <NumberInputGroup className="flex h-10 w-32 items-stretch overflow-hidden rounded-md border border-input shadow-xs transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 max-md:h-11">
                    <NumberDecrementStepper className={STEPPER_BUTTON}>
                      <LuMinus className="size-3.5" />
                    </NumberDecrementStepper>
                    <NumberInput
                      borderless
                      className="h-full min-w-0 flex-1 px-0 text-center tabular-nums shadow-none focus-visible:ring-0"
                    />
                    <NumberIncrementStepper className={STEPPER_BUTTON}>
                      <LuPlus className="size-3.5" />
                    </NumberIncrementStepper>
                  </NumberInputGroup>
                </NumberField>
                {typeof remainingPeriods === "number" &&
                  periods !== remainingPeriods && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => choosePeriods(remainingPeriods)}
                    >
                      <Trans>All {remainingPeriods}</Trans>
                    </Button>
                  )}
              </div>
              <Hint>
                {periods === 0 ? (
                  <Trans>
                    No billing periods are left. Only what is due is drafted.
                  </Trans>
                ) : (
                  <PeriodLength
                    billingCycle={rentalAgreement.billingCycle}
                    startDate={rentalAgreement.startDate}
                  />
                )}
              </Hint>
            </Field>

            <Field label={t`When`}>
              <SegmentedControl<Outcome>
                aria-label={t`When it posts`}
                value={outcome}
                onChange={setChosen}
                options={[
                  { value: "Draft", label: t`Draft` },
                  {
                    value: "Schedule",
                    label: t`Schedule`,
                    disabled: !canSchedule
                  }
                ]}
              />
              <Hint>
                <OutcomeText
                  outcome={outcome}
                  postsOn={invoice?.postsOn ?? null}
                  holdReason={invoice?.holdReason ?? null}
                  modePosts={invoiceAutomationPosts(
                    rentalAgreement.effectiveInvoiceAutomation
                  )}
                  today={today}
                />
              </Hint>
            </Field>

            {errorMessage ? (
              <Alert variant="destructive">
                <LuTriangleAlert />
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            ) : (
              invoice && (
                <dl
                  aria-busy={isUpdating}
                  className={cn(
                    "grid grid-cols-[1fr_auto] gap-y-1.5 border-t border-border pt-4 text-sm tabular-nums transition-opacity duration-150",
                    showSpinner && "opacity-50"
                  )}
                >
                  <dt className="text-muted-foreground">
                    <Trans>Subtotal</Trans>
                  </dt>
                  <dd className="text-right">
                    <Money value={invoice.subtotal} currency={currency} />
                  </dd>
                  <dt className="text-muted-foreground">
                    <Trans>Tax</Trans>
                  </dt>
                  <dd className="text-right">
                    <Money value={invoice.totalTax} currency={currency} />
                  </dd>
                  <dt className="font-medium">
                    <Trans>Total</Trans>
                  </dt>
                  <dd className="text-right font-medium">
                    <Money value={invoice.totalAmount} currency={currency} />
                  </dd>
                  {invoice.earlyReturnCredit > 0 && (
                    <dd className="col-span-2 pt-2 text-xs text-muted-foreground">
                      <Trans>
                        A credit memo of{" "}
                        <Money
                          value={invoice.earlyReturnCredit}
                          currency={currency}
                        />{" "}
                        for the early return is drafted too.
                      </Trans>
                    </dd>
                  )}
                </dl>
              )
            )}

            {template.canEdit && (
              <div className="mt-auto">
                <Button
                  variant="secondary"
                  leftIcon={<LuFilePen />}
                  onClick={template.openEditor}
                  className="w-full"
                >
                  <Trans>Edit template</Trans>
                </Button>
                <Hint>
                  <Trans>Every invoice this agreement drafts uses it.</Trans>
                </Hint>
              </div>
            )}
          </aside>

          {errorMessage ? (
            <div className="hidden bg-muted/50 md:block" />
          ) : (
            <PdfPreview
              file={pdfSrc}
              label={t`Invoice preview`}
              className="hidden md:block"
            />
          )}
        </div>
        <ModalFooter className="border-t border-border px-6 py-4">
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Submit isDisabled={!invoice || isUpdating} withBlocker={false}>
            {outcome === "Schedule" ? (
              <Trans>Schedule Invoice</Trans>
            ) : (
              <Trans>Create Draft</Trans>
            )}
          </Submit>
        </ModalFooter>
      </ValidatedForm>
      {template.modal}
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return (
    <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
      {children}
    </p>
  );
}

/** What the chosen outcome does, or why it cannot be scheduled. */
function OutcomeText({
  outcome,
  postsOn,
  holdReason,
  modePosts,
  today
}: {
  outcome: Outcome;
  postsOn: string | null;
  holdReason: string | null;
  modePosts: boolean;
  today: string;
}) {
  if (outcome === "Schedule" && postsOn) {
    // Its day has come: today's run may already be past, so name the next.
    if (isAutomateDayHere(postsOn, today)) {
      return (
        <Trans>
          The next daily run posts it and sends it as the agreement's Invoicing
          says.
        </Trans>
      );
    }
    const postDate = formatDate(postsOn);
    return (
      <Trans>
        Posts on {postDate} and is sent as the agreement's Invoicing says.
      </Trans>
    );
  }
  if (holdReason) {
    // The reason is the server's own text: on its own line, not inside a
    // translated sentence.
    return (
      <>
        <Trans>It stays a draft until you post it. It needs review:</Trans>
        <span className="block">{holdReason}</span>
      </>
    );
  }
  if (!modePosts) {
    return (
      <Trans>
        It stays a draft until you post it. To schedule invoices, set the
        agreement's Invoicing to post them.
      </Trans>
    );
  }
  return <Trans>It stays a draft until you post it.</Trans>;
}

/** What one period is on this agreement's billing cycle. */
function PeriodLength({
  billingCycle,
  startDate
}: {
  billingCycle: RentalAgreement["billingCycle"];
  startDate: RentalAgreement["startDate"];
}) {
  if (!billingCycle) return null;
  if (billingCycle === "Calendar Month") {
    return (
      <Trans>
        One period is a calendar month; the first and last can be part months.
      </Trans>
    );
  }
  if (billingCycle !== "Monthly") return <Trans>One period is 28 days.</Trans>;

  const startDay = startDate ? parseDate(startDate).day : null;
  // Past the 28th a short month moves the day, so no example is given.
  if (startDay === null || startDay > 28) {
    return <Trans>One period is a month from the start date.</Trans>;
  }
  if (startDay === 1) {
    return (
      <Trans>
        One period is a month from the start date (the 1st to the end of the
        month).
      </Trans>
    );
  }
  const endDay = startDay - 1;
  return (
    <Trans>
      One period is a month from the start date (the{" "}
      <SelectOrdinal
        value={startDay}
        one="#st"
        two="#nd"
        few="#rd"
        other="#th"
      />{" "}
      to the{" "}
      <SelectOrdinal value={endDay} one="#st" two="#nd" few="#rd" other="#th" />
      ).
    </Trans>
  );
}
