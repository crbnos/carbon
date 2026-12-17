// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Integration } from "@carbon/ee";
import { isIntegrationWhitelisted } from "@carbon/ee/plan";
import { useRevalidator } from "@carbon/query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  toast,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect } from "react";
import { LuLock } from "react-icons/lu";
import { Link } from "react-router";
import { Confirm } from "~/components/Modals";
import { usePlanGate } from "~/hooks/usePlanGate";
import {
  connectEnvironmentBadge,
  connectEnvironmentLabel,
  getIntegrationError,
  isOAuthPopupResult
} from "~/modules/settings/settings.utils";
import { path } from "~/utils/path";
import { InstallButton } from "./InstallButton";
import { InstallModeDialog } from "./InstallModeDialog";
import { useInstallGate } from "./useInstallGate";
import { startOAuthConnect } from "./useIntegrationInstall";

/** Mirrors `IntegrationHealthStatus` in settings.server (not importable here). */
type IntegrationHealthStatus =
  | "healthy"
  | "unhealthy"
  | "inactive"
  | "sync-off";

export type IntegrationHealth = {
  id: string;
  active: boolean;
  health: IntegrationHealthStatus;
  /** Why the last check failed, when the integration says. */
  healthReason?: string | null;
  /**
   * Which install mode this one is in, resolved SERVER-side.
   *
   * The id alone, not the metadata it came from — the card needs to pick copy,
   * not to see credentials.
   */
  installMode?: string;
  /** The provider environment it is connected to, for one with a connect step. */
  environment?: string;
};

export function IntegrationCard({
  integration,
  installed
}: {
  integration: Integration;
  installed: IntegrationHealth | null;
}) {
  // Uninstall ends the connection and, where the provider supports it,
  // revokes the grant: one click on the card did that unasked.
  const uninstallDialog = useDisclosure();
  const revalidator = useRevalidator();
  const { i18n, t } = useLingui();
  const integrationName = integration.name;

  // The declared mode this install is in, if any. Undefined for every
  // integration without modes, which then keeps its own description.
  const installedMode = installed?.installMode
    ? (
        integration as unknown as {
          modes?: Array<{
            id: string;
            description: string;
            shortDescription?: string;
          }>;
        }
      ).modes?.find((m) => m.id === installed.installMode)
    : undefined;
  const modeDialog = useDisclosure();
  const { isGated } = usePlanGate({ feature: "INTEGRATIONS" });
  const isWhitelisted = isIntegrationWhitelisted(integration.id);
  const isStarterPlan = isGated && !isWhitelisted;
  // Only an install is withheld: a company where it was installed keeps a
  // working card. The role conflict is surfaced here so a customer never meets
  // the database's one-per-role refusal as a failed install, and it names the
  // incumbent, so the next step is obvious.
  const { comingSoon, conflictsWith, modes, needsInstallDialog, connectStep } =
    useInstallGate(integration, !!installed);
  const connectedEnvironment = connectEnvironmentBadge(
    connectStep?.step,
    installed?.environment
  );

  // An OAuth callback that ran inside the popup `onClientInstall` opened posts
  // its outcome here and closes the popup (see oauth-popup.server.ts).
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isOAuthPopupResult(event.data)) return;
      if (event.data.integration !== integration.id) return;

      if (event.data.ok) {
        revalidator.revalidate();
        return;
      }

      // A workflow piece's callback answers with the shared `connection` codes.
      const failure =
        getIntegrationError(integration.id, event.data.error) ??
        getIntegrationError("connection", event.data.error);
      if (failure) {
        toast.error(i18n._(failure.title), {
          id: `${integration.id}:${event.data.error}`,
          description: i18n._(failure.description)
        });
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [integration.id, revalidator, i18n]);

  const handleUninstall = async () => {
    await integration?.onClientUninstall?.();
  };

  return (
    <Card data-whitelisted={isGated && isWhitelisted ? "true" : undefined}>
      <div className="pt-6 px-6 h-16 flex items-center justify-between gap-6">
        <integration.logo className="h-10 w-auto" />
        {installed ? (
          <div className="flex flex-shrink-0 items-center gap-2">
            {!integration.active && (
              <Badge variant="secondary">
                <Trans>Not Configured</Trans>
              </Badge>
            )}
            {connectedEnvironment && (
              <Badge variant="orange">
                {connectEnvironmentLabel(i18n, connectedEnvironment)}
              </Badge>
            )}
            <Badge variant="green">
              <Trans>Installed</Trans>
            </Badge>
          </div>
        ) : integration.active ? (
          comingSoon && (
            <Badge className="flex-shrink-0" variant="secondary">
              <Trans>Coming soon</Trans>
            </Badge>
          )
        ) : (
          <Badge className="flex-shrink-0" variant="secondary">
            <Trans>Not Configured</Trans>
          </Badge>
        )}
      </div>
      <CardHeader className="pb-0">
        <div className="flex items-center space-x-2 pb-4">
          <CardTitle className="text-md font-medium leading-none p-0 m-0">
            {integration.name}
          </CardTitle>
        </div>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground pb-4">
        {/* An installed integration describes the mode it is actually in. The
            generic description covers every mode at once, so it is wrong for
            each of them. */}
        {installedMode?.shortDescription ??
          installedMode?.description ??
          integration.description}
      </CardContent>
      <CardFooter className="flex flex-end flex-row-reverse gap-2">
        {isStarterPlan ? (
          <Button variant="secondary" leftIcon={<LuLock />} asChild>
            <Link to={path.to.billing}>
              <Trans>Upgrade</Trans>
            </Link>
          </Button>
        ) : (
          <>
            <Button
              isDisabled={!installed}
              variant="secondary"
              asChild={!!installed}
            >
              {!installed ? (
                <span>
                  <Trans>Details</Trans>
                </span>
              ) : (
                <Link to={integration.active ? integration.id : "#"}>
                  <Trans>Details</Trans>
                </Link>
              )}
            </Button>
            {installed ? (
              <Button variant="destructive" onClick={uninstallDialog.onOpen}>
                <Trans>Uninstall</Trans>
              </Button>
            ) : (
              <InstallButton
                integration={integration}
                isDisabled={comingSoon || !!conflictsWith}
                onInstall={needsInstallDialog ? modeDialog.onOpen : undefined}
              />
            )}
          </>
        )}
        {conflictsWith && !installed && (
          <span className="text-xs text-muted-foreground mr-auto">
            <Trans>Uninstall {conflictsWith} first</Trans>
          </span>
        )}
        {/* Without its credentials on this server nothing syncs, whatever the
            last health check said. */}
        {installed &&
          (integration.active || installed.health !== "healthy") && (
            <StatusBadge
              status={installed.health}
              reason={installed.healthReason}
            />
          )}
      </CardFooter>
      <Confirm
        isOpen={uninstallDialog.isOpen}
        action={path.to.integrationDeactivate(integration.id)}
        title={t`Uninstall ${integrationName}`}
        text={t`Sync with ${integrationName} stops and its connection ends. Records already sent stay in both systems.`}
        confirmText={t`Uninstall`}
        confirmVariant="destructive"
        onCancel={uninstallDialog.onClose}
        onSubmit={() => {
          uninstallDialog.onClose();
          void handleUninstall();
        }}
      />
      <InstallModeDialog
        open={modeDialog.isOpen}
        integrationId={integration.id}
        integrationName={integration.name}
        modes={modes}
        connectStep={connectStep}
        onClose={modeDialog.onClose}
        onChoose={(mode) => startOAuthConnect(integration.id, mode)}
      />
    </Card>
  );
}

const StatusBadge = ({
  status,
  reason
}: {
  status: IntegrationHealthStatus;
  reason?: string | null;
}) => {
  const { t } = useLingui();

  const colors = {
    healthy: "bg-green-500",
    unhealthy: "bg-red-500",
    inactive: "bg-gray-400",
    "sync-off": "bg-orange-500"
  } as const;

  const badgeVariants = {
    healthy: "green",
    unhealthy: "red",
    inactive: "gray",
    "sync-off": "orange"
  } as const;

  const labels = {
    healthy: t`Healthy`,
    unhealthy: t`Unhealthy`,
    inactive: t`Inactive`,
    // Connected, but the accounting sync switch is off — a new connection
    // still being set up, or one switched off since.
    "sync-off": t`Sync Off`
  } as const;

  const ping = colors[status] || "text-gray-400";
  const badge = (
    <Badge
      variant={badgeVariants[status]}
      className="flex items-center mr-auto gap-x-2 py-0.5"
    >
      <span className="relative flex size-2">
        {/* Nothing is moving while sync is off, so the dot holds still. */}
        {status !== "sync-off" && (
          <span
            className={cn(
              "absolute inline-flex h-full w-full animate-ping motion-reduce:animate-none rounded-full opacity-75",
              ping
            )}
          />
        )}
        <span
          className={cn("relative inline-flex size-2 rounded-full", ping)}
        />
      </span>
      {labels[status]}
    </Badge>
  );

  if (!reason) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-xs">{reason}</TooltipContent>
    </Tooltip>
  );
};
