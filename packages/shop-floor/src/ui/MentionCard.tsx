// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, cn, Skeleton } from "@carbon/react";
import { formatQuantity } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useState } from "react";
import {
  LuGitBranchPlus,
  LuPackageSearch,
  LuPackageX,
  LuQrCode
} from "react-icons/lu";

/** A floating label over the picture. */
function Pill({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full border bg-background/80 px-2 py-0.5 text-[11px] font-medium shadow-sm backdrop-blur">
      {children}
    </span>
  );
}

/** The item's picture, large; the host's icon for its type when it has none. */
function MentionImage({
  imageUrl,
  alt,
  fallbackIcon
}: {
  imageUrl: string | null | undefined;
  alt: string;
  fallbackIcon: ReactNode;
}) {
  // Keyed by URL, so another item's card does not stay on the fallback.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return imageUrl && failedUrl !== imageUrl ? (
    <img
      key={imageUrl}
      src={imageUrl}
      alt={alt}
      onError={() => setFailedUrl(imageUrl)}
      className="size-full object-contain p-6 drop-shadow-xl"
    />
  ) : (
    fallbackIcon
  );
}

/**
 * The card a mentioned item opens: its picture, type, tracking, name and
 * number, then what the host adds (`MentionCardFigures`, `MentionCardNote`,
 * `MentionCardActions`).
 */
export function MentionCard({
  name,
  number,
  type,
  tracking,
  imageUrl,
  fallbackIcon,
  children
}: {
  name: string;
  /** The readable id with its revision. */
  number?: string | null;
  type?: string | null;
  tracking?: "Serial" | "Batch" | null;
  /** A URL the browser can load. */
  imageUrl?: string | null;
  /** Shown without a picture: the type's icon, sized `size-16`. */
  fallbackIcon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <div className="relative flex aspect-[16/10] items-center justify-center bg-gradient-to-b from-muted/20 to-muted dark:from-muted/40 dark:to-muted/80">
        <MentionImage
          imageUrl={imageUrl}
          alt={name}
          fallbackIcon={fallbackIcon}
        />
        <div className="absolute inset-x-3 top-3 flex justify-between gap-2">
          {type ? <Pill>{type}</Pill> : <span />}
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
        {number && (
          <p className="font-mono text-xs text-muted-foreground">{number}</p>
        )}
      </div>

      {children}
    </div>
  );
}

/** While the host's figures load. */
export function MentionCardLoading() {
  return <Skeleton className="mx-4 mt-3 mb-4 h-14" />;
}

/** A short note in place of figures ("Not a material on this job."). */
export function MentionCardNote({ children }: { children: ReactNode }) {
  return (
    <p className="mx-4 mt-3 mb-4 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
      {children}
    </p>
  );
}

/** How much the job or method needs of the item, what is issued, and its bin. */
export function MentionCardFigures({
  required,
  issued,
  unit,
  bin
}: {
  required: number;
  /** Null where nothing is issued yet: a method, not a job. */
  issued: number | null;
  unit?: string | null;
  bin?: string | null;
}) {
  const { i18n } = useLingui();
  const quantity = (value: number) => formatQuantity(value, i18n.locale);
  const progress =
    issued !== null && required > 0 ? Math.min(issued / required, 1) : 0;
  const columns = 1 + (issued !== null ? 1 : 0) + (bin ? 1 : 0);

  return (
    <div className="mx-4 mt-3 mb-4 flex flex-col gap-2">
      <dl
        className={cn(
          "grid divide-x rounded-lg border text-center",
          columns === 3
            ? "grid-cols-3"
            : columns === 2
              ? "grid-cols-2"
              : "grid-cols-1"
        )}
      >
        <div className="px-2 py-1.5">
          <dt className="text-[11px] text-muted-foreground">
            <Trans>Required</Trans>
          </dt>
          <dd className="text-sm font-semibold tabular-nums">
            {quantity(required)}{" "}
            <span className="text-xs font-normal text-muted-foreground">
              {unit ?? ""}
            </span>
          </dd>
        </div>
        {issued !== null && (
          <div className="px-2 py-1.5">
            <dt className="text-[11px] text-muted-foreground">
              <Trans>Issued</Trans>
            </dt>
            <dd className="text-sm font-semibold tabular-nums">
              {quantity(issued)}
            </dd>
          </div>
        )}
        {bin && (
          <div className="min-w-0 px-2 py-1.5">
            <dt className="text-[11px] text-muted-foreground">
              <Trans>Bin</Trans>
            </dt>
            <dd className="truncate text-sm font-semibold">{bin}</dd>
          </div>
        )}
      </dl>
      {issued !== null && (
        <div
          role="progressbar"
          aria-label={`${quantity(issued)} / ${quantity(required)}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress * 100}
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
      )}
    </div>
  );
}

/** The peek's footer: what a click on the mention offers. */
export function MentionCardHint({ children }: { children: ReactNode }) {
  return (
    <p className="border-t bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
      {children}
    </p>
  );
}

/**
 * The menu's footer: Issue (by scan for tracked stock, else direct), Scrap
 * and Request. Nothing when none applies. Hints only: the server decides.
 * Request asks the floor for the part, whether or not the job lists it; like
 * the station's own "Need material", `disabled` does not stop it.
 */
export function MentionCardActions({
  issue,
  canScrap,
  disabled,
  onIssue,
  onScrap,
  onRequest
}: {
  issue: "scan" | "direct" | null;
  canScrap: boolean;
  disabled?: boolean;
  onIssue: () => void;
  onScrap: () => void;
  onRequest?: () => void;
}) {
  if (!issue && !canScrap && !onRequest) return null;
  return (
    <div className="grid auto-cols-fr grid-flow-col gap-2 border-t bg-muted/40 p-3">
      {issue && (
        <Button
          variant="secondary"
          size="lg"
          leftIcon={issue === "scan" ? <LuQrCode /> : <LuGitBranchPlus />}
          isDisabled={disabled}
          onClick={onIssue}
        >
          <Trans>Issue</Trans>
        </Button>
      )}
      {canScrap && (
        <Button
          variant="destructive"
          size="lg"
          leftIcon={<LuPackageX />}
          isDisabled={disabled}
          onClick={onScrap}
        >
          <Trans>Scrap</Trans>
        </Button>
      )}
      {onRequest && (
        <Button
          variant="secondary"
          size="lg"
          leftIcon={<LuPackageSearch />}
          onClick={onRequest}
        >
          <Trans>Request</Trans>
        </Button>
      )}
    </div>
  );
}
