// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { cn, type JSONContent, RichTextView } from "@carbon/react";
import { Editor, type MentionSuggestion } from "@carbon/react/Editor";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useRef,
  useState
} from "react";
import { LuPencil } from "react-icons/lu";
import type { ReturnType as RuleReturnType } from "~/components/Configurator/types";
import { Boolean } from "~/components/Form";
import { useImageUpload } from "~/hooks/useImageUpload";
import { methodRowFieldsValidator } from "~/modules/items/items.models";
import { canWriteField, type MethodLabels } from "~/modules/items/items.utils";
import { FieldRuleButton, useTakesRules } from "./InspectorRules";
import {
  type RowView,
  useIsOff,
  useLabels,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import { useReportTyping } from "./state/typing";

export const options = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value }));

export const text = (value: unknown) =>
  value === null || value === undefined ? "" : String(value);

type RowFormApi = {
  row: RowView;
  isDisabled: boolean;
  /** One undo step for the fields given. */
  set: (fields: Record<string, unknown>) => void;
  /** Sets a field back to its saved value and shows it. */
  revert: (field: string) => void;
  /** Remounts the fields, to show values set by code rather than typed. */
  reload: () => void;
};

const RowFormContext = createContext<RowFormApi | null>(null);

export function useRowForm(): RowFormApi {
  const api = useContext(RowFormContext);
  if (!api) throw new Error("useRowForm needs a RowForm");
  return api;
}

/**
 * One form for the selected row. Fields commit to the store on blur or
 * close; the form is keyed by the store's reset key, so undo and redo show
 * the restored values, and typing never remounts it.
 */
export function RowForm({
  row,
  isDisabled,
  children
}: {
  row: RowView;
  isDisabled: boolean;
  children: ReactNode;
}) {
  const store = useMethodEditorStore();
  const resetKey = useMethodEditor((s) => s.resetKey);
  const [reloads, setReloads] = useState(0);
  const api = useMemo<RowFormApi>(() => {
    const set = (fields: Record<string, unknown>) =>
      store.getState().setFields(row.key, fields);
    const reload = () => setReloads((n) => n + 1);
    return {
      row,
      isDisabled,
      set,
      reload,
      revert: (field) => {
        set({ [field]: row.data[field] ?? null });
        reload();
      }
    };
  }, [row, isDisabled, store]);
  return (
    <RowFormContext.Provider value={api}>
      <ValidatedForm
        key={`${row.key}:${resetKey}:${reloads}`}
        validator={methodRowFieldsValidator}
        defaultValues={row.values}
        isDisabled={isDisabled}
        // Enter must not post the form: changes are saved on review.
        onSubmit={(_, event) => event.preventDefault()}
        className="@container flex flex-col gap-6"
      >
        {children}
      </ValidatedForm>
    </RowFormContext.Provider>
  );
}

/**
 * Property rows: each `Field`'s form control lays its own label beside its
 * input once the pane is wide enough, and stacks them when it is narrow. The
 * label stays the control's own, so its accessible name and glossary help
 * are kept. Children are `Field`s: `Field div > FormControl div > label, input,
 * helper`; anything after the label goes in the value column, and so does a
 * Field's "Before your edit" line.
 */
const PROPERTY_ROWS = cn(
  "flex flex-col gap-3",
  "@md:[&>div>div:first-child]:grid @md:[&>div>div:first-child]:grid-cols-[8rem_minmax(0,1fr)]",
  "@md:[&>div>div:first-child]:items-center @md:[&>div>div:first-child]:gap-x-3 @md:[&>div>div:first-child]:gap-y-1",
  "@md:[&>div>div:first-child>*:not(label)]:col-start-2",
  "@md:[&>div>p]:pl-[8.75rem]"
);

/**
 * A group of fields. `grid` (the default) shows them as property rows: label
 * beside value. With `grid={false}` the children lay themselves out. A title
 * is only for a group the reader needs named.
 */
export function Section({
  title,
  description,
  action,
  children,
  grid = true
}: {
  title?: ReactNode;
  description?: ReactNode;
  /** A control at the title's end, such as "Add step". */
  action?: ReactNode;
  children: ReactNode;
  grid?: boolean;
}) {
  return (
    <section className="flex flex-col gap-3">
      {(title || description || action) && (
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
          {/* In a narrow pane the action goes below the title, not beside a squeezed one. */}
          <div className="flex min-w-40 flex-1 flex-col gap-0.5">
            {title && (
              <h3 className="text-sm font-medium text-foreground">{title}</h3>
            )}
            {description && (
              <p className="text-xs text-muted-foreground text-pretty">
                {description}
              </p>
            )}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {grid ? <div className={PROPERTY_ROWS}>{children}</div> : children}
    </section>
  );
}

/**
 * The row's name, set as the pane's title: a borderless input that shows a
 * border only on hover and focus. It is the one place the name is edited.
 */
export function TitleField({
  name,
  label,
  placeholder,
  rule
}: {
  name: string;
  label: string;
  placeholder: string;
  /** What a configuration rule of the name returns, for a configurable item. */
  rule?: RuleReturnType;
}) {
  const { row, set, isDisabled } = useRowForm();
  const typing = useReportTyping(row.key);
  return (
    <Field name={name} label={label} rule={rule} ruleInline>
      {/* The test id @carbon/form's fields carry, around the control a test reads. */}
      <div
        data-testid={getTestId("field", name)}
        // The pencil shows it can be edited; it sits in the input's right padding, so nothing moves.
        className="group/title relative -mx-2 w-[calc(100%+1rem)]"
      >
        <input
          name={name}
          aria-label={label}
          defaultValue={text(row.values[name])}
          placeholder={placeholder}
          disabled={isDisabled}
          autoComplete="off"
          className="h-9 w-full min-w-0 rounded-md border border-transparent bg-transparent pr-8 pl-2 text-lg font-semibold tracking-tight text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 hover:border-border hover:bg-muted/40 focus-visible:border-ring focus-visible:bg-background focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:hover:border-transparent disabled:hover:bg-transparent"
          onChange={(e) => typing.type(name, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.currentTarget.value = text(row.values[name]);
              e.currentTarget.blur();
            }
          }}
          onBlur={(e) => {
            if (e.currentTarget.value !== text(row.values[name]))
              set({ [name]: e.currentTarget.value });
            typing.done();
          }}
        />
        {!isDisabled && (
          <LuPencil
            aria-hidden
            className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity duration-150 ease-out group-hover/title:opacity-100 group-focus-within/title:opacity-0"
          />
        )}
      </div>
    </Field>
  );
}

const ID_LABELS: Partial<Record<string, Exclude<keyof MethodLabels, "items">>> =
  {
    processId: "processes",
    workCenterId: "workCenters",
    procedureId: "procedures",
    operationSupplierProcessId: "supplierProcesses"
  };
const ITEM_FIELDS = new Set(["itemId", "toolId"]);

/** A saved value in words: names for ids, never the id itself. */
function useSavedText() {
  const { t } = useLingui();
  const labels = useLabels();
  return (field: string, value: unknown): string => {
    if (
      value === null ||
      value === undefined ||
      value === "" ||
      (Array.isArray(value) && value.length === 0)
    )
      return t`empty`;
    const names = ID_LABELS[field];
    if (names) return labels[names][String(value)] ?? t`another one`;
    if (ITEM_FIELDS.has(field))
      return (
        labels.items[String(value)]?.readableIdWithRevision ?? t`another item`
      );
    if (field === "storageUnitIds") return t`other storage units`;
    if (field.endsWith("Id")) return t`another document`;
    if (typeof value === "boolean") return value ? t`Yes` : t`No`;
    if (Array.isArray(value)) return value.join(", ");
    if (typeof value === "object") return t`the earlier text`;
    return String(value);
  };
}

/**
 * A field with, once edited, its saved value under it and an Undo that sets
 * it back. A new row has no saved value to show. It renders nothing when the
 * root's table has no such column.
 */
export function Field({
  name,
  label,
  className,
  rule,
  ruleInline = false,
  children
}: {
  name: string;
  label: string;
  className?: string;
  /** What a configuration rule of this field returns: a configurable item's field gets a rule button. */
  rule?: RuleReturnType;
  /** The rule button after the control, for a field whose label is hidden. */
  ruleInline?: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { row, revert, isDisabled } = useRowForm();
  const rootType = useMethodEditor((s) => s.root.type);
  const edited = useMethodEditor(
    (s) => s.model.edits.get(row.key)?.has(name) ?? false
  );
  const saved = useSavedText()(name, row.data[name]);
  const takesRules = useTakesRules(row) && rule !== undefined;
  // The method tables of items, quotes and jobs do not hold the same columns.
  if (!canWriteField(rootType, row.entity, name)) return null;
  const ruleButton = takesRules && rule && (
    <FieldRuleButton
      row={row}
      name={name}
      label={label}
      returnType={rule}
      className={
        ruleInline
          ? "shrink-0"
          : // Beside the label: above the input when stacked, at the end of the label column when side by side.
            "absolute -top-1 right-0 @md:top-1 @md:right-auto @md:left-[6.5rem]"
      }
    />
  );
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1",
        takesRules && !ruleInline && "relative [&>div:first-child>label]:pr-7",
        className
      )}
    >
      {takesRules && ruleInline ? (
        <div className="flex min-w-0 items-center gap-1">
          <div className="min-w-0 flex-1">{children}</div>
          {ruleButton}
        </div>
      ) : (
        <>
          {children}
          {ruleButton}
        </>
      )}
      {edited && row.id !== null && (
        <p className="text-xs text-muted-foreground">
          <Trans>Before your edit: {saved}</Trans>{" "}
          <button
            type="button"
            className="font-medium text-foreground underline-offset-2 hover:underline disabled:opacity-50"
            aria-label={t`Undo the edit of ${label}`}
            disabled={isDisabled}
            onClick={() => revert(name)}
          >
            <Trans>Undo</Trans>
          </button>
        </p>
      )}
    </div>
  );
}

/**
 * The Visible switch of an operation or step. One that is invisible stays on the method
 * but is left off the jobs and quotes made from it; its number stays. Only a
 * make method has the switch (`Field` shows nothing elsewhere).
 */
export function VisibleField({ className }: { className?: string }) {
  const { t } = useLingui();
  const { row, set } = useRowForm();
  const on = row.values.active !== false;
  // A step of an invisible operation is invisible too, whatever its own switch.
  const offByOperation = useIsOff(row.key) && on;
  const helperText = offByOperation
    ? t`Its operation is invisible, so jobs and quotes leave this step out too.`
    : row.entity === "step"
      ? t`An invisible step stays on the method; jobs and quotes leave it out.`
      : t`An invisible operation stays on the method; jobs and quotes leave it out.`;
  return (
    <Field name="active" label={t`Visible`} className={className}>
      <Boolean
        name="active"
        label={t`Visible`}
        value={on}
        helperText={helperText}
        onChange={(value) => set({ active: value })}
      />
    </Field>
  );
}

/** `@` names a tool or part of the method, from the labels the document carries. */
function useMentions(): { char: string; items: MentionSuggestion[] }[] {
  const head = useMethodEditor((s) => s.head);
  const labels = useLabels();
  return useMemo(() => {
    const ids = new Set<string>();
    for (const tool of head.rows.tool) ids.add(text(tool.toolId));
    for (const part of head.rows.material) ids.add(text(part.itemId));
    const items: MentionSuggestion[] = [];
    for (const id of ids) {
      const item = labels.items[id];
      if (item)
        items.push({
          id,
          label: item.readableIdWithRevision,
          helper: item.name
        });
    }
    return [{ char: "@", items }];
  }, [head, labels]);
}

/**
 * The method's rich-text editor: the pinned toolbar, pasted or dropped images,
 * and `@` for the method's tools and parts. What is typed stays in the editor
 * and goes to `onCommit` when focus leaves it, not on every keystroke.
 */
export function MethodRichTextEditor({
  label,
  placeholder,
  initialValue,
  onType,
  onCommit,
  className
}: {
  label: string;
  placeholder?: string;
  initialValue: JSONContent;
  /** Each keystroke's content, for a view that follows the typing. */
  onType?: (content: JSONContent) => void;
  onCommit: (content: JSONContent) => void;
  className?: string;
}) {
  const onUpload = useImageUpload("parts");
  const mentions = useMentions();
  const typed = useRef<JSONContent | null>(null);
  return (
    <div
      className="overflow-hidden rounded-lg border border-border"
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null))
          return;
        if (typed.current) onCommit(typed.current);
        typed.current = null;
      }}
    >
      <Editor
        label={label}
        toolbar="only"
        placeholder={placeholder}
        initialValue={initialValue}
        onUpload={onUpload}
        mentions={mentions}
        onChange={(content) => {
          typed.current = content;
          onType?.(content);
        }}
        className={cn("min-h-32 px-3 py-2", className)}
      />
    </div>
  );
}

/** A rich-text field of the selected row, in the method's editor. */
export function RichTextField({
  name,
  label,
  placeholder
}: {
  name: string;
  label: string;
  placeholder?: string;
}) {
  const { row, set, isDisabled } = useRowForm();
  const typing = useReportTyping(row.key);
  const value = row.values[name];
  // Rows written before rich text hold plain text, or nothing.
  const initial: JSONContent =
    value && typeof value === "object" ? (value as JSONContent) : {};
  return (
    <Field name={name} label={label}>
      {isDisabled ? (
        <RichTextView
          content={initial}
          empty={
            <span className="text-sm text-muted-foreground">
              <Trans>No instruction yet</Trans>
            </span>
          }
          className="prose prose-sm dark:prose-invert"
        />
      ) : (
        <MethodRichTextEditor
          label={label}
          placeholder={placeholder}
          initialValue={initial}
          onType={(content) => typing.type(name, content)}
          onCommit={(content) => {
            set({ [name]: content });
            typing.done();
          }}
        />
      )}
    </Field>
  );
}
