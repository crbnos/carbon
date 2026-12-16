// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Select, Submit, ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Badge,
  DrawerBody,
  DrawerFooter,
  HStack,
  Subheading,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { usePermissions } from "~/hooks";
import { salesRepFieldUpdateValidator } from "~/modules/settings/settings.models";

/**
 * Local structural mirror of `RilletSalesRepFieldSettings`
 * (settings.service.ts); a client file cannot import the server module.
 */
type SalesRepFieldSettings = {
  connection: {
    environment: "sandbox" | "production";
    subsidiaryId: string | null;
  };
  selection: { fieldId: string; fieldName: string } | null;
  selectionInvalid: boolean;
  fieldsError: boolean;
  fields: Array<{
    id: string;
    name: string;
    issues: string[];
    activeValueCount: number;
  }>;
  issues: string[];
};

type SalesRepFieldProps = {
  tabs?: ReactNode;
  settings: SalesRepFieldSettings;
};

/** The Rillet integration's "Sales rep" tab: choose or clear the rep Field. */
export function SalesRepField({ tabs, settings }: SalesRepFieldProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const canUpdate = permissions.has({ "settings.integrations": "Edit" });
  const fetcher = useAction({
    onSuccess: () => toast.success(t`Updated the sales rep field`)
  });

  const usable = settings.fields.filter((field) => field.issues.length === 0);
  const issueText: Record<string, string> = {
    SELECTION_INVALID: t`The saved choice cannot be read. Choose the field again.`,
    CONNECTION_CHANGED: t`The field was chosen for another Rillet environment or subsidiary. Choose it again for this connection.`,
    FIELDS_UNAVAILABLE: t`Couldn't load Rillet's fields. Check the connection and reload.`,
    FIELD_MISSING: t`The chosen field is no longer in Rillet.`,
    FIELD_NOT_REVENUE: t`The chosen field does not apply to revenue.`,
    FIELD_NOT_PICK_LIST: t`The chosen field is not a single-value pick list.`
  };

  return (
    <ValidatedForm
      validator={salesRepFieldUpdateValidator}
      method="post"
      fetcher={fetcher}
      defaultValues={{
        intent: "update-sales-rep-field",
        fieldId: settings.selection?.fieldId ?? ""
      }}
      className="flex h-full w-full flex-col"
    >
      <DrawerBody className="gap-6">
        {tabs}
        <input type="hidden" name="intent" value="update-sales-rep-field" />
        <section className="flex w-full flex-col gap-2">
          <HStack>
            <Subheading variant="light">
              <Trans>Sales rep field</Trans>
            </Subheading>
            <Badge variant="secondary">
              {settings.connection.environment === "sandbox"
                ? t`Sandbox`
                : t`Production`}
            </Badge>
          </HStack>
          <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
            <Trans>
              Choose the Rillet field that records who sold each invoice line.
              Each merchandise item gets the value named after the line's rep.
              Carbon never creates values: an invoice whose rep has no active
              value, or more than one, waits in Sync Activity until you fix it
              in Rillet and retry. Leave it empty to send invoices without a
              rep.
            </Trans>
          </p>
          {settings.issues.map((issue) => (
            <p key={issue} className="text-xs text-destructive">
              {issueText[issue] ?? issue}
            </p>
          ))}
          {settings.fieldsError ? null : usable.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <Trans>
                No Rillet field applies to revenue as a single-value pick list.
                Create one in Rillet first.
              </Trans>
            </p>
          ) : null}
          <Select
            name="fieldId"
            label={t`Field`}
            isOptional
            options={usable.map((field) => ({
              value: field.id,
              label: `${field.name} (${field.activeValueCount})`
            }))}
          />
        </section>
      </DrawerBody>
      <DrawerFooter>
        <HStack>
          <Submit isDisabled={!canUpdate || settings.fieldsError}>
            <Trans>Save</Trans>
          </Submit>
        </HStack>
      </DrawerFooter>
    </ValidatedForm>
  );
}
