// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LoaderData } from "@carbon/query";
import { prefetchLoaderQuery, useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  cn,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Skeleton
} from "@carbon/react";
import { formatQuantity } from "@carbon/utils/format";
import { Trans } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import type { ReactNode } from "react";
import { useContext } from "react";
import { LuExternalLink } from "react-icons/lu";
import ItemThumbnail from "#/components/ItemThumbnail";
import { OpenPartContext } from "#/components/LineFeedPartContext";
import type { loader as lineFeedItemLoader } from "#/routes/x+/line-feed.item.$itemId";
import { path } from "#/utils/path";

/**
 * A part on the line feed: a tap opens its card. The press starts the read,
 * so the card usually opens with its details already there.
 */
export function PartButton({
  itemId,
  className,
  children
}: {
  itemId: string | null;
  className?: string;
  children: ReactNode;
}) {
  const openPart = useContext(OpenPartContext);
  if (!itemId || !openPart) {
    return (
      <div className={cn("flex min-w-0 flex-1 items-center gap-3", className)}>
        {children}
      </div>
    );
  }
  return (
    <button
      type="button"
      onPointerDown={(event) => {
        // A touch may start a scroll: the click that follows reads instead.
        if (event.pointerType !== "touch") {
          prefetchLoaderQuery(path.to.lineFeedItem(itemId));
        }
      }}
      onClick={() => openPart(itemId)}
      className={cn(
        "-mx-1 flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md px-1 text-left hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
    >
      {children}
    </button>
  );
}

/** A station on the board that uses the part, as the board computed it. */
export type PartStation = {
  key: string;
  name: string;
  /** What the station is short of the part, loose or as kits. */
  need: number;
  /** The raw shelf cannot cover what the station's kits need of it. */
  shelfShort: boolean;
  /** An open material request asks for it. */
  asked: boolean;
};

/** Items with no page in the ERP. */
const noItemPage = new Set(["Fixture"]);

export function LineFeedPartModal({
  itemId,
  open,
  onClose,
  board,
  stations,
  onOpenStation
}: {
  itemId: string | null;
  open: boolean;
  onClose: () => void;
  /** What the board already shows, so the header renders before the read. */
  board: { readableId?: string; name?: string; thumbnailPath?: string };
  stations: PartStation[];
  onOpenStation: (key: string) => void;
}) {
  const { locale } = useLocale();
  // Read only while open: a closed card would refetch on every change on the
  // board. The last answer stays while the card closes; it is shown only for
  // its own part, so the next part never opens with another's details.
  const query = useLoaderQuery<typeof lineFeedItemLoader>(
    open && itemId ? path.to.lineFeedItem(itemId) : null,
    { keepPreviousData: true }
  );
  const details = query.data?.item.id === itemId ? query.data : undefined;
  const item = details?.item;
  const uom = item?.unitOfMeasureCode ?? "";
  const quantity = (value: number) =>
    `${formatQuantity(value, locale)}${uom ? ` ${uom}` : ""}`;

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <ModalContent size="medium">
        <PartHeader item={item} board={board} />
        <ModalBody className="flex flex-col gap-4">
          <PartBody
            details={details}
            failed={query.isError}
            quantity={quantity}
          />
          {stations.length > 0 && (
            <StationList
              stations={stations}
              quantity={quantity}
              onOpenStation={onOpenStation}
            />
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" size="lg" onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
          {item && <OpenItemButton item={item} />}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

type PartDetailsData = LoaderData<typeof lineFeedItemLoader>;
type PartItem = PartDetailsData["item"];

/** The part's image, number and name: the board's until the read lands. */
function PartHeader({
  item,
  board
}: {
  item: PartItem | undefined;
  board: { readableId?: string; name?: string; thumbnailPath?: string };
}) {
  const title = item
    ? (item.readableIdWithRevision ?? item.readableId)
    : board.readableId;
  return (
    <ModalHeader>
      <div className="flex min-w-0 items-center gap-3">
        <ItemThumbnail
          size="xl"
          thumbnailPath={item?.thumbnailPath ?? board.thumbnailPath}
          type={item?.type}
        />
        <div className="min-w-0">
          <ModalTitle className="truncate">
            {title ?? <Trans>Part</Trans>}
          </ModalTitle>
          <ModalDescription className="line-clamp-2">
            {item?.name ?? board.name}
          </ModalDescription>
        </div>
      </div>
    </ModalHeader>
  );
}

function PartBody({
  details,
  failed,
  quantity
}: {
  details: PartDetailsData | undefined;
  failed: boolean;
  quantity: (value: number) => string;
}) {
  if (details) return <PartDetails details={details} quantity={quantity} />;
  if (failed) {
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>Could not load the part's details.</Trans>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-5 w-1/2" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-11 w-full" />
    </div>
  );
}

/** The item's page in the ERP; a Fixture has none. */
function OpenItemButton({ item }: { item: PartItem }) {
  if (noItemPage.has(item.type)) return null;
  return (
    <Button size="lg" rightIcon={<LuExternalLink />} asChild>
      <a
        href={path.to.itemMaster(item.id, item.type)}
        target="_blank"
        rel="noreferrer"
      >
        <Trans>Open item</Trans>
      </a>
    </Button>
  );
}

function PartDetails({
  details,
  quantity
}: {
  details: PartDetailsData;
  quantity: (value: number) => string;
}) {
  const { item, stock, onHand } = details;
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        <Badge variant="gray">{item.type}</Badge>
        <Badge variant="gray">{item.replenishmentSystem}</Badge>
        <Badge variant="gray">{item.itemTrackingType}</Badge>
        {!item.active && (
          <Badge variant="red">
            <Trans>Inactive</Trans>
          </Badge>
        )}
      </div>
      {item.description && (
        <p className="whitespace-pre-line text-sm">{item.description}</p>
      )}
      <Section
        title={<Trans>Stock at this location</Trans>}
        aside={quantity(onHand)}
      >
        {stock.length === 0 ? (
          <li className="px-3 py-2 text-sm text-muted-foreground">
            <Trans>None on hand</Trans>
          </li>
        ) : (
          stock.map((unit) => (
            <li
              key={unit.storageUnitId ?? ""}
              className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-sm"
            >
              <span className="truncate">
                {unit.storageUnitName ?? <Trans>No bin</Trans>}
              </span>
              <span className="shrink-0 tabular-nums">
                {quantity(unit.quantity)}
              </span>
            </li>
          ))
        )}
      </Section>
    </>
  );
}

function StationBadge({
  station,
  quantity
}: {
  station: PartStation;
  quantity: (value: number) => string;
}) {
  if (station.need > 0) {
    return (
      <Badge variant="yellow" className="shrink-0">
        <Trans>Needs {quantity(station.need)}</Trans>
      </Badge>
    );
  }
  if (station.shelfShort) {
    return (
      <Badge variant="red" className="shrink-0">
        <Trans>Shelf short</Trans>
      </Badge>
    );
  }
  return station.asked ? (
    <Badge variant="yellow" className="shrink-0">
      <Trans>Asked</Trans>
    </Badge>
  ) : (
    <Badge variant="green" className="shrink-0">
      <Trans>OK</Trans>
    </Badge>
  );
}

function StationList({
  stations,
  quantity,
  onOpenStation
}: {
  stations: PartStation[];
  quantity: (value: number) => string;
  onOpenStation: (key: string) => void;
}) {
  return (
    <Section title={<Trans>Stations on the line</Trans>}>
      {stations.map((station) => (
        <li key={station.key}>
          <button
            type="button"
            onClick={() => onOpenStation(station.key)}
            className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-accent/60"
          >
            <span className="truncate">{station.name}</span>
            <StationBadge station={station} quantity={quantity} />
          </button>
        </li>
      ))}
    </Section>
  );
}

function Section({
  title,
  aside,
  children
}: {
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border">
      <header className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <span>{title}</span>
        {aside && <span className="tabular-nums normal-case">{aside}</span>}
      </header>
      <ul className="max-h-56 divide-y divide-border overflow-y-auto border-t border-border">
        {children}
      </ul>
    </section>
  );
}
