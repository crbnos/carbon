// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { originOf } from "@carbon/api/service-fn.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validator } from "@carbon/form";
import {
  Avatar,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  useRouteDialog
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Trans } from "@lingui/react/macro";
import { LuChevronRight } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { path } from "~/utils/path";
import { startBackgroundBulkAction } from "~/utils/table-jobs.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, { "users.employeeTypes": "View" });

  const { employeeTypeId } = params;
  if (!employeeTypeId) throw notFound("employeeTypeId not found");

  const people = await api.users.getRoleOverridePeople({ employeeTypeId });
  if (people.error) {
    throw redirect(
      path.to.employeeType(employeeTypeId),
      await flash(
        request,
        error(people.error, "Failed to load the people with their own settings")
      )
    );
  }

  return { people: people.data };
}

/** "Reset all to role": clears every member's own settings, in the bulk job. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, {
    params: ["employeeTypeId"]
  });
  if ("invalid" in input) return input.invalid;
  const { employeeTypeId } = input.params;
  const back = path.to.employeeType(employeeTypeId);

  const { api } = await authorize(args.request);
  const people = await api.users.getRoleOverridePeople({ employeeTypeId });
  if (people.error) {
    return respond(args.request, people).redirect(back, { onError: back });
  }
  if (people.data.length === 0) {
    return respond(args.request, {
      error: { message: "Nobody on this employee type has their own settings" }
    }).redirect(back, { onError: back });
  }

  // The job resets only the ids that still have their own settings then.
  const { ip } = originOf(args.request);
  const started = await startBackgroundBulkAction(
    args.request,
    "users.resetToRole",
    { ids: people.data.map((person) => person.userId) },
    { employeeTypeId, ...(ip ? { ip } : {}) }
  );
  return respond(
    args.request,
    started ?? { error: { message: "The reset could not start" } }
  ).redirect(back, {
    message: "Resetting own settings to the employee type",
    onError: back
  });
}

export default function EmployeeTypeOverridesRoute() {
  const { people } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  return (
    <Modal
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) dialog.close();
      }}
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>People with their own settings</Trans>
          </ModalTitle>
        </ModalHeader>
        <ModalBody className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            <Trans>
              Their own settings win over this type on the pages they cover, so
              a change to the type does not reach them there.
            </Trans>
          </p>
          <ul className="divide-y rounded-lg border">
            {people.map((person) => (
              <li key={person.userId}>
                <Link
                  to={path.to.employeeAccount(person.userId)}
                  className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-accent"
                >
                  <Avatar
                    size="xs"
                    name={person.name}
                    src={person.avatarUrl ?? undefined}
                  />
                  <span className="min-w-0 flex-1 truncate">{person.name}</span>
                  <LuChevronRight className="size-4 text-muted-foreground" />
                </Link>
              </li>
            ))}
            {people.length === 0 ? (
              <li className="px-4 py-6 text-center text-sm text-muted-foreground">
                <Trans>Nobody on this type has their own settings.</Trans>
              </li>
            ) : null}
          </ul>
        </ModalBody>
        <ModalFooter>
          <Button size="md" variant="solid" onClick={dialog.close}>
            <Trans>Close</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
