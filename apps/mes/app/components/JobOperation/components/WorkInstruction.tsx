// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";
import type { JSONContent, MentionAttrs } from "@carbon/react";
import {
  Button,
  cn,
  Popover,
  PopoverAnchor,
  PopoverContent,
  RichText,
  useViewport
} from "@carbon/react";
import { formatQuantity } from "@carbon/utils/format";
import { Trans } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import {
  createContext,
  type PointerEvent,
  type ReactNode,
  useContext,
  useRef,
  useState
} from "react";
import {
  LuGitBranchPlus,
  LuPackageSearch,
  LuPackageX,
  LuQrCode
} from "react-icons/lu";
import { MethodItemTypeIcon } from "#/components/Icons";
import type { JobMaterial } from "#/services/types";
import { useItems } from "#/stores";
import { canScrapParts, issueOf, materialForItem } from "#/utils/jobMaterial";
import { getPrivateUrl } from "#/utils/path";
import type { PresetItem } from "./NeedMaterialModal";

// Long enough that sweeping the pointer across a paragraph opens nothing.
const PEEK_DELAY_MS = 300;

type PartActionsProps = {
  operationId: string;
  materials: JobMaterial[];
  onIssue: (material: JobMaterial) => void;
  onScrap: (material: JobMaterial) => void;
  /** Ask the floor for the part, whether or not the job lists it. */
  onRequest: (item: PresetItem) => void;
  /** The operator may not issue or scrap here. */
  disabled?: boolean;
};

const PartMentionsContext = createContext<PartActionsProps | null>(null);

/**
 * Makes the part mentions of every work instruction inside clickable, with
 * these materials and actions. Outside one they show as plain chips.
 */
export function PartMentions({
  children,
  ...actions
}: PartActionsProps & { children: ReactNode }) {
  return (
    <PartMentionsContext.Provider value={actions}>
      {children}
    </PartMentionsContext.Provider>
  );
}

/**
 * A work instruction or step description, read-only. Inside `PartMentions`
 * its part mentions are links: hovering one shows the part's picture, and
 * clicking it offers what the operator can do with the part on this job
 * (issue it, scrap it, ask for more).
 */
export function WorkInstruction({
  content,
  className
}: {
  content: JSONContent | null | undefined;
  className?: string;
}) {
  const actions = useContext(PartMentionsContext);
  return (
    <RichText
      className={className}
      content={content}
      renderMention={
        actions
          ? (mention) => <PartMention {...mention} {...actions} />
          : undefined
      }
    />
  );
}

/** A hover shows the part; a click or key also offers its actions. */
type Mode = "peek" | "menu" | null;

function PartMention({
  id,
  label,
  operationId,
  materials,
  onIssue,
  onScrap,
  onRequest,
  disabled
}: MentionAttrs & PartActionsProps) {
  const { isPhone } = useViewport();
  const [items] = useItems();
  const [mode, setMode] = useState<Mode>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout>>();
  // A menu closed from outside leaves focus where the operator put it, as
  // Radix does for a trigger; so does an action, whose dialog takes focus,
  // and a peek, which never took it.
  const refocus = useRef(true);

  const open = (next: Mode) => {
    clearTimeout(peekTimer.current);
    if (next) refocus.current = next === "menu";
    setMode(next);
  };
  const run = <T,>(action: (arg: T) => void) => {
    return (arg: T) => {
      refocus.current = false;
      open(null);
      action(arg);
    };
  };

  const peek = mode === "peek";
  // A peek stays open while the pointer is on the chip or its card (Radix
  // wraps the card, so the wrapper counts), and closes once it is on neither.
  const onPointerLeave = (event: PointerEvent) => {
    clearTimeout(peekTimer.current);
    const to = event.relatedTarget as Node | null;
    const onCard = cardRef.current?.parentElement?.contains(to);
    if (peek && !onCard && !buttonRef.current?.contains(to)) open(null);
  };
  const material = mode ? materialForItem(materials, id, operationId) : null;
  const name = items.find((i) => i.id === id)?.name || label;

  return (
    <Popover
      open={mode !== null && !(isPhone && peek)}
      onOpenChange={(isOpen) => !isOpen && open(null)}
    >
      <PopoverAnchor asChild>
        <button
          ref={buttonRef}
          type="button"
          className="mention cursor-pointer underline underline-offset-2 hover:bg-blue-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-blue-900"
          onClick={() => open(mode === "menu" ? null : "menu")}
          // Touch has no hover: a tap opens the menu, which shows the picture too.
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse" || mode === "menu") return;
            peekTimer.current = setTimeout(() => open("peek"), PEEK_DELAY_MS);
          }}
          onPointerLeave={onPointerLeave}
        >
          @{label}
        </button>
      </PopoverAnchor>
      {mode && (
        <PopoverContent
          ref={cardRef}
          side="top"
          collisionPadding={8}
          className={cn(
            "w-96 overflow-hidden rounded-xl p-0 shadow-2xl",
            peek && "cursor-pointer"
          )}
          onPointerLeave={onPointerLeave}
          // The peek's footer offers the actions: a click on it opens them.
          onClick={() => peek && open("menu")}
          // A peek follows the pointer; only the menu takes focus.
          onOpenAutoFocus={(event) => peek && event.preventDefault()}
          onInteractOutside={(event) => {
            // The chip's own click toggles the menu.
            if (buttonRef.current?.contains(event.target as Node)) {
              event.preventDefault();
              return;
            }
            refocus.current = false;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (refocus.current) buttonRef.current?.focus();
          }}
        >
          <PartCard
            itemId={id}
            fallbackLabel={label}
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
                  onRequest={() => run(onRequest)({ id, name })}
                />
              )
            }
          />
        </PopoverContent>
      )}
    </Popover>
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
      className="absolute inset-0 size-full object-contain p-6 drop-shadow-xl"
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
  /** Null when not one of the job's materials. */
  material: JobMaterial | null;
  footer?: ReactNode;
}) {
  const [items] = useItems();
  const item = items.find((i) => i.id === itemId);
  const name = item?.name || fallbackLabel || "";

  // On a short screen the picture gives up its height, so the actions below it
  // stay on screen. It is out of flow: its own size would stretch the box.
  return (
    <div className="flex max-h-(--radix-popover-content-available-height) flex-col">
      <div className="relative flex aspect-[16/10] min-h-0 items-center justify-center bg-gradient-to-b from-muted/20 to-muted dark:from-muted/40 dark:to-muted/80">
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

      {material === null ? (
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

function TrackingPill({ material }: { material: JobMaterial | null }) {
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
