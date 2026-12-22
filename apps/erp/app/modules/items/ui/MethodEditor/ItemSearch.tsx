// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandLoading,
  CommandTrigger,
  FormControl,
  FormLabel,
  Modal,
  ModalContent,
  ModalTitle
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  createContext,
  type ReactNode,
  useContext,
  useDeferredValue,
  useState
} from "react";
import type { loader as itemSearchLoader } from "~/routes/api+/items.search";
import { path } from "~/utils/path";
import { useLabels, useMethodEditorStore } from "./state/hooks";

export type SearchedItem = {
  id: string;
  readableIdWithRevision: string | null;
  name: string;
  type: string;
  unitOfMeasureCode: string | null;
  itemTrackingType: string | null;
  looseKit: boolean;
};

export const PART_TYPES = ["Part", "Material", "Consumable"] as const;
export const TOOL_TYPES = ["Tool"] as const;

const ChangeNoticeContext = createContext<string | null>(null);

/**
 * The change notice that owns the method edited: its searches also list the
 * notice's own items, which stay inactive until it is released.
 */
export function ItemSearchChangeNotice({
  changeNoticeId,
  children
}: {
  changeNoticeId: string | null;
  children: ReactNode;
}) {
  return (
    <ChangeNoticeContext.Provider value={changeNoticeId}>
      {children}
    </ChangeNoticeContext.Provider>
  );
}

/**
 * Finds an item by id or name on the server, a page at a time, so the editor
 * never loads the company's item list. A pick records the item's label in
 * the editor, so the tree and inspector name it at once.
 */
export function ItemSearchDialog({
  open,
  title,
  types,
  onPick,
  onClose
}: {
  open: boolean;
  title: string;
  types: readonly string[];
  onPick: (item: SearchedItem) => void;
  onClose: () => void;
}) {
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent
        aria-describedby={undefined}
        className="overflow-hidden p-0"
      >
        <ModalTitle className="sr-only">{title}</ModalTitle>
        {open && <ItemResults title={title} types={types} onPick={onPick} />}
      </ModalContent>
    </Modal>
  );
}

/** The search list alone, for a palette that owns its own dialog. */
export function ItemResults({
  title,
  types,
  onPick
}: {
  title: string;
  types: readonly string[];
  onPick: (item: SearchedItem) => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const changeNoticeId = useContext(ChangeNoticeContext);
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim());
  const result = useLoaderQuery<typeof itemSearchLoader>(
    path.to.api.itemSearch({ q, types: [...types], limit: 20, changeNoticeId }),
    { keepPreviousData: true }
  );
  const items = result.data?.data ?? [];

  const pick = (item: SearchedItem) => {
    store.getState().addLabels({
      items: {
        [item.id]: {
          readableIdWithRevision: item.readableIdWithRevision ?? item.name,
          name: item.name,
          unitOfMeasureCode: item.unitOfMeasureCode,
          itemTrackingType: item.itemTrackingType,
          looseKit: item.looseKit
        }
      }
    });
    onPick(item);
  };

  return (
    // The server ranks and filters; cmdk's own filter would hide its matches.
    <Command shouldFilter={false}>
      <CommandInput
        aria-label={title}
        placeholder={t`Search by id or name`}
        value={query}
        onValueChange={setQuery}
      />
      <CommandList>
        {result.isPending ? (
          <CommandLoading>{t`Searching…`}</CommandLoading>
        ) : result.error ? (
          <CommandEmpty>{t`The search failed. Try again.`}</CommandEmpty>
        ) : (
          <CommandEmpty>{t`No item matches`}</CommandEmpty>
        )}
        <CommandGroup>
          {items.map((item) => (
            <CommandItem
              key={item.id}
              value={item.id}
              aria-label={[item.readableIdWithRevision, item.name]
                .filter(Boolean)
                .join(" ")}
              onSelect={() => pick(item)}
            >
              <span className="w-40 shrink-0 truncate font-medium whitespace-nowrap">
                {item.readableIdWithRevision}
              </span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {item.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {item.type}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/** A field that shows the chosen item by its label and changes it through `ItemSearchDialog`. */
export function ItemSearchButton({
  value,
  label,
  types,
  isDisabled,
  onPick
}: {
  value: string | null;
  label: string;
  types: readonly string[];
  isDisabled: boolean;
  onPick: (item: SearchedItem) => void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const item = useLabels().items[value ?? ""];
  // Drawn like the form's other pickers, so it lines up with the inputs beside it.
  return (
    <FormControl isDisabled={isDisabled}>
      <FormLabel>{label}</FormLabel>
      <CommandTrigger
        disabled={isDisabled}
        aria-label={t`Change ${label}`}
        onClick={() => setOpen(true)}
      >
        {item ? (
          // The trigger line-clamps its child spans, which undoes flex, so
          // the gap is a margin.
          <span className="min-w-0 flex-1 truncate text-left">
            {item.readableIdWithRevision}
            <span className="ml-2 text-muted-foreground">{item.name}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 text-left text-muted-foreground">
            <Trans>Choose…</Trans>
          </span>
        )}
      </CommandTrigger>
      <ItemSearchDialog
        open={open}
        title={label}
        types={types}
        onClose={() => setOpen(false)}
        onPick={(picked) => {
          setOpen(false);
          onPick(picked);
        }}
      />
    </FormControl>
  );
}
