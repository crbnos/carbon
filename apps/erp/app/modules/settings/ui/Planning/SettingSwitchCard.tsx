// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { serviceErrorMessage, useAction } from "@carbon/query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  toast
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { SettingToggle } from "~/components/SettingToggle";

/**
 * A settings card that saves one on/off setting (archetype F) as soon as its
 * switch moves.
 *
 * @param field - the setting's column, read back from the action's result
 * @param intent - the action intent that saves it; posted with `enabled`
 * @param label - the fixed label beside the switch
 * @param help - what on and off do, shown in the ⓘ beside the label
 * @param onSaved - the toast once the setting is saved on
 * @param offSaved - the toast once the setting is saved off
 */
export function SettingSwitchCard({
  title,
  description,
  label,
  help,
  field,
  intent,
  value,
  onSaved,
  offSaved
}: {
  title: ReactNode;
  description: ReactNode;
  label: string;
  help?: string;
  field: string;
  intent: string;
  value: boolean;
  onSaved: string;
  offSaved: string;
}) {
  const { t } = useLingui();
  const fetcher = useAction({
    onSuccess: ({ data }) => {
      toast.success(data?.[field] ? onSaved : offSaved);
    },
    onError: (result) => {
      toast.error(
        serviceErrorMessage(result) ?? t`Failed to update the setting`
      );
    }
  });
  // The switch shows the value being saved until the page reloads with the
  // saved one, so a failed save falls back to the stored value by itself.
  const pending = fetcher.pending?.get("enabled");
  const enabled = pending == null ? value : pending === "true";

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <SettingToggle
          label={label}
          help={help}
          checked={enabled}
          disabled={fetcher.state !== "idle"}
          onCheckedChange={(checked) => {
            fetcher.submit(
              { intent, enabled: checked.toString() },
              { method: "post" }
            );
          }}
        />
      </CardContent>
    </Card>
  );
}
