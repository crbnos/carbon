// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import type { MountNcLink } from "@carbon/ee/mount";
import { useAction, useLoaderQuery } from "@carbon/query";
import { Button, toast, VStack } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { useDateFormatter, usePermissions } from "~/hooks";
import { useIntegrations } from "~/hooks/useIntegrations";
import type { loader as panelLoader } from "~/routes/api+/integrations.mount.nc.$id";
import type { action as retryAction } from "~/routes/api+/integrations.mount.nc.$id.retry";
import { path } from "~/utils/path";

/** Mount's state changes outside Carbon, so the panel reads it again on its own. */
const REFRESH_MS = 60_000;

/**
 * Mount's side of an issue sent to Mount: its status there, the closure
 * disposition and closing comment, and where the completion in Carbon stands.
 * Nothing renders for an issue that was never sent.
 */
export function IssueMountStatus({ issueId }: { issueId: string }) {
  const integrations = useIntegrations();
  const url = integrations.has("mount")
    ? path.to.api.mountNcPanel(issueId)
    : null;
  const query = useLoaderQuery<typeof panelLoader>(url);
  if (!url || !query.data?.panel) return null;
  return <LivePanel issueId={issueId} url={url} />;
}

/** Polls only for an issue that has a Mount link, through the same cache entry. */
function LivePanel({ issueId, url }: { issueId: string; url: string }) {
  const query = useLoaderQuery<typeof panelLoader>(url, {
    refetchInterval: REFRESH_MS
  });
  const panel = query.data?.panel;
  if (!panel) return null;

  return (
    <VStack spacing={2}>
      <h3 className="text-xs text-muted-foreground">
        <Trans>Mount</Trans>
      </h3>
      <MountLinkDetails
        issueId={issueId}
        sent={panel.externalId !== null}
        link={panel.link}
        onRetried={() => query.refetch()}
      />
    </VStack>
  );
}

function MountLinkDetails({
  issueId,
  sent,
  link,
  onRetried
}: {
  issueId: string;
  sent: boolean;
  link: MountNcLink;
  onRetried: () => void;
}) {
  const { t } = useLingui();
  const { formatDateTime } = useDateFormatter();
  const permissions = usePermissions();
  const retry = useAction<typeof retryAction>({
    onSuccess: (data) =>
      toast.success(
        "retried" in data && data.retried === 0
          ? t`Nothing to send again`
          : t`Sending to Mount again`
      ),
    onError: (data) =>
      toast.error(
        "error" in data ? data.error : t`Failed to send the issue again`
      ),
    onSettled: onRetried
  });
  const canRetry =
    permissions.has(Permissions.Quality.Issues.Edit) && link.problem?.final;
  const problemReason = link.problem?.reason ?? "";
  const readAt = link.readAt ? formatDateTime(link.readAt) : null;

  const rows: Array<{ label: string; value: string }> = [];
  if (sent && link.mount) {
    rows.push({
      label: t`Status in Mount`,
      value: link.mount.statusTitle ?? t`Unknown`
    });
    if (link.mount.match === "closed") {
      rows.push({
        label: t`Closure disposition`,
        value: link.mount.dispositionTitle ?? t`Not set`
      });
    }
    if (link.mount.closingComment) {
      rows.push({
        label: t`Closing comment`,
        value: link.mount.closingComment
      });
    }
  }

  return (
    <div className="flex w-full flex-col gap-2 text-sm">
      {!sent && (
        <p className="text-muted-foreground">
          <Trans>Not in Mount yet</Trans>
        </p>
      )}
      {rows.map((row) => (
        <div key={row.label} className="flex flex-col">
          <span className="text-xs text-muted-foreground">{row.label}</span>
          <span className="whitespace-pre-wrap break-words">{row.value}</span>
        </div>
      ))}
      <CompletionLine link={link} formatDateTime={formatDateTime} />
      <FlagLine link={link} />
      {link.warning && <Warning text={link.warning} />}
      {link.problem && (
        <Warning
          text={
            sent
              ? link.problem.final
                ? t`Not updated in Mount: ${problemReason}`
                : t`Updating Mount failed, retrying: ${problemReason}`
              : link.problem.final
                ? t`Not sent: ${problemReason}`
                : t`Sending failed, retrying: ${problemReason}`
          }
        />
      )}
      {canRetry && (
        <Button
          variant="secondary"
          size="sm"
          isLoading={retry.state !== "idle"}
          isDisabled={retry.state !== "idle"}
          onClick={() =>
            retry.submit(null, {
              method: "post",
              action: path.to.api.mountNcRetry(issueId)
            })
          }
        >
          <Trans>Send again</Trans>
        </Button>
      )}
      {readAt && (
        <span className="text-xs text-muted-foreground">
          <Trans>Read from Mount {readAt}</Trans>
        </span>
      )}
    </div>
  );
}

function CompletionLine({
  link,
  formatDateTime
}: {
  link: MountNcLink;
  formatDateTime: (iso: string) => string;
}) {
  const { t } = useLingui();
  const completion = link.completion;
  if (!completion) return null;
  const disposition =
    link.mount?.dispositionTitle ?? t`The closure disposition`;

  if (completion.state === "waiting") {
    if (!completion.dueAt) {
      return (
        <p>
          <Trans>Completes from Mount after the wait</Trans>
        </p>
      );
    }
    const dueAt = formatDateTime(completion.dueAt);
    return (
      <p>
        <Trans>Completes from Mount at {dueAt}</Trans>
      </p>
    );
  }
  if (completion.state === "completed") {
    return (
      <p className="text-muted-foreground">
        {completion.by === "mount" ? (
          <Trans>Completed from Mount</Trans>
        ) : (
          <Trans>Completed in Carbon</Trans>
        )}
      </p>
    );
  }
  const reason = completion.reason ?? "";
  return (
    <Warning
      text={
        completion.cause === "noDisposition" ? (
          <Trans>
            Ready to complete: closed in Mount without a closure disposition.
            Set the disposition of each part and complete it.
          </Trans>
        ) : completion.cause === "unmatchedDisposition" ? (
          <Trans>
            Ready to complete: the closure disposition is not matched in the
            Mount settings. Set the disposition of each part and complete it.
          </Trans>
        ) : completion.cause === "person" ? (
          <Trans>
            Ready to complete: {disposition} needs a person. Set the disposition
            of each part and complete it.
          </Trans>
        ) : (
          <Trans>Ready to complete. {reason}</Trans>
        )
      }
    />
  );
}

function FlagLine({ link }: { link: MountNcLink }) {
  const kind = link.flag?.kind;
  if (!kind) return null;
  return (
    <Warning
      text={
        kind === "rejected" ? (
          <Trans>Rejected in Mount</Trans>
        ) : kind === "reopenedAfterComplete" ? (
          <Trans>Reopened in Mount after it was completed in Carbon</Trans>
        ) : kind === "dispositionChanged" ? (
          <Trans>
            The closure disposition changed in Mount after Carbon completed it
          </Trans>
        ) : (
          <Trans>Deleted in Mount</Trans>
        )
      }
    />
  );
}

function Warning({ text }: { text: ReactNode }) {
  return (
    <p className="flex items-start gap-2">
      <LuTriangleAlert className="mt-0.5 size-4 shrink-0 text-orange-500" />
      <span className="min-w-0 break-words">{text}</span>
    </p>
  );
}
