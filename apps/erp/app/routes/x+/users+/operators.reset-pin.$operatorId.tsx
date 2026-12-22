// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { ValidatedForm, validator } from "@carbon/form";
import {
  Button,
  Copy,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  useRouteDialog,
  VStack
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { ConsolePinField } from "~/modules/users/ui";
import { consolePinValidator } from "~/modules/users/users.models";
import { path } from "~/utils/path";

/**
 * The gate of `resetConsoleOperatorPin`. The rest of its refusals (a target who
 * is not a console operator, an Admin, or someone with more access than the
 * caller) come from the action, and the modal shows them.
 */
async function requireResetPinPermission(request: Request, operatorId: string) {
  const { client } = await authorize(request, Permissions.Users.Operators.Edit);

  const user = await client
    .from("user")
    .select("id, firstName, lastName, isConsoleOperator")
    .eq("id", operatorId)
    .single();

  if (user.error || !user.data) {
    throw redirect(
      path.to.operators,
      await flash(request, error(user.error, "Operator not found"))
    );
  }

  return { operator: user.data };
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { operatorId } = params;
  if (!operatorId) throw new Error("Operator ID is required");

  const { operator } = await requireResetPinPermission(request, operatorId);
  return {
    operator: {
      id: operator.id,
      firstName: operator.firstName,
      lastName: operator.lastName,
      isConsoleOperator: operator.isConsoleOperator
    }
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(consolePinValidator).request(args, {
    params: ["operatorId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.users.resetConsoleOperatorPin({
    ...input.data,
    operatorId: input.params.operatorId
  });
}

export default function ResetPinRoute() {
  const { t } = useLingui();
  const { operator } = useLoaderData<typeof loader>();
  const formFetcher = useFetcher<typeof action>();
  const result =
    formFetcher.data && "error" in formFetcher.data ? formFetcher.data : null;
  const newPin = result?.data?.pin ?? null;
  const failure = result?.error?.message ?? null;
  // Anyone but a console operator is reset from the Employees list (a scrap
  // approver signs with the PIN, console mode on or off), so goes back there.
  const dialog = useRouteDialog(
    !operator.isConsoleOperator
      ? path.to.employeeAccounts
      : newPin
        ? path.to.operators
        : undefined
  );

  return (
    <Modal
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) dialog.close();
      }}
    >
      <ModalOverlay />
      <ModalContent>
        <ValidatedForm
          method="post"
          validator={consolePinValidator}
          fetcher={formFetcher}
          className="flex flex-col h-full"
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>
                Reset PIN for {operator.firstName} {operator.lastName}
              </Trans>
            </ModalTitle>
          </ModalHeader>

          <ModalBody>
            {newPin ? (
              <VStack spacing={4}>
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    Share this PIN with them. They enter it at the MES to pin
                    in, or to approve scrap.
                  </Trans>
                </p>
                <div className="flex items-center justify-center gap-3 w-full">
                  <span className="font-mono text-3xl tracking-[0.4em]">
                    {newPin}
                  </span>
                  <Copy text={newPin} />
                </div>
                <p className="text-xs text-muted-foreground text-center w-full">
                  <Trans>This PIN will not be shown again.</Trans>
                </p>
              </VStack>
            ) : (
              <VStack spacing={4}>
                <p className="text-sm text-muted-foreground">
                  <Trans>The current PIN will stop working immediately.</Trans>
                </p>
                <ConsolePinField
                  helperText={t`Carbon generates a new 4-digit PIN unless you choose one.`}
                />
                {failure && (
                  <p className="text-sm text-destructive">{failure}</p>
                )}
              </VStack>
            )}
          </ModalBody>
          <ModalFooter>
            <HStack>
              {newPin ? (
                <Button type="button" onClick={dialog.close}>
                  <Trans>Done</Trans>
                </Button>
              ) : (
                <Button
                  type="submit"
                  isLoading={formFetcher.state !== "idle"}
                  isDisabled={formFetcher.state !== "idle"}
                >
                  <Trans>Reset PIN</Trans>
                </Button>
              )}
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
