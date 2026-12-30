// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction, useRevalidator } from "@carbon/query";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  toast,
  useRouteDialog,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuLink, LuRefreshCw } from "react-icons/lu";
import { Link, useLoaderData } from "react-router";
import { DateTime } from "~/components";
import { Hidden, Input, Submit } from "~/components/Form";
import { Confirm } from "~/components/Modals";
import Money from "~/components/Money";
import RulesUpgradeOverlay from "~/components/RulesUpgradeOverlay";
import {
  useBaseCurrency,
  useDrawerItem,
  usePermissions,
  useRouteData
} from "~/hooks";
import { usePlanGate } from "~/hooks/usePlanGate";
import {
  bankFeedAction,
  bankFeedGate
} from "~/modules/accounting/accounting.models";
import type { BankAccount } from "~/modules/accounting/types";
import type {
  action,
  loader
} from "~/routes/x+/accounting+/bank-accounts.feeds";
import { path } from "~/utils/path";
import BankFeedMapping from "./BankFeedMapping.ee";
import { type PlaidSession, usePlaidLink } from "./PlaidLink.ee";

type Feeds = Awaited<ReturnType<typeof loader>>;
type Stop = { intent: "disconnect" | "unlink"; id: string; name: string };
const post = { method: "post", action: path.to.bankFeeds } as const;

function useBankLink() {
  const { t } = useLingui();
  const [session, setSession] = useState<PlaidSession | null>(null);
  usePlaidLink(session);
  const fetcher = useAction<typeof action>({
    onSettled(reply) {
      if (!reply || !("intent" in reply)) return;
      if (reply.intent === "sync" || reply.intent === "error") {
        if (reply.success) toast.success(reply.message);
        else toast.error(reply.message);
      } else if (reply.intent === "link") {
        const { token, connectionId } = reply;
        fetcher.reset();
        setSession({
          token,
          onSuccess(publicToken) {
            setSession(null);
            if (connectionId) submit({ intent: "repair", connectionId });
            else if (publicToken) submit({ intent: "exchange", publicToken });
            else
              toast.error(
                t`Plaid did not return a bank connection. Try again.`
              );
          },
          onExit(error) {
            setSession(null);
            if (error) toast.error(t`Could not connect to Plaid. Try again.`);
          }
        });
      } else if (reply.intent === "repair") {
        toast.success(t`Bank reconnected.`);
      } else if (reply.intent === "exchange") {
        submit({ intent: "accounts", connectionId: reply.connectionId });
      }
    }
  });
  function submit(command: Record<string, string>) {
    void fetcher.submit(command, post);
  }
  return { session, fetcher, submit };
}

export default function BankFeeds() {
  const { t } = useLingui();
  const dialog = useRouteDialog(path.to.companyBankAccounts);
  const { session, fetcher, submit } = useBankLink();
  const { enabled, configured, connections, feeds, reviews } =
    useLoaderData<typeof loader>();
  const { isGated } = usePlanGate({ feature: "INTEGRATIONS" });
  const { has } = usePermissions();
  const currency = useBaseCurrency();
  const accounts =
    useRouteData<{ accounts: BankAccount[] }>(path.to.companyBankAccounts)
      ?.accounts ?? [];
  const active = feeds.filter((feed) => feed.active);
  const available = accounts.filter(
    (bank) =>
      bank.active &&
      bank.currencyCode === currency &&
      !active.some((feed) => feed.bankAccountId === bank.id)
  );
  const register = (id: string | undefined) =>
    accounts.find((bank) => bank.id === id)?.name;
  const canConnect = enabled && configured && has(bankFeedGate("link"));
  const canStop = has(bankFeedGate("disconnect"));
  const stop = useDrawerItem<Stop>();
  const [reviewId, setReviewId] = useState<string>();
  const refresh = useRevalidator();
  const source =
    fetcher.data &&
    "intent" in fetcher.data &&
    fetcher.data.intent === "accounts"
      ? fetcher.data
      : null;

  // Link mounts outside the drawer. Release the modal's focus and pointer trap.
  if (session) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center gap-3 bg-background/90">
        <span role="status">
          <Trans>Opening Plaid…</Trans>
        </span>
        <Button variant="secondary" onClick={() => session.onExit(null)}>
          <Trans>Cancel</Trans>
        </Button>
      </div>
    );
  }

  return (
    <Drawer
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) dialog.close();
      }}
    >
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>
            {source ? t`Link an Account` : t`Bank Feeds`}
          </DrawerTitle>
        </DrawerHeader>
        <DrawerBody className="gap-5">
          {source && canConnect ? (
            <BankFeedMapping
              source={source}
              registers={available}
              onClose={() => fetcher.reset()}
            />
          ) : isGated && !connections.length && !reviews.length ? (
            <RulesUpgradeOverlay
              preview={<LuLink />}
              title={t`Bank Feeds`}
              description={t`Connect a bank to import posted transactions directly into Bank Reconciliation.`}
            />
          ) : (
            <>
              {!enabled || !configured ? (
                <VStack>
                  <p className="text-sm text-muted-foreground">
                    {!configured
                      ? t`Ask your administrator to configure Plaid for this deployment.`
                      : t`Enable Plaid in Settings to connect a bank.`}
                  </p>
                  {has(Permissions.Settings.Integrations.Edit) && (
                    <Button asChild variant="secondary">
                      <Link to={path.to.integration("plaid")}>
                        <Trans>Plaid settings</Trans>
                      </Link>
                    </Button>
                  )}
                </VStack>
              ) : (
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    Connect a US or Canadian bank with Plaid. Choose which
                    accounts to sync with your registers.
                  </Trans>
                </p>
              )}
              {canConnect && !available.length && (
                <Alert variant="info">
                  <AlertTitle>
                    <Trans>
                      To link another account, add an active register in{" "}
                      {currency} without a feed.
                    </Trans>
                  </AlertTitle>
                </Alert>
              )}
              <div className="flex w-full flex-wrap gap-2">
                {canConnect && available.length > 0 && (
                  <Button
                    leftIcon={<LuLink />}
                    onClick={() => submit({ intent: "link" })}
                    isLoading={
                      fetcher.isPending &&
                      !fetcher.pending?.has("connectionId") &&
                      fetcher.pending?.get("intent") !== "sync"
                    }
                    isDisabled={fetcher.isPending}
                  >
                    <Trans>Connect bank</Trans>
                  </Button>
                )}
                <Button
                  variant="secondary"
                  leftIcon={<LuRefreshCw />}
                  onClick={() => void refresh.revalidate()}
                  isLoading={refresh.state === "loading"}
                  isDisabled={fetcher.isPending}
                >
                  <Trans>Refresh status</Trans>
                </Button>
              </div>
              {connections.map(({ id, status }) => {
                const name = `Plaid · ${id.slice(-6)}`;
                const linked = active.filter(
                  (feed) => feed.connectionId === id
                );
                const reconnect = status === "reconnect";
                return (
                  <VStack key={id} spacing={3} className="border-t pt-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-medium">{name}</h3>
                      {reconnect && (
                        <Badge variant="yellow">
                          <Trans>Reconnect required</Trans>
                        </Badge>
                      )}
                    </div>
                    {linked.map((feed) => {
                      const account =
                        register(feed.bankAccountId) ?? t`Bank Account`;
                      return (
                        <VStack key={feed.id} spacing={1}>
                          <h4 className="text-sm font-medium">{account}</h4>
                          <FeedStatus feed={feed} />
                          <div className="flex gap-2">
                            {canConnect && !reconnect && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                  submit({ intent: "sync", feedId: feed.id })
                                }
                                isDisabled={fetcher.isPending}
                                isLoading={
                                  fetcher.isPending &&
                                  fetcher.pending?.get("feedId") === feed.id
                                }
                              >
                                <Trans>Sync now</Trans>
                              </Button>
                            )}
                            {canStop && (
                              <Button
                                size="sm"
                                variant="ghost"
                                isDisabled={fetcher.isPending}
                                onClick={() =>
                                  stop.open({
                                    intent: "unlink",
                                    id: feed.id,
                                    name: account
                                  })
                                }
                              >
                                <Trans>Unlink register</Trans>
                              </Button>
                            )}
                          </div>
                        </VStack>
                      );
                    })}
                    <div className="flex flex-wrap gap-2">
                      {canConnect && (reconnect || available.length > 0) && (
                        <Button
                          variant="secondary"
                          isDisabled={fetcher.isPending}
                          isLoading={
                            fetcher.isPending &&
                            fetcher.pending?.get("connectionId") === id
                          }
                          onClick={() =>
                            submit({
                              intent: reconnect ? "link" : "accounts",
                              connectionId: id
                            })
                          }
                        >
                          {reconnect ? t`Reconnect` : t`Link account`}
                        </Button>
                      )}
                      {canStop && (
                        <Button
                          variant="ghost"
                          isDisabled={fetcher.isPending}
                          onClick={() =>
                            stop.open({ intent: "disconnect", id, name })
                          }
                        >
                          <Trans>Disconnect bank</Trans>
                        </Button>
                      )}
                    </div>
                  </VStack>
                );
              })}
              {reviews.length > 0 && (
                <VStack spacing={3} className="border-t pt-4">
                  <h3 className="font-medium">
                    <Trans>Transactions to review</Trans>
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    <Trans>
                      Check each change against the bank statement. Recording a
                      removal excludes the unmatched transaction from
                      reconciliation. Carbon keeps the original line and your
                      explanation.
                    </Trans>
                  </p>
                  <Button variant="secondary" asChild>
                    <Link to={path.to.bankReconciliations}>
                      <Trans>Bank Reconciliations</Trans>
                    </Link>
                  </Button>
                  {reviews.map((review) => (
                    <Review
                      key={review.id}
                      review={review}
                      selected={review.id === reviewId}
                      select={setReviewId}
                      account={register(
                        feeds.find((feed) => feed.id === review.feedId)
                          ?.bankAccountId
                      )}
                    />
                  ))}
                </VStack>
              )}
            </>
          )}
        </DrawerBody>
        {stop.item && (
          <Confirm
            key={stop.key}
            isOpen={stop.isOpen}
            action={path.to.bankFeeds}
            title={stop.item.name}
            text={
              stop.item.intent === "unlink"
                ? t`Stop syncing this register? Other feeds and imported lines stay in place.`
                : t`Revoke this bank login and stop all its feeds? Imported lines stay in place.`
            }
            confirmText={
              stop.item.intent === "unlink"
                ? t`Unlink register`
                : t`Disconnect bank`
            }
            confirmVariant="destructive"
            onCancel={stop.close}
            onSubmit={stop.close}
          >
            <input type="hidden" name="intent" value={stop.item.intent} />
            <input
              type="hidden"
              name={stop.item.intent === "unlink" ? "feedId" : "connectionId"}
              value={stop.item.id}
            />
          </Confirm>
        )}
      </DrawerContent>
    </Drawer>
  );
}

function FeedStatus({ feed }: { feed: Feeds["feeds"][number] }) {
  const { t } = useLingui();
  return (
    <VStack spacing={1} className="text-xs text-muted-foreground">
      <span>
        <Trans>
          From <DateTime value={feed.startDate} variant="date" />
        </Trans>
      </span>
      <span>
        {feed.lastSyncedAt ? (
          <Trans>
            Last sync <DateTime value={feed.lastSyncedAt} variant="absolute" />
          </Trans>
        ) : (
          t`Awaiting first sync`
        )}
      </span>
      {feed.history !== "ready" && (
        <Badge variant="yellow">
          {feed.history === "partial"
            ? t`Partial history`
            : t`Waiting for history`}
        </Badge>
      )}
      {feed.lastError && (
        <span className="text-destructive">{feed.lastError}</span>
      )}
    </VStack>
  );
}

function Review({
  review,
  selected,
  select,
  account
}: {
  review: Feeds["reviews"][number];
  selected: boolean;
  select: (id?: string) => void;
  account?: string;
}) {
  const { t } = useLingui();
  const { has } = usePermissions();
  return (
    <VStack className="rounded-lg border p-3 text-sm">
      <div className="flex w-full flex-wrap justify-between gap-2 font-medium">
        <span>{account}</span>
        {review.transactionDate && (
          <DateTime value={review.transactionDate} variant="date" />
        )}
        {review.currencyCode && (
          <Money value={review.amount} currency={review.currencyCode} />
        )}
      </div>
      <p>{review.reason}</p>
      {has(bankFeedGate("resolve")) &&
        (selected ? (
          <ReviewForm reviewId={review.id} onCancel={() => select()} />
        ) : (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => select(review.id)}
          >
            {t`Review`}
          </Button>
        ))}
    </VStack>
  );
}

function ReviewForm({
  reviewId,
  onCancel
}: {
  reviewId: string;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const fetcher = useAction<typeof action>({
    onError(reply) {
      if ("intent" in reply && reply.intent === "error")
        toast.error(reply.message);
    }
  });
  return (
    <ValidatedForm
      validator={bankFeedAction}
      method="post"
      action={path.to.bankFeeds}
      fetcher={fetcher}
      className="w-full"
    >
      <Hidden name="intent" value="resolve" />
      <Hidden name="reviewId" value={reviewId} />
      <VStack>
        <Input
          name="resolution"
          label={t`How did you resolve the change?`}
          maxLength={1000}
        />
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={onCancel}
            isDisabled={fetcher.isPending}
          >
            <Trans>Cancel</Trans>
          </Button>
          <Submit
            size="sm"
            variant="secondary"
            shortcut={false}
            isDisabled={fetcher.isPending}
          >
            <Trans>Record review</Trans>
          </Submit>
        </div>
      </VStack>
    </ValidatedForm>
  );
}
