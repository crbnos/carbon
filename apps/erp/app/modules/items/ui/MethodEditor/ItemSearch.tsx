// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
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
  ModalTitle,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  createContext,
  type ReactNode,
  useContext,
  useDeferredValue,
  useState
} from "react";
import { LuCirclePlus } from "react-icons/lu";
import { useDrawerItem, usePermissions, useUser } from "~/hooks";
import PartForm from "~/modules/items/ui/Parts/PartForm";
import ToolForm from "~/modules/items/ui/Tools/ToolForm";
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
  /** The item's default source: what a new line's Source starts as. */
  defaultMethodType?: string | null;
};

/** The columns a picked item carries, as the search returns them. */
const SEARCHED_ITEM_COLUMNS =
  "id, readableIdWithRevision, name, type, unitOfMeasureCode, itemTrackingType, looseKit, defaultMethodType";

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
  excludeIds,
  onPick,
  onClose
}: {
  open: boolean;
  title: string;
  types: readonly string[];
  /** Items never listed: the item the method makes. */
  excludeIds?: readonly string[];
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
        {open && (
          <ItemResults
            title={title}
            types={types}
            excludeIds={excludeIds}
            onPick={onPick}
          />
        )}
      </ModalContent>
    </Modal>
  );
}

/**
 * The search list alone, for a palette that owns its own dialog. With text
 * typed and leave to create parts, it offers a new part named by the text: once
 * saved, it is picked as any other.
 */
export function ItemResults({
  title,
  types,
  excludeIds,
  onPick
}: {
  title: string;
  types: readonly string[];
  /** Items never listed: the item the method makes. */
  excludeIds?: readonly string[];
  onPick: (item: SearchedItem) => void;
}) {
  const { t } = useLingui();
  const changeNoticeId = useContext(ChangeNoticeContext);
  const permissions = usePermissions();
  const newPart = useDrawerItem<string>();
  const { pick, pickCreated } = usePickItem(onPick);
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim());
  const result = useLoaderQuery<typeof itemSearchLoader>(
    path.to.api.itemSearch({ q, types: [...types], limit: 20, changeNoticeId }),
    { keepPreviousData: true }
  );
  const found = result.data?.data ?? [];
  const excluded = new Set(excludeIds);
  const items = found.filter((item) => !excluded.has(item.id));
  const name = query.trim();
  // The typed text is an item that exists: it is picked, not created again.
  const named = found.find(
    (item) => item.readableIdWithRevision?.toLowerCase() === name.toLowerCase()
  );
  const namesExcluded = !!named && excluded.has(named.id);
  const ownId = named?.readableIdWithRevision ?? name;
  const createType = createTypeOf(types);
  const canCreate =
    !!name &&
    !named &&
    (createType === "Part"
      ? permissions.has(Permissions.Parts.Parts.Create)
      : createType === "Tool" &&
        permissions.has(Permissions.Parts.Tools.Create));

  return (
    <>
      {/* The server ranks and filters; cmdk's own filter would hide its matches. */}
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
          ) : namesExcluded ? (
            <CommandEmpty>{t`${ownId} is the item this method makes. A method cannot use its own item.`}</CommandEmpty>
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
          {canCreate && (
            <CommandGroup>
              <CommandItem
                value="__create-part"
                onSelect={() => newPart.open(name)}
              >
                <LuCirclePlus className="size-4" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {createType === "Tool"
                    ? t`Create tool "${name}"…`
                    : t`Create part "${name}"…`}
                </span>
              </CommandItem>
            </CommandGroup>
          )}
        </CommandList>
      </Command>
      {/* Outside the list, so the form's keys never reach it. */}
      {newPart.item !== null && (
        <NewItemForm
          key={newPart.key}
          createType={createType}
          name={newPart.item}
          open={newPart.isOpen}
          onCreated={(id) => void pickCreated(id)}
          onClose={() => {
            newPart.close();
            newPart.afterClose();
          }}
        />
      )}
    </>
  );
}

/** What a search creates: a part search a part, a tool search a tool. */
function createTypeOf(types: readonly string[]): "Part" | "Tool" | null {
  if (types.includes("Part")) return "Part";
  return types.includes("Tool") ? "Tool" : null;
}

/**
 * Picks an item: records its label in the editor, then tells the caller.
 * `pickCreated` reads an item just saved and picks it as a search result
 * would be.
 */
function usePickItem(onPick: (item: SearchedItem) => void) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const { carbon } = useCarbon();
  const companyId = useUser().company.id;

  const pick = (item: SearchedItem) => {
    const label = {
      readableIdWithRevision: item.readableIdWithRevision ?? item.name,
      name: item.name,
      unitOfMeasureCode: item.unitOfMeasureCode,
      itemTrackingType: item.itemTrackingType,
      looseKit: item.looseKit
    };
    store.getState().addLabels({ items: { [item.id]: label } });
    onPick(item);
    // The method a Make to Order line of the item opens, as the save links it.
    if (carbon)
      void carbon
        .from("activeMakeMethods")
        .select("id")
        .eq("itemId", item.id)
        .eq("companyId", companyId)
        .limit(1)
        .maybeSingle()
        .then(({ data }) => {
          if (data?.id)
            store.getState().addLabels({
              items: { [item.id]: { ...label, makeMethodId: data.id } }
            });
        });
  };

  const pickCreated = async (id: string) => {
    if (!carbon) return;
    const created = await carbon
      .from("item")
      .select(SEARCHED_ITEM_COLUMNS)
      .eq("id", id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (created.error || !created.data) {
      toast.error(
        t`The new item was saved, but could not be added. Search for it.`
      );
      return;
    }
    pick(created.data);
  };

  return { pick, pickCreated };
}

/** The form for the part or tool the search offers to create, named by the typed text. */
function NewItemForm({
  createType,
  name,
  open,
  onCreated,
  onClose
}: {
  createType: "Part" | "Tool" | null;
  name: string;
  open: boolean;
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  if (createType === "Tool")
    return (
      <ToolForm
        open={open}
        type="modal"
        onCreated={onCreated}
        onClose={onClose}
        initialValues={{
          id: "",
          revision: "0",
          name,
          description: "",
          // The New Tool page's defaults: tools are kept in stock.
          replenishmentSystem: "Buy",
          defaultMethodType: "Pull from Inventory",
          itemTrackingType: "Inventory",
          unitOfMeasureCode: "EA",
          unitCost: 0,
          shelfLifeCalculateFromBom: false,
          tags: []
        }}
      />
    );
  if (createType === "Part")
    return (
      <PartForm
        open={open}
        type="modal"
        onCreated={onCreated}
        onClose={onClose}
        initialValues={{
          id: "",
          revision: "0",
          name,
          description: "",
          itemTrackingType: "Inventory",
          // The New Part page's defaults: most new lines are bought parts.
          replenishmentSystem: "Buy",
          unitOfMeasureCode: "EA",
          defaultMethodType: "Pull from Inventory",
          unitCost: 0,
          lotSize: 0,
          shelfLifeCalculateFromBom: false,
          tags: []
        }}
      />
    );
  return null;
}

/** A field that shows the chosen item by its label and changes it through `ItemSearchDialog`. */
export function ItemSearchButton({
  value,
  label,
  types,
  excludeIds,
  isDisabled,
  onPick
}: {
  value: string | null;
  label: string;
  types: readonly string[];
  /** Items never listed: the item the method makes. */
  excludeIds?: readonly string[];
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
        excludeIds={excludeIds}
        onClose={() => setOpen(false)}
        onPick={(picked) => {
          setOpen(false);
          onPick(picked);
        }}
      />
    </FormControl>
  );
}
