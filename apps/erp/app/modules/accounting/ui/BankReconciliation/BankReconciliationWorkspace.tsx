// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  journalLineBankAmount,
  validateMatchGroup
} from "@carbon/database/banking/match-planner";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  DropdownMenuIcon,
  DropdownMenuItem,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Table,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  TruncatedTooltipText,
  VStack
} from "@carbon/react";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuPencil, LuRotateCcw, LuTrash, LuUpload } from "react-icons/lu";
import { Link } from "react-router";
import { DateTime, Hyperlink } from "~/components";
import { DocumentPage, DocumentPageHeader } from "~/components/DocumentPage";
import { Hidden, Input, Number, Submit, TextArea } from "~/components/Form";
import { Confirm } from "~/components/Modals";
import Money from "~/components/Money";
import { useCurrencyDecimals, usePermissions } from "~/hooks";
import { bankBalanceCorrectionFormValidator } from "~/modules/accounting/accounting.models";
import type {
  BankAccount,
  BankReconciliation
} from "~/modules/accounting/types";
import { path } from "~/utils/path";
import BankReconciliationStatus from "./BankReconciliationStatus";

type WorkspaceProps = {
  bank: BankAccount;
  reconciliation: BankReconciliation;
  openingPage?: number;
};
type Line =
  | BankReconciliation["statementLines"][number]
  | BankReconciliation["journalLines"][number];

function Lines({
  title,
  lines,
  selected,
  toggle
}: {
  title: string;
  lines: Line[];
  selected?: Set<string>;
  toggle?: (id: string) => void;
}) {
  const { t } = useLingui();
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          {title} ({lines.length})
        </CardTitle>
      </CardHeader>
      <CardContent className={lines.length ? "px-4 max-md:px-2" : undefined}>
        {lines.length ? (
          <Table className="[&_td]:px-2 [&_th]:px-2">
            <Thead>
              <Tr>
                {toggle && (
                  <Th>
                    <span className="sr-only">
                      <Trans>Select</Trans>
                    </span>
                  </Th>
                )}
                <Th>
                  <Trans>Date</Trans>
                </Th>
                <Th>
                  <Trans>Description</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Amount</Trans>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {lines.map((line) => {
                const date =
                  "transactionDate" in line
                    ? line.transactionDate
                    : line.postingDate;
                const label =
                  ("memo" in line
                    ? line.memo || line.counterpartyName
                    : line.description) ||
                  line.reference ||
                  t`Transaction`;
                const amount =
                  "accountClass" in line
                    ? journalLineBankAmount(line.accountClass, line.amount)
                    : line.amount;
                const identifiers = [
                  line.checkNumber ? t`Check ${line.checkNumber}` : null,
                  line.reference !== label ? line.reference : null
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <Tr key={line.id}>
                    {toggle && (
                      <Td>
                        <Checkbox
                          aria-label={t`Select ${label} ${identifiers} on ${date} for ${amount}`}
                          isChecked={selected?.has(line.id)}
                          onCheckedChange={() => toggle(line.id)}
                        />
                      </Td>
                    )}
                    <Td>
                      <DateTime value={date} variant="date" />
                    </Td>
                    <Td className="w-full max-w-0">
                      {"journalId" in line ? (
                        <Hyperlink to={path.to.journalEntry(line.journalId)}>
                          {label}
                        </Hyperlink>
                      ) : (
                        <TruncatedTooltipText
                          className="block truncate"
                          tooltip={label}
                        >
                          {label}
                        </TruncatedTooltipText>
                      )}
                      {identifiers && (
                        <TruncatedTooltipText
                          className="block truncate text-xs text-muted-foreground"
                          tooltip={identifiers}
                        >
                          {identifiers}
                        </TruncatedTooltipText>
                      )}
                    </Td>
                    <Td className="text-right">
                      <Money value={amount} currency={line.currencyCode} />
                    </Td>
                  </Tr>
                );
              })}
            </Tbody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">
            <Trans>No transactions</Trans>
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function useLineSelection() {
  const [selected, setSelected] = useState(new Set<string>());
  const toggle = (lineId: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(lineId)) next.add(lineId);
      return next;
    });
  return { selected, toggle, clear: () => setSelected(new Set()) };
}

function OpeningItems({
  bank,
  reconciliation,
  openingPage,
  previous
}: WorkspaceProps & { previous: BankReconciliation["journalLines"] }) {
  const { t } = useLingui();
  const { selected: changes, toggle, clear } = useLineSelection();
  const save = useAction({ onSuccess: clear });
  const toPage = (page?: number) =>
    path.to.bankReconciliation(reconciliation.id, bank.id, page);
  if (!openingPage)
    return (
      <Button asChild variant="secondary">
        <Link to={toPage(1)}>
          <Trans>Select Outstanding Opening Items</Trans>
        </Link>
      </Button>
    );
  const selected = new Set(previous.map((line) => line.id));
  for (const id of changes) {
    if (!selected.delete(id)) selected.add(id);
  }
  return (
    <save.Form
      method="post"
      action={path.to.bankReconciliationAction(reconciliation.id, "opening")}
      className="space-y-3"
    >
      <input type="hidden" name="bankAccountId" value={bank.id} />
      {previous.map(({ id }) => (
        <input
          type="hidden"
          key={id}
          name="expectedJournalLineIds"
          value={id}
        />
      ))}
      {Array.from(selected, (id) => (
        <input type="hidden" key={id} name="journalLineIds" value={id} />
      ))}
      <p className="text-sm text-muted-foreground">
        <Trans>
          Select checks and deposits still outstanding on the opening statement.
          Carbon will carry them forward without posting another journal.
        </Trans>
      </p>
      {previous.length > 0 && (
        <Lines
          title={t`Previously Selected`}
          lines={previous}
          selected={selected}
          toggle={save.isPending ? undefined : toggle}
        />
      )}
      <Lines
        title={t`Opening Ledger`}
        lines={reconciliation.openingLines}
        selected={selected}
        toggle={save.isPending ? undefined : toggle}
      />
      <div className="flex flex-wrap gap-2">
        {openingPage > 1 && (
          <Button asChild variant="secondary">
            <Link to={toPage(openingPage - 1)}>
              <Trans>Previous</Trans>
            </Link>
          </Button>
        )}
        {reconciliation.hasMoreOpeningLines && (
          <Button asChild variant="secondary">
            <Link to={toPage(openingPage + 1)}>
              <Trans>Next</Trans>
            </Link>
          </Button>
        )}
        <Button
          type="submit"
          isLoading={save.isPending}
          isDisabled={!changes.size || save.isPending}
        >
          {previous.length ? t`Save Selection` : t`Carry Forward`} (
          {selected.size})
        </Button>
        <Button asChild variant="secondary">
          <Link to={toPage()}>
            <Trans>Close</Trans>
          </Link>
        </Button>
      </div>
    </save.Form>
  );
}

function BalanceCorrectionForm({
  bank,
  reconciliation,
  expectedBalance,
  onClose
}: WorkspaceProps & { expectedBalance: number; onClose: () => void }) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const decimals = useCurrencyDecimals(bank.currencyCode);
  const fetcher = useAction({ onSuccess: onClose });
  return (
    <ValidatedForm
      method="post"
      action={path.to.bankReconciliationAction(
        reconciliation.id,
        "correct-balance"
      )}
      validator={bankBalanceCorrectionFormValidator}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Correct Ending Balance</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Hidden name="bankAccountId" value={bank.id} />
        <Hidden name="expectedEndingStatementBalance" value={expectedBalance} />
        <VStack spacing={4}>
          <p>
            <Trans>Previous ending balance</Trans>{" "}
            <Money value={expectedBalance} currency={bank.currencyCode} />
          </p>
          <Number
            name="endingStatementBalance"
            label={t`Corrected Ending Balance`}
            formatOptions={INPUT_FORMAT.money(bank.currencyCode, decimals)}
          />
          <Input
            name="statementReference"
            label={t`Corrected Statement Reference`}
          />
          <TextArea name="reason" label={t`Reason for Correction`} />
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Submit
          isDisabled={
            fetcher.isPending ||
            !permissions.has(Permissions.Accounting.BankReconciliation.Full)
          }
        >
          <Trans>Save Correction</Trans>
        </Submit>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
      </ModalFooter>
    </ValidatedForm>
  );
}

function BalanceFacts({
  currency,
  items
}: {
  currency: string;
  items: [string, number][];
}) {
  return (
    <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm font-medium">
            <Money value={value} currency={currency} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function useReconciliationMatches({
  statementLines,
  journalLines
}: BankReconciliation) {
  const { selected, toggle, clear } = useLineSelection();
  const match = useAction({ onSuccess: clear });
  const unmatch = useAction();
  const busy = match.isPending || unmatch.isPending;
  const statements = statementLines.filter(
    (line) => !line.matchId && line.status === "Unmatched"
  );
  const postings = journalLines.filter((line) => !line.matchId);
  const groups = new Map<string, Line[]>();
  for (const line of [...statementLines, ...journalLines]) {
    if (!line.matchId) continue;
    const group = groups.get(line.matchId);
    if (group) group.push(line);
    else groups.set(line.matchId, [line]);
  }
  return {
    selected,
    toggle,
    match,
    unmatch,
    busy,
    statements,
    postings,
    groups
  };
}

function MatchingTabs({
  bank,
  reconciliation,
  matches,
  canEdit
}: WorkspaceProps & {
  matches: ReturnType<typeof useReconciliationMatches>;
  canEdit: boolean;
}) {
  const { t } = useLingui();
  const { id, status } = reconciliation;
  const bankAccountId = bank.id;
  const currency = bank.currencyCode;
  const decimals = useCurrencyDecimals(currency);
  const {
    selected,
    toggle,
    match,
    unmatch,
    busy,
    statements,
    postings,
    groups
  } = matches;
  const chosenStatements = statements.filter((line) => selected.has(line.id));
  const chosenPostings = postings.filter((line) => selected.has(line.id));
  const validation = validateMatchGroup({
    statementLines: chosenStatements,
    journalLines: chosenPostings,
    matchSource: "Manual",
    currencyDecimals: decimals
  });
  return (
    <Tabs
      key={status}
      defaultValue={status === "In Progress" ? "unmatched" : "matched"}
    >
      <TabsList>
        <TabsTrigger value="unmatched">
          <Trans>Unmatched</Trans> ({statements.length + postings.length})
        </TabsTrigger>
        <TabsTrigger value="matched">
          <Trans>Matched Groups</Trans> ({groups.size})
        </TabsTrigger>
      </TabsList>
      <TabsContent value="unmatched" className="mt-3 space-y-4">
        {canEdit && (
          <match.Form
            method="post"
            action={path.to.bankReconciliationAction(id, "match")}
            className="flex flex-wrap items-center gap-4"
          >
            <input type="hidden" name="bankAccountId" value={bankAccountId} />
            {chosenStatements.map((line) => (
              <input
                key={line.id}
                type="hidden"
                name="statementLineIds"
                value={line.id}
              />
            ))}
            {chosenPostings.map((line) => (
              <input
                key={line.id}
                type="hidden"
                name="journalLineIds"
                value={line.id}
              />
            ))}
            <div className="flex-1">
              <BalanceFacts
                currency={currency}
                items={[
                  [t`Statement Selected`, validation.statementTotal],
                  [t`Ledger Selected`, validation.journalTotal],
                  [t`Difference`, validation.variance]
                ]}
              />
            </div>
            <Button
              type="submit"
              variant="secondary"
              isDisabled={
                busy ||
                !validation.valid ||
                chosenStatements.length > 500 ||
                chosenPostings.length > 500
              }
              isLoading={match.isPending}
            >
              <Trans>Match Selected</Trans>
            </Button>
          </match.Form>
        )}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Lines
            title={t`Bank Statement`}
            lines={statements}
            selected={selected}
            toggle={canEdit && !busy ? toggle : undefined}
          />
          <Lines
            title={t`General Ledger`}
            lines={postings}
            selected={selected}
            toggle={canEdit && !busy ? toggle : undefined}
          />
        </div>
      </TabsContent>
      <TabsContent value="matched" className="mt-3 space-y-4">
        {!groups.size && (
          <p className="text-sm text-muted-foreground">
            <Trans>No matched groups</Trans>
          </p>
        )}
        {Array.from(groups, ([matchId, lines], index) => (
          <div key={matchId} className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">
                <Trans>Match {index + 1}</Trans>
              </h3>
              {canEdit && (
                <unmatch.Form
                  method="post"
                  action={path.to.bankReconciliationAction(id, "unmatch")}
                >
                  <input
                    type="hidden"
                    name="bankAccountId"
                    value={bankAccountId}
                  />
                  <input type="hidden" name="matchId" value={matchId} />
                  <Button
                    type="submit"
                    variant="secondary"
                    isDisabled={busy}
                    isLoading={unmatch.isPending}
                  >
                    <Trans>Unmatch</Trans>
                  </Button>
                </unmatch.Form>
              )}
            </div>
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <Lines
                title={t`Bank Statement`}
                lines={lines.filter((line) => "transactionDate" in line)}
              />
              <Lines
                title={t`General Ledger`}
                lines={lines.filter((line) => "postingDate" in line)}
              />
            </div>
          </div>
        ))}
      </TabsContent>
    </Tabs>
  );
}

type Confirmation = "complete" | "reopen" | "delete";

function ReconciliationConfirmation({
  bank,
  reconciliation,
  confirm,
  onClose
}: WorkspaceProps & {
  confirm: Confirmation | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { id, reconciliationId } = reconciliation;
  const title =
    confirm === "delete"
      ? t`Delete Reconciliation`
      : confirm === "reopen"
        ? t`Reopen Reconciliation`
        : t`Complete Reconciliation`;
  return (
    <Confirm
      isOpen={confirm !== null}
      action={
        confirm ? path.to.bankReconciliationAction(id, confirm) : undefined
      }
      title={title}
      confirmText={title}
      text={
        confirm === "delete"
          ? t`Delete ${reconciliationId}? Imported transactions will stay in the register.`
          : confirm === "reopen"
            ? t`Reopen ${reconciliationId} to change its matches?`
            : t`Complete ${reconciliationId} and lock its matches?`
      }
      onSubmit={onClose}
      onCancel={onClose}
    >
      <input type="hidden" name="bankAccountId" value={bank.id} />
    </Confirm>
  );
}

/** Show the statement and ledger side by side, with completed matches locked. */
export default function BankReconciliationWorkspace({
  bank,
  reconciliation,
  openingPage
}: WorkspaceProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { reconciliationId, status, summary } = reconciliation;
  const bankAccountId = bank.id;
  const currency = bank.currencyCode;
  const open = status === "In Progress";
  const canEdit =
    open && permissions.has(Permissions.Accounting.BankReconciliation.Edit);
  const full = permissions.has(Permissions.Accounting.BankReconciliation.Full);
  // Keep the balance the user saw when opening the dialog across revalidations.
  const [correcting, setCorrecting] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const matches = useReconciliationMatches(reconciliation);
  const { busy, postings, groups } = matches;
  const previous = full
    ? postings.filter((line) => line.canReplaceOpening)
    : [];
  return (
    <DocumentPage
      header={
        <DocumentPageHeader
          title={reconciliationId}
          status={<BankReconciliationStatus status={status} />}
          meta={[
            bank.name,
            <DateTime
              key="date"
              value={reconciliation.statementDate}
              variant="date"
            />,
            currency
          ]}
          actions={
            open && (
              <>
                {permissions.has(
                  Permissions.Accounting.BankReconciliation.Create
                ) && (
                  <Button asChild variant="secondary" leftIcon={<LuUpload />}>
                    <Link
                      to={`${path.to.importBankStatement}?${new URLSearchParams({ bankAccountId })}`}
                    >
                      <Trans>Import Statement</Trans>
                    </Link>
                  </Button>
                )}
                <Button
                  isDisabled={!canEdit || !summary.isBalanced || busy}
                  onClick={() => setConfirm("complete")}
                >
                  <Trans>Complete Reconciliation</Trans>
                </Button>
              </>
            )
          }
          menuItems={
            open && reconciliation.completedAt ? (
              <DropdownMenuItem
                disabled={!full || busy}
                onClick={() => setCorrecting(summary.endingStatementBalance)}
              >
                <DropdownMenuIcon icon={<LuPencil />} />
                <Trans>Correct Ending Balance</Trans>
              </DropdownMenuItem>
            ) : open ? (
              <DropdownMenuItem
                destructive
                disabled={!full || groups.size > 0 || busy}
                onClick={() => setConfirm("delete")}
              >
                <DropdownMenuIcon icon={<LuTrash />} />
                <Trans>Delete Reconciliation</Trans>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                disabled={!full}
                onClick={() => setConfirm("reopen")}
              >
                <DropdownMenuIcon icon={<LuRotateCcw />} />
                <Trans>Reopen Reconciliation</Trans>
              </DropdownMenuItem>
            )
          }
        />
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <Trans>Statement Balance</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <BalanceFacts
            currency={currency}
            items={[
              [t`Beginning Balance`, summary.beginningBalance],
              [t`Cleared Deposits`, summary.clearedDeposits],
              [t`Cleared Withdrawals`, summary.clearedWithdrawals],
              [t`Cleared Balance`, summary.clearedBalance],
              [t`Ending Balance`, summary.endingStatementBalance],
              [t`Difference`, summary.difference]
            ]}
          />
        </CardContent>
      </Card>
      <Card isCollapsible defaultCollapsed={summary.bookVariance === 0}>
        <CardHeader>
          <CardTitle>
            <Trans>General Ledger Balance</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <BalanceFacts
            currency={currency}
            items={[
              [t`Deposits in Transit`, summary.depositsInTransit],
              [t`Outstanding Checks`, summary.outstandingChecks],
              [t`Adjusted Balance`, summary.adjustedStatementBalance],
              [t`GL Book Balance`, summary.glBookBalanceAtStatementDate],
              [t`Difference`, summary.bookVariance]
            ]}
          />
        </CardContent>
      </Card>
      {canEdit && reconciliation.canSelectOpening && (
        <OpeningItems
          key={JSON.stringify(previous.map((line) => line.id))}
          previous={previous}
          bank={bank}
          reconciliation={reconciliation}
          openingPage={openingPage}
        />
      )}
      <MatchingTabs
        bank={bank}
        reconciliation={reconciliation}
        matches={matches}
        canEdit={canEdit}
      />
      <Modal
        open={correcting !== null}
        onOpenChange={(next) => {
          if (!next) setCorrecting(null);
        }}
      >
        <ModalContent
          onOpenAutoFocus={(event) => {
            // The menu returns focus as it closes. Do not blur and validate
            // the empty amount before the reviewer enters the dialog.
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
        >
          <BalanceCorrectionForm
            bank={bank}
            reconciliation={reconciliation}
            expectedBalance={correcting ?? summary.endingStatementBalance}
            onClose={() => setCorrecting(null)}
          />
        </ModalContent>
      </Modal>
      <ReconciliationConfirmation
        bank={bank}
        reconciliation={reconciliation}
        confirm={confirm}
        onClose={() => setConfirm(null)}
      />
    </DocumentPage>
  );
}
