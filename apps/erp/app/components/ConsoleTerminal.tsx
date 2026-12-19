// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, Card, CardContent, Heading, VStack } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { LuMonitor } from "react-icons/lu";
import { Form, useNavigation } from "react-router";

type ConsoleTerminalProps = {
  mesUrl: string;
  logoutAction: string;
};

/**
 * Replaces the ERP shell in console mode. Signing out opens nothing: the browser
 * is still a terminal, so the next sign-in starts in console mode again.
 */
const ConsoleTerminal = ({ mesUrl, logoutAction }: ConsoleTerminalProps) => {
  const navigation = useNavigation();
  return (
    <div className="flex flex-col items-center justify-center h-full w-full p-6 overflow-y-auto">
      <Card className="w-[480px] max-w-full">
        <CardContent className="flex flex-col items-center gap-6 p-8">
          <span className="flex items-center justify-center size-12 rounded-full bg-muted">
            <LuMonitor className="size-5 text-muted-foreground" />
          </span>

          <Heading size="h2" className="text-center text-balance">
            <Trans>This browser is a console terminal</Trans>
          </Heading>

          <p className="text-sm text-muted-foreground text-center text-pretty">
            <Trans>Use the MES on this browser.</Trans>
          </p>

          <VStack spacing={2} className="w-full items-center">
            <Button asChild size="lg" className="w-full">
              <a href={mesUrl}>
                <Trans>Open the MES</Trans>
              </a>
            </Button>
            <Form method="post" action={logoutAction} className="w-full">
              <Button
                type="submit"
                variant="ghost"
                size="md"
                className="w-full text-muted-foreground"
                isLoading={navigation.formAction === logoutAction}
              >
                <Trans>Sign out</Trans>
              </Button>
            </Form>
          </VStack>
        </CardContent>
      </Card>
    </div>
  );
};

export default ConsoleTerminal;
