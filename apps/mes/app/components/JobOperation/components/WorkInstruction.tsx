// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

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
import { Trans } from "@lingui/react/macro";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  Suspense,
  useRef,
  useState
} from "react";
import { LuGitBranchPlus, LuPackageX, LuQrCode } from "react-icons/lu";
import { Await } from "react-router";
import ItemThumbnail from "#/components/ItemThumbnail";
import type { JobMaterial } from "#/services/types";
import { useItems } from "#/stores";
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
            className={cn("w-72 p-3", peek && "pointer-events-none")}
            // A peek follows the pointer; only the menu takes focus.
            onOpenAutoFocus={(event) => peek && event.preventDefault()}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!peek) target.anchor.focus();
            }}
          >
            <MentionedPart
              itemId={target.itemId}
              fallbackLabel={target.anchor.dataset.label}
            />
            {!peek && (
              <Suspense fallback={<Skeleton className="mt-3 h-10 w-full" />}>
                <Await resolve={materials}>
                  {(resolved) => (
                    <PartActions
                      material={materialForItem(
                        resolved.materials,
                        target.itemId,
                        operationId
                      )}
                      disabled={disabled}
                      onIssue={run(onIssue)}
                      onScrap={run(onScrap)}
                    />
                  )}
                </Await>
              </Suspense>
            )}
          </PopoverContent>
        )}
      </Popover>
    </>
  );
}

/** The part's picture and name, from the items list the app already holds. */
function MentionedPart({
  itemId,
  fallbackLabel
}: {
  itemId: string;
  fallbackLabel?: string;
}) {
  const [items] = useItems();
  const item = items.find((i) => i.id === itemId);
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <ItemThumbnail
        size="preview"
        thumbnailPath={item?.thumbnailPath}
        type={(item?.type as "Part") ?? "Part"}
        alt={item?.name ?? fallbackLabel ?? ""}
      />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">
          {item?.name ?? fallbackLabel}
        </p>
        {item?.readableIdWithRevision && (
          <p className="truncate text-xs text-muted-foreground">
            {item.readableIdWithRevision}
          </p>
        )}
      </div>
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
  if (!material) {
    return (
      <p className="mt-3 text-center text-xs text-muted-foreground">
        <Trans>This part is not a material on this job.</Trans>
      </p>
    );
  }
  const issue = issueOf(material);
  const scrap = canScrapParts(material);
  if (!issue && !scrap) return null;
  return (
    <div className="mt-3 grid auto-cols-fr grid-flow-col gap-2">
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
