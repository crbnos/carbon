// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CONSOLE_UNAVAILABLE } from "@carbon/auth";
import { Button, ErrorReason, Heading, VStack } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { Form, useNavigation } from "react-router";

/** Replaces the shell (never a redirect) while the server cannot sign a pinned operator's token. */
export function ConsoleModeUnavailable({
  logoutAction
}: {
  logoutAction: string;
}) {
  const navigation = useNavigation();
  const isSigningOut = navigation.formAction === logoutAction;

  return (
    <div className="flex flex-col items-center justify-center h-full w-full p-8">
      <div className="rounded-lg bg-card border border-border shadow-lg p-8 w-[420px] max-w-full">
        <VStack spacing={4} className="items-center">
          <Heading size="h3" className="text-center">
            <Trans>Console mode is unavailable</Trans>
          </Heading>
          <p className="text-muted-foreground tracking-tight text-sm text-center">
            <ErrorReason reason={CONSOLE_UNAVAILABLE} />
          </p>
          <Form method="post" action={logoutAction} className="w-full">
            <Button
              type="submit"
              isLoading={isSigningOut}
              variant="link"
              size="sm"
              className="w-full text-muted-foreground"
            >
              <Trans>Sign out</Trans>
            </Button>
          </Form>
        </VStack>
      </div>
    </div>
  );
}
