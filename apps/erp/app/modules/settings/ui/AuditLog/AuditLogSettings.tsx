// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { auditConfig } from "@carbon/database/audit.config";
import type { AuditLogArchive } from "@carbon/database/audit.types";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  HStack,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { memo, useCallback } from "react";
import { LuDownload } from "react-icons/lu";
import { useFetcher } from "react-router";
import { DateTime } from "~/components";
import { SettingToggle } from "~/components/SettingToggle";

type AuditLogSettingsProps = {
  enabled: boolean;
  archives: AuditLogArchive[];
  /** Controlled (ITAR/CUI) environment: audit is required and cannot be disabled. */
  controlled?: boolean;
};

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

const AuditLogSettings = memo(
  ({ enabled, archives, controlled }: AuditLogSettingsProps) => {
    const { t } = useLingui();
    const fetcher = useFetcher();

    const isToggling = fetcher.state !== "idle";

    const handleToggle = useCallback(
      (checked: boolean) => {
        fetcher.submit(
          { action: checked ? "enable" : "disable" },
          { method: "POST" }
        );
      },
      [fetcher]
    );

    const handleDownloadArchive = useCallback(
      (archiveId: string) => {
        fetcher.submit({ action: "download", archiveId }, { method: "POST" });
      },
      [fetcher]
    );

    return (
      <>
        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Audit Logging</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Track changes to key business entities including invoices,
                orders, customers, suppliers, and more.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <VStack className="items-start" spacing={1}>
              <SettingToggle
                label={t`Record changes`}
                help={t`When on, every change to invoices, orders, customers, suppliers and other key records is recorded. When off, nothing new is recorded.`}
                checked={enabled}
                onCheckedChange={handleToggle}
                disabled={isToggling || controlled}
              />
              {controlled && (
                <span className="text-sm text-muted-foreground">
                  <Trans>
                    Required in a controlled environment — audit logging cannot
                    be turned off.
                  </Trans>
                </span>
              )}
            </VStack>
          </CardContent>
        </Card>

        {enabled && (
          <Card>
            <CardHeader>
              <CardTitle>
                <Trans>Archived Logs</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>
                  Logs older than {auditConfig.retentionDays} days are
                  automatically archived.
                </Trans>
              </CardDescription>
            </CardHeader>
            <CardContent>
              {archives.length > 0 ? (
                <VStack className="gap-2">
                  {archives.map((archive) => (
                    <HStack
                      key={archive.id}
                      className="justify-between items-center p-6 border rounded-md w-full"
                    >
                      <VStack className="items-start">
                        <span className="font-medium text-sm">
                          <DateTime value={archive.startDate} variant="date" />{" "}
                          - <DateTime value={archive.endDate} variant="date" />
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {archive.rowCount.toLocaleString()} records
                          {archive.sizeBytes &&
                            ` (${formatBytes(archive.sizeBytes)})`}
                        </span>
                      </VStack>
                      <Button
                        variant="secondary"
                        size="sm"
                        leftIcon={<LuDownload />}
                        onClick={() => handleDownloadArchive(archive.id)}
                      >
                        <Trans>Download</Trans>
                      </Button>
                    </HStack>
                  ))}
                </VStack>
              ) : (
                <p className="text-sm text-muted-foreground text-center text-balance py-8">
                  <Trans>
                    No archived logs yet. Logs older than{" "}
                    {auditConfig.retentionDays} days will be automatically
                    archived and available for download here.
                  </Trans>
                </p>
              )}
            </CardContent>
          </Card>
        )}
      </>
    );
  }
);

AuditLogSettings.displayName = "AuditLogSettings";
export default AuditLogSettings;
