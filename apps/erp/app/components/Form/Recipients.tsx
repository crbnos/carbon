// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Hidden, useField } from "@carbon/form";
import {
  cn,
  FormControl,
  FormErrorMessage,
  ToggleGroup,
  ToggleGroupItem
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { RecipientsInput } from "./EmailRecipients";

/**
 * An email's recipients as a mail client lays them out: one box, a row per
 * line (To, CC, BCC) with its label on the left, and the rarer lines behind
 * a button at the end of the first.
 *
 * A collapsed row is not rendered, so its addresses are not posted: open it
 * with `defaultShown` when it starts with some.
 *
 * ```tsx
 * <Recipients.Root defaultShown={defaultCc.length ? ["cc"] : []}>
 *   <Recipients.Row
 *     label="To"
 *     end={
 *       <>
 *         <Recipients.Reveal row="cc">CC</Recipients.Reveal>
 *         <Recipients.Reveal row="bcc">BCC</Recipients.Reveal>
 *       </>
 *     }
 *   >
 *     <CustomerContact name="customerContact" label="" aria-label="To" />
 *   </Recipients.Row>
 *   <Recipients.Row id="cc" label="CC" htmlFor="cc" collapsed>
 *     <Recipients.Input name="cc" />
 *   </Recipients.Row>
 *   <Recipients.Row id="bcc" label="BCC" htmlFor="bcc" collapsed>
 *     <Recipients.Input name="bcc" />
 *   </Recipients.Row>
 * </Recipients.Root>
 * ```
 */

type RecipientsState = {
  shown: ReadonlySet<string>;
  show: (row: string) => void;
  /** The row a Reveal just opened: it takes the focus as it mounts. */
  revealed: string | null;
  /** That row has the focus: a later remount must not take it again. */
  settle: () => void;
};

const RecipientsContext = createContext<RecipientsState | null>(null);

function useRecipients(): RecipientsState {
  const state = useContext(RecipientsContext);
  if (!state) throw new Error("Recipients parts go inside <Recipients.Root>");
  return state;
}

function Root({
  children,
  className,
  defaultShown = []
}: {
  children: ReactNode;
  className?: string;
  /** Collapsed rows open from the start. */
  defaultShown?: string[];
}) {
  const [shown, setShown] = useState<ReadonlySet<string>>(
    () => new Set(defaultShown)
  );
  const [revealed, setRevealed] = useState<string | null>(null);
  const state = useMemo<RecipientsState>(
    () => ({
      shown,
      revealed,
      show: (row) => {
        setShown((prev) => new Set(prev).add(row));
        setRevealed(row);
      },
      settle: () => setRevealed(null)
    }),
    [shown, revealed]
  );
  return (
    <RecipientsContext.Provider value={state}>
      <div
        className={cn(
          // A line under every row that follows a shown one: hidden rows draw none.
          "w-full overflow-hidden rounded-md border border-input [&>*]:border-input [&>:not([hidden])~*]:border-t",
          className
        )}
      >
        {children}
      </div>
    </RecipientsContext.Provider>
  );
}

/**
 * One line of the box. A `collapsed` row stays hidden until a `Reveal` for
 * its `id` is pressed; it then stays. A `hidden` row keeps what was typed in
 * it, for when it shows again.
 */
function Row({
  id,
  label,
  htmlFor,
  end,
  collapsed = false,
  hidden = false,
  children
}: {
  id?: string;
  label: ReactNode;
  /** The id of the row's input, so its label focuses it. */
  htmlFor?: string;
  /** At the end of the line: `Reveal` buttons. */
  end?: ReactNode;
  collapsed?: boolean;
  hidden?: boolean;
  children: ReactNode;
}) {
  const { shown, revealed, settle } = useRecipients();
  const isShown = !collapsed || (!!id && shown.has(id));
  const content = useRef<HTMLDivElement>(null);
  // Focus once, as a Reveal mounts the row: not when it starts open.
  const takesFocus = isShown && collapsed && revealed === id;
  useEffect(() => {
    if (!takesFocus) return;
    content.current
      ?.querySelector<HTMLElement>("input:not([type=hidden])")
      ?.focus();
    settle();
  }, [takesFocus, settle]);
  if (!isShown) return null;
  return (
    <div
      hidden={hidden}
      className={cn(
        "flex items-start gap-3 px-3 transition-colors duration-150 focus-within:bg-muted/40",
        // A combobox in the row loses its own box: the row is the field.
        "[&_[role=combobox]]:border-0 [&_[role=combobox]]:bg-transparent [&_[role=combobox]]:px-0 [&_[role=combobox]]:shadow-none [&_[role=combobox]]:focus:ring-0",
        collapsed &&
          "animate-in fade-in-0 duration-150 ease-out motion-safe:slide-in-from-top-1"
      )}
    >
      <label
        htmlFor={htmlFor}
        className="flex h-10 w-9 shrink-0 items-center text-sm text-muted-foreground max-md:h-11"
      >
        {label}
      </label>
      <div ref={content} className="min-w-0 flex-1">
        {children}
      </div>
      {end && (
        <div className="flex h-10 shrink-0 items-center gap-1 max-md:h-11">
          {end}
        </div>
      )}
    </div>
  );
}

/** Shows the collapsed `row`, then goes away. */
function Reveal({ row, children }: { row: string; children: ReactNode }) {
  const { shown, show } = useRecipients();
  if (shown.has(row)) return null;
  return (
    <button
      type="button"
      onClick={() => show(row)}
      className="rounded px-1.5 py-0.5 text-sm text-muted-foreground transition-[color,transform] duration-150 ease-out hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}

/** A list of addresses, posted as `name[i]`, drawn by its row. */
function Input({
  name,
  ...props
}: Omit<ComponentProps<typeof RecipientsInput>, "bare">) {
  const { error } = useField(name);
  return (
    <FormControl
      data-testid={getTestId("field", name)}
      isInvalid={!!error}
      className="gap-y-0"
    >
      <RecipientsInput name={name} bare {...props} />
      {error && <FormErrorMessage className="pb-2">{error}</FormErrorMessage>}
    </FormControl>
  );
}

type RecipientsSearch = Pick<
  ComponentProps<typeof RecipientsInput>,
  "type" | "customerId"
>;

/** The To row's CC and BCC buttons, which open the `Copies` rows. */
function RevealCopies() {
  const { t } = useLingui();
  return (
    <>
      <Reveal row="cc">{t`CC`}</Reveal>
      <Reveal row="bcc">{t`BCC`}</Reveal>
    </>
  );
}

/** The CC and BCC rows, collapsed until revealed. `hidden` keeps what was
 *  typed while they do not apply. */
function Copies({
  search,
  hidden
}: {
  /** Whom CC and BCC suggest. */
  search?: RecipientsSearch;
  hidden?: boolean;
}) {
  const { t } = useLingui();
  return (
    <>
      <Row id="cc" label={t`CC`} htmlFor="cc" collapsed hidden={hidden}>
        <Input name="cc" {...search} />
      </Row>
      <Row id="bcc" label={t`BCC`} htmlFor="bcc" collapsed hidden={hidden}>
        <Input
          name="bcc"
          placeholder={t`Hidden from the other recipients`}
          {...search}
        />
      </Row>
    </>
  );
}

/**
 * An email's To row, with CC and BCC behind buttons at its end: inside a
 * `Root`. `to` is the caller's contact field, drawn bare (`label=""` and an
 * `aria-label`).
 */
function Email({ to, search }: { to: ReactNode; search?: RecipientsSearch }) {
  const { t } = useLingui();
  return (
    <>
      <Row label={t`To`} end={<RevealCopies />}>
        {to}
      </Row>
      <Copies search={search} />
    </>
  );
}

/**
 * How a document goes out, and to whom, as one box: a Send row (`options`),
 * then To with CC and BCC behind buttons for Email. Posts `notification`,
 * `cc` and `bcc`; `to` is the caller's contact field, drawn bare
 * (`label=""` and an `aria-label`).
 *
 * A `note` takes the recipients' place, as "None" does with its own line.
 * Rows that don't apply hide rather than unmount, so what was typed stays:
 * the server reads cc and bcc for Email only.
 */
function Send<V extends string>({
  value,
  onChange,
  options,
  to,
  note,
  search,
  hasDefaultCc = false,
  hasDefaultBcc = false,
  "aria-label": ariaLabel
}: {
  value: V;
  onChange: (value: V) => void;
  /** Every way to send; "None" is Don't send. */
  options: { value: V; label: ReactNode }[];
  to: ReactNode;
  /** In place of the recipients, e.g. a share link. */
  note?: ReactNode;
  /** Whom CC and BCC suggest. */
  search?: RecipientsSearch;
  /** CC starts open: a collapsed row would post none of its addresses. */
  hasDefaultCc?: boolean;
  /** BCC starts open, as CC does. */
  hasDefaultBcc?: boolean;
  "aria-label": string;
}) {
  const { t } = useLingui();
  const shownNote =
    note ??
    (value === "None" ? <Trans>Nothing will be sent.</Trans> : undefined);
  return (
    <>
      <Hidden name="notification" value={value} />
      <Root
        defaultShown={[
          ...(hasDefaultCc ? ["cc"] : []),
          ...(hasDefaultBcc ? ["bcc"] : [])
        ]}
      >
        <Row label={t`Send`}>
          <div className="flex h-10 items-center max-md:h-11">
            <ToggleGroup
              type="single"
              aria-label={ariaLabel}
              value={value}
              onValueChange={(next) => {
                if (next) onChange(next as V);
              }}
              className="w-full gap-0 rounded-lg border border-border bg-muted p-0.5"
            >
              {options.map((option) => (
                <ToggleGroupItem
                  key={option.value}
                  value={option.value}
                  className="h-6 flex-1 rounded-md border border-transparent bg-transparent px-2.5 text-xs font-medium text-muted-foreground transition-[background-color,color,box-shadow,transform] duration-150 ease-out hover:bg-transparent hover:text-foreground active:scale-[0.97] data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-button-base hover:data-[state=on]:bg-background"
                >
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </Row>
        {shownNote && (
          <div className="px-3 py-2.5 text-sm text-muted-foreground">
            {shownNote}
          </div>
        )}
        <Row
          label={t`To`}
          hidden={!!shownNote}
          end={value === "Email" && <RevealCopies />}
        >
          {to}
        </Row>
        <Copies search={search} hidden={value !== "Email"} />
      </Root>
    </>
  );
}

export const Recipients = { Root, Row, Reveal, Input, Email, Send };
