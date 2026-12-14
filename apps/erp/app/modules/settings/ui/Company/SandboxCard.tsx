// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useField, ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Badge,
  BadgeCloseButton,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  cn,
  FormControl,
  FormErrorMessage,
  FormLabel,
  Switch,
  toast
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { type KeyboardEvent, useRef, useState } from "react";
import { Hidden, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { useSavedToggle } from "~/hooks/useSavedToggle";
import { sandboxRecipientsValidator } from "~/modules/settings/settings.models";
import { isValidEmail } from "~/utils/form";
import { path } from "~/utils/path";

/**
 * Settings → Company: whether the company is a sandbox, and who besides its
 * team its email may reach. Only Carbon staff see the switch; the server checks
 * both again.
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
  const { t } = useLingui();
  const toggle = useAction<{ data?: { isSandbox?: boolean } }>({
    onSuccess: ({ data }) => {
      if (data?.isSandbox === undefined) return;
      toast.success(
        data.isSandbox
          ? t`This company is now a sandbox`
          : t`This company is now live`
      );
    }
  });
  const enabled = useSavedToggle(toggle, "sandbox", isSandbox);
  if (!isSandbox && !isCarbonStaff) return null;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-6">
          <div className="flex flex-col gap-1.5">
            <CardTitle>
              <Trans>Sandbox</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Emails go only to your team and the addresses you allow, with
                [Sandbox] in the subject. Stripe sends are off.
              </Trans>
            </CardDescription>
          </div>
          {isCarbonStaff ? (
            <Switch
              aria-label={t`This company is a sandbox`}
              checked={enabled}
              disabled={toggle.state !== "idle"}
              onCheckedChange={(checked) =>
                toggle.submit(
                  { intent: "sandbox", enabled: checked.toString() },
                  { method: "POST", action: path.to.company }
                )
              }
            />
          ) : null}
        </div>
      </CardHeader>
      {isSandbox ? <SandboxAllowlist recipients={sandboxRecipients} /> : null}
    </Card>
  );
}

function SandboxAllowlist({ recipients }: { recipients: string[] }) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useAction({
    onSuccess: () => toast.success(t`Saved who sandbox emails can reach`)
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
        <RecipientChips name="sandboxRecipients" label={t`Also send to`} />
      </CardContent>
      <CardFooter>
        <Submit isDisabled={!permissions.has({ "settings.company": "Edit" })}>
          <Trans>Save</Trans>
        </Submit>
      </CardFooter>
    </ValidatedForm>
  );
}

/** An email address, or `@domain` for everyone at that domain. */
const isRecipient = (value: string) =>
  isValidEmail(value) || /^@[^@\s]+\.[^@\s]+$/.test(value);

/** The allowlist as chips: type an address or `@domain`, press Enter. */
function RecipientChips({ name, label }: { name: string; label: string }) {
  const { t } = useLingui();
  const { defaultValue, error, validate } = useField(name);
  const [entries, setEntries] = useState<string[]>(defaultValue ?? []);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const add = () => {
    const value = draft.trim().toLowerCase();
    if (!value) return true;
    if (!isRecipient(value)) {
      setInvalid(true);
      return false;
    }
    if (!entries.includes(value)) setEntries([...entries, value]);
    setDraft("");
    setInvalid(false);
    validate();
    return true;
  };

  const remove = (entry: string) => {
    setEntries(entries.filter((e) => e !== entry));
    validate();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !draft && entries.length > 0) {
      remove(entries[entries.length - 1]);
    }
  };

  return (
    <FormControl
      data-testid={getTestId("field", name)}
      isInvalid={invalid || !!error}
    >
      <FormLabel htmlFor={name} isOptional>
        {label}
      </FormLabel>
      {entries.map((entry, index) => (
        <input
          key={entry}
          type="hidden"
          name={`${name}[${index}]`}
          value={entry}
        />
      ))}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the click only forwards focus to the inner <input>, the real control */}
      <div
        className={cn(
          "flex flex-wrap items-center gap-1 min-h-10 w-full rounded-md border bg-transparent px-3 py-2 text-sm ring-offset-background focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 cursor-text",
          invalid ? "border-destructive" : "border-input"
        )}
        onClick={() => inputRef.current?.focus()}
      >
        {entries.map((entry) => (
          <Badge
            key={entry}
            variant="secondary"
            className="border border-card shadow-sm"
          >
            {entry}
            <BadgeCloseButton
              type="button"
              aria-label={t`Remove ${entry}`}
              onClick={(e) => {
                e.stopPropagation();
                remove(entry);
              }}
            />
          </Badge>
        ))}
        <input
          id={name}
          ref={inputRef}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setInvalid(false);
          }}
          onKeyDown={onKeyDown}
          onBlur={add}
          placeholder={
            entries.length === 0 ? t`name@company.com or @company.com` : ""
          }
          className="flex-1 min-w-[180px] bg-transparent outline-none placeholder:text-muted-foreground"
        />
      </div>
      {invalid ? (
        <FormErrorMessage>
          <Trans>Enter an email address or an @domain</Trans>
        </FormErrorMessage>
      ) : error ? (
        <FormErrorMessage>{error}</FormErrorMessage>
      ) : null}
    </FormControl>
  );
}
