// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  IconButton,
  NumberField,
  NumberInput,
  Popover,
  PopoverContent,
  PopoverTrigger
} from "@carbon/react";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { LuChevronLeft, LuCirclePlus, LuX } from "react-icons/lu";
import { useShallow } from "zustand/react/shallow";
import { text } from "./field-values";
import { Section, useRowForm } from "./InspectorForm";
import {
  useLabels,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import {
  EMPTY_KEYS,
  EMPTY_USES,
  groupKey,
  isGone,
  type KitUse,
  kitUseRefusals,
  type MethodModel,
  operationLabels,
  type RowKey,
  rowValues
} from "./state/model";

type KitContents = ReadonlyMap<string, ReadonlyMap<string, number>>;

/**
 * The kit lines a step may use parts of: those on no operation, which are
 * issued before the first, and those on its operation or one before it, in
 * the editor's order. Only a saved kit line has contents to pick from.
 */
function kitsSuppliedBy(
  m: MethodModel,
  operation: RowKey,
  kitContents: KitContents
): RowKey[] {
  const operations = m.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS;
  const owners = [
    null,
    ...operations.slice(0, operations.indexOf(operation) + 1)
  ];
  return owners.flatMap((owner) =>
    (m.children.get(groupKey(owner, "material")) ?? EMPTY_KEYS).filter(
      (key) => {
        const id = m.rows.get(key)?.id;
        return !!id && kitContents.has(id) && !isGone(m, key);
      }
    )
  );
}

/** Names one point of use on a step: its kit line and part. */
const kitUseKey = (kit: RowKey, itemId: string) => `${kit}|${itemId}`;

/** How much of each kit part the method's steps use, by `kitUseKey`. */
function usePlacedKitParts() {
  // "kit|item=quantity" lines: a string, so the same totals are no new render.
  const placedText = useMethodEditor((s) => {
    const totals = new Map<string, number>();
    for (const [at, list] of s.model.uses)
      if (!isGone(s.model, at))
        for (const u of list) {
          const key = kitUseKey(u.kit, u.itemId);
          totals.set(key, (totals.get(key) ?? 0) + u.quantity);
        }
    return [...totals].map(([key, qty]) => `${key}=${qty}`).join("\n");
  });
  return useMemo(
    () =>
      new Map(
        placedText
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const at = line.lastIndexOf("=");
            return [line.slice(0, at), Number(line.slice(at + 1))] as const;
          })
      ),
    [placedText]
  );
}

/**
 * What a step's kit section shows: its points of use, the kits it may take
 * parts of, the parts of each still to choose, and the refusals of its uses.
 */
function useStepKitUses(step: RowKey, operation: RowKey) {
  const labels = useLabels();
  const kitContents = useMethodEditor((s) => s.head.kitContents);
  const uses = useMethodEditor(
    useShallow((s) =>
      (s.model.uses.get(step) ?? EMPTY_USES).filter(
        (u) => !isGone(s.model, u.kit)
      )
    )
  );
  const supplied = useMethodEditor(
    useShallow((s) => kitsSuppliedBy(s.model, operation, s.head.kitContents))
  );
  // Strings, so a new list of the same refusals is no new render.
  const refusals = useMethodEditor(
    useShallow((s) =>
      kitUseRefusals(s.model, step, s.head.kitContents).map(
        (r) => `${r.code}|${kitUseKey(r.kit, r.itemId)}`
      )
    )
  );
  const kitKeys = useMemo(
    () => [...new Set([...supplied, ...uses.map((u) => u.kit)])],
    [supplied, uses]
  );
  // [saved id, item id, description, operation label] per kit.
  const kitValues = useMethodEditor(
    useShallow((s) => {
      const opLabels = operationLabels(s.model);
      return kitKeys.flatMap((key) => {
        const r = s.model.rows.get(key);
        const v = r ? rowValues(r, s.model.edits.get(key)) : {};
        const op = s.model.parent.get(key) ?? null;
        return [
          r?.id ?? "",
          text(v.itemId),
          text(v.description),
          op ? (opLabels.get(op) ?? "") : ""
        ];
      });
    })
  );
  const placed = usePlacedKitParts();

  const view = useMemo(() => {
    const itemName = (itemId: string) =>
      labels.items[itemId]?.readableIdWithRevision ?? itemId;
    const kits = new Map(
      kitKeys.map((key, i) => {
        const [id, itemId, description, op] = kitValues.slice(i * 4, i * 4 + 4);
        return [
          key,
          {
            key,
            name:
              labels.items[itemId!]?.readableIdWithRevision ??
              (description || "…"),
            secondary: description || labels.items[itemId!]?.name,
            operation: op!,
            contents: kitContents.get(id!) ?? new Map<string, number>()
          }
        ];
      })
    );
    const usedHere = new Set(uses.map((u) => kitUseKey(u.kit, u.itemId)));
    const choosable = supplied
      .map((key) => kits.get(key)!)
      .map((kit) => ({
        ...kit,
        parts: [...kit.contents]
          .filter(([itemId]) => !usedHere.has(kitUseKey(kit.key, itemId)))
          .map(([itemId, perKit]) => ({
            itemId,
            perKit,
            left: Math.max(
              0,
              perKit - (placed.get(kitUseKey(kit.key, itemId)) ?? 0)
            ),
            name: itemName(itemId),
            secondary: labels.items[itemId]?.name
          }))
          // What is all placed goes last.
          .sort((a, b) => Number(a.left === 0) - Number(b.left === 0))
      }))
      .filter((kit) => kit.parts.length > 0);
    return { kits, choosable, itemName };
  }, [kitKeys, kitValues, kitContents, labels, placed, supplied, uses]);

  return { uses, supplied, refusals, view };
}

type ChoosableKit = ReturnType<
  typeof useStepKitUses
>["view"]["choosable"][number];

/** The refusal codes of one point of use, from the `code|kit|item` strings. */
const codesOf = (refusals: readonly string[], key: string) =>
  refusals
    .filter((r) => r.slice(r.indexOf("|") + 1) === key)
    .map((r) => r.slice(0, r.indexOf("|")));

/**
 * A step's points of use: the parts of a kit line that the step uses. A kit
 * is issued whole where it is supplied; its parts are used at later steps.
 * Each add, remove or quantity is one change and one undo step. The rules the
 * server enforces on save show under the row they name.
 */
export function StepKitUses({ operation }: { operation: RowKey }) {
  const { t } = useLingui();
  const { row, isDisabled } = useRowForm();
  const step = row.key;
  const store = useMethodEditorStore();
  const labels = useLabels();
  const { uses, supplied, refusals, view } = useStepKitUses(step, operation);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<RowKey | null>(null);

  if (supplied.length === 0 && uses.length === 0) return null;
  if (isDisabled && uses.length === 0) return null;

  const add = (kitKey: RowKey, itemId: string, perKit: number) => {
    const { model } = store.getState();
    let used = 0;
    for (const [s, list] of model.uses)
      if (!isGone(model, s))
        for (const u of list)
          if (u.kit === kitKey && u.itemId === itemId) used += u.quantity;
    // What is left of the kit's quantity, or all of it when none is left.
    const quantity = perKit - used > 0 ? perKit - used : perKit;
    store.getState().addKitUse(step, { kit: kitKey, itemId, quantity });
  };

  const picker = !isDisabled && (
    <KitPartPicker
      choosable={view.choosable}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPicked(null);
      }}
      picked={picked}
      onPick={setPicked}
      onAdd={add}
    />
  );

  return (
    <Section title={t`Kit parts used here`} action={picker} grid={false}>
      {uses.length === 0 ? (
        <p className="w-full text-xs text-muted-foreground">
          {t`No kit parts`}
        </p>
      ) : (
        <div className="flex w-full flex-col gap-2">
          {uses.map((use) => {
            const key = kitUseKey(use.kit, use.itemId);
            const kit = view.kits.get(use.kit);
            return (
              <KitUseRow
                key={key}
                step={step}
                use={use}
                part={view.itemName(use.itemId)}
                partName={labels.items[use.itemId]?.name}
                kitName={kit?.name ?? "…"}
                perKit={kit?.contents.get(use.itemId) ?? 0}
                codes={codesOf(refusals, key)}
                isDisabled={isDisabled}
              />
            );
          })}
        </div>
      )}
    </Section>
  );
}

/** The button that opens the kits a step may take parts of, then one kit's parts. */
function KitPartPicker({
  choosable,
  open,
  onOpenChange,
  picked,
  onPick,
  onAdd
}: {
  choosable: ChoosableKit[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  picked: RowKey | null;
  onPick: (kit: RowKey | null) => void;
  onAdd: (kit: RowKey, itemId: string, perKit: number) => void;
}) {
  const { t } = useLingui();
  // With one kit to pick from, the picker opens on its parts.
  const kit =
    choosable.find((k) => k.key === picked) ??
    (choosable.length === 1 ? choosable[0] : undefined);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<LuCirclePlus />}
          isDisabled={choosable.length === 0}
        >
          {t`Add kit parts`}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[280px] p-0"
        onWheel={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
      >
        <Command key={kit?.key ?? "kits"}>
          <CommandInput
            placeholder={kit ? t`Search parts...` : t`Search kits...`}
          />
          <CommandList>
            <CommandEmpty>{t`No results`}</CommandEmpty>
            {kit ? (
              <>
                {choosable.length > 1 && (
                  <CommandItem
                    value="__kits"
                    onSelect={() => onPick(null)}
                    className="flex items-center gap-2 text-muted-foreground"
                  >
                    <LuChevronLeft aria-hidden />
                    {t`All kits`}
                  </CommandItem>
                )}
                <CommandGroup heading={kit.name}>
                  {kit.parts.map((part) => (
                    <PickerOption
                      key={part.itemId}
                      value={`${part.name} ${part.secondary ?? ""} ${part.itemId}`}
                      name={part.name}
                      secondary={part.secondary}
                      end={
                        part.left === 0
                          ? t`All placed`
                          : t`${part.left} left of ${part.perKit}`
                      }
                      isDisabled={part.left === 0}
                      onSelect={() => onAdd(kit.key, part.itemId, part.perKit)}
                    />
                  ))}
                </CommandGroup>
              </>
            ) : (
              <CommandGroup heading={t`Kits`}>
                {choosable.map((k) => (
                  <PickerOption
                    key={k.key}
                    value={`${k.name} ${k.secondary ?? ""} ${k.key}`}
                    name={k.name}
                    secondary={k.secondary}
                    end={k.operation || t`No operation`}
                    onSelect={() => onPick(k.key)}
                  />
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** One point of use: its part and kit, its quantity, and what the save refuses about it. */
function KitUseRow({
  step,
  use,
  part,
  partName,
  kitName,
  perKit,
  codes,
  isDisabled
}: {
  step: RowKey;
  use: KitUse;
  /** The part's id, as the row shows it. */
  part: string;
  partName: string | undefined;
  kitName: string;
  /** How many of the part one kit holds. */
  perKit: number;
  codes: string[];
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const messageOf = (code: string) => {
    if (code === "use_not_in_kit") return t`${part} is not in ${kitName}.`;
    if (code === "use_upstream")
      return t`${kitName} is supplied after this step.`;
    return t`More than ${perKit} per kit is used.`;
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3 rounded-lg border px-3 py-2">
        <span className="size-2 shrink-0 rounded-full bg-muted-foreground/40" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm">{part}</span>
          <span className="truncate text-xs text-muted-foreground">
            {[partName, t`Kit ${kitName}`].filter(Boolean).join(" · ")}
          </span>
        </div>
        {isDisabled ? (
          <span className="shrink-0 rounded-md border px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
            ×{use.quantity}
          </span>
        ) : (
          <>
            <NumberField
              value={use.quantity}
              minValue={0}
              step={INPUT_STEP.quantity}
              formatOptions={INPUT_FORMAT.quantity}
              onChange={(next) => {
                if (Number.isFinite(next) && next > 0 && next !== use.quantity)
                  store
                    .getState()
                    .setKitUseQuantity(step, use.kit, use.itemId, next);
              }}
              className="w-20 shrink-0"
              aria-label={t`Quantity of ${part}`}
            >
              <NumberInput size="sm" className="h-8 pr-2 text-right text-xs" />
            </NumberField>
            <IconButton
              aria-label={t`Remove ${part}`}
              icon={<LuX />}
              variant="secondary"
              size="sm"
              onClick={() =>
                store.getState().removeKitUse(step, use.kit, use.itemId)
              }
            />
          </>
        )}
      </div>
      {codes.map((code) => (
        <p key={code} className="px-3 text-xs text-destructive">
          {messageOf(code)}
        </p>
      ))}
    </div>
  );
}

/** One picker row: a kit, or a part of one. */
function PickerOption({
  value,
  name,
  secondary,
  end,
  isDisabled = false,
  onSelect
}: {
  value: string;
  name: string;
  secondary?: string;
  end: string;
  isDisabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <CommandItem
      aria-label={[name, secondary].filter(Boolean).join(" ")}
      value={value}
      disabled={isDisabled}
      onSelect={onSelect}
      className="flex items-center justify-between gap-4"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{name}</span>
        {secondary && (
          <span className="truncate text-xs text-muted-foreground">
            {secondary}
          </span>
        )}
      </div>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {end}
      </span>
    </CommandItem>
  );
}
