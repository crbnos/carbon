// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import { Count, useDisclosure, useShortcutKeys } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useState } from "react";
import { LuHand } from "react-icons/lu";
import { useMatches } from "react-router";
import { ConsolePillButton } from "#/components/ConsolePill";
import { MaintenanceDispatch } from "#/components/JobOperation/components/MaintenanceDispatch";
import { NeedMaterialModal } from "#/components/JobOperation/components/NeedMaterialModal";
import { QualityIssueModal } from "#/components/JobOperation/components/QualityIssueModal";
import { useRealtime } from "#/hooks/useRealtime";
import type { loader as mineLoader } from "#/routes/api+/help-call.mine";
import { HELP_CALL_SHORTCUT } from "#/shortcuts";
import { path } from "#/utils/path";
import type { HelpCallForward } from "./HelpCallSheet";
import { HelpCallSheet } from "./HelpCallSheet";

// The screens of one operation. Each loader returns `operation`; the
// operation and assembly views also return its `workCenter`.
const OPERATION_ROUTE_IDS = new Set([
  "routes/x+/operation.$operationId",
  "routes/x+/assembly.$operationId",
  "routes/x+/inspection.$operationId"
]);

type OperationScreen = {
  operation?: { id: string } | null;
  workCenter?: {
    id: string;
    name: string;
    isBlocked: boolean | null;
    blockingDispatchId: string | null;
  } | null;
};

/**
 * The Help pill beside the console's operator pill. Its count is the caller's
 * active calls; on an operation screen the sheet also offers that
 * operation's flows (material, maintenance, quality).
 */
export function HelpCallButton() {
  const { t } = useLingui();
  const sheet = useDisclosure();
  const [forward, setForward] = useState<HelpCallForward | null>(null);
  const closeForward = useCallback(() => setForward(null), []);

  const screen = useMatches().find((match) => OPERATION_ROUTE_IDS.has(match.id))
    ?.data as OperationScreen | undefined;
  const operationId = screen?.operation?.id ?? null;
  const workCenter = screen?.workCenter ?? null;

  const mine = useLoaderQuery<typeof mineLoader>(path.to.api.helpCallMine);
  const myCallIds = mine.data?.calls.map((call) => call.id) ?? [];
  const activeCount = myCallIds.length;
  // A responder's acknowledge or resolve reaches the caller's badge and sheet
  // live. Only the caller's own calls: other calls do not reload this screen.
  useRealtime("helpCall", `id=in.(${myCallIds.join(",")})`, activeCount > 0);

  useShortcutKeys({ shortcut: HELP_CALL_SHORTCUT, action: sheet.onOpen });

  return (
    <>
      <ConsolePillButton aria-label={t`Call for help`} onClick={sheet.onOpen}>
        <LuHand className="size-3.5 text-primary" aria-hidden />
        <span className="text-xs font-medium">
          <Trans>Help</Trans>
        </span>
        {activeCount > 0 && (
          <Count
            count={activeCount}
            className="bg-destructive text-destructive-foreground"
          />
        )}
      </ConsolePillButton>

      <HelpCallSheet
        isOpen={sheet.isOpen}
        onClose={sheet.onClose}
        context={{ operationId, workCenter }}
        onForward={(action) => {
          sheet.onClose();
          setForward(action);
        }}
      />

      {operationId && (
        <NeedMaterialModal
          operationId={operationId}
          // The unit on screen is the operation screen's own state; with none,
          // material-request.new resolves the operation's unit or refuses.
          unitId={undefined}
          isOpen={forward === "Material"}
          onClose={closeForward}
        />
      )}
      {operationId && (
        <QualityIssueModal
          operationId={operationId}
          isOpen={forward === "Quality"}
          onClose={closeForward}
        />
      )}
      {workCenter && (
        <MaintenanceDispatch
          workCenter={workCenter}
          isOpen={forward === "Maintenance"}
          onClose={closeForward}
        />
      )}
    </>
  );
}
