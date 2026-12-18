// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Heading,
  HStack,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from "@carbon/react";
import { ScreenHeaderAction } from "@carbon/shop-floor/ui";
import { useLingui } from "@lingui/react/macro";
import { Children, type ReactNode } from "react";
import { LuEllipsisVertical, LuPlus } from "react-icons/lu";
import { MesAppBar } from "#/components/MesAppBar";
import { MesBottomBar, MesHeader } from "#/components/MesHeader";

/**
 * The frame of a record a technician works like an operation: maintenance
 * dispatches and service jobs. The same header as the assembly and
 * inspection views — back, the record id, its actions and its clock as
 * full-height segments — then the tabs beside the record's facts, one
 * scrolling pane per tab, and on phones the actions in a bottom bar.
 */
export function WorkRecordShell({
  recordId,
  title,
  status,
  back,
  tabs,
  tab,
  onTabChange,
  chips,
  menu,
  actions,
  clock,
  bottomBar,
  children
}: {
  recordId: string;
  /** What is being worked on, after the record id in the header. */
  title?: ReactNode;
  /** The record's status badge: in the header from md, else first chip. */
  status?: ReactNode;
  back: { to: string; label: ReactNode };
  tabs: { value: string; label: ReactNode; disabled?: boolean }[];
  tab: string;
  onTabChange: (tab: string) => void;
  /** `WorkRecordChip`s, right of the tabs. */
  chips?: ReactNode;
  /** The record's ⋮ menu items. */
  menu?: ReactNode;
  /** `ScreenHeaderAction`s, md and up. */
  actions?: ReactNode;
  /** The clock segment, in the header and in the phone app bar. */
  clock?: ReactNode;
  /** Phones: the actions in thumb reach. */
  bottomBar?: ReactNode;
  /** One `WorkRecordPane` per tab. */
  children: ReactNode;
}) {
  const { t } = useLingui();
  const menuButton = menu ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ScreenHeaderAction
          aria-label={t`More options`}
          icon={<LuEllipsisVertical />}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  return (
    <Tabs
      value={tab}
      onValueChange={onTabChange}
      className="flex h-svh min-h-0 w-full min-w-0 flex-col overflow-hidden bg-card md:h-[calc(100svh-1rem)]"
    >
      {/* Phones lead with what is being worked on; the id goes under it. */}
      <MesAppBar
        title={title ?? recordId}
        subtitle={title ? recordId : back.label}
        back={{ to: back.to }}
        actions={
          <>
            {menuButton}
            {clock}
          </>
        }
      />
      <MesHeader
        title={recordId}
        subtitle={title}
        badges={status}
        back={back}
        timers={clock}
      >
        {menuButton}
        {actions}
      </MesHeader>

      <div className="flex min-h-9 w-full min-w-0 shrink-0 items-center gap-x-4 gap-y-1 border-b border-border bg-card px-4 py-1.5 max-md:flex-wrap lg:px-5">
        <TabsList
          aria-label={t`Record sections`}
          className="shrink-0 max-md:w-full max-md:[&>*]:flex-1"
        >
          {tabs.map((item) => (
            <TabsTrigger
              key={item.value}
              value={item.value}
              disabled={item.disabled}
            >
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {/* Phones show the facts only where a tab asks for them (chips). */}
        {chips ? (
          <HStack
            spacing={0}
            className="flex min-w-0 flex-1 items-center justify-start gap-3 overflow-x-auto lg:overflow-hidden scrollbar-hide scroll-fade-x md:justify-end [&>*]:shrink-0 lg:[&>*:not(.shrink-0)]:shrink max-md:flex-wrap max-md:overflow-visible max-md:gap-y-1 max-md:mask-none"
          >
            {status ? <span className="md:hidden">{status}</span> : null}
            {chips}
          </HStack>
        ) : null}
      </div>

      {children}
      {bottomBar ? <MesBottomBar>{bottomBar}</MesBottomBar> : null}
    </Tabs>
  );
}

/** One fact in the strip under the top bar: an icon and a short text. */
export function WorkRecordChip({
  icon,
  className,
  children
}: {
  icon?: ReactNode;
  /**
   * e.g. `md:hidden` for a fact the header already shows from md, or
   * `shrink-0` to keep a short fact (priority, date) whole when the strip is full.
   */
  className?: string;
  children: ReactNode;
}) {
  return (
    <HStack className={cn("min-w-0 justify-start space-x-2", className)}>
      {icon && (
        <span className="flex shrink-0 text-muted-foreground">{icon}</span>
      )}
      <span className="text-sm truncate">{children}</span>
    </HStack>
  );
}

/**
 * A tab's scrolling pane. The scroll (and `scroll-fade`) is on the inner div,
 * never the tab panel: `scroll-fade` is a scroll-driven animation that never
 * ends, and Radix keeps a closing tab mounted until its animation does, so
 * every visited tab stayed drawn over the open one.
 */
export function WorkRecordPane({
  value,
  children
}: {
  value: string;
  children: ReactNode;
}) {
  return (
    <TabsContent value={value} className="mt-0 min-h-0 flex-1">
      <div className="h-full w-full min-w-0 overflow-y-auto scroll-fade scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent">
        {children}
      </div>
    </TabsContent>
  );
}

/** The pane's heading: what is being worked on. */
export function WorkRecordTitle({
  title,
  subtitle
}: {
  title: ReactNode;
  subtitle?: ReactNode;
}) {
  return (
    <>
      <div className="flex items-start justify-between gap-4 p-4 lg:p-6">
        <div className="flex flex-col flex-grow min-w-0">
          <Heading size="h3" className="line-clamp-1">
            {title}
          </Heading>
          {subtitle && (
            <p className="text-muted-foreground line-clamp-1">{subtitle}</p>
          )}
        </div>
      </div>
      <Separator />
    </>
  );
}

/**
 * The record's facts. Phones read them as label · value rows; wider screens
 * lay them out across, label over value.
 */
export function WorkRecordStats({ children }: { children: ReactNode }) {
  return (
    <div className="p-4 lg:p-6">
      <dl className="grid w-full min-w-0 divide-y divide-border rounded-lg border bg-card md:grid-cols-3 md:divide-x md:divide-y-0">
        {children}
      </dl>
    </div>
  );
}

export function WorkRecordStat({
  title,
  icon,
  className,
  children
}: {
  title: ReactNode;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-center justify-between gap-4 px-4 py-3 md:flex-col md:items-start md:justify-start md:gap-1.5",
        className
      )}
    >
      <dt className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground [&_svg]:size-3.5">
        {icon}
        {title}
      </dt>
      <dd className="min-w-0 text-right md:text-left">{children}</dd>
    </div>
  );
}

/** A section of the pane, with its heading and an optional action. */
export function WorkRecordSection({
  title,
  description,
  action,
  children
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <Separator />
      {/* Capped so prose and lists keep a readable line length on wide
          screens. */}
      <div className="flex w-full max-w-4xl flex-col gap-4 p-4 lg:p-6">
        <HStack className="justify-between w-full">
          <Heading size="h3">{title}</Heading>
          {action}
        </HStack>
        {description && (
          <p className="text-muted-foreground text-sm -mt-2">{description}</p>
        )}
        {children}
      </div>
    </>
  );
}

/**
 * A section's rows (parts, time entries): a list, not a table, so a row reads
 * the same at phone width as on a bench screen.
 */
export function WorkRecordList({
  empty,
  add,
  children
}: {
  /** Shown when there are no rows and nothing to add. */
  empty?: ReactNode;
  /** A full-width row under the list; it is also the empty state. */
  add?: { label: ReactNode; onClick: () => void };
  children: ReactNode;
}) {
  const hasRows = Children.count(children) > 0;
  return (
    <div className="flex w-full flex-col gap-2">
      {hasRows ? (
        <ul className="w-full divide-y divide-border overflow-hidden rounded-lg border bg-card">
          {children}
        </ul>
      ) : !add && empty ? (
        <p className="w-full rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {empty}
        </p>
      ) : null}
      {add && (
        <button
          type="button"
          onClick={add.onClick}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border text-sm font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-accent hover:text-foreground active:scale-[0.99]"
        >
          <LuPlus className="size-4" />
          {add.label}
        </button>
      )}
    </div>
  );
}

export function WorkRecordListItem({
  leading,
  title,
  subtitle,
  meta,
  action
}: {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Right-aligned: a quantity or a duration. */
  meta?: ReactNode;
  /** A 44px control at the row's end. */
  action?: ReactNode;
}) {
  return (
    <li className="flex min-h-14 items-center gap-3 px-4 py-2.5">
      {leading}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{title}</span>
        {subtitle && (
          <span className="truncate text-sm text-muted-foreground">
            {subtitle}
          </span>
        )}
      </div>
      {meta && (
        <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
          {meta}
        </span>
      )}
      {action}
    </li>
  );
}
