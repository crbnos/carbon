// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getIntegrationConfigById,
  type IntegrationID,
  type OAuthConnectStep
} from "@carbon/ee";
import { isIntegrationComingSoon } from "@carbon/ee/plan";
import { useEdition, useRouteData } from "@carbon/react";
import { useUser } from "~/hooks/useUser";
import { path } from "~/utils/path";

export type InstallMode = { id: string; label: string; description: string };

/** Only what the checks read. Structural rather than `Integration`, whose generic
 * variants don't all assign back to the bare type. */
type GatedIntegration = {
  id: string;
  internalOnly?: boolean;
  providerRole?: string;
  modes?: InstallMode[];
  connectStep?: OAuthConnectStep;
  oauth?: { clientId: string; redirectUri: string };
};

/**
 * What stands between an integration and Install, read once for the card and the
 * Details drawer so the two cannot disagree: the drawer opened by URL used to
 * install past every one of these.
 *
 * - `comingSoon`: the install is withheld (a company that installed it keeps it).
 * - `conflictsWith`: the name of the integration that holds the provider role. A
 *   database trigger allows one active per role, so the install would fail after
 *   consent.
 * - `needsInstallDialog`: an OAuth install whose mode decides the scopes it
 *   asks for, or whose environment and app are chosen before consent
 *   (`connectStep`).
 * - `connectStep`: that second choice, with what the dialog needs to offer it.
 */
export function useInstallGate(
  integration: GatedIntegration | undefined,
  installed: boolean
) {
  const routeData = useRouteData<{
    activeRoles: Record<string, string | null>;
    hasEarlyAccess: boolean;
  }>(path.to.integrations);
  const edition = useEdition();
  const user = useUser();

  if (integration === undefined) {
    return {
      comingSoon: false,
      conflictsWith: null,
      modes: [] as InstallMode[],
      needsInstallDialog: false,
      connectStep: undefined
    };
  }

  const comingSoon =
    !installed &&
    isIntegrationComingSoon(integration, {
      edition,
      email: user.email,
      hasEarlyAccess: routeData?.hasEarlyAccess ?? false
    });

  const providerRole = integration.providerRole;
  // Several OEE providers may be active at once (the database exempts the
  // role), so an active one is never an incumbent.
  const roleIncumbent =
    providerRole && providerRole !== "oee"
      ? (routeData?.activeRoles?.[providerRole] ?? null)
      : null;
  const conflictsWith =
    roleIncumbent && roleIncumbent !== integration.id
      ? (getIntegrationConfigById(roleIncumbent as IntegrationID)?.name ??
        roleIncumbent)
      : null;

  const modes = integration.modes ?? [];
  const connectStep =
    integration.oauth && integration.connectStep
      ? {
          step: integration.connectStep,
          hasCarbonApp: !!integration.oauth.clientId,
          redirectUri: integration.oauth.redirectUri
        }
      : undefined;
  const needsInstallDialog =
    !!integration.oauth && (modes.length > 0 || !!connectStep);

  return { comingSoon, conflictsWith, modes, needsInstallDialog, connectStep };
}
