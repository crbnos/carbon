// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Card,
  CardContent,
  cn,
  Modal,
  ModalContent,
  useEdition,
  VStack
} from "@carbon/react";
import { Edition } from "@carbon/utils/types";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LuLock } from "react-icons/lu";
import { Link } from "react-router";
import { path } from "~/utils/path";

type WithChildren = { children: ReactNode; className?: string };

function UpgradeOverlayRoot({ children, className }: WithChildren) {
  return (
    <div
      className={cn(
        "relative w-full h-full min-h-[calc(100dvh-var(--topbar-height)-var(--content-inset))]",
        className
      )}
    >
      {children}
    </div>
  );
}

function UpgradeOverlayPreview({ children, className }: WithChildren) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "blur-[2px] pointer-events-none select-none w-full h-full",
        className
      )}
    >
      {children}
    </div>
  );
}

function UpgradeOverlayCard({ children, className }: WithChildren) {
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <Card className={cn("max-w-md shadow-lg", className)}>
        {/* A floating card with no header: keep the panel's full rounded
            border on phones, where CardContent flattens its top under a header. */}
        <CardContent className="flex flex-col items-center text-center gap-4 pt-6 max-md:rounded-xl max-md:border-x max-md:border-b">
          {children}
        </CardContent>
      </Card>
    </div>
  );
}

function UpgradeOverlayInline({ children, className }: WithChildren) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-start flex-1 w-full pt-[15dvh] text-center gap-4 px-4 h-full",
        className
      )}
    >
      {children}
    </div>
  );
}

function UpgradeOverlayIcon({ children }: { children: ReactNode }) {
  return <div className="rounded-full bg-muted p-3">{children}</div>;
}

function UpgradeOverlayTitle({ children }: { children: ReactNode }) {
  return <h3 className="text-lg font-semibold">{children}</h3>;
}

function UpgradeOverlayDescription({ children }: { children: ReactNode }) {
  return (
    <p className="text-sm text-muted-foreground text-balance">{children}</p>
  );
}

function UpgradeOverlayContent({ children }: { children: ReactNode }) {
  return <VStack className="gap-2 items-center">{children}</VStack>;
}

function UpgradeOverlayActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-col items-center gap-2">{children}</div>;
}

function UpgradeOverlayStickyGradient({
  children,
  className,
  onClick
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <div
      className={cn(
        "sticky bottom-0 left-0 right-0 z-40 pointer-events-none",
        "-mt-[100dvh] h-[100dvh] flex items-end justify-center pb-48",
        "bg-gradient-to-b from-transparent via-background/55 via-[50%] to-background",
        "transition-opacity duration-200 ease-out",
        "motion-reduce:transition-none",
        className
      )}
    >
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- optional mouse shortcut over the panel; its actions are real buttons in UpgradeOverlayActions */}
      <div
        onClick={onClick}
        className="pointer-events-auto px-4 w-full flex flex-col items-center text-center gap-3 max-w-md mx-auto cursor-pointer rounded-md"
      >
        {children}
      </div>
    </div>
  );
}

function UpgradeOverlayDialog({
  open,
  onOpenChange,
  children
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent className="max-w-md bg-card dark:bg-muted/40">
        <div className="flex flex-col items-center text-center gap-4 px-6 pt-4 pb-8">
          {children}
        </div>
      </ModalContent>
    </Modal>
  );
}

/**
 * Generic section-level gate: blurs the real (inert) section and centers the
 * upgrade card over it. Unlike the full-page overlays, it sizes to the section
 * — the min-height only guarantees the card fits over short content.
 */
function UpgradeOverlaySection({
  icon,
  title,
  description,
  children,
  className
}: {
  icon: ReactNode;
  title: ReactNode;
  description: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <UpgradeOverlayRoot className={cn("min-h-80", className)}>
      <UpgradeOverlayPreview className="flex min-h-80 flex-col justify-center">
        {children}
      </UpgradeOverlayPreview>
      <UpgradeOverlayCard>
        <UpgradeOverlayIcon>{icon}</UpgradeOverlayIcon>
        <UpgradeOverlayContent>
          <UpgradeOverlayTitle>{title}</UpgradeOverlayTitle>
          <UpgradeOverlayDescription>{description}</UpgradeOverlayDescription>
        </UpgradeOverlayContent>
        <UpgradeOverlayActions>
          <UpgradeOverlayUpgradeButton />
        </UpgradeOverlayActions>
      </UpgradeOverlayCard>
    </UpgradeOverlayRoot>
  );
}

/**
 * The compact gate: ONE row inside a busy page (a settings card, a costs
 * section) instead of a blurred overlay. A page whose whole subject is the
 * feature keeps the full overlay.
 */
function UpgradeOverlayRow({
  title,
  plan,
  className
}: {
  title: ReactNode;
  plan: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm",
        className
      )}
    >
      <LuLock className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-medium">{title}</span>
      <span className="min-w-0 truncate text-muted-foreground">
        <Trans>Available on the {plan} plan</Trans>
      </span>
      <div className="ml-auto shrink-0">
        <UpgradeOverlayUpgradeButton />
      </div>
    </div>
  );
}

function UpgradeOverlayUpgradeButton({
  children,
  to
}: {
  children?: ReactNode;
  to?: string;
}) {
  // On Cloud the upgrade path is the Business plan (Stripe billing); everywhere
  // else (self-hosted Community) it's an Enterprise license, which is a
  // conversation off-app rather than a self-serve billing page.
  const isCloud = useEdition() === Edition.Cloud;
  const target = to ?? (isCloud ? path.to.billing : path.to.pricing);
  const isExternal = target.startsWith("http");

  return (
    <Button asChild>
      <Link
        to={target}
        reloadDocument={isExternal}
        target={isExternal ? "_blank" : undefined}
      >
        {children ??
          (isCloud ? (
            <Trans>Upgrade to Business</Trans>
          ) : (
            <Trans>Upgrade to Enterprise</Trans>
          ))}
      </Link>
    </Button>
  );
}

const UpgradeOverlay = UpgradeOverlayRoot;

export {
  UpgradeOverlay,
  UpgradeOverlayActions,
  UpgradeOverlayCard,
  UpgradeOverlayContent,
  UpgradeOverlayDescription,
  UpgradeOverlayDialog,
  UpgradeOverlayIcon,
  UpgradeOverlayInline,
  UpgradeOverlayPreview,
  UpgradeOverlayRow,
  UpgradeOverlaySection,
  UpgradeOverlayStickyGradient,
  UpgradeOverlayTitle,
  UpgradeOverlayUpgradeButton
};
