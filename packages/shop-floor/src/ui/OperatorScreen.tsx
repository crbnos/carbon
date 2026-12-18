// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Count, cn, HStack, Tabs, TabsList, TabsTrigger } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

/**
 * The classes a host puts on the box it draws the operator screen in, when
 * that box is not the viewport (the ERP preview's device frame). The `op-*`
 * variants then measure the box.
 */
export const OPERATOR_SCREEN_CONTAINER =
  "@container/operator-screen operator-screen-frame";

/** The screen's sections, the values of its tabs. */
export type OperatorScreenTab = "details" | "model" | "procedure" | "chat";

/**
 * The operator screen of one operation: an application shell, a grid of
 * named areas (`header`, `context`, `sep`, `main`, `status`, `dock`) where
 * each pane scrolls on its own. Below `lg` the dock is a bottom action bar;
 * from `lg` it is a column beside the work and the status bar. The host
 * gives it its height and puts each part in its area.
 */
export function OperatorScreen({
  value,
  onValueChange,
  className,
  children
}: {
  value: string;
  onValueChange: (value: string) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={onValueChange}
      className={cn(
        "grid min-h-0 w-full min-w-0 bg-card grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_auto_minmax(0,1fr)_auto_auto] [grid-template-areas:'header'_'context'_'sep'_'main'_'status'_'dock'] op-lg:grid-cols-[minmax(0,1fr)_auto] op-lg:grid-rows-[auto_auto_auto_minmax(0,1fr)_auto] op-lg:[grid-template-areas:'header_header'_'context_context'_'sep_sep'_'main_dock'_'status_dock']",
        className
      )}
    >
      {children}
    </Tabs>
  );
}

/** The bar over the screen: the host's way back on the left (from `md`), the tabs on the right. */
export function OperatorScreenHeader({
  leading,
  children
}: {
  leading?: ReactNode;
  children: ReactNode;
}) {
  return (
    <header className="flex h-[var(--header-height)] shrink-0 items-center gap-2 border-b px-2 op-max-md:h-auto op-max-md:py-0">
      <HStack className="w-full justify-between op-max-md:flex-wrap op-max-md:gap-y-1">
        <div className="flex items-center gap-0 op-max-md:hidden">
          {leading}
        </div>
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto scrollbar-hide scroll-fade-x op-max-md:w-full">
          {children}
        </div>
      </HStack>
    </header>
  );
}

/** Instructions, Model, Details and Notes: the work first, the job's facts a tab away. */
export function OperatorScreenTabs({
  modelDisabled = false,
  notesDisabled = false,
  notesCount = 0,
  className
}: {
  /** No 3D model to show. */
  modelDisabled?: boolean;
  /** No one notes thread to show (a batch). */
  notesDisabled?: boolean;
  notesCount?: number;
  /** The list's place in the host's row. */
  className?: string;
}) {
  const { t } = useLingui();
  return (
    <TabsList
      aria-label={t`Operation sections`}
      className={cn(
        "ml-auto shrink-0 op-max-md:ml-0 op-max-md:w-full op-max-md:border-b-0 op-max-md:[&>*]:flex-1",
        className
      )}
    >
      <TabsTrigger value="procedure">
        <Trans>Instructions</Trans>
      </TabsTrigger>
      <TabsTrigger disabled={modelDisabled} value="model">
        <Trans>Model</Trans>
      </TabsTrigger>
      <TabsTrigger value="details">
        <Trans>Details</Trans>
      </TabsTrigger>
      <TabsTrigger value="chat" disabled={notesDisabled}>
        <span className="flex items-center gap-1.5">
          <Trans>Notes</Trans>
          {notesCount > 0 && <Count count={notesCount} />}
        </span>
      </TabsTrigger>
    </TabsList>
  );
}

/**
 * The row under the header: what the work is (`leading`, the job or batch),
 * then its facts (`OperationFact`), which scroll on a tablet and wrap on a phone.
 */
export function OperationContext({
  leading,
  className,
  children
}: {
  leading?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap op-lg:flex-nowrap items-center justify-start px-4 op-lg:pl-6 py-2 min-h-[var(--header-height)] bg-card gap-x-2 gap-y-1 op-md:gap-x-4 w-full min-w-0",
        className
      )}
    >
      {leading}
      <HStack
        spacing={0}
        className="flex w-full op-lg:w-auto min-w-0 op-lg:flex-1 justify-start op-lg:justify-end items-center gap-3 overflow-x-auto op-lg:overflow-hidden scrollbar-hide scroll-fade-x [&>*]:shrink-0 op-lg:[&>*:not(.shrink-0)]:shrink op-max-md:flex-wrap op-max-md:overflow-visible op-max-md:gap-y-1 op-max-md:mask-none op-max-md:[&>*]:shrink"
      >
        {children}
      </HStack>
    </div>
  );
}

/** One fact of the work: an icon, then one line of text. */
export function OperationFact({
  icon,
  label,
  tone = "default",
  className,
  valueClassName,
  children
}: {
  /** Decorative: the text says it all. */
  icon: ReactNode;
  /** Read before the value by assistive tech ("Customer:"). */
  label?: string;
  tone?: "default" | "danger";
  /** The fact's place and shrink in the row (`shrink-0 op-max-md:order-1`). */
  className?: string;
  valueClassName?: string;
  children: ReactNode;
}) {
  return (
    <HStack className={cn("min-w-0 justify-start space-x-2", className)}>
      <span className="inline-flex shrink-0" aria-hidden="true">
        {icon}
      </span>
      <span
        className={cn(
          "text-sm truncate",
          tone === "danger" && "text-red-500",
          valueClassName
        )}
      >
        {label && <span className="sr-only">{label} </span>}
        {children}
      </span>
    </HStack>
  );
}
