// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  Popover,
  PopoverAnchor,
  PopoverContent,
  useViewport
} from "@carbon/react";
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from "react";
import { useMemo, useRef, useState } from "react";
import { withInteractiveMentions } from "../mention";

// Long enough that sweeping the pointer across a paragraph opens nothing.
const PEEK_DELAY_MS = 300;

/** The mention a card is open for, and how it was opened. */
export type MentionTarget = {
  itemId: string;
  /** The chip's own label, for an item the host does not know. */
  label: string | undefined;
  /** A hover shows the item; a click or key also offers the host's actions. */
  mode: "peek" | "menu";
  /** Closes the card before an action opens its own dialog. */
  close: () => void;
};

/** What the host shows for a mentioned item: a `MentionCard`. */
export type RenderMention = (target: MentionTarget) => ReactNode;

type Opened = {
  itemId: string;
  anchor: HTMLElement;
  mode: MentionTarget["mode"];
};

/** The item mention (`@Part`) an event came from, if any. */
function mentionOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const chip = target.closest<HTMLElement>('[data-type="mention"][data-id]');
  return chip?.dataset.id ? chip : null;
}

/**
 * Rendered rich text whose item mentions are links: hovering one peeks the
 * host's card for it, and a click or Enter opens the card with its actions.
 * Without `renderMention` the text is plain.
 */
export function MentionLinks({
  html,
  className,
  renderMention
}: {
  /** The text as sanitized HTML (`generateHTML`). */
  html: string;
  className?: string;
  renderMention?: RenderMention;
}) {
  const { isPhone } = useViewport();
  const [opened, setOpened] = useState<Opened | null>(null);
  // Radix measures the anchor through a ref; the chip is markup, not React.
  const anchorRef = useRef<HTMLElement | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout>>();
  // A card closed from outside leaves focus where the operator put it, as
  // Radix does for a trigger; so does an action, whose dialog takes focus.
  const refocusChip = useRef(true);
  const shown = useMemo(
    () => (renderMention ? withInteractiveMentions(html) : html),
    [html, renderMention]
  );

  if (!renderMention) {
    return (
      <div className={className} dangerouslySetInnerHTML={{ __html: shown }} />
    );
  }

  const show = (chip: HTMLElement, mode: Opened["mode"]) => {
    clearTimeout(peekTimer.current);
    anchorRef.current = chip;
    setOpened({ itemId: chip.dataset.id!, anchor: chip, mode });
  };
  const close = () => {
    clearTimeout(peekTimer.current);
    setOpened(null);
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
    if (event.pointerType !== "mouse" || opened?.mode === "menu") return;
    const chip = mentionOf(event.target);
    if (!chip || chip === opened?.anchor) return;
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => show(chip, "peek"), PEEK_DELAY_MS);
  };
  const onPointerOut = (event: PointerEvent) => {
    const chip = mentionOf(event.target);
    if (!chip || chip.contains(event.relatedTarget as Node | null)) return;
    clearTimeout(peekTimer.current);
    if (opened?.mode === "peek") setOpened(null);
  };

  const peek = opened?.mode === "peek";

  return (
    <>
      {/* Clicks and keys reach the chips by delegation: they are rendered
          HTML, and each is a focusable button (`withInteractiveMentions`);
          the wrapper itself is no control. */}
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
        dangerouslySetInnerHTML={{ __html: shown }}
      />
      <Popover
        open={!!opened && !(isPhone && peek)}
        onOpenChange={(open) => !open && close()}
      >
        {!isPhone && <PopoverAnchor virtualRef={anchorRef} />}
        {opened && (
          <PopoverContent
            side="top"
            className={cn(
              "w-80 overflow-hidden rounded-xl p-0 shadow-2xl",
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
              if (!peek && refocusChip.current) opened.anchor.focus();
              refocusChip.current = true;
            }}
          >
            {renderMention({
              itemId: opened.itemId,
              label: opened.anchor.dataset.label,
              mode: opened.mode,
              close: () => {
                refocusChip.current = false;
                close();
              }
            })}
          </PopoverContent>
        )}
      </Popover>
    </>
  );
}
