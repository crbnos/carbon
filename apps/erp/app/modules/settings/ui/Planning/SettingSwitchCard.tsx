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
  HStack,
  Switch,
  toast,
  VStack
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useState } from "react";

type SwitchState = {
  /** The headline beside the switch. */
  label: ReactNode;
  /** The sentence under the headline. */
  detail: ReactNode;
  /** The toast once the setting is saved in this state. */
  saved: string;
};

/**
 * A settings card that saves one on/off setting (archetype F) as soon as its
 * switch moves.
 *
 * @param field - the setting's column, read back from the action's result
 * @param intent - the action intent that saves it; posted with `enabled`
 */
export function SettingSwitchCard({
  title,
  description,
  ariaLabel,
  field,
  intent,
  value,
  on,
  off
}: {
  title: ReactNode;
  description: ReactNode;
  ariaLabel: string;
  field: string;
  intent: string;
  value: boolean;
  on: SwitchState;
  off: SwitchState;
}) {
  const { t } = useLingui();
  const [enabled, setEnabled] = useState(value);
  const fetcher = useAction({
    onSuccess: ({ data }) => {
      toast.success(data?.[field] ? on.saved : off.saved);
    },
    onError: (result) => {
      // the switch moved before the save: put it back
      setEnabled(value);
      toast.error(
        serviceErrorMessage(result) ?? t`Failed to update the setting`
      );
    }
  });
  const shown = enabled ? on : off;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <HStack className="justify-between items-center">
          <VStack className="items-start" spacing={1}>
            <span className="font-medium">{shown.label}</span>
            <span className="text-sm text-muted-foreground">
              {shown.detail}
            </span>
          </VStack>
          <Switch
            aria-label={ariaLabel}
            checked={enabled}
            disabled={fetcher.state !== "idle"}
            onCheckedChange={(checked) => {
              setEnabled(checked);
              fetcher.submit(
                { intent, enabled: checked.toString() },
                { method: "post" }
              );
            }}
          />
        </HStack>
      </CardContent>
    </Card>
  );
}
