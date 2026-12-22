// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { CONTROLLED_ENVIRONMENT } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import {
  enableAuditLog,
  getAuditLogArchives,
  isAuditLogEnabled,
  syncAuditSubscriptions
} from "@carbon/ee/audit.server";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { Button, RecordOutlet, ScrollArea } from "@carbon/react";
import { redirectExternal } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LuHistory } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { z } from "zod";
import { SettingsPage, SettingsPageHeading } from "~/components/SettingsPage";
import { usePlanGate } from "~/hooks/usePlanGate";
import {
  AuditLogSettings,
  AuditLogUpgradeOverlay
} from "~/modules/settings/ui";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

const logger = getLogger("erp", "settings", "audit-logs");

export const handle: Handle = {
  breadcrumb: msg`Audit Log`,
  to: path.to.auditLog
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.AuditLogs.View
  );

  let enabled = false;
  try {
    enabled = await isAuditLogEnabled(client, companyId);
  } catch (error) {
    // Table might not exist yet, that's ok
    logger.warning("Failed to read whether the audit log is enabled", {
      error
    });
  }

  const serviceRole = getCarbonServiceRole();

  // Controlled environments (ITAR/CUI, NIST 800-171 3.3.1): audit logging is on
  // by default and cannot be turned off. Enable it on demand for any controlled
  // company that isn't already capturing. This is mandatory, not the viewer's
  // choice, so it runs as the service role: create_audit_log_table requires
  // Edit on Audit Logs, and this loader only requires View.
  if (CONTROLLED_ENVIRONMENT && !enabled) {
    try {
      await enableAuditLog(serviceRole, companyId);
      enabled = true;
    } catch (error) {
      // Best-effort; the write path degrades gracefully if it can't enable here.
      logger.warning("Failed to enable the audit log", { companyId, error });
    }
  }

  // Sync subscriptions to pick up any newly added auditable tables
  if (enabled) {
    try {
      await syncAuditSubscriptions(client, companyId);
    } catch (error) {
      // Subscription sync failure is non-critical
      logger.warning("Failed to sync audit log subscriptions", { error });
    }
  }

  // Get archives (uses service role to bypass RLS on auditLogArchive table)
  let archives: Awaited<ReturnType<typeof getAuditLogArchives>> = [];
  if (enabled) {
    try {
      archives = await getAuditLogArchives(serviceRole, companyId);
    } catch (error) {
      // Archives table might not exist
      logger.warning("Failed to load audit log archives", { error });
    }
  }

  return {
    enabled,
    archives,
    controlled: CONTROLLED_ENVIRONMENT
  };
}

// The switch posts `action` enable or disable; an archive's row posts download.
const auditLogForm = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enable") }),
  z.object({ action: z.literal("disable") }),
  z.object({
    action: z.literal("download"),
    archiveId: z.string().min(1, { message: "Archive ID is required" })
  })
]);

export async function action(args: ActionFunctionArgs) {
  const input = await validator(auditLogForm).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  switch (input.data.action) {
    case "enable":
      return respond(
        args.request,
        await api.settings.enableCompanyAuditLog({})
      ).redirect(path.to.auditLog, { message: "Audit logging enabled" });
    case "disable":
      return respond(
        args.request,
        await api.settings.disableCompanyAuditLog({})
      ).redirect(path.to.auditLog, { message: "Audit logging disabled" });
    case "download": {
      const result = await api.settings.getAuditArchiveDownloadUrl(input.data);
      if (result.error) {
        return respond(args.request, result).redirect(path.to.auditLog);
      }
      return redirectExternal(result.data.url);
    }
  }
}

export default function AuditLogRoute() {
  const { enabled, archives, controlled } = useLoaderData<typeof loader>();
  const { isGated } = usePlanGate({ feature: "AUDIT_LOG" });

  if (isGated) {
    return <AuditLogUpgradeOverlay />;
  }

  return (
    <ScrollArea className="w-full h-[calc(100dvh-var(--topbar-height)-var(--content-inset))]">
      <SettingsPage className="gap-4">
        <div className="flex items-center justify-between w-full max-md:justify-end">
          <SettingsPageHeading>
            <Trans>Audit Logs</Trans>
          </SettingsPageHeading>
          {enabled && (
            <Button variant="secondary" leftIcon={<LuHistory />} asChild>
              <Link to={path.to.auditLogDetails}>
                <Trans>View All</Trans>
              </Link>
            </Button>
          )}
        </div>
        <AuditLogSettings
          enabled={enabled}
          archives={archives}
          controlled={controlled}
        />
        {enabled && <RecordOutlet />}
      </SettingsPage>
    </ScrollArea>
  );
}
