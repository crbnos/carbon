// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import type { MountEntityType } from "@carbon/ee/mount";
import { useAction } from "@carbon/query";
import {
  Switch,
  toast,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import { usePermissions } from "~/hooks";

/**
 * The switch beside a Mount Push action that pushes that entity type on
 * change. It saves as soon as it is flipped, like the Run button beside it.
 */
export function MountPushOnChangeSwitch({
  entityType,
  enabled
}: {
  entityType: MountEntityType;
  enabled: boolean;
}) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useAction<PostgrestSingleResponse<{ pushOnChange: boolean }>>(
    {
      onSuccess: ({ data }) => {
        if (!data) return;
        toast.success(
          data.pushOnChange
            ? t`Turned on push on change`
            : t`Turned off push on change`
        );
      }
    }
  );

  const checked = fetcher.formData
    ? fetcher.formData.get("pushOnChange") === "true"
    : enabled;

  const labels: Record<MountEntityType, string> = {
    customer: t`Push customers on change`,
    supplier: t`Push suppliers on change`,
    item: t`Push parts on change`
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div>
          <Switch
            variant="small"
            label={t`Push on change`}
            aria-label={labels[entityType]}
            checked={checked}
            disabled={
              !permissions.has(Permissions.Settings.Integrations.Edit) ||
              fetcher.state !== "idle"
            }
            onCheckedChange={(next) =>
              fetcher.submit(
                {
                  intent: "update-mount-push-on-change",
                  entityType,
                  pushOnChange: String(next)
                },
                { method: "post" }
              )
            }
          />
        </div>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <Trans>
          On: a record created or changed in Carbon goes to Mount a minute after
          the last change, or every five minutes while changes keep coming. Off:
          it goes in the daily push at 02:30 UTC and when you press Run.
        </Trans>
      </TooltipContent>
    </Tooltip>
  );
}
