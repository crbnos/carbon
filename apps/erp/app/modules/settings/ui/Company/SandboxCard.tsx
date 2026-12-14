// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Array, Boolean, Hidden, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  companySandboxValidator,
  sandboxRecipientsValidator
} from "~/modules/settings/settings.models";
import { path } from "~/utils/path";

/**
 * Settings → Company: the sandbox switch, shown only to Carbon staff, and the
 * sandbox allowlist, shown only in a sandbox. The server checks both again.
 */
export function SandboxCard({
  isSandbox,
  sandboxRecipients,
  isCarbonStaff
}: {
  isSandbox: boolean;
  sandboxRecipients: string[];
  isCarbonStaff: boolean;
}) {
  if (!isSandbox && !isCarbonStaff) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Sandbox</Trans>
        </CardTitle>
        <CardDescription>
          <Trans>
            A sandbox runs like a live company, but its emails go only to your
            team and the addresses below (an email address or an @domain), with
            [Sandbox] before the subject. It never sends invoices through
            Stripe.
          </Trans>
        </CardDescription>
      </CardHeader>
      {isCarbonStaff ? <SandboxSwitch isSandbox={isSandbox} /> : null}
      {isSandbox ? <SandboxAllowlist recipients={sandboxRecipients} /> : null}
    </Card>
  );
}

function SandboxSwitch({ isSandbox }: { isSandbox: boolean }) {
  const { t } = useLingui();
  const fetcher = useAction({
    onSuccess: () => toast.success(t`Saved the sandbox setting`)
  });
  return (
    <ValidatedForm
      method="post"
      action={path.to.company}
      validator={companySandboxValidator}
      defaultValues={{ isSandbox }}
      fetcher={fetcher}
    >
      <CardContent>
        <Hidden name="intent" value="sandbox" />
        <Boolean
          name="isSandbox"
          label={t`This company is a sandbox`}
          description={t`Only Carbon staff can change this. Restoring a backup never changes it.`}
          bordered
        />
      </CardContent>
      <CardFooter>
        <Submit>
          <Trans>Save</Trans>
        </Submit>
      </CardFooter>
    </ValidatedForm>
  );
}

function SandboxAllowlist({ recipients }: { recipients: string[] }) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useAction({
    onSuccess: () => toast.success(t`Saved the sandbox allowlist`)
  });
  return (
    <ValidatedForm
      method="post"
      action={path.to.company}
      validator={sandboxRecipientsValidator}
      defaultValues={{ sandboxRecipients: recipients }}
      fetcher={fetcher}
    >
      <CardContent>
        <Hidden name="intent" value="sandboxRecipients" />
        <Array name="sandboxRecipients" label={t`Also send to`} />
      </CardContent>
      <CardFooter>
        <Submit isDisabled={!permissions.has({ "settings.company": "Edit" })}>
          <Trans>Save</Trans>
        </Submit>
      </CardFooter>
    </ValidatedForm>
  );
}
