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
  useRef,
  useState
} from "react";
import { LuGitBranchPlus, LuPackageX, LuQrCode } from "react-icons/lu";
import { Await } from "react-router";
import { MethodItemTypeIcon } from "#/components/Icons";
import type { JobMaterial } from "#/services/types";
import { useItems } from "#/stores";
import { getPrivateUrl } from "#/utils/path";
import { canScrapParts, issueOf } from "./Materials";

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

/**
 * The job's material for a mentioned item: this operation's own first, as the
 * materials table fades the rest.
 */
export function materialForItem(
  materials: JobMaterial[],
  itemId: string,
  operationId: string
): JobMaterial | null {
  let fallback: JobMaterial | null = null;
  for (const material of materials) {
    if (material.itemId !== itemId) continue;
    if (material.jobOperationId === operationId) return material;
    fallback ??= material;
  }
  return fallback;
}

type WorkInstructionProps = {
  content: JSONContent | null | undefined;
  operationId: string;
  materials: Promise<{ materials: JobMaterial[] }>;
  onIssue: (material: JobMaterial) => void;
  onScrap: (material: JobMaterial) => void;
  /** The operator may not issue or scrap here. */
  disabled?: boolean;
  className?: string;
};

/**
 * A work instruction, read-only. Its part mentions are links: hovering one
 * shows the part's picture, and clicking it offers what the operator can do
 * with the part on this job (issue it, scrap it).
 */
export function WorkInstruction({
  content,
  operationId,
  materials,
  onIssue,
  onScrap,
  disabled,
  className
}: WorkInstructionProps) {
  const { isPhone } = useViewport();
  const [target, setTarget] = useState<Target | null>(null);
  // Radix measures the anchor through a ref; the chip is markup, not React.
  const anchorRef = useRef<HTMLElement | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout>>();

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

  const run = (action: (material: JobMaterial) => void) => {
    return (material: JobMaterial) => {
      close();
      action(material);
    };
  };

  const peek = target?.mode === "peek";

  return (
    <>
      {/* Clicks and keys reach the chips by delegation: they are rendered
          HTML, and each is a focusable button (`interactiveMentions`). */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        className={cn(
          "[&_.mention]:cursor-pointer [&_.mention]:underline [&_.mention]:underline-offset-2 [&_.mention:hover]:bg-blue-200 dark:[&_.mention:hover]:bg-blue-900 [&_.mention:focus-visible]:outline-none [&_.mention:focus-visible]:ring-2 [&_.mention:focus-visible]:ring-ring",
          className
        )}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onPointerOver={onPointerOver}
        onPointerOut={onPointerOut}
        dangerouslySetInnerHTML={{
          __html: generateHTML((content ?? {}) as JSONContent, {
            interactiveMentions: true
          })
        }}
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
              "w-80 overflow-hidden rounded-xl p-0 shadow-2xl",
              peek && "pointer-events-none"
            )}
            // A peek follows the pointer; only the menu takes focus.
            onOpenAutoFocus={(event) => peek && event.preventDefault()}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!peek) target.anchor.focus();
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
                          material && (
                            <p className="border-t bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
                              <Trans>Click to issue or scrap</Trans>
                            </p>
                          )
                        ) : (
                          <PartActions
                            material={material}
                            disabled={disabled}
                            onIssue={run(onIssue)}
                            onScrap={run(onScrap)}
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
  const { locale } = useLocale();
  const quantity = (value: number) => formatQuantity(value, locale);
  const item = items.find((i) => i.id === itemId);
  const name = item?.name || fallbackLabel || "";
  const tracking = material?.requiresSerialTracking
    ? "Serial"
    : material?.requiresBatchTracking
      ? "Batch"
      : null;
  const required = material?.estimatedQuantity ?? material?.quantity ?? 0;
  const issued = material?.quantityIssued ?? 0;
  const progress = required > 0 ? Math.min(issued / required, 1) : 0;
  const unit = material?.unitOfMeasureCode ?? "";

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
          {tracking === "Serial" && (
            <Pill>
              <Trans>Serial</Trans>
            </Pill>
          )}
          {tracking === "Batch" && (
            <Pill>
              <Trans>Batch</Trans>
            </Pill>
          )}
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
                  {unit}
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
      )}

      <div className="mt-4">{footer}</div>
    </div>
  );
}

function PartActions({
  material,
  disabled,
  onIssue,
  onScrap
}: {
  material: JobMaterial | null;
  disabled?: boolean;
  onIssue: (material: JobMaterial) => void;
  onScrap: (material: JobMaterial) => void;
}) {
  if (!material) return null;
  const issue = issueOf(material);
  const scrap = canScrapParts(material);
  if (!issue && !scrap) return null;
  return (
    <div className="grid auto-cols-fr grid-flow-col gap-2 border-t bg-muted/40 p-3">
      {issue && (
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
      {scrap && (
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
    </div>
  );
}
