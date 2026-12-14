// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";
import type { JSONContent } from "@carbon/react";
import {
  Button,
  cn,
  generateHTML,
  Popover,
  PopoverAnchor,
  PopoverContent,
  Skeleton,
  useViewport
} from "@carbon/react";
import { formatQuantity } from "@carbon/utils/format";
import { Trans } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  Suspense,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuGitBranchPlus,
  LuPackageSearch,
  LuPackageX,
  LuQrCode
} from "react-icons/lu";
import { Await } from "react-router";
import { MethodItemTypeIcon } from "#/components/Icons";
import type { JobMaterial } from "#/services/types";
import { useItems } from "#/stores";
import { canScrapParts, issueOf, materialForItem } from "#/utils/jobMaterial";
import { getPrivateUrl } from "#/utils/path";
import type { PresetItem } from "./NeedMaterialModal";

// Long enough that sweeping the pointer across a paragraph opens nothing.
const PEEK_DELAY_MS = 300;

type Target = {
  itemId: string;
  anchor: HTMLElement;
  /** A hover shows the part; a click or key also offers its actions. */
  mode: "peek" | "menu";
};

/** The item mention (`@Part`) an event came from, if any. */
function mentionOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const chip = target.closest<HTMLElement>('[data-type="mention"][data-id]');
  return chip?.dataset.id ? chip : null;
}

type WorkInstructionProps = {
  content: JSONContent | null | undefined;
  operationId: string;
  /** Deferred from a loader, or already in hand. */
  materials:
    | Promise<{ materials: JobMaterial[] }>
    | { materials: JobMaterial[] };
  onIssue: (material: JobMaterial) => void;
  onScrap: (material: JobMaterial) => void;
  /** Ask the floor for the part, whether or not the job lists it. */
  onRequest: (item: PresetItem) => void;
  /** The operator may not issue or scrap here. */
  disabled?: boolean;
  className?: string;
};

/**
 * A work instruction, read-only. Its part mentions are links: hovering one
 * shows the part's picture, and clicking it offers what the operator can do
 * with the part on this job (issue it, scrap it, ask for more).
 */
export function WorkInstruction({
  content,
  operationId,
  materials,
  onIssue,
  onScrap,
  onRequest,
  disabled,
  className
}: WorkInstructionProps) {
  const { isPhone } = useViewport();
  const [items] = useItems();
  const [target, setTarget] = useState<Target | null>(null);
  // Radix measures the anchor through a ref; the chip is markup, not React.
  const anchorRef = useRef<HTMLElement | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout>>();
  // A menu closed from outside leaves focus where the operator put it, as
  // Radix does for a trigger; so does an action, whose dialog takes focus.
  const refocusChip = useRef(true);

  const show = (chip: HTMLElement, mode: Target["mode"]) => {
    clearTimeout(peekTimer.current);
    anchorRef.current = chip;
    setTarget({ itemId: chip.dataset.id!, anchor: chip, mode });
  };
  const close = () => {
    clearTimeout(peekTimer.current);
    setTarget(null);
  };

  const onClick = (event: MouseEvent) => {
    const chip = mentionOf(event.target);
    if (chip) show(chip, "menu");
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const chip = mentionOf(event.target);
    if (!chip) return;
    event.preventDefault();
    show(chip, "menu");
  };
  // Touch has no hover: a tap opens the menu, which shows the picture too.
  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || target?.mode === "menu") return;
    const chip = mentionOf(event.target);
    if (!chip || chip === target?.anchor) return;
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => show(chip, "peek"), PEEK_DELAY_MS);
  };
  const onPointerOut = (event: PointerEvent) => {
    const chip = mentionOf(event.target);
    if (!chip || chip.contains(event.relatedTarget as Node | null)) return;
    clearTimeout(peekTimer.current);
    if (target?.mode === "peek") setTarget(null);
  };

  const run = <T,>(action: (arg: T) => void) => {
    return (arg: T) => {
      refocusChip.current = false;
      close();
      action(arg);
    };
  };

  const peek = target?.mode === "peek";
  // Each hover renders again; the document only when its content changes.
  const html = useMemo(
    () =>
      generateHTML((content ?? {}) as JSONContent, {
        interactiveMentions: true
      }),
    [content]
  );

  return (
    <>
      {/* Clicks and keys reach the chips by delegation: they are rendered
          HTML, and each is a focusable button (`interactiveMentions`); the
          wrapper itself is no control. */}
      <div
        role="presentation"
        className={cn(
          "[&_.mention]:cursor-pointer [&_.mention]:underline [&_.mention]:underline-offset-2 [&_.mention:hover]:bg-blue-200 dark:[&_.mention:hover]:bg-blue-900 [&_.mention:focus-visible]:outline-none [&_.mention:focus-visible]:ring-2 [&_.mention:focus-visible]:ring-ring",
          className
        )}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onPointerOver={onPointerOver}
        onPointerOut={onPointerOut}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <Popover
        open={!!target && !(isPhone && peek)}
        onOpenChange={(open) => !open && close()}
      >
        {!isPhone && <PopoverAnchor virtualRef={anchorRef} />}
        {target && (
          <PopoverContent
            side="top"
            className={cn(
              "w-96 overflow-hidden rounded-xl p-0 shadow-2xl",
              peek && "pointer-events-none"
            )}
            // A peek follows the pointer; only the menu takes focus.
            onOpenAutoFocus={(event) => peek && event.preventDefault()}
            onInteractOutside={(event) => {
              // A press on another chip switches the card through its click.
              // On touch Radix reports the press only at that click, after
              // the chip's own handler, so closing here would undo it.
              if (mentionOf(event.target)) {
                event.preventDefault();
                return;
              }
              refocusChip.current = false;
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!peek && refocusChip.current) target.anchor.focus();
              refocusChip.current = true;
            }}
          >
            {/* The card shows at once; the job's figures fill in when the
                materials arrive (they usually already have). */}
            <Suspense
              fallback={
                <PartCard
                  itemId={target.itemId}
                  fallbackLabel={target.anchor.dataset.label}
                  material={undefined}
                />
              }
            >
              <Await resolve={materials}>
                {(resolved) => {
                  const name =
                    items.find((i) => i.id === target.itemId)?.name ||
                    target.anchor.dataset.label ||
                    "";
                  const material = materialForItem(
                    resolved.materials,
                    target.itemId,
                    operationId
                  );
                  return (
                    <PartCard
                      itemId={target.itemId}
                      fallbackLabel={target.anchor.dataset.label}
                      material={material}
                      footer={
                        peek ? (
                          <p className="border-t bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
                            {material ? (
                              <Trans>Click to issue, scrap or request</Trans>
                            ) : (
                              <Trans>Click to request</Trans>
                            )}
                          </p>
                        ) : (
                          <PartActions
                            material={material}
                            disabled={disabled}
                            onIssue={run(onIssue)}
                            onScrap={run(onScrap)}
                            onRequest={() =>
                              run(onRequest)({ id: target.itemId, name })
                            }
                          />
                        )
                      }
                    />
                  );
                }}
              </Await>
            </Suspense>
          </PopoverContent>
        )}
      </Popover>
    </>
  );
}

/** A floating label over the picture. */
function Pill({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full border bg-background/80 px-2 py-0.5 text-[11px] font-medium shadow-sm backdrop-blur">
      {children}
    </span>
  );
}

/** The part's picture, large; its type's icon when it has none. */
function PartImage({
  thumbnailPath,
  type,
  alt
}: {
  thumbnailPath: string | null | undefined;
  type: string;
  alt: string;
}) {
  // Keyed by path, so another part's card does not stay on the fallback.
  const [failedPath, setFailedPath] = useState<string | null>(null);
  return thumbnailPath && failedPath !== thumbnailPath ? (
    <img
      key={thumbnailPath}
      src={getPrivateUrl(thumbnailPath)}
      alt={alt}
      onError={() => setFailedPath(thumbnailPath)}
      className="size-full object-contain p-6 drop-shadow-xl"
    />
  ) : (
    <MethodItemTypeIcon
      type={type}
      className="size-16 text-muted-foreground/40"
    />
  );
}

/**
 * The mentioned part: its picture, name and number from the items list the
 * app already holds, and, when it is a material of this job, how much the
 * job needs, how much is issued and where it is picked from.
 */
function PartCard({
  itemId,
  fallbackLabel,
  material,
  footer
}: {
  itemId: string;
  fallbackLabel?: string;
  /** Undefined while the job's materials load; null when not one of them. */
  material: JobMaterial | null | undefined;
  footer?: ReactNode;
}) {
  const [items] = useItems();
  const item = items.find((i) => i.id === itemId);
  const name = item?.name || fallbackLabel || "";

  return (
    <div className="flex flex-col">
      <div className="relative flex aspect-[16/10] items-center justify-center bg-gradient-to-b from-muted/20 to-muted dark:from-muted/40 dark:to-muted/80">
        <PartImage
          thumbnailPath={item?.thumbnailPath}
          type={item?.type ?? "Part"}
          alt={name}
        />
        <div className="absolute inset-x-3 top-3 flex justify-between gap-2">
          {item?.type ? <Pill>{item.type}</Pill> : <span />}
          <TrackingPill material={material} />
        </div>
      </div>

      <div className="flex flex-col gap-0.5 px-4 pt-3">
        <p className="line-clamp-2 text-[15px] font-semibold leading-snug">
          {name}
        </p>
        {item?.readableIdWithRevision && (
          <p className="font-mono text-xs text-muted-foreground">
            {item.readableIdWithRevision}
          </p>
        )}
      </div>

      {material === undefined ? (
        <Skeleton className="mx-4 mt-3 h-14" />
      ) : material === null ? (
        <p className="mx-4 mt-3 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          <Trans>Not a material on this job.</Trans>
        </p>
      ) : (
        <MaterialFigures material={material} />
      )}

      <div className="mt-4">{footer}</div>
    </div>
  );
}

function TrackingPill({
  material
}: {
  material: JobMaterial | null | undefined;
}) {
  if (material?.requiresSerialTracking) {
    return (
      <Pill>
        <Trans>Serial</Trans>
      </Pill>
    );
  }
  if (material?.requiresBatchTracking) {
    return (
      <Pill>
        <Trans>Batch</Trans>
      </Pill>
    );
  }
  return null;
}

/** What the job needs of the part, what is issued and where it is picked. */
function MaterialFigures({ material }: { material: JobMaterial }) {
  const { locale } = useLocale();
  const quantity = (value: number) => formatQuantity(value, locale);
  const required = material.estimatedQuantity ?? material.quantity ?? 0;
  const issued = material.quantityIssued ?? 0;
  const progress = required > 0 ? Math.min(issued / required, 1) : 0;

  return (
    <div className="mx-4 mt-3 flex flex-col gap-2">
      <dl
        className={cn(
          "grid divide-x rounded-lg border text-center",
          material.storageUnitName ? "grid-cols-3" : "grid-cols-2"
        )}
      >
        <div className="px-2 py-1.5">
          <dt className="text-[11px] text-muted-foreground">
            <Trans>Required</Trans>
          </dt>
          <dd className="text-sm font-semibold tabular-nums">
            {quantity(required)}{" "}
            <span className="text-xs font-normal text-muted-foreground">
              {material.unitOfMeasureCode ?? ""}
            </span>
          </dd>
        </div>
        <div className="px-2 py-1.5">
          <dt className="text-[11px] text-muted-foreground">
            <Trans>Issued</Trans>
          </dt>
          <dd className="text-sm font-semibold tabular-nums">
            {quantity(issued)}
          </dd>
        </div>
        {material.storageUnitName && (
          <div className="min-w-0 px-2 py-1.5">
            <dt className="text-[11px] text-muted-foreground">
              <Trans>Bin</Trans>
            </dt>
            <dd className="truncate text-sm font-semibold">
              {material.storageUnitName}
            </dd>
          </div>
        )}
      </dl>
      <div
        role="progressbar"
        aria-label={`${quantity(issued)} / ${quantity(required)}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={round(progress * 100, 0)}
        className="h-1 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width]",
            progress >= 1 ? "bg-emerald-500" : "bg-primary"
          )}
          style={{ width: `${progress * 100}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Issue and scrap need the part on this job and a station that may write;
 * a request does neither, as the station's own "Need material" does not.
 */
function PartActions({
  material,
  disabled,
  onIssue,
  onScrap,
  onRequest
}: {
  material: JobMaterial | null;
  disabled?: boolean;
  onIssue: (material: JobMaterial) => void;
  onScrap: (material: JobMaterial) => void;
  onRequest: () => void;
}) {
  const issue = material && issueOf(material);
  const scrap = material && canScrapParts(material);
  return (
    <div className="grid auto-cols-fr grid-flow-col gap-2 border-t bg-muted/40 p-3">
      {material && issue && (
        <Button
          variant="secondary"
          size="lg"
          leftIcon={issue === "scan" ? <LuQrCode /> : <LuGitBranchPlus />}
          isDisabled={disabled}
          onClick={() => onIssue(material)}
        >
          <Trans>Issue</Trans>
        </Button>
      )}
      {material && scrap && (
        <Button
          variant="destructive"
          size="lg"
          leftIcon={<LuPackageX />}
          isDisabled={disabled}
          onClick={() => onScrap(material)}
        >
          <Trans>Scrap</Trans>
        </Button>
      )}
      <Button
        variant="secondary"
        size="lg"
        leftIcon={<LuPackageSearch />}
        onClick={onRequest}
      >
        <Trans>Request</Trans>
      </Button>
    </div>
  );
}
