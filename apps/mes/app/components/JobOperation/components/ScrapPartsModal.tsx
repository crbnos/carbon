// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ScrappableGroup,
  shelfReplacementAllowed
} from "@carbon/database/scrappable-parts";
import { Hidden, ValidatedForm } from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Button,
  Combobox,
  cn,
  IconButton,
  Input,
  Modal,
  ModalContent,
  ModalDescription,
  ModalHeader,
  ModalTitle,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { type ReactNode, useMemo, useState } from "react";
import {
  LuChevronLeft,
  LuChevronRight,
  LuHand,
  LuMinus,
  LuPersonStanding,
  LuPlus,
  LuSearch,
  LuX
} from "react-icons/lu";
import ItemThumbnail from "#/components/ItemThumbnail";
import type { loader } from "#/routes/x+/scrap-parts.$operationId";
import { scrapPartsValidator } from "#/services/models";
import { path } from "#/utils/path";
import { QuantityKeypad } from "./QuantityKeypad";
import {
  type ScrapApprovalState,
  ScrapApprovalStep,
  useScrapApproval
} from "./ScrapApproval";
import { useScrapReasons } from "./ScrapReason";

type Reason = { value: string; label: string };
type Replacement = "Shelf" | "Water Spider";

// The station's last few reasons, newest first: the reason list's shortcut
// and its default. Browser storage can be missing or throw: the dialog works
// without it.
const RECENT_REASONS = "mes.scrapParts.reasons";
const RECENT_COUNT = 4;
function recentReasonIds(): string[] {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(RECENT_REASONS) ?? "[]"
    );
    return Array.isArray(stored)
      ? stored.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}
function rememberReason(id: string) {
  try {
    const ids = [id, ...recentReasonIds().filter((r) => r !== id)];
    window.localStorage.setItem(
      RECENT_REASONS,
      JSON.stringify(ids.slice(0, RECENT_COUNT))
    );
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

// Up to this many reasons sit on the ticket itself; more open their own view.
const TICKET_REASONS = 6;
// The parts grid shows this many tiles, then more on request.
const PARTS_PAGE = 40;

/**
 * One thing an operator can scrap, a tile in the grid: an untracked part by
 * count, or one serial or batch of a tracked part.
 */
type Unit = {
  key: string;
  part: ScrappableGroup;
  kind: "count" | "serial" | "batch";
  /** The serial or batch, for a tracked unit. */
  entity?: ScrappableGroup["tracked"][number];
  max?: number;
  /** Lowercased text a search matches. */
  haystack: string;
};

const toUnits = (parts: ScrappableGroup[]): Unit[] =>
  parts.flatMap((part) => {
    const base = [part.readableId, part.name, part.kit?.readableId];
    const tracked: Unit[] = part.tracked.map((entity) => ({
      key: `#${entity.trackedEntityId}`,
      part,
      entity,
      kind: entity.trackingType === "Serial" ? "serial" : "batch",
      max: entity.trackingType === "Serial" ? 1 : entity.quantity,
      haystack: [...base, entity.readableId, entity.kitReadableId]
        .join(" ")
        .toLowerCase()
    }));
    if (part.materialIds.length === 0) return tracked;
    return [
      {
        key: part.key,
        part,
        kind: "count",
        max: part.quantity > 0 ? part.quantity : undefined,
        haystack: base.join(" ").toLowerCase()
      },
      ...tracked
    ];
  });

/** Whether a tile is the material's: its own stock, or a serial or batch used for it. */
const isOf = (unit: Unit, materialId: string) =>
  unit.part.materialIds.includes(materialId) ||
  unit.entity?.materialId === materialId;

/**
 * Opens the Scrap parts dialog for an operation, from any MES view: `open()`
 * from a menu, `open(materialId)` from a part's row to start on that part.
 */
export function useScrapParts(operationId: string) {
  const [state, setState] = useState<{ open: boolean; materialId?: string }>({
    open: false
  });
  const close = () => setState((prev) => ({ ...prev, open: false }));
  return {
    open: (materialId?: string) => setState({ open: true, materialId }),
    // Stays mounted so the dialog animates closed.
    modal: (
      <Modal
        open={state.open}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <ModalContent
          size="xxxlarge"
          className="gap-0 pt-5 md:h-[min(92dvh,1000px)] md:max-w-[min(96vw,1500px)] md:overflow-hidden"
        >
          <ScrapPartsForm
            operationId={operationId}
            focusMaterialId={state.materialId}
            onClose={close}
          />
        </ModalContent>
      </Modal>
    )
  };
}

/**
 * The parts on the ticket: what each tile counts, tapping, typing a count,
 * and the lines the scrap posts.
 */
function useScrapTicket(
  parts: ScrappableGroup[] | undefined,
  focusMaterialId: string | undefined,
  onCountChange: () => void
) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const units = useMemo(() => {
    const all = toUnits(parts ?? []);
    if (!focusMaterialId) return all;
    // The part it was opened from comes first.
    const focused = (u: Unit) => isOf(u, focusMaterialId);
    return [...all.filter(focused), ...all.filter((u) => !focused(u))];
  }, [parts, focusMaterialId]);
  // Opened from a part's row, that part starts at 1: its untracked stock, or
  // its only serial or batch. With several, the operator picks the ruined one.
  const own = focusMaterialId
    ? units.filter((u) => isOf(u, focusMaterialId))
    : [];
  const start =
    own.find((u) => u.kind === "count") ?? (own.length === 1 ? own[0] : null);
  const countOf = (key: string) =>
    counts[key] ?? (key === start?.key ? Math.min(1, start.max ?? 1) : 0);
  const setCount = (unit: Unit, value: number) => {
    onCountChange();
    setCounts((prev) => ({
      ...prev,
      [unit.key]: Math.max(
        0,
        unit.max === undefined ? value : Math.min(value, unit.max)
      )
    }));
  };
  // A tap adds one; a serial, only ever one, toggles.
  const tap = (unit: Unit) =>
    setCount(
      unit,
      unit.kind === "serial" && countOf(unit.key) > 0
        ? 0
        : countOf(unit.key) + 1
    );

  const counted = units.filter((u) => countOf(u.key) > 0);
  const lines = counted.map((u) =>
    u.entity
      ? {
          materialId: u.entity.materialId,
          trackedEntityId: u.entity.trackedEntityId,
          quantity: countOf(u.key)
        }
      : {
          materialId:
            focusMaterialId && u.part.materialIds.includes(focusMaterialId)
              ? focusMaterialId
              : u.part.materialIds[0],
          itemId: u.part.itemId,
          quantity: countOf(u.key)
        }
  );
  // A tracked part scrapped by count also needs its replacement scanned in.
  const anyTracked = counted.some((u) => u.entity || u.part.trackingType);
  const total = lines.reduce((sum, line) => sum + line.quantity, 0);
  // A hint only: the posting refuses the shelf for any other part.
  const canPickShelf =
    counted.length > 0 &&
    counted.every((u) => shelfReplacementAllowed(u.entity ?? u.part));

  return {
    units,
    countOf,
    setCount,
    tap,
    counted,
    lines,
    anyTracked,
    total,
    canPickShelf
  };
}

/**
 * The reason on the ticket: the picked one (the station's last by default)
 * and the few the ticket shows before All reasons.
 */
function useScrapReasonChoice() {
  const reasons = useScrapReasons();
  const [recentIds] = useState(recentReasonIds);
  const [pickedReasonId, setPickedReasonId] = useState<string | null>(
    () => recentIds[0] ?? null
  );
  // A remembered reason that no longer exists is dropped.
  const reasonId = reasons.some((r) => r.value === pickedReasonId)
    ? pickedReasonId
    : null;
  const sortedReasons = useMemo(
    () => [...reasons].sort((a, b) => a.label.localeCompare(b.label)),
    [reasons]
  );
  const recentReasons = recentIds.flatMap(
    (id) => reasons.find((r) => r.value === id) ?? []
  );
  // On the ticket: every reason if there are few, else the recent ones topped
  // up A-Z, with the picked one always among them.
  const ticketReasons =
    reasons.length <= TICKET_REASONS
      ? sortedReasons
      : [
          ...new Map(
            [
              ...sortedReasons.filter((r) => r.value === reasonId),
              ...recentReasons,
              ...sortedReasons
            ].map((r) => [r.value, r])
          ).values()
        ].slice(0, RECENT_COUNT);

  return {
    reasons,
    reasonId,
    setPickedReasonId,
    sortedReasons,
    recentReasons,
    ticketReasons
  };
}

/**
 * Scrap the parts one mistake ruined at an operation (loose parts, or parts
 * inside a kit), laid out as a
 * till: the parts on the left, tapped onto the ticket on the right. The water
 * spider brings the replacements, unless every part allows the shelf and the
 * operator picks it. The dialog mounts
 * its content per open, so each open loads afresh and is one idempotency key.
 */
function ScrapPartsForm({
  operationId,
  focusMaterialId,
  onClose
}: {
  operationId: string;
  focusMaterialId?: string;
  onClose: () => void;
}) {
  const loaded = useLoaderQuery<typeof loader>(path.to.scrapParts(operationId));
  // nanoid, not crypto.randomUUID: a station on plain HTTP has no secure
  // context.
  const [idempotencyKey] = useState(() => nanoid());
  const [view, setView] = useState<"ticket" | "reasons">("ticket");
  // Phones show one pane at a time: the parts, then the ticket.
  const [step, setStep] = useState<"parts" | "review">("parts");

  // A scrap approval rule answers the first submit with the approvers; the
  // dialog stays open for the approver's PIN and sends the same form again.
  const approval = useScrapApproval();
  // The approver signs the value shown: new counts are valued again.
  const {
    units,
    countOf,
    setCount,
    tap,
    counted,
    lines,
    anyTracked,
    total,
    canPickShelf
  } = useScrapTicket(loaded.data?.parts, focusMaterialId, approval.reset);
  // Never preselected: the operator says who gets the replacement.
  const [pickedReplacement, setPickedReplacement] =
    useState<Replacement | null>(null);
  const replacement: Replacement | null = canPickShelf
    ? pickedReplacement
    : "Water Spider";
  const {
    reasons,
    reasonId,
    setPickedReasonId,
    sortedReasons,
    recentReasons,
    ticketReasons
  } = useScrapReasonChoice();

  // The batch taken off the shelf for each scrapped batch, by tile.
  const [taken, setTaken] = useState<Record<string, string>>({});
  const shelfBatches =
    replacement === "Shelf" ? counted.filter((u) => u.entity) : [];
  const postedLines =
    replacement === "Shelf"
      ? lines.map((line, i) =>
          counted[i].entity
            ? { ...line, replacementTrackedEntityId: taken[counted[i].key] }
            : line
        )
      : lines;

  const missing = useMissingStep(
    total,
    reasonId,
    replacement,
    shelfBatches.some((u) => !taken[u.key])
  );

  const action = useScrapAction({
    reasonId,
    replacement,
    anyTracked,
    approval,
    onClose
  });

  return (
    <ValidatedForm
      action={path.to.scrapParts(operationId)}
      method="post"
      validator={scrapPartsValidator}
      fetcher={action}
      className="h-full max-md:h-[88dvh]"
    >
      <Hidden name="jobOperationId" value={operationId} />
      <Hidden name="idempotencyKey" value={idempotencyKey} />
      <Hidden name="lines" value={JSON.stringify(postedLines)} />
      <Hidden name="scrapReasonId" value={reasonId ?? ""} />
      <Hidden name="replacement" value={replacement ?? ""} />
      <ModalHeader className="mb-3">
        <ModalTitle className="text-xl">
          <Trans>Scrap parts</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>Tap what is ruined and say why.</Trans>
        </ModalDescription>
      </ModalHeader>

      {view === "reasons" ? (
        <ReasonsView
          reasons={sortedReasons}
          recent={recentReasons}
          pickedId={reasonId}
          onPick={(id) => {
            setPickedReasonId(id);
            setView("ticket");
          }}
          onBack={() => setView("ticket")}
        />
      ) : (
        <div className="flex min-h-0 flex-1 border-t">
          <PartsPane
            className={cn(step === "review" && "max-md:hidden")}
            units={units}
            isLoading={loaded.isLoading}
            countOf={countOf}
            onTap={tap}
            footer={
              <ReviewButton
                parts={counted.length}
                total={total}
                onClick={() => setStep("review")}
              />
            }
          />

          <aside
            className={cn(
              "flex min-h-0 w-full flex-col bg-muted/40 md:w-[420px] md:shrink-0 md:border-l lg:w-[460px]",
              step === "parts" && "max-md:hidden"
            )}
          >
            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 md:p-5">
              <TicketParts
                counted={counted}
                countOf={countOf}
                onChange={setCount}
                onBack={() => setStep("parts")}
              />
              <TicketReasons
                shown={ticketReasons}
                reasonCount={reasons.length}
                pickedId={reasonId}
                onPick={setPickedReasonId}
                onShowAll={() => setView("reasons")}
              />
              {canPickShelf && (
                <TicketReplacement
                  picked={pickedReplacement}
                  onPick={setPickedReplacement}
                />
              )}
              {shelfBatches.length > 0 && (
                <TicketTakenBatches
                  units={shelfBatches}
                  operationId={operationId}
                  taken={taken}
                  onTake={(key, id) =>
                    setTaken((prev) => ({ ...prev, [key]: id }))
                  }
                />
              )}
              <ScrapApprovalStep
                approval={approval}
                isSubmitting={action.isPending}
              />
            </div>

            <div className="flex flex-col gap-2 border-t bg-card p-4 md:p-5">
              {missing && (
                <p className="text-center text-sm text-muted-foreground">
                  {missing}
                </p>
              )}
              <Button
                type="submit"
                variant="destructive"
                size="lg"
                className="h-16 w-full text-xl"
                isLoading={action.isPending}
                isDisabled={
                  action.isPending || missing !== null || approval.isIncomplete
                }
              >
                {approval.prompt ? (
                  <Trans>Approve and Scrap</Trans>
                ) : (
                  <ScrapLabel total={total} />
                )}
              </Button>
            </div>
          </aside>
        </div>
      )}
    </ValidatedForm>
  );
}

/** Posts the scrap; on success remembers the reason and tells the operator. */
function useScrapAction({
  reasonId,
  replacement,
  anyTracked,
  approval,
  onClose
}: {
  reasonId: string | null;
  replacement: Replacement | null;
  anyTracked: boolean;
  approval: ScrapApprovalState;
  onClose: () => void;
}) {
  const { t } = useLingui();
  return useAction<{ success: boolean; message: string }>({
    onSuccess: (data) => {
      if (approval.settle(data)) return;
      if (reasonId) rememberReason(reasonId);
      toast.success(
        [
          replacement === "Shelf"
            ? t`Scrapped. Grab replacements from the shelf.`
            : t`Scrapped. The water spider is bringing replacements.`,
          anyTracked ? t`Scan the replacement serials and batches in.` : ""
        ]
          .filter(Boolean)
          .join(" ")
      );
      onClose();
    },
    onError: (data) => {
      approval.settle(data);
      toast.error(data.message);
    }
  });
}

/** What is still needed before the scrap can post, or null when nothing is. */
function useMissingStep(
  total: number,
  reasonId: string | null,
  replacement: Replacement | null,
  batchToScan: boolean
) {
  const { t } = useLingui();
  if (total === 0) return t`Tap the ruined parts`;
  if (!reasonId) return t`Say why`;
  if (!replacement) return t`Say who gets the replacement`;
  if (batchToScan) return t`Scan the batch you took`;
  return null;
}

/** On a phone, moves from the parts to the ticket. */
function ReviewButton({
  parts,
  total,
  onClick
}: {
  parts: number;
  total: number;
  onClick: () => void;
}) {
  return (
    <Button
      size="lg"
      className="h-16 w-full justify-between text-lg md:hidden"
      isDisabled={total === 0}
      rightIcon={<LuChevronRight />}
      onClick={onClick}
    >
      {total === 0 ? (
        <Trans>Tap the ruined parts</Trans>
      ) : (
        <Trans>
          {parts} parts · {total} to scrap
        </Trans>
      )}
    </Button>
  );
}

/** The parts on the ticket, each with its count. */
function TicketParts({
  counted,
  countOf,
  onChange,
  onBack
}: {
  counted: Unit[];
  countOf: (key: string) => number;
  onChange: (unit: Unit, value: number) => void;
  onBack: () => void;
}) {
  const { t } = useLingui();
  return (
    <Section
      title={t`Scrapping`}
      action={
        <Button
          variant="secondary"
          size="lg"
          className="md:hidden"
          leftIcon={<LuChevronLeft />}
          onClick={onBack}
        >
          <Trans>Parts</Trans>
        </Button>
      }
    >
      {counted.length === 0 ? (
        <p className="rounded-xl border-2 border-dashed p-6 text-center text-muted-foreground">
          <Trans>Tap a part to add it. Tap again for one more.</Trans>
        </p>
      ) : (
        counted.map((unit) => (
          <TicketLine
            key={unit.key}
            unit={unit}
            value={countOf(unit.key)}
            onChange={(value) => onChange(unit, value)}
          />
        ))
      )}
    </Section>
  );
}

/** The reasons on the ticket, and the way to all of them when there are many. */
function TicketReasons({
  shown,
  reasonCount,
  pickedId,
  onPick,
  onShowAll
}: {
  shown: Reason[];
  reasonCount: number;
  pickedId: string | null;
  onPick: (id: string) => void;
  onShowAll: () => void;
}) {
  const { t } = useLingui();
  return (
    <Section title={t`Why`}>
      <div className="grid grid-cols-2 gap-2">
        {shown.map((reason) => (
          <Tile
            key={reason.value}
            selected={reason.value === pickedId}
            onClick={() => onPick(reason.value)}
          >
            {reason.label}
          </Tile>
        ))}
      </div>
      {reasonCount > TICKET_REASONS && (
        <Button
          variant="secondary"
          size="lg"
          className="h-14 w-full justify-between text-base"
          rightIcon={<LuChevronRight />}
          onClick={onShowAll}
        >
          <Trans>All {reasonCount} reasons</Trans>
        </Button>
      )}
    </Section>
  );
}

/** Who gets the replacement, offered only when every part allows the shelf. */
function TicketReplacement({
  picked,
  onPick
}: {
  picked: Replacement | null;
  onPick: (replacement: Replacement) => void;
}) {
  const { t } = useLingui();
  return (
    <Section title={t`Replacement`}>
      <div className="grid grid-cols-2 gap-2">
        <Tile selected={picked === "Shelf"} onClick={() => onPick("Shelf")}>
          <LuHand className="size-6 shrink-0" aria-hidden />
          <Trans>I'll grab it from the shelf</Trans>
        </Tile>
        <Tile
          selected={picked === "Water Spider"}
          onClick={() => onPick("Water Spider")}
        >
          <LuPersonStanding className="size-6 shrink-0" aria-hidden />
          <Trans>Water spider brings it</Trans>
        </Tile>
      </div>
    </Section>
  );
}

/**
 * The batch the operator took off the shelf for each scrapped batch: scanned
 * or picked from the item's lots here, each shown with its bin. The posting
 * issues it to the unit from that bin.
 */
function TicketTakenBatches({
  units,
  operationId,
  taken,
  onTake
}: {
  units: Unit[];
  operationId: string;
  taken: Record<string, string>;
  onTake: (key: string, trackedEntityId: string) => void;
}) {
  const { t } = useLingui();
  return (
    <Section title={t`Batch you took`}>
      {units.map((unit) => (
        <TakenBatch
          key={unit.key}
          unit={unit}
          operationId={operationId}
          value={taken[unit.key] ?? ""}
          onChange={(id) => onTake(unit.key, id)}
        />
      ))}
    </Section>
  );
}

function TakenBatch({
  unit,
  operationId,
  value,
  onChange
}: {
  unit: Unit;
  operationId: string;
  value: string;
  onChange: (trackedEntityId: string) => void;
}) {
  const { t } = useLingui();
  const lots = useLoaderQuery<{
    data: {
      id: string;
      readableId: string | null;
      status: string | null;
      quantity: number;
      storageUnitName: string | null;
    }[];
  }>(path.to.api.batchNumbers(unit.part.itemId, operationId));
  const replaced = unit.entity!.readableId;
  const options = (lots.data?.data ?? [])
    .filter(
      (lot) =>
        lot.status === "Available" && lot.id !== unit.entity!.trackedEntityId
    )
    .map((lot) => ({
      value: lot.id,
      label: lot.readableId ?? lot.id,
      helper: [
        lot.storageUnitName ?? t`Location not known`,
        t`${lot.quantity} available`
      ].join(" · ")
    }));
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm text-muted-foreground">
        <Trans>
          {unit.part.readableId} for {replaced}
        </Trans>
      </span>
      <Combobox
        aria-label={t`Batch taken for ${replaced}`}
        placeholder={t`Scan or pick the batch`}
        value={value}
        onChange={onChange}
        options={options}
      />
    </div>
  );
}

function ScrapLabel({ total }: { total: number }) {
  return total > 0 ? <Trans>Scrap {total}</Trans> : <Trans>Scrap</Trans>;
}

/** The parts to pick from: search, filters and a grid of tiles. */
function PartsPane({
  units,
  isLoading,
  countOf,
  onTap,
  footer,
  className
}: {
  units: Unit[];
  isLoading: boolean;
  countOf: (key: string) => number;
  onTap: (unit: Unit) => void;
  footer: ReactNode;
  className?: string;
}) {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(PARTS_PAGE);

  const kits = [
    ...new Set(
      units.flatMap((u) => (u.part.kit ? [u.part.kit.readableId] : []))
    )
  ];
  const countedCount = units.filter((u) => countOf(u.key) > 0).length;
  const term = query.trim().toLowerCase();
  const shown = units.filter(
    (u) =>
      (filter === "all" ||
        (filter === "counted" && countOf(u.key) > 0) ||
        u.part.kit?.readableId === filter) &&
      (!term || u.haystack.includes(term))
  );
  const narrow = (next: { query?: string; filter?: string }) => {
    if (next.query !== undefined) setQuery(next.query);
    if (next.filter !== undefined) setFilter(next.filter);
    setLimit(PARTS_PAGE);
  };

  return (
    <section
      aria-label={t`Parts`}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}
    >
      <div className="flex flex-col gap-3 p-4 md:p-5">
        <div className="relative">
          <LuSearch className="pointer-events-none absolute left-5 top-1/2 size-6 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            size="lg"
            className="h-16 pl-14 text-xl"
            aria-label={t`Search or scan a part, serial or batch`}
            placeholder={t`Search or scan a part, serial or batch`}
            value={query}
            onChange={(e) => narrow({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              // A scan ends with Enter: one match goes on the ticket.
              e.preventDefault();
              if (shown.length === 1) {
                onTap(shown[0]);
                narrow({ query: "" });
              }
            }}
          />
        </div>
        {(kits.length > 0 || countedCount > 0) && (
          <div className="flex flex-wrap gap-2">
            <Chip
              selected={filter === "all"}
              onClick={() => narrow({ filter: "all" })}
            >
              <Trans>All {units.length}</Trans>
            </Chip>
            {kits.map((kit) => (
              <Chip
                key={kit}
                selected={filter === kit}
                onClick={() => narrow({ filter: kit })}
              >
                <Trans>Kit {kit}</Trans>
              </Chip>
            ))}
            <Chip
              selected={filter === "counted"}
              onClick={() => narrow({ filter: "counted" })}
            >
              <Trans>Counted {countedCount}</Trans>
            </Chip>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 md:px-5">
        {isLoading ? (
          <p className="text-muted-foreground">
            <Trans>Loading parts...</Trans>
          </p>
        ) : units.length === 0 ? (
          <p className="text-muted-foreground">
            <Trans>
              Nothing on this operation can be scrapped yet. Serials and batches
              show once they are issued.
            </Trans>
          </p>
        ) : shown.length === 0 ? (
          <p className="py-8 text-center text-lg text-muted-foreground">
            <Trans>Nothing matches.</Trans>
          </p>
        ) : (
          <>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] gap-3">
              {shown.slice(0, limit).map((unit) => (
                <PartTile
                  key={unit.key}
                  unit={unit}
                  count={countOf(unit.key)}
                  onTap={() => onTap(unit)}
                />
              ))}
            </div>
            {shown.length > limit && (
              <Button
                variant="secondary"
                size="lg"
                className="mt-3 h-14 w-full"
                onClick={() => setLimit((n) => n + PARTS_PAGE)}
              >
                <Trans>Show more ({shown.length - limit} hidden)</Trans>
              </Button>
            )}
          </>
        )}
      </div>

      <div className="border-t p-4 md:hidden">{footer}</div>
    </section>
  );
}

function PartTile({
  unit,
  count,
  onTap
}: {
  unit: Unit;
  count: number;
  onTap: () => void;
}) {
  const { part, entity } = unit;
  const kit = entity?.kitReadableId ?? part.kit?.readableId;
  const full =
    unit.kind !== "serial" && unit.max !== undefined && count >= unit.max;
  return (
    <button
      type="button"
      aria-pressed={count > 0}
      disabled={full}
      onClick={onTap}
      className={cn(
        "relative flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-3 text-left transition-transform active:scale-[0.98] disabled:opacity-60",
        count > 0 && "border-2 border-destructive"
      )}
    >
      {count > 0 && (
        <span className="absolute right-2 top-2 flex h-9 min-w-9 items-center justify-center rounded-full bg-destructive px-2 text-lg font-bold tabular-nums text-destructive-foreground">
          {count}
        </span>
      )}
      <ItemThumbnail thumbnailPath={part.thumbnailPath} size="xl" />
      <span className="mt-1 truncate text-lg font-semibold">
        {part.readableId}
      </span>
      {/* The description tells similar part numbers apart: two lines before it clips. */}
      <span
        title={part.name}
        className="line-clamp-2 break-words text-sm leading-snug text-muted-foreground"
      >
        {part.name}
      </span>
      <span className="break-words text-sm tabular-nums text-muted-foreground">
        <UnitMeta unit={unit} />
      </span>
      {kit && (
        <span className="truncate text-xs font-medium text-muted-foreground">
          <Trans>Kit {kit}</Trans>
        </span>
      )}
    </button>
  );
}

function UnitMeta({ unit }: { unit: Unit }) {
  const { part, entity } = unit;
  if (entity && unit.kind === "serial") {
    return <Trans>Serial {entity.readableId}</Trans>;
  }
  if (entity) {
    const used = entity.quantity;
    return (
      <Trans>
        Batch {entity.readableId} · {used} used
      </Trans>
    );
  }
  const quantity = part.quantity;
  return <Trans>{quantity} on this operation</Trans>;
}

/** A unit on the ticket, with its count. */
function TicketLine({
  unit,
  value,
  onChange
}: {
  unit: Unit;
  value: number;
  onChange: (value: number) => void;
}) {
  const { t } = useLingui();
  const label = unit.entity
    ? `${unit.part.readableId} ${unit.entity.readableId}`
    : unit.part.readableId;
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-xl border bg-card p-2 pl-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-semibold">{unit.part.readableId}</span>
        <span className="break-words text-sm text-muted-foreground">
          {unit.part.name}
        </span>
        {unit.entity && (
          <span className="break-words text-sm tabular-nums text-muted-foreground">
            <UnitMeta unit={unit} />
          </span>
        )}
      </div>
      {unit.kind === "serial" ? (
        <IconButton
          aria-label={t`Take ${label} off`}
          variant="secondary"
          size="lg"
          className="size-14"
          icon={<LuX className="size-6" />}
          onClick={() => onChange(0)}
        />
      ) : (
        <>
          <IconButton
            aria-label={t`One less ${label}`}
            variant="secondary"
            size="lg"
            className="size-14"
            icon={<LuMinus className="size-6" />}
            onClick={() => onChange(value - 1)}
          />
          <QuantityKeypad
            label={label}
            value={value}
            max={unit.max}
            onChange={onChange}
          />
          <IconButton
            aria-label={t`One more ${label}`}
            variant="secondary"
            size="lg"
            className="size-14"
            icon={<LuPlus className="size-6" />}
            isDisabled={unit.max !== undefined && value >= unit.max}
            onClick={() => onChange(value + 1)}
          />
        </>
      )}
    </div>
  );
}

/** Every reason, for a long list: search, the station's recent ones, A-Z. */
function ReasonsView({
  reasons,
  recent,
  pickedId,
  onPick,
  onBack
}: {
  reasons: Reason[];
  recent: Reason[];
  pickedId: string | null;
  onPick: (id: string) => void;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const shown = term
    ? reasons.filter((r) => r.label.toLowerCase().includes(term))
    : reasons;
  const grid =
    "grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-2";

  return (
    <div className="flex min-h-0 flex-1 flex-col border-t">
      <div className="flex items-center gap-3 p-4 md:p-5">
        <IconButton
          aria-label={t`Back`}
          variant="secondary"
          size="lg"
          className="size-16 shrink-0"
          icon={<LuChevronLeft className="size-7" />}
          onClick={onBack}
        />
        <div className="relative flex-1">
          <LuSearch className="pointer-events-none absolute left-5 top-1/2 size-6 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            size="lg"
            className="h-16 pl-14 text-xl"
            aria-label={t`Search reasons`}
            placeholder={t`Search reasons`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (shown.length === 1) onPick(shown[0].value);
            }}
          />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pb-5 md:px-5">
        {!term && recent.length > 0 && (
          <Section title={t`Recent here`}>
            <div className={grid}>
              {recent.map((reason) => (
                <Tile
                  key={reason.value}
                  selected={reason.value === pickedId}
                  onClick={() => onPick(reason.value)}
                >
                  {reason.label}
                </Tile>
              ))}
            </div>
          </Section>
        )}
        <Section title={term ? t`Matching` : t`A-Z`}>
          {shown.length === 0 ? (
            <p className="py-8 text-center text-lg text-muted-foreground">
              <Trans>No reasons match.</Trans>
            </p>
          ) : (
            <div className={grid}>
              {shown.map((reason) => (
                <Tile
                  key={reason.value}
                  selected={reason.value === pickedId}
                  onClick={() => onPick(reason.value)}
                >
                  {reason.label}
                </Tile>
              ))}
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}

function Section({
  title,
  action,
  children
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex min-h-10 items-center justify-between gap-2">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Chip({
  selected,
  onClick,
  children
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "h-12 rounded-full border px-5 text-base font-medium tabular-nums",
        selected
          ? "border-foreground bg-foreground text-background"
          : "bg-card hover:bg-accent"
      )}
    >
      {children}
    </button>
  );
}

function Tile({
  selected,
  onClick,
  children
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "flex min-h-16 w-full min-w-0 items-center gap-3 rounded-xl border px-4 py-2 text-left text-base font-medium",
        selected
          ? "border-foreground bg-foreground text-background"
          : "bg-card hover:bg-accent"
      )}
    >
      {children}
    </button>
  );
}
