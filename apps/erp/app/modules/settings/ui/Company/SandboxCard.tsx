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
  HStack,
  Switch,
  toast,
  VStack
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
 * Settings → Company: whether the company is a sandbox, as a toggle card, and
 * who besides its team its email may reach, as its own card. Only Carbon
 * staff can flip the switch; everyone else sees it disabled. The server
 * checks both again.
 */
export function SandboxCards({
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

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <Trans>Sandbox</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              A company for trying things before you do them for real. Its
              emails reach only your team and the recipients you allow.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <HStack className="justify-between items-center">
            <VStack className="items-start" spacing={1}>
              <span className="font-medium">
                {enabled ? (
                  <Trans>This company is a sandbox</Trans>
                ) : (
                  <Trans>This company is live</Trans>
                )}
              </span>
              <span className="text-sm text-muted-foreground">
                {enabled ? (
                  <Trans>
                    Emails get [Sandbox] in the subject. Stripe sends are off.
                  </Trans>
                ) : isCarbonStaff ? (
                  <Trans>
                    Enable to send email only to your team and the recipients
                    you allow.
                  </Trans>
                ) : (
                  <Trans>Only Carbon staff can turn on sandbox mode.</Trans>
                )}
              </span>
            </VStack>
            <Switch
              aria-label={t`Sandbox`}
              checked={enabled}
              disabled={!isCarbonStaff || toggle.state !== "idle"}
              onCheckedChange={(checked) =>
                toggle.submit(
                  { intent: "sandbox", enabled: checked.toString() },
                  { method: "POST", action: path.to.company }
                )
              }
            />
          </HStack>
        </CardContent>
      </Card>
      {isSandbox ? (
        <SandboxRecipientsCard recipients={sandboxRecipients} />
      ) : null}
    </>
  );
}

function SandboxRecipientsCard({ recipients }: { recipients: string[] }) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useAction({
    onSuccess: () => toast.success(t`Updated sandbox recipients`)
  });
  return (
    <Card>
      <ValidatedForm
        method="post"
        action={path.to.company}
        validator={sandboxRecipientsValidator}
        defaultValues={{ sandboxRecipients: recipients }}
        fetcher={fetcher}
      >
        <CardHeader>
          <CardTitle>
            <Trans>Sandbox Recipients</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              Who else may receive sandbox emails. Your team always does.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Hidden name="intent" value="sandboxRecipients" />
          <div className="flex flex-col gap-8 max-w-[400px]">
            <RecipientChips name="sandboxRecipients" label={t`Recipients`} />
          </div>
        </CardContent>
        <CardFooter>
          <Submit isDisabled={!permissions.has({ "settings.company": "Edit" })}>
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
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
    // Enter also confirms an IME candidate (CJK input), not the entry.
    if (e.nativeEvent.isComposing) return;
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
      {/* An entry still typed is submitted too: an invalid one then fails the
          validator and blocks Save, instead of being dropped. */}
      {draft.trim() && (
        <input
          type="hidden"
          name={`${name}[${entries.length}]`}
          value={draft.trim().toLowerCase()}
        />
      )}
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
