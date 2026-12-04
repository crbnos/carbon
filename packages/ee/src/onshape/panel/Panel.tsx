// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { CONTROLLED_ENVIRONMENT } from "@carbon/auth";
import type { ComboboxOption } from "@carbon/react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Combobox,
  CreatableCombobox,
  cn,
  DisabledReason,
  HStack,
  IconButton,
  Input,
  Loading,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Status,
  Table,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tbody,
  Td,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  TruncatedTooltipText,
  useDisclosure,
  VStack
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { datetime } from "@carbon/utils/datetime";
import type { ReactNode, RefObject } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuArrowRight,
  LuChevronRight,
  LuCircleCheck,
  LuCircleDashed,
  LuCopy,
  LuInfo,
  LuListChecks,
  LuPlus,
  LuRefreshCw,
  LuRotateCcw,
  LuTrash,
  LuTriangleAlert,
  LuX
} from "react-icons/lu";
import { bomParentIndexes, buildBomViewTree, visibleBomRows } from "./bom-view";
import { skippedDrawingText } from "./drawings";
import { ItemFieldSelects } from "./ItemFieldSelects";
import type { OnshapePanelContext } from "./messages";
import { isPanelSessionMessage, postApplicationInit } from "./messages";
import type {
  AssemblyPlan,
  AssemblyPlanDepth,
  AssemblyRowDrawing,
  DuplicateLine,
  ItemFieldSnapshot,
  MappedRowPlan,
  OwnedFieldChange,
  PartPlan,
  PartPlanRow,
  PlanUnitOfMeasure,
  ProposedItem,
  ReleasePlan,
  ReleasePlanItem
} from "./plan";
import {
  ITEM_REPLENISHMENT_SYSTEMS,
  ITEM_TRACKING_TYPES,
  VALID_METHOD_TYPES_BY_REPLENISHMENT
} from "./plan";
import type { OnshapePushDefaults } from "./preferences";
import { reconcilePushDefaults } from "./preferences";
import type {
  DescriptionModes,
  MappingMode,
  PlanCustomFieldDefinition,
  PropertyMapEntry,
  PropertyMapTarget
} from "./properties";
import {
  CUSTOM_FIELD_TYPE_LABELS,
  customFieldDisplayValue,
  MAPPABLE_VALUE_TYPES,
  MAPPING_MODES,
  propertyMapEqual,
  targetKey
} from "./properties";
import type { PanelRelease } from "./releases";
import type {
  ApplyFieldError,
  AssemblyReview,
  AssetKind,
  PartApplyResult,
  PartReview,
  ReleaseReview,
  ReviewState
} from "./review";
import {
  applyCount,
  applyRequestBody,
  assetCounts,
  assetOffers,
  CARBON_ONLY_NOTE,
  canRepushRelease,
  changedPartNumbers,
  clearFieldErrors,
  createReview,
  customFieldChangeText,
  describeMethod,
  drawingsSummary,
  indexFieldErrors,
  itemFieldChangeText,
  keptDifferenceText,
  mappedValueText,
  methodBomChanges,
  normalizeWarnings,
  offeredDuplicates,
  patchPartStatuses,
  releaseResultText,
  removedDuplicates,
  replenishmentMismatches,
  setAssetRows,
  setDuplicateKept
} from "./review";
import type { ReviewTreeRow } from "./review-tree";
import {
  assemblyReviewTree,
  rowsWithAncestors,
  subtreePartNumbers,
  visibleReviewRows
} from "./review-tree";
import {
  clearPanelSessionToken,
  getPanelSessionToken,
  PanelUnauthorizedError,
  panelFetch,
  setPanelSessionToken
} from "./session-storage";
import type {
  StandardField,
  StandardFieldId,
  ValueTranslation
} from "./standard-fields";
import {
  defaultTranslations,
  matchingUnit,
  onshapeValueOptions,
  repeatedTranslationRows,
  STANDARD_FIELDS,
  standardField,
  standardFieldValues,
  untranslatedOptions
} from "./standard-fields";
import {
  BOM_LINE_FIELDS,
  type BomLineField,
  chosenBomColumn,
  IDENTITY_VALUE_TYPES,
  type IdentityField,
  isIdentityProperty,
  namedColumnId,
  ONSHAPE_PROPERTIES,
  onshapePropertyField,
  standardSourceErrors
} from "./standard-sources";
import type { PanelPartStatus } from "./status";

export type PanelAssemblyLine = {
  index: string;
  level: number;
  partNumber: string | null;
  name: string | null;
  quantity: number;
  state: "linked" | "matched" | "missing" | "released" | "bomOnly";
  itemId: string | null;
  releasedRevision?: string;
  lastSyncedAt: string | null;
};

export type PanelAssemblyStatus = {
  root: {
    partNumber: string | null;
    /** The Onshape property the part number is read from. */
    partNumberSource?: string;
    name: string | null;
    /** Element metadata could not be read, so a null part number says nothing. */
    identityUnavailable?: boolean;
    state: "linked" | "matched" | "missing" | "released";
    itemId: string | null;
    releasedRevision?: string;
    lastSyncedAt: string | null;
  };
  lines: PanelAssemblyLine[];
};

/** forbidden: a Retry cannot fix it, so it renders as a warning with no Retry. */
type LoadFailure = {
  message: string;
  forbidden: boolean;
  /** What Carbon and Onshape answered, for the Details section. */
  diagnostics?: unknown;
};

// refreshing / refreshFailure: a re-read keeps the rows on screen; only a first
// read shows a skeleton.
type PanelStatusState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "ready";
      rows: PanelPartStatus[];
      refreshing?: boolean;
      refreshFailure?: LoadFailure;
    }
  | {
      status: "ready-assembly";
      assembly: PanelAssemblyStatus;
      refreshing?: boolean;
      refreshFailure?: LoadFailure;
    }
  | {
      status: "ready-other";
      refreshing?: boolean;
      refreshFailure?: LoadFailure;
    }
  | {
      status: "error";
      message: string;
      forbidden?: boolean;
      diagnostics?: unknown;
    };

type PanelReleasesState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "ready";
      releases: PanelRelease[];
      /** False when the connected Onshape account is in no company. */
      releaseManagementAvailable?: boolean;
      refreshing?: boolean;
      refreshFailure?: LoadFailure;
    }
  | {
      status: "error";
      message: string;
      forbidden?: boolean;
      diagnostics?: unknown;
    };

/**
 * push: the current element. releases: the whole document, so it shows on an
 * element with nothing to push. fields: the company's property map.
 */
type PanelTab = "push" | "releases" | "fields";

type PanelFieldsProperty = {
  propertyId: string;
  name: string;
  valueType: string;
  mappable: boolean;
  /** An ENUM's options, when Onshape listed them. */
  options?: string[];
};

type PanelBomColumn = Pick<
  PanelFieldsProperty,
  "propertyId" | "name" | "valueType"
> & {
  /** Onshape's id for its own columns, whatever the template labels them. */
  propertyName?: string;
};

type PanelFieldsData = {
  properties: PanelFieldsProperty[];
  map: PropertyMapEntry[];
  definitions: PlanCustomFieldDefinition[];
  units: PlanUnitOfMeasure[];
  descriptionModes: DescriptionModes;
  /** What a push gives a new item when nothing maps a field. */
  pushDefaults: OnshapePushDefaults;
  /** An assembly's BOM columns; null on a Part Studio or an unread BOM. */
  bom?: {
    columns: PanelBomColumn[];
    /** The column the panel finds on its own, per line field. */
    detected: Record<BomLineField, string | null>;
  } | null;
  /** Carbon items linked to Onshape parts: a new part number source re-matches them. */
  linkedItems?: number;
};

type FieldsDraftEntry = PropertyMapEntry;

type PanelFieldsState =
  | { status: "closed" }
  | { status: "loading" }
  | {
      status: "ready";
      data: PanelFieldsData;
      /** The whole next map: the save replaces it, so other elements' entries ride along. */
      entries: FieldsDraftEntry[];
      descriptionModes: DescriptionModes;
      pushDefaults: OnshapePushDefaults;
      saving: boolean;
      refreshing?: boolean;
      refreshFailure?: LoadFailure;
      error: string | null;
      /** The map saved but the field list could not be re-read. */
      warning?: string;
      /** Per-property 422 errors, keyed by onshapePropertyId. */
      fieldErrors: Record<string, string[]>;
    }
  | {
      status: "error";
      message: string;
      forbidden?: boolean;
      diagnostics?: unknown;
    };

// hasOwn: MAPPABLE_VALUE_TYPES is a plain object, so "constructor" would resolve to Object.prototype's.
function mappableTypesFor(valueType: string): readonly number[] {
  if (!Object.hasOwn(MAPPABLE_VALUE_TYPES, valueType)) return [];
  return MAPPABLE_VALUE_TYPES[valueType] ?? [];
}

/** Copies, so an edit never touches the saved map. */
function fieldsDraft(map: PropertyMapEntry[]): FieldsDraftEntry[] {
  return map.map((entry) => ({
    ...entry,
    ...(entry.translations
      ? { translations: entry.translations.map((row) => ({ ...row })) }
      : {})
  }));
}

function targetFromKey(key: string): PropertyMapTarget | null {
  if (key.startsWith("customField:")) {
    return { kind: "customField", fieldId: key.slice("customField:".length) };
  }
  const field = key.startsWith("item:")
    ? standardField(key.slice("item:".length))
    : undefined;
  return field ? { kind: "item", field: field.id } : null;
}

/**
 * auth: popup that mints the panel session; session: DELETE revokes it.
 * plan*: store a plan and write nothing; push*: apply a stored plan by planId.
 */
export type OnshapePanelPaths = {
  auth: string;
  me: string;
  fields: string;
  session: string;
  status: string;
  planPart: string;
  planAssembly: string;
  planRelease: string;
  pushPart: string;
  pushAssembly: string;
  releases: string;
  pushRelease: string;
};

export type OnshapePanelMe = {
  userId: string;
  email: string;
  company: { id: string; name: string } | null;
  /** Where the panel can work. More than one shows the selector. */
  companies: Array<{ id: string; name: string }>;
  /** Settings update; the Fields page shows only with it. */
  canEditFields: boolean;
};

type SessionState =
  | { status: "unknown" }
  /** popupBlocked: the browser refused the sign-in window; still signed out. */
  | { status: "signed-out"; popupBlocked?: boolean }
  | { status: "loading"; token: string }
  | { status: "signed-in"; token: string; me: OnshapePanelMe }
  | { status: "error"; token: string | null; message: string };

type PlanResponse<P> = {
  planId: string;
  expiresAt: string;
  plan: P;
  /** plan-release only: what Onshape returned for the BOMs it couldn't read. */
  diagnostics?: unknown;
  /** plan-release only: assemblies whose BOM could not be read. */
  warnings?: unknown;
};

type PanelErrorResponse = {
  error: string;
  /** What Carbon asked Onshape and what it answered, for the Details section. */
  diagnostics?: unknown;
  fieldErrors?: ApplyFieldError[];
  /** too-large: the panel offers a push of the top level only. */
  code?: "too-large";
};

type AssemblyPushSummary = {
  itemsCreated: number;
  itemsReused: number;
  linesWritten: number;
  linesUnchanged?: number;
  /** Lines added by hand that now follow Onshape. */
  linesTakenOver?: number;
  /** Lines added by hand that repeated a part Onshape lists, now removed. */
  linesRemoved?: number;
  descriptionsUpdated?: number;
  fieldsUpdated?: number;
  methodsTouched: number;
  /** Draft versions the push made of released methods. */
  draftVersionsCreated?: string[];
  /** STEP models and drawings queued for export from Onshape. */
  modelsQueued?: number;
  drawingsQueued?: number;
  /** Picked rows whose item did not end up linked to its Onshape source. */
  assetsSkipped?: number;
  /** Queued files the review saw the item already has: skipped while they still are. */
  modelsCurrent?: number;
  drawingsCurrent?: number;
  /** The assembly's own model, when queued; "current" as of the review. */
  rootModel?: "exporting" | "current";
  skipped: string[];
  errors: string[];
};

type ReleasePushSummary = {
  releaseName: string | null;
  revisionsCreated: number;
  itemsCreated: number;
  childrenCreated?: number;
  drawingsQueued?: number;
  drawingsOnly?: boolean;
  reused: number;
  linesWritten: number;
  methodsTouched: number;
  defaultsUpdated: number;
  changeNotice: string | null;
  alreadyPushed: boolean;
  skipped: string[];
  errors: string[];
};

type PartRowOutcome = { kind: "ok" | "skipped" | "error"; text: string };

function partOutcome(result: PartApplyResult): PartRowOutcome {
  switch (result.action) {
    case "created":
      return { kind: "ok", text: "Created" };
    case "adopted":
      return { kind: "ok", text: "Linked" };
    case "updated":
      return { kind: "ok", text: "Updated" };
    case "unchanged":
      return { kind: "ok", text: "Up to date" };
    case "skipped":
      return { kind: "skipped", text: "Skipped" };
    default:
      // The message goes in the section's alert.
      return { kind: "error", text: "Failed" };
  }
}

function partsOutcomeText(
  results: PartApplyResult[],
  rows: Array<{ partId: string; partNumber: string | null }>
): PushOutcome {
  const label = (r: PartApplyResult) =>
    rows.find((row) => row.partId === r.partId)?.partNumber ??
    r.readableId ??
    r.partId;
  const count = (action: PartApplyResult["action"]) =>
    results.filter((r) => r.action === action).length;
  const parts = [
    [count("created"), "created"],
    [count("adopted"), "linked"],
    [count("updated"), "updated"],
    [count("unchanged"), "already up to date"]
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, what]) => `${n} ${what}`);
  return {
    text: parts.length > 0 ? `Parts: ${parts.join(", ")}` : "",
    skipped: results
      .filter((r) => r.action === "skipped")
      .map((r) => `${label(r)}: ${r.message ?? "skipped"}`),
    errors: results
      .filter((r) => r.action === "error")
      .map((r) => `${label(r)}: ${r.message ?? "failed"}`)
  };
}

/** skipped and errors stay apart from text so a partial failure never reads as a clean push. */
type PushOutcome = {
  text: string;
  skipped: string[];
  errors: string[];
  /** What Carbon and Onshape answered, for the Details section. */
  diagnostics?: unknown;
  /** Done, but worth knowing: a new Draft version, lines taken over. */
  notes?: string[];
  /** The review never opened, so nothing was attempted. */
  reviewRefused?: true;
};

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "a", "a and b", "a, b and c". */
function listText(parts: string[]) {
  return parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function assemblyOutcomeText(s: AssemblyPushSummary): PushOutcome {
  const unchanged = s.linesUnchanged ?? 0;
  // "0 BOM lines" reads as a failure; say they are already up to date.
  const lines =
    s.linesWritten === 0 && unchanged > 0
      ? `${plural(unchanged, "BOM line")} already up to date`
      : plural(s.linesWritten, "BOM line") +
        (unchanged > 0 ? ` (${unchanged} unchanged)` : "");
  const fieldsUpdated = s.fieldsUpdated ?? 0;
  const methods =
    s.methodsTouched > 0 ? ` across ${plural(s.methodsTouched, "method")}` : "";
  const text =
    `${plural(s.itemsCreated, "item")} created, ${s.itemsReused} reused` +
    (fieldsUpdated > 0 ? ` (${fieldsUpdated} updated)` : "") +
    `, ${lines}${methods}`;
  const drafts = s.draftVersionsCreated ?? [];
  const takenOver = s.linesTakenOver ?? 0;
  const removed = s.linesRemoved ?? 0;
  const described = s.descriptionsUpdated ?? 0;
  const modelsCurrent = s.modelsCurrent ?? 0;
  const drawingsCurrent = s.drawingsCurrent ?? 0;
  const modelsExporting = Math.max((s.modelsQueued ?? 0) - modelsCurrent, 0);
  const drawingsExporting = Math.max(
    (s.drawingsQueued ?? 0) - drawingsCurrent,
    0
  );
  const filesCurrent =
    modelsCurrent + drawingsCurrent + (s.rootModel === "current" ? 1 : 0);
  const assetsSkipped = s.assetsSkipped ?? 0;
  const exporting = [
    ...(modelsExporting > 0 ? [plural(modelsExporting, "STEP model")] : []),
    ...(drawingsExporting > 0 ? [plural(drawingsExporting, "drawing")] : []),
    ...(s.rootModel === "exporting" ? ["this assembly's STEP model"] : [])
  ];
  const exportingCount =
    modelsExporting + drawingsExporting + (s.rootModel === "exporting" ? 1 : 0);
  return {
    text,
    skipped: [
      ...s.skipped,
      ...(assetsSkipped > 0
        ? [
            `${plural(assetsSkipped, "picked file")} not exported: ${assetsSkipped === 1 ? "its item isn't" : "their items aren't"} linked to that Onshape part`
          ]
        : [])
    ],
    errors: s.errors,
    notes: [
      ...(exporting.length > 0
        ? [
            exportingCount === 1
              ? `${capitalize(exporting[0]!)} is exporting from Onshape. It appears on its item in a few minutes.`
              : `${capitalize(listText(exporting))} are exporting from Onshape. They appear on their items in a few minutes.`
          ]
        : []),
      // The review's count; the export checks each file again.
      ...(filesCurrent > 0
        ? [
            filesCurrent === 1
              ? "1 file was current when you reviewed, so it isn't exported again unless it changed since."
              : `${filesCurrent} files were current when you reviewed, so they aren't exported again unless they changed since.`
          ]
        : []),
      ...(drafts.length > 0
        ? [`New Draft version, not yet live: ${drafts.join(", ")}`]
        : []),
      ...(described > 0
        ? [
            `${plural(described, "item")} now ${described === 1 ? "has" : "have"} Onshape's short and long descriptions`
          ]
        : []),
      ...(takenOver > 0
        ? [
            `${plural(takenOver, "line")} added by hand in Carbon now ${takenOver === 1 ? "follows" : "follow"} Onshape`
          ]
        : []),
      ...(removed > 0
        ? [
            `${plural(removed, "line")} added by hand that repeated ${removed === 1 ? "a part" : "parts"} Onshape lists ${removed === 1 ? "was" : "were"} removed`
          ]
        : [])
    ]
  };
}

function releaseOutcomeText(s: ReleasePushSummary): PushOutcome {
  // Skipped items render as their own warning; text is a success alert's title.
  return { text: releaseResultText(s), skipped: s.skipped, errors: s.errors };
}

function failedOutcome(message: string, diagnostics?: unknown): PushOutcome {
  return {
    text: "",
    skipped: [],
    errors: [message],
    diagnostics,
    reviewRefused: true
  };
}

/** A refused review that repeats the failed re-read shown above it says nothing new. */
function repeatsRefreshFailure(
  outcome: PushOutcome,
  failure: LoadFailure | undefined
): boolean {
  return (
    !!outcome.reviewRefused &&
    outcome.errors.every((error) => error === failure?.message)
  );
}

function PushOutcomeView({ outcome }: { outcome: PushOutcome }) {
  const failed = outcome.errors.length > 0;
  return (
    <>
      {outcome.text ? (
        failed ? (
          <p className="text-xs text-muted-foreground w-full">{outcome.text}</p>
        ) : (
          <Alert variant="success">
            <LuCircleCheck />
            <AlertTitle>{outcome.text}</AlertTitle>
          </Alert>
        )
      ) : null}
      {(outcome.notes ?? []).length > 0 ? (
        <Alert variant="info">
          <LuInfo />
          {/* No title above the notes, so they take the title's size. */}
          <AlertDescription className="text-sm">
            <ul className="list-disc space-y-1 pl-4">
              {(outcome.notes ?? []).map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {outcome.skipped.length > 0 ? (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>
            {outcome.skipped.length === 1
              ? "1 thing was skipped"
              : `${outcome.skipped.length} things were skipped`}
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {outcome.skipped.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {failed ? (
        <Alert variant="destructive">
          <LuTriangleAlert />
          <AlertTitle>
            {outcome.reviewRefused
              ? "Couldn't prepare the review"
              : outcome.errors.length === 1
                ? "1 problem — the push was not complete"
                : `${outcome.errors.length} problems — the push was not complete`}
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {outcome.errors.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
            {outcome.diagnostics ? (
              <PanelDiagnostics diagnostics={outcome.diagnostics} />
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

function PanelListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <ul className="w-full divide-y divide-border rounded-md border border-border">
      {Array.from({ length: rows }, (_, index) => (
        <li
          key={index}
          className="flex items-center justify-between gap-2 px-3 py-2"
        >
          <div className="min-w-0 space-y-1.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="h-5 w-24 shrink-0" />
        </li>
      ))}
    </ul>
  );
}

// fetch rejects with a TypeError worded per browser on a network failure. The
// wording is matched too, so a TypeError that is a real bug still reports itself.
function isReadInFlight(
  state: PanelStatusState | PanelReleasesState | PanelFieldsState
): boolean {
  return (
    state.status === "loading" || ("refreshing" in state && !!state.refreshing)
  );
}

function thrownMessage(error: unknown): string {
  if (
    error instanceof TypeError &&
    /fetch|network|load failed/i.test(error.message)
  ) {
    return "Carbon couldn't be reached. Check your connection and try again.";
  }
  return error instanceof Error ? error.message : String(error);
}

// Skipped BOM components arrive one per occurrence: identical lines fold into one
// with a count, and the title counts occurrences.
const CAPPED_WARNING_VISIBLE = 6;

function CappedWarningList({
  title,
  lines,
  description,
  variant = "warning"
}: {
  title: (count: number) => string;
  lines: string[];
  description?: string;
  variant?: "warning" | "destructive";
}) {
  const [expanded, setExpanded] = useState(false);
  const folded = useMemo(() => {
    const counts = new Map<string, number>();
    for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
    return [...counts.entries()];
  }, [lines]);
  const visible = expanded ? folded : folded.slice(0, CAPPED_WARNING_VISIBLE);
  const hidden = folded.length - visible.length;
  return (
    <Alert variant={variant}>
      <LuTriangleAlert />
      <AlertTitle>{title(lines.length)}</AlertTitle>
      <AlertDescription>
        {description ? <p className="mb-1">{description}</p> : null}
        <ul className="list-disc space-y-1 pl-4">
          {visible.map(([line, count]) => (
            <li key={line}>
              {line}
              {count > 1 ? ` (×${count})` : null}
            </li>
          ))}
        </ul>
        {hidden > 0 || expanded ? (
          <Button
            variant="link"
            size="sm"
            className="mt-1 h-auto p-0"
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? "Show fewer" : `Show ${hidden} more`}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/** Where Onshape lists a repeated hand line's part. */
function duplicateWhere(line: DuplicateLine): string {
  const below = listText(line.inSubAssemblies);
  if (!line.inThisMethod) return `Onshape lists it in ${below}`;
  return below
    ? `Onshape lists it here and in ${below}`
    : "Onshape lists it here";
}

/** Hand lines that repeat a part Onshape writes, each with a Remove tick. */
function DuplicateLinesList({
  rows,
  kept,
  disabled,
  onKeep
}: {
  rows: Array<{ parent: string; line: DuplicateLine }>;
  kept: ReadonlySet<string>;
  disabled: boolean;
  onKeep: (lineId: string, kept: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? rows : rows.slice(0, CAPPED_WARNING_VISIBLE);
  const hidden = rows.length - visible.length;
  return (
    <Alert variant="warning">
      <LuTriangleAlert />
      <AlertTitle>
        {rows.length === 1
          ? "1 line added by hand repeats a part Onshape already lists"
          : `${rows.length} lines added by hand repeat parts Onshape already lists`}
      </AlertTitle>
      <AlertDescription>
        <p className="mb-1">
          Onshape's quantity is already the total, so these add to it. The push
          removes the ticked ones from the Draft it writes into.
        </p>
        <ul className="space-y-1">
          {visible.map(({ parent, line }) => {
            const lineId = line.lineId as string;
            const text = `${parent}: ${line.readableId} ×${line.quantity}`;
            return (
              <li
                key={lineId}
                className="flex items-center justify-between gap-2"
              >
                <span className="min-w-0">
                  {text}
                  <span className="text-muted-foreground">
                    {` · ${duplicateWhere(line)}`}
                  </span>
                </span>
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs">
                  <Checkbox
                    aria-label={`Remove ${text}`}
                    checked={!kept.has(lineId)}
                    disabled={disabled}
                    onCheckedChange={(next) => onKeep(lineId, next !== true)}
                  />
                  Remove
                </label>
              </li>
            );
          })}
        </ul>
        {hidden > 0 || expanded ? (
          <Button
            variant="link"
            size="sm"
            className="mt-1 h-auto p-0"
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? "Show fewer" : `Show ${hidden} more`}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/**
 * The Clipboard API first. Inside Onshape's frame the browser can refuse it
 * (the frame is not granted clipboard-write), so a selected textarea and
 * `execCommand("copy")` next, which a click still allows there.
 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Refused or unavailable: try the selection fallback.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/**
 * The panel URL parameters a report carries: the ones the action URL asks
 * Onshape to fill, plus `server`. Raw values, so an unfilled `{$elementId}`
 * shows; any other parameter is left out.
 */
const REPORTED_PANEL_PARAMS = [
  "documentId",
  "wv",
  "wvId",
  "elementId",
  "partNumber",
  "revision",
  "nodeId",
  "occurrencePath",
  "configuration",
  "companyId",
  "userId",
  "locale",
  "clientId",
  "server"
] as const satisfies readonly (keyof OnshapePanelContext | "server")[];

function reportedPanelParams(search: string): Record<string, string> {
  const params = new URLSearchParams(search);
  const reported: Record<string, string> = {};
  for (const name of REPORTED_PANEL_PARAMS) {
    const value = params.get(name);
    if (value !== null) reported[name] = value;
  }
  return reported;
}

/**
 * What Carbon asked Onshape and what it answered, plus the panel's own URL
 * parameters, so a failure can be reported as it happened. Never a token.
 */
function PanelDiagnostics({ diagnostics }: { diagnostics: unknown }) {
  const [open, setOpen] = useState(false);
  // The report last copied: a new review's diagnostics read "Copy details" again.
  const [copiedReport, setCopiedReport] = useState<string | null>(null);
  // Keyed on content, so a re-render with equal diagnostics keeps capturedAt.
  const details = JSON.stringify(diagnostics ?? null);
  const report = useMemo(
    () =>
      JSON.stringify(
        {
          capturedAt: datetime.timestamp(),
          carbonHost:
            typeof window === "undefined" ? null : window.location.host,
          panel:
            typeof window === "undefined"
              ? {}
              : reportedPanelParams(window.location.search),
          details: JSON.parse(details) as unknown
        },
        null,
        2
      ),
    [details]
  );
  const copied = copiedReport === report;
  const copy = async () => {
    if (await copyText(report)) {
      setCopiedReport(report);
    } else {
      // Nothing could write the clipboard: show the text to select instead.
      setOpen(true);
    }
  };
  return (
    <div className="mt-2 w-full">
      <HStack spacing={3}>
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0"
          onClick={() => setOpen((current) => !current)}
        >
          {open ? "Hide details" : "Show details"}
        </Button>
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0"
          leftIcon={<LuCopy />}
          onClick={copy}
        >
          {copied ? "Copied" : "Copy details"}
        </Button>
      </HStack>
      {open ? (
        <pre className="mt-1 max-h-64 select-all overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-[0.6875rem] text-foreground">
          {report}
        </pre>
      ) : null}
    </div>
  );
}

/** stale: a failed Refresh over rows still on screen. */
function PanelLoadError({
  title,
  failure,
  stale,
  retrying,
  onRetry,
  action
}: {
  title: string;
  failure: LoadFailure;
  stale?: boolean;
  retrying?: boolean;
  onRetry?: () => void;
  /** A way out beside Retry, such as the Fields page. */
  action?: ReactNode;
}) {
  if (failure.forbidden) {
    return (
      <Alert variant="warning">
        <LuTriangleAlert />
        <AlertTitle>You don't have permission for this</AlertTitle>
        <AlertDescription>{failure.message}</AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="destructive">
      <LuTriangleAlert />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {failure.message}
        {stale ? (
          <span className="mt-1 block">Showing what was loaded before.</span>
        ) : null}
        {failure.diagnostics ? (
          <PanelDiagnostics diagnostics={failure.diagnostics} />
        ) : null}
      </AlertDescription>
      {onRetry || action ? (
        <HStack className="mt-2">
          {action}
          {onRetry ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={onRetry}
              isDisabled={retrying}
              isLoading={retrying}
            >
              Retry
            </Button>
          ) : null}
        </HStack>
      ) : null}
    </Alert>
  );
}

/** BOM columns a status or plan refusal names as missing; null otherwise. */
function missingBomColumns(diagnostics: unknown): string[] | null {
  const missing =
    diagnostics && typeof diagnostics === "object"
      ? (diagnostics as { missingColumns?: unknown }).missingColumns
      : null;
  return Array.isArray(missing) &&
    missing.length > 0 &&
    missing.every((name) => typeof name === "string")
    ? missing
    : null;
}

function PanelEmpty({ children }: { children: ReactNode }) {
  return (
    <HStack
      spacing={2}
      className="w-full justify-center py-3 text-sm text-muted-foreground"
    >
      <LuCircleDashed className="size-4 shrink-0" />
      <span>{children}</span>
    </HStack>
  );
}

export function OnshapePanel({
  context,
  serverOrigin,
  paths
}: {
  context: OnshapePanelContext;
  serverOrigin: string | null;
  paths: OnshapePanelPaths;
}) {
  const [session, setSession] = useState<SessionState>({ status: "unknown" });
  const [parts, setParts] = useState<PanelStatusState>({ status: "idle" });
  const [releases, setReleases] = useState<PanelReleasesState>({
    status: "idle"
  });
  const [pushingReleaseId, setPushingReleaseId] = useState<string | null>(null);
  const [releaseOutcome, setReleaseOutcome] = useState<
    Record<string, PushOutcome>
  >({});

  const canLoadParts =
    !!context.documentId &&
    !!context.wv &&
    !!context.wvId &&
    !!context.elementId;
  const canPush = canLoadParts && (context.wv === "w" || context.wv === "v");
  const [pushing, setPushing] = useState<Set<string> | null>(null);
  const [pushOutcome, setPushOutcome] = useState<
    Record<string, PartRowOutcome>
  >({});
  const [partsOutcome, setPartsOutcome] = useState<PushOutcome | null>(null);

  const [tab, setTab] = useState<PanelTab>("push");

  const [fields, setFields] = useState<PanelFieldsState>({ status: "closed" });
  // Manual Mapping's "I understand", held here for the page load: tabs unmount.
  const [manualConfirmed, setManualConfirmed] = useState(false);

  const [switchingCompany, setSwitchingCompany] = useState(false);
  const [companySwitchError, setCompanySwitchError] = useState<string | null>(
    null
  );

  // A section renders its review in place of its list. A part or assembly
  // review is scoped to the element, a release review to the document.
  const [review, setReview] = useState<ReviewState | null>(null);
  const elementScope = [
    context.documentId,
    context.wv,
    context.wvId,
    context.elementId
  ].join(":");
  const documentScope = context.documentId ?? "";

  // A stored plan describes the element it was built for, so moving voids the review.
  useEffect(() => {
    setReview((current) => {
      if (!current) return current;
      const expected =
        current.kind === "release" ? documentScope : elementScope;
      return current.scope === expected ? current : null;
    });
    setAssemblyOutcome(null);
    setPartsOutcome(null);
    setPushOutcome({});
    setAssemblyTooLarge(null);
    setFields({ status: "closed" });
    setTab("push");
  }, [elementScope, documentScope]);

  // Reads belong to the session's user and company, and a section a 401
  // abandoned mid-read would stay loading.
  const clearSessionReads = useCallback(() => {
    setReview(null);
    setParts({ status: "idle" });
    setReleases({ status: "idle" });
    setFields({ status: "closed" });
    setTab("push");
    setAssemblyOutcome(null);
    setPartsOutcome(null);
    setPushOutcome({});
    setReleaseOutcome({});
    setAssemblyTooLarge(null);
    setCompanySwitchError(null);
  }, []);

  useEffect(() => {
    if (session.status === "signed-out") clearSessionReads();
  }, [session.status, clearSessionReads]);

  const loadParts = useCallback(
    async (token: string) => {
      if (!canLoadParts) return;
      setAssemblyTooLarge(null);
      // A refused review described the BOM or parts this read replaces.
      const withoutRefusal = (outcome: PushOutcome | null) =>
        outcome?.reviewRefused ? null : outcome;
      setAssemblyOutcome(withoutRefusal);
      setPartsOutcome(withoutRefusal);
      const fail = (
        message: string,
        forbidden: boolean,
        diagnostics?: unknown
      ) =>
        setParts((current) =>
          current.status === "ready" ||
          current.status === "ready-assembly" ||
          current.status === "ready-other"
            ? {
                ...current,
                refreshing: false,
                refreshFailure: { message, forbidden, diagnostics }
              }
            : { status: "error", message, forbidden, diagnostics }
        );
      setParts((current) =>
        current.status === "ready" ||
        current.status === "ready-assembly" ||
        current.status === "ready-other"
          ? { ...current, refreshing: true, refreshFailure: undefined }
          : { status: "loading" }
      );
      try {
        const query = new URLSearchParams({
          documentId: context.documentId as string,
          wv: context.wv as string,
          wvId: context.wvId as string,
          elementId: context.elementId as string
        });
        // A configured part's part number depends on the configuration.
        if (context.configuration) {
          query.set("configuration", context.configuration);
        }
        const response = await panelFetch(token, `${paths.status}?${query}`);
        const body = (await response.json()) as
          | { kind: "partstudio"; parts: PanelPartStatus[] }
          | { kind: "assembly"; assembly: PanelAssemblyStatus }
          | { kind: "other" }
          | { error: string; diagnostics?: unknown };
        if (!response.ok || "error" in body) {
          fail(
            "error" in body ? body.error : `Carbon answered ${response.status}`,
            response.status === 403,
            "error" in body ? body.diagnostics : undefined
          );
          return;
        }
        if (body.kind === "assembly" && body.assembly) {
          setParts({ status: "ready-assembly", assembly: body.assembly });
        } else if (body.kind === "partstudio" && Array.isArray(body.parts)) {
          setParts({ status: "ready", rows: body.parts });
        } else {
          setParts({ status: "ready-other" });
        }
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          setParts({ status: "idle" });
          return;
        }
        fail(thrownMessage(error), false);
      }
    },
    [canLoadParts, context, paths.status]
  );

  const loadReleases = useCallback(
    async (token: string) => {
      if (!context.documentId) return;
      const fail = (
        message: string,
        forbidden: boolean,
        diagnostics?: unknown
      ) =>
        setReleases((current) =>
          current.status === "ready"
            ? {
                ...current,
                refreshing: false,
                refreshFailure: { message, forbidden, diagnostics }
              }
            : { status: "error", message, forbidden, diagnostics }
        );
      setReleases((current) =>
        current.status === "ready"
          ? { ...current, refreshing: true, refreshFailure: undefined }
          : { status: "loading" }
      );
      try {
        const query = new URLSearchParams({ documentId: context.documentId });
        const response = await panelFetch(token, `${paths.releases}?${query}`);
        const body = (await response.json()) as
          | { releases: PanelRelease[]; releaseManagementAvailable?: boolean }
          | { error: string; diagnostics?: unknown };
        if (!response.ok || "error" in body) {
          fail(
            "error" in body ? body.error : `Carbon answered ${response.status}`,
            response.status === 403,
            "error" in body ? body.diagnostics : undefined
          );
          return;
        }
        setReleases({
          status: "ready",
          releases: body.releases,
          releaseManagementAvailable: body.releaseManagementAvailable
        });
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          return;
        }
        fail(thrownMessage(error), false);
      }
    },
    [context.documentId, paths.releases]
  );

  const loadMe = useCallback(
    async (token: string) => {
      setSession({ status: "loading", token });
      try {
        const response = await panelFetch(token, paths.me);
        if (!response.ok) {
          setSession({
            status: "error",
            token,
            message: `Carbon answered ${response.status}`
          });
          return;
        }
        const me = (await response.json()) as OnshapePanelMe;
        setSession({ status: "signed-in", token, me });
        void loadParts(token);
        void loadReleases(token);
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          return;
        }
        setSession({
          status: "error",
          token,
          message: thrownMessage(error)
        });
      }
    },
    [paths.me, loadParts, loadReleases]
  );

  useEffect(() => {
    if (serverOrigin) postApplicationInit(context, serverOrigin);

    const stored = getPanelSessionToken();
    if (stored) {
      void loadMe(stored);
    } else {
      setSession({ status: "signed-out" });
    }

    const onMessage = (event: MessageEvent) => {
      // Onshape's messages are ignored so one is never read as a session token.
      if (serverOrigin && event.origin === serverOrigin) return;
      if (
        event.origin === window.location.origin &&
        isPanelSessionMessage(event.data)
      ) {
        setPanelSessionToken(event.data.token);
        void loadMe(event.data.token);
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [context, serverOrigin, loadMe]);

  const planParts = useCallback(
    async (token: string, partIds: string[]) => {
      if (!canPush || partIds.length === 0) return;
      setPushing(new Set(partIds));
      setPartsOutcome(null);
      try {
        const response = await panelFetch(token, paths.planPart, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            documentId: context.documentId,
            wv: context.wv,
            wvId: context.wvId,
            elementId: context.elementId,
            configuration: context.configuration,
            partIds
          })
        });
        const body = (await response.json()) as
          | PlanResponse<PartPlan>
          | PanelErrorResponse;
        if (!response.ok || "error" in body) {
          setReview(null);
          setPartsOutcome(
            failedOutcome(
              "error" in body
                ? body.error
                : `Carbon answered ${response.status}`,
              "error" in body ? body.diagnostics : undefined
            )
          );
          return;
        }
        setReview(
          createReview({
            planId: body.planId,
            expiresAt: body.expiresAt,
            scope: elementScope,
            plan: body.plan
          })
        );
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          return;
        }
        setReview(null);
        setPartsOutcome(failedOutcome(thrownMessage(error)));
      } finally {
        setPushing(null);
      }
    },
    [canPush, context, paths.planPart, elementScope]
  );

  const [assemblyOutcome, setAssemblyOutcome] = useState<PushOutcome | null>(
    null
  );
  /** The plan route's too-large refusal message. */
  const [assemblyTooLarge, setAssemblyTooLarge] = useState<string | null>(null);
  // `top` is offered only after a too-large refusal: it counts every distinct part
  // number in the tree, so pushing sub-assemblies first never lowers it.
  const planAssembly = useCallback(
    async (token: string, depth: AssemblyPlanDepth = "all") => {
      if (!canPush) return;
      setPushing(new Set(["__assembly__"]));
      setAssemblyOutcome(null);
      setAssemblyTooLarge(null);
      try {
        const response = await panelFetch(token, paths.planAssembly, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            documentId: context.documentId,
            wv: context.wv,
            wvId: context.wvId,
            elementId: context.elementId,
            configuration: context.configuration,
            depth
          })
        });
        const body = (await response.json()) as
          | PlanResponse<AssemblyPlan>
          | PanelErrorResponse;
        if (!response.ok || "error" in body) {
          setReview(null);
          if ("error" in body && body.code === "too-large") {
            setAssemblyTooLarge(body.error);
            return;
          }
          setAssemblyOutcome(
            failedOutcome(
              "error" in body
                ? body.error
                : `Carbon answered ${response.status}`,
              "error" in body ? body.diagnostics : undefined
            )
          );
          return;
        }
        setReview(
          createReview({
            planId: body.planId,
            expiresAt: body.expiresAt,
            scope: elementScope,
            plan: body.plan
          })
        );
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          return;
        }
        setReview(null);
        setAssemblyOutcome(failedOutcome(thrownMessage(error)));
      } finally {
        setPushing(null);
      }
    },
    [canPush, context, paths.planAssembly, elementScope]
  );

  const planRelease = useCallback(
    async (token: string, releaseId: string) => {
      setPushingReleaseId(releaseId);
      try {
        const response = await panelFetch(token, paths.planRelease, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ documentId: context.documentId, releaseId })
        });
        const body = (await response.json()) as
          | PlanResponse<ReleasePlan>
          | PanelErrorResponse;
        if (!response.ok || "error" in body) {
          setReview(null);
          setReleaseOutcome((prev) => ({
            ...prev,
            [releaseId]: failedOutcome(
              "error" in body
                ? body.error
                : `Carbon answered ${response.status}`,
              "error" in body ? body.diagnostics : undefined
            )
          }));
          return;
        }
        setReview(
          createReview({
            planId: body.planId,
            expiresAt: body.expiresAt,
            scope: documentScope,
            plan: body.plan,
            warnings: normalizeWarnings(body.warnings),
            diagnostics: body.diagnostics
          })
        );
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          return;
        }
        setReview(null);
        setReleaseOutcome((prev) => ({
          ...prev,
          [releaseId]: failedOutcome(thrownMessage(error))
        }));
      } finally {
        setPushingReleaseId(null);
      }
    },
    [context.documentId, paths.planRelease, documentScope]
  );

  // 422 pins errors to rows; 410: the plan expired. A part apply patches the list
  // from its results; assembly and release applies reload.
  const applyReview = useCallback(
    async (token: string) => {
      if (!review || review.applying) return;
      const current = review;
      setReview({ ...current, applying: true, error: null, fieldErrors: {} });
      const path =
        current.kind === "part"
          ? paths.pushPart
          : current.kind === "assembly"
            ? paths.pushAssembly
            : paths.pushRelease;
      try {
        // No timeout: the push keeps writing after the panel stops waiting, and its plan is spent.
        const response = await panelFetch(
          token,
          path,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(applyRequestBody(current))
          },
          null
        );
        const body = (await response.json()) as
          | { results: PartApplyResult[] }
          | { summary: AssemblyPushSummary | ReleasePushSummary }
          | PanelErrorResponse;
        if (!response.ok || "error" in body) {
          setReview({
            ...current,
            applying: false,
            error:
              "error" in body
                ? body.error
                : `Carbon answered ${response.status}`,
            fieldErrors:
              response.status === 422 && "fieldErrors" in body
                ? indexFieldErrors(body.fieldErrors)
                : {},
            expired: response.status === 410
          });
          return;
        }
        setReview(null);
        if (current.kind === "part") {
          const results = "results" in body ? body.results : [];
          setPushOutcome((prev) => ({
            ...prev,
            ...Object.fromEntries(
              results.map((r) => [r.partId, partOutcome(r)])
            )
          }));
          setPartsOutcome(partsOutcomeText(results, current.plan.rows));
          setParts((prev) =>
            prev.status === "ready"
              ? {
                  status: "ready",
                  rows: patchPartStatuses(prev.rows, current, results)
                }
              : prev
          );
        } else if (current.kind === "assembly") {
          const summary = (body as { summary: AssemblyPushSummary }).summary;
          setAssemblyOutcome(assemblyOutcomeText(summary));
          await loadParts(token);
        } else {
          const summary = (body as { summary: ReleasePushSummary }).summary;
          setReleaseOutcome((prev) => ({
            ...prev,
            [current.plan.releaseId]: releaseOutcomeText(summary)
          }));
          await loadReleases(token);
          await loadParts(token);
        }
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          return;
        }
        setReview({
          ...current,
          applying: false,
          error: thrownMessage(error)
        });
      }
    },
    [
      review,
      paths.pushPart,
      paths.pushAssembly,
      paths.pushRelease,
      loadParts,
      loadReleases
    ]
  );

  const cancelReview = () => setReview(null);

  // Keyed by partId (parts) or part number. Editing a part row selects it:
  // applyRequestBody drops the edits of unselected rows.
  const editItem = useCallback(
    (key: string, patch: Partial<ItemFieldSnapshot>) => {
      setReview((current) => {
        if (!current) return current;
        const edits = {
          ...current.edits,
          [key]: { ...(current.edits[key] ?? {}), ...patch }
        };
        if (current.kind === "part") {
          const selected = new Set(current.selected);
          selected.add(key);
          return { ...current, edits, selected };
        }
        return { ...current, edits };
      });
    },
    []
  );

  const setAssets = useCallback(
    (kind: AssetKind, partNumbers: string[], on: boolean) => {
      setReview((current) =>
        current?.kind === "assembly"
          ? setAssetRows(current, kind, partNumbers, on)
          : current
      );
    },
    []
  );

  const keepDuplicate = useCallback((lineId: string, kept: boolean) => {
    setReview((current) =>
      current?.kind === "assembly"
        ? setDuplicateKept(current, lineId, kept)
        : current
    );
  }, []);

  /** After a 410: the same plan request again, which replaces the review. */
  const replan = (token: string) => {
    if (!review) return;
    if (review.kind === "part") {
      void planParts(
        token,
        review.plan.rows.map((row) => row.partId)
      );
    } else if (review.kind === "assembly") {
      void planAssembly(token, review.plan.depth);
    } else {
      void planRelease(token, review.plan.releaseId);
    }
  };

  const signIn = () => {
    const width = 480;
    const height = 680;
    const left = window.screenX + Math.max(0, (window.outerWidth - width) / 2);
    const top = window.screenY + Math.max(0, (window.outerHeight - height) / 3);
    const popup = window.open(
      paths.auth,
      "carbon-onshape-auth",
      `popup=yes,width=${width},height=${height},left=${left},top=${top}`
    );
    setSession(
      popup
        ? { status: "signed-out" }
        : { status: "signed-out", popupBlocked: true }
    );
  };

  const signOut = async () => {
    const token = "token" in session ? session.token : null;
    clearPanelSessionToken();
    setSession({ status: "signed-out" });
    if (token) {
      try {
        await panelFetch(token, paths.session, { method: "DELETE" });
      } catch {
        // Best effort: the token is already dropped locally.
      }
    }
  };

  const switchCompany = async (companyId: string) => {
    if (session.status !== "signed-in") return;
    setSwitchingCompany(true);
    setCompanySwitchError(null);
    try {
      const response = await panelFetch(session.token, paths.session, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId })
      });
      const body = (await response.json()) as {
        token?: string;
        error?: string;
      };
      if (!response.ok || !body.token) {
        setCompanySwitchError(
          body.error ?? `Carbon answered ${response.status}`
        );
        return;
      }
      setPanelSessionToken(body.token);
      clearSessionReads();
      await loadMe(body.token);
    } catch (error) {
      if (error instanceof PanelUnauthorizedError) {
        setSession({ status: "signed-out" });
        return;
      }
      setCompanySwitchError(thrownMessage(error));
    } finally {
      setSwitchingCompany(false);
    }
  };

  const loadFields = useCallback(
    async (token: string) => {
      if (!canLoadParts) return;
      // A landing commits only while the page still waits for this read: a move to
      // another element leaves `closed`, which the answer must not undo.
      const fail = (
        message: string,
        forbidden: boolean,
        diagnostics?: unknown
      ) =>
        setFields((current) =>
          current.status === "ready" && current.refreshing
            ? {
                ...current,
                refreshing: false,
                refreshFailure: { message, forbidden, diagnostics }
              }
            : current.status === "loading"
              ? { status: "error", message, forbidden, diagnostics }
              : current
        );
      setFields((current) =>
        current.status === "ready"
          ? { ...current, refreshing: true, refreshFailure: undefined }
          : { status: "loading" }
      );
      try {
        const query = new URLSearchParams({
          documentId: context.documentId as string,
          wv: context.wv as string,
          wvId: context.wvId as string,
          elementId: context.elementId as string
        });
        // An assembly's BOM columns are read in the configuration a push reads.
        if (context.configuration) {
          query.set("configuration", context.configuration);
        }
        const response = await panelFetch(token, `${paths.fields}?${query}`);
        const body = (await response.json()) as
          | PanelFieldsData
          | { error: string; diagnostics?: unknown };
        if (!response.ok || "error" in body) {
          fail(
            "error" in body ? body.error : `Carbon answered ${response.status}`,
            response.status === 403,
            "error" in body ? body.diagnostics : undefined
          );
          return;
        }
        setFields((current) =>
          current.status === "loading" ||
          (current.status === "ready" && !!current.refreshing)
            ? {
                status: "ready",
                data: body,
                // A re-read replaces the draft rather than merging with it.
                entries: fieldsDraft(body.map),
                descriptionModes: { ...body.descriptionModes },
                pushDefaults: { ...body.pushDefaults },
                saving: false,
                error: null,
                fieldErrors: {}
              }
            : current
        );
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          return;
        }
        fail(thrownMessage(error), false);
      }
    },
    [canLoadParts, context, paths.fields]
  );

  // True once the map is saved.
  const saveFields = useCallback(
    async (token: string): Promise<boolean> => {
      if (fields.status !== "ready" || fields.saving) return false;
      const current = fields;
      setFields({
        ...current,
        saving: true,
        error: null,
        warning: undefined,
        fieldErrors: {}
      });
      // As in loadFields: lands only on the save still in flight.
      const land = (next: PanelFieldsState) =>
        setFields((latest) =>
          latest.status === "ready" && latest.saving ? next : latest
        );
      try {
        const response = await panelFetch(token, paths.fields, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entries: current.entries,
            descriptionModes: current.descriptionModes,
            pushDefaults: current.pushDefaults
          })
        });
        const body = (await response.json()) as
          | {
              map: PropertyMapEntry[];
              descriptionModes: DescriptionModes;
              pushDefaults: OnshapePushDefaults;
              definitions: PlanCustomFieldDefinition[] | null;
              warning?: string;
            }
          | PanelErrorResponse;
        if (!response.ok || "error" in body) {
          land({
            ...current,
            saving: false,
            error:
              "error" in body
                ? body.error
                : `Carbon answered ${response.status}`,
            fieldErrors:
              response.status === 422 && "fieldErrors" in body
                ? indexFieldErrors(body.fieldErrors)
                : {}
          });
          return false;
        }
        land({
          ...current,
          data: {
            ...current.data,
            map: body.map,
            descriptionModes: body.descriptionModes,
            pushDefaults: body.pushDefaults,
            // Null when the re-read after the save failed: keep the ones on screen.
            definitions: body.definitions ?? current.data.definitions
          },
          entries: fieldsDraft(body.map),
          descriptionModes: { ...body.descriptionModes },
          pushDefaults: { ...body.pushDefaults },
          saving: false,
          error: null,
          warning: body.warning,
          fieldErrors: {}
        });
        return true;
      } catch (error) {
        if (error instanceof PanelUnauthorizedError) {
          setSession({ status: "signed-out" });
          return false;
        }
        land({ ...current, saving: false, error: thrownMessage(error) });
        return false;
      }
    },
    [fields, paths.fields]
  );

  const mapFieldsProperty = (
    property: PanelFieldsProperty,
    selection: string
  ) =>
    setFields((current) => {
      if (current.status !== "ready") return current;
      const previous = current.entries.find(
        (entry) => entry.onshapePropertyId === property.propertyId
      );
      const entries = current.entries.filter(
        (entry) => entry.onshapePropertyId !== property.propertyId
      );
      const target = targetFromKey(selection);
      if (target) {
        const field =
          target.kind === "item" ? standardField(target.field) : undefined;
        entries.push({
          onshapePropertyId: property.propertyId,
          onshapeName: property.name,
          valueType: property.valueType,
          target,
          mode: previous?.mode ?? "create",
          ...(field?.kind === "list"
            ? {
                translations: defaultTranslations(
                  field,
                  property.valueType,
                  property.options
                )
              }
            : {})
        });
      }
      return {
        ...current,
        entries,
        error: null,
        fieldErrors: clearFieldErrors(current.fieldErrors, property.propertyId)
      };
    });

  const editFieldsEntry = (
    propertyId: string,
    patch: Partial<Pick<FieldsDraftEntry, "mode" | "translations">>
  ) =>
    setFields((current) => {
      if (current.status !== "ready") return current;
      return {
        ...current,
        entries: current.entries.map((entry) =>
          entry.onshapePropertyId === propertyId
            ? { ...entry, ...patch }
            : entry
        ),
        error: null,
        fieldErrors: clearFieldErrors(current.fieldErrors, propertyId)
      };
    });

  // null: no property, which for an item field means its push default. The chosen
  // property leaves any other field.
  const setTargetSource = (
    target: PropertyMapTarget,
    property: PanelFieldsProperty | null
  ) =>
    setFields((current) => {
      if (current.status !== "ready") return current;
      const key = targetKey(target);
      const feeds = (entry: FieldsDraftEntry) =>
        targetKey(entry.target) === key;
      const previous = current.entries.find(feeds);
      const entries = current.entries.filter(
        (entry) =>
          !feeds(entry) && entry.onshapePropertyId !== property?.propertyId
      );
      const field =
        target.kind === "item" ? standardField(target.field) : undefined;
      if (property) {
        entries.push({
          onshapePropertyId: property.propertyId,
          onshapeName: property.name,
          valueType: property.valueType,
          target,
          mode: previous?.mode ?? "create",
          ...(field?.kind === "list"
            ? {
                translations: defaultTranslations(
                  field,
                  property.valueType,
                  property.options
                )
              }
            : {})
        });
      }
      let fieldErrors = current.fieldErrors;
      for (const id of [previous?.onshapePropertyId, property?.propertyId]) {
        if (id) fieldErrors = clearFieldErrors(fieldErrors, id);
      }
      return { ...current, entries, error: null, fieldErrors };
    });

  const setPushDefaults = (patch: Partial<OnshapePushDefaults>) =>
    setFields((current) =>
      current.status === "ready"
        ? {
            ...current,
            pushDefaults: reconcilePushDefaults({
              ...current.pushDefaults,
              ...patch
            }),
            error: null
          }
        : current
    );

  const setDescriptionMode = (
    field: keyof DescriptionModes,
    mode: MappingMode
  ) =>
    setFields((current) =>
      current.status === "ready"
        ? {
            ...current,
            descriptionModes: { ...current.descriptionModes, [field]: mode },
            error: null
          }
        : current
    );

  // A BOM missing a required column opens Fields too: the column is chosen there.
  const missingColumnsError =
    parts.status === "error" && !!missingBomColumns(parts.diagnostics);

  // A drawing has no parts but its document has releases. Fields needs an
  // element with properties and settings update.
  const availableTabs = useMemo<PanelTab[]>(() => {
    if (session.status !== "signed-in") return [];
    const tabs: PanelTab[] = [];
    if (canLoadParts) tabs.push("push");
    if (context.documentId) tabs.push("releases");
    if (
      canLoadParts &&
      session.me.canEditFields &&
      (parts.status === "ready" ||
        parts.status === "ready-assembly" ||
        missingColumnsError)
    ) {
      tabs.push("fields");
    }
    return tabs;
  }, [
    session,
    canLoadParts,
    context.documentId,
    parts.status,
    missingColumnsError
  ]);

  // Opening the Fields page loads it, so a panel that never opens it spends no Onshape reads.
  useEffect(() => {
    if (tab !== "fields" || session.status !== "signed-in") return;
    if (fields.status === "closed") void loadFields(session.token);
  }, [tab, session, fields.status, loadFields]);

  // Onshape moves the panel between elements: fall back to the first page that still exists.
  useEffect(() => {
    const first = availableTabs[0];
    if (first && !availableTabs.includes(tab)) setTab(first);
  }, [availableTabs, tab]);

  // Tab labels wait on the status read (the element kind); until then one skeleton
  // as wide as the expected tabs holds the bar.
  const tabsPending =
    session.status === "signed-in" &&
    canLoadParts &&
    (parts.status === "idle" || parts.status === "loading");
  const pendingTabLabels = [
    "Assembly",
    ...(context.documentId ? ["Releases"] : []),
    ...(session.status === "signed-in" && session.me.canEditFields
      ? ["Fields"]
      : [])
  ];

  // A read still landing would show the old company's answer under the new name.
  const companySwitchLocked =
    switchingCompany ||
    !!pushing ||
    !!pushingReleaseId ||
    !!review?.applying ||
    isReadInFlight(parts) ||
    isReadInFlight(releases) ||
    isReadInFlight(fields) ||
    (fields.status === "ready" && fields.saving);

  // Only someone who could have pushed elsewhere needs telling where this lands.
  const pushTarget =
    session.status === "signed-in" &&
    session.me.company &&
    session.me.companies.length > 1
      ? session.me.company.name
      : "Carbon";

  const pushTabLabel =
    parts.status === "ready-assembly"
      ? "Assembly"
      : parts.status === "ready"
        ? "Parts"
        : "Push";

  // Every hook has run above; keep this early return after them.
  if (session.status === "signed-out" || session.status === "unknown") {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center gap-6 p-4">
        {!serverOrigin ? (
          <Alert variant="warning" className="max-w-sm">
            <LuTriangleAlert />
            <AlertTitle>Open this panel from Onshape</AlertTitle>
          </Alert>
        ) : null}
        {session.status === "signed-out" && session.popupBlocked ? (
          <Alert variant="warning" className="max-w-sm">
            <LuTriangleAlert />
            <AlertTitle>Your browser blocked the sign-in window</AlertTitle>
            <AlertDescription>
              Allow pop-ups for this page, then press Sign in to Carbon again.
            </AlertDescription>
          </Alert>
        ) : null}
        <PanelSignIn
          onSignIn={signIn}
          disabled={session.status === "unknown"}
        />
      </div>
    );
  }

  return (
    // Pinned header, one scrolling body (min-h-0 lets it shrink), a pinned action bar.
    // Tabs is outermost: Radix needs the strip and the panes in one root.
    // See packages/ee/src/onshape/AGENTS.md.
    <Tabs
      value={tab}
      onValueChange={(value) =>
        (value === "push" || value === "releases" || value === "fields") &&
        setTab(value)
      }
      className="flex h-full min-h-0 flex-col"
    >
      {/*
        The company tells a user where a push lands. Beside the tabs a narrow
        panel has no room for it, so the company and Sign out wrap below them.
      */}
      <HStack
        className={`w-full shrink-0 justify-between gap-2 border-b border-border px-4 py-2 ${
          session.status === "signed-in" ? "flex-wrap" : ""
        }`}
      >
        {tabsPending ? (
          // Sized by invisible copies of the tabs, so it is as wide as the bar after it.
          <Skeleton
            aria-hidden
            className="flex rounded-[0.5rem] border border-transparent p-0.5"
          >
            {pendingTabLabels.map((label) => (
              <span
                key={label}
                className="invisible border border-transparent px-3 py-1 text-sm font-medium"
              >
                {label}
              </span>
            ))}
          </Skeleton>
        ) : availableTabs.length > 1 ? (
          <TabsList>
            {availableTabs.includes("push") ? (
              <TabsTrigger value="push">{pushTabLabel}</TabsTrigger>
            ) : null}
            {availableTabs.includes("releases") ? (
              <TabsTrigger value="releases">Releases</TabsTrigger>
            ) : null}
            {availableTabs.includes("fields") ? (
              <TabsTrigger value="fields">Fields</TabsTrigger>
            ) : null}
          </TabsList>
        ) : (
          <span />
        )}
        {session.status === "signed-in" ? (
          <HStack spacing={1} className="ml-auto min-w-0">
            {session.me.company && session.me.companies.length > 1 ? (
              <Select
                value={session.me.company.id}
                onValueChange={switchCompany}
                disabled={companySwitchLocked}
              >
                <SelectTrigger
                  size="sm"
                  className={`w-40 min-w-0 ${PANEL_CONTROL}`}
                  aria-label="Carbon company"
                  title={session.me.email}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="min-w-[220px]">
                  {session.me.companies.map((company) => (
                    <SelectItem key={company.id} value={company.id}>
                      {company.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span
                className="min-w-0 truncate text-xs text-muted-foreground"
                title={session.me.email}
              >
                {session.me.company?.name ?? session.me.email}
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={signOut}
            >
              Sign out
            </Button>
          </HStack>
        ) : null}
      </HStack>

      <VStack spacing={4} className="min-h-0 flex-1 overflow-y-auto p-4">
        {!serverOrigin ? (
          <Alert variant="warning">
            <LuTriangleAlert />
            <AlertTitle>Open this panel from Onshape</AlertTitle>
          </Alert>
        ) : null}

        {companySwitchError ? (
          <Alert variant="destructive">
            <LuTriangleAlert />
            <AlertTitle>Couldn't switch company</AlertTitle>
            <AlertDescription>{companySwitchError}</AlertDescription>
          </Alert>
        ) : null}

        {session.status === "loading" ? (
          <Loading isLoading className="py-8" />
        ) : null}

        {session.status === "error" ? (
          <Alert variant="destructive">
            <LuTriangleAlert />
            <AlertTitle>Carbon is not reachable</AlertTitle>
            <AlertDescription>{session.message}</AlertDescription>
            <HStack className="mt-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => session.token && loadMe(session.token)}
                isDisabled={!session.token}
              >
                Retry
              </Button>
              <Button size="sm" variant="ghost" onClick={signOut}>
                Sign in again
              </Button>
            </HStack>
          </Alert>
        ) : null}

        <TabsContent value="push" className="w-full">
          <VStack spacing={4} className="w-full">
            {session.status === "signed-in" &&
            canLoadParts &&
            !review &&
            (parts.status === "loading" || parts.status === "idle") ? (
              <VStack spacing={2} className="w-full">
                <HStack className="w-full justify-between">
                  <Skeleton className="h-5 w-32" />
                  <Skeleton className="h-8 w-20" />
                </HStack>
                <PanelListSkeleton />
              </VStack>
            ) : null}

            {session.status === "signed-in" &&
            canLoadParts &&
            (parts.status === "ready-assembly" ||
              parts.status === "ready-other") ? (
              parts.status === "ready-assembly" ? (
                review?.kind === "assembly" ? (
                  <AssemblyReviewSection
                    review={review}
                    onCancel={cancelReview}
                    onApply={() => applyReview(session.token)}
                    onReplan={() => replan(session.token)}
                    onEditItem={editItem}
                    onSetAssets={setAssets}
                    onKeepDuplicate={keepDuplicate}
                    replanning={!!pushing}
                    pushTarget={pushTarget}
                  />
                ) : (
                  <AssemblySection
                    locked={!!review}
                    assembly={parts.assembly}
                    canPush={canPush}
                    busy={!!pushing}
                    refreshing={!!parts.refreshing}
                    outcome={assemblyOutcome}
                    tooLarge={assemblyTooLarge}
                    refreshFailure={parts.refreshFailure}
                    onPush={() => planAssembly(session.token)}
                    onPushLevel={() => planAssembly(session.token, "top")}
                    onRefresh={() => loadParts(session.token)}
                    onOpenFields={
                      availableTabs.includes("fields")
                        ? () => setTab("fields")
                        : undefined
                    }
                  />
                )
              ) : (
                <PanelEmpty>Nothing to push in this element</PanelEmpty>
              )
            ) : null}

            {session.status === "signed-in" &&
            canLoadParts &&
            parts.status !== "ready-assembly" &&
            parts.status !== "ready-other" &&
            (!!review ||
              (parts.status !== "loading" && parts.status !== "idle")) ? (
              review?.kind === "part" ? (
                <PartReviewSection
                  review={review}
                  onCancel={cancelReview}
                  onApply={() => applyReview(session.token)}
                  onReplan={() => replan(session.token)}
                  onEditItem={editItem}
                  replanning={!!pushing}
                  pushTarget={pushTarget}
                />
              ) : (
                <PartsSection
                  locked={!!review}
                  parts={parts}
                  canPush={canPush}
                  pushing={pushing}
                  pushOutcome={pushOutcome}
                  outcome={partsOutcome}
                  onRefresh={() => loadParts(session.token)}
                  onPush={(partIds) => planParts(session.token, partIds)}
                  onOpenFields={
                    availableTabs.includes("fields")
                      ? () => setTab("fields")
                      : undefined
                  }
                />
              )
            ) : null}
          </VStack>
        </TabsContent>

        <TabsContent value="releases" className="w-full">
          {session.status === "signed-in" && context.documentId ? (
            review?.kind === "release" ? (
              <ReleaseReviewSection
                review={review}
                onCancel={cancelReview}
                onApply={() => applyReview(session.token)}
                onReplan={() => replan(session.token)}
                onEditItem={editItem}
                replanning={!!pushingReleaseId}
                pushTarget={pushTarget}
              />
            ) : (
              <ReleasesSection
                locked={!!review}
                releases={releases}
                pushingReleaseId={pushingReleaseId}
                outcome={releaseOutcome}
                onPush={(releaseId) => planRelease(session.token, releaseId)}
                onRefresh={() => {
                  setReleaseOutcome({});
                  void loadReleases(session.token);
                }}
              />
            )
          ) : null}
        </TabsContent>

        <TabsContent value="fields" className="w-full">
          {session.status === "signed-in" && fields.status !== "closed" ? (
            <FieldsSection
              state={fields}
              onMap={mapFieldsProperty}
              onTargetSource={setTargetSource}
              onEdit={editFieldsEntry}
              onDescriptionMode={setDescriptionMode}
              onPushDefaults={setPushDefaults}
              manualConfirmed={manualConfirmed}
              onConfirmManual={() => setManualConfirmed(true)}
              onRefresh={() => loadFields(session.token)}
              onSave={async () => {
                // A saved source changes what the push page reads, and a
                // chosen column can clear the status error it was chosen for.
                const mapChanged =
                  fields.status === "ready" &&
                  !propertyMapEqual(fields.entries, fields.data.map);
                if (
                  (await saveFields(session.token)) &&
                  (mapChanged || parts.status === "error")
                ) {
                  void loadParts(session.token);
                }
              }}
            />
          ) : null}
        </TabsContent>
      </VStack>
    </Tabs>
  );
}

function AssemblySection({
  assembly,
  canPush,
  busy,
  refreshing,
  locked,
  outcome,
  tooLarge,
  refreshFailure,
  onPush,
  onPushLevel,
  onRefresh,
  onOpenFields
}: {
  assembly: PanelAssemblyStatus;
  canPush: boolean;
  busy: boolean;
  refreshing: boolean;
  /** A review is open elsewhere: a second push would replace it unseen. */
  locked: boolean;
  outcome: PushOutcome | null;
  tooLarge: string | null;
  refreshFailure?: LoadFailure;
  onPush: () => void;
  onPushLevel: () => void;
  onRefresh: () => void;
  /** Set when the user can open Fields, where a missing column is chosen. */
  onOpenFields?: () => void;
}) {
  return (
    <VStack spacing={2} className="w-full">
      <HStack className="w-full justify-between">
        <HStack spacing={2}>
          <span className="text-sm font-medium">
            {assembly.root.partNumber ?? assembly.root.name ?? "Assembly"}
          </span>
          <PartStateBadge state={assembly.root.state} />
        </HStack>
        <HStack spacing={1}>
          {canPush ? (
            <Button
              size="sm"
              onClick={onPush}
              isDisabled={busy || locked || refreshing}
              isLoading={busy}
            >
              {assembly.root.state === "linked" ||
              assembly.root.state === "released"
                ? "Re-push assembly"
                : "Push assembly"}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            onClick={onRefresh}
            isDisabled={busy || refreshing}
            isLoading={refreshing}
            leftIcon={<LuRefreshCw />}
          >
            Refresh
          </Button>
        </HStack>
      </HStack>

      {!assembly.root.partNumber ? (
        assembly.root.identityUnavailable ? (
          <Alert variant="warning">
            <LuTriangleAlert />
            <AlertTitle>Couldn't read this assembly's part number</AlertTitle>
            <AlertDescription>
              Onshape didn't return it this time. Refresh to try again.
            </AlertDescription>
          </Alert>
        ) : (
          <Alert variant="warning">
            <LuTriangleAlert />
            <AlertTitle>This assembly has no part number</AlertTitle>
            <AlertDescription>
              In Onshape, right-click the assembly's tab, choose Properties and
              set {assembly.root.partNumberSource ?? "Part number"}. Then press
              Refresh.
            </AlertDescription>
          </Alert>
        )
      ) : null}

      {refreshFailure ? (
        <PanelLoadError
          title="Couldn't refresh the BOM"
          failure={refreshFailure}
          stale
          retrying={refreshing}
          onRetry={onRefresh}
          action={
            onOpenFields && missingBomColumns(refreshFailure.diagnostics) ? (
              <Button size="sm" onClick={onOpenFields}>
                Choose columns
              </Button>
            ) : null
          }
        />
      ) : null}

      {tooLarge ? (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>This assembly is too large for one push</AlertTitle>
          <AlertDescription>{tooLarge}</AlertDescription>
          <HStack className="mt-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={onPushLevel}
              isDisabled={busy || locked || refreshing}
              isLoading={busy}
            >
              Push this level only
            </Button>
          </HStack>
        </Alert>
      ) : null}

      {outcome && !repeatsRefreshFailure(outcome, refreshFailure) ? (
        <PushOutcomeView outcome={outcome} />
      ) : null}

      {assembly.lines.length === 0 ? (
        <PanelEmpty>The BOM is empty</PanelEmpty>
      ) : (
        <AssemblyBomList lines={assembly.lines} disabled={refreshing} />
      )}
    </VStack>
  );
}

// Opens at the top level, as Onshape's structured BOM does. Open indexes are
// tracked, not collapsed ones, so a refresh keeps those that still exist.
function AssemblyBomList({
  lines,
  disabled
}: {
  lines: PanelAssemblyLine[];
  disabled: boolean;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());

  const tree = useMemo(() => buildBomViewTree(lines), [lines]);
  const structured = useMemo(() => visibleBomRows(tree, open), [tree, open]);
  const parents = useMemo(() => bomParentIndexes(tree), [tree]);

  const toggle = (index: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });

  const allOpen = parents.length > 0 && parents.every((i) => open.has(i));

  return (
    <VStack spacing={2} className="w-full">
      {parents.length > 0 ? (
        <HStack className="w-full justify-end">
          <Button
            variant="link"
            size="sm"
            onClick={() => setOpen(allOpen ? new Set() : new Set(parents))}
            isDisabled={disabled}
          >
            {allOpen ? "Collapse all" : "Expand all"}
          </Button>
        </HStack>
      ) : null}
      <ul className="w-full divide-y divide-border rounded-md border border-border">
        {structured.map((row) => (
          <li key={row.line.index} className="px-3 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <HStack
                spacing={1}
                className="min-w-0"
                style={{ paddingLeft: `${(row.level - 1) * 14}px` }}
              >
                {row.hasChildren ? (
                  <button
                    type="button"
                    onClick={() => toggle(row.line.index)}
                    disabled={disabled}
                    aria-expanded={row.open}
                    aria-label={`${row.open ? "Collapse" : "Expand"} ${
                      row.line.partNumber ?? row.line.index
                    }`}
                    className="shrink-0 text-muted-foreground transition-transform hover:text-foreground active:scale-[0.96] active:duration-75"
                  >
                    <LuChevronRight
                      className={cn(
                        "size-3.5 transition-transform",
                        row.open && "rotate-90"
                      )}
                    />
                  </button>
                ) : (
                  <span className="size-3.5 shrink-0" aria-hidden />
                )}
                <BomLineText
                  line={row.line}
                  quantity={row.line.quantity}
                  note={
                    row.hasChildren && !row.open
                      ? `${row.descendantCount} inside`
                      : null
                  }
                />
              </HStack>
              <PartStateBadge state={row.line.state} />
            </div>
          </li>
        ))}
      </ul>
    </VStack>
  );
}

function BomLineText({
  line,
  quantity,
  note
}: {
  line: PanelAssemblyLine;
  /** Per-parent. */
  quantity: number;
  note: string | null;
}) {
  return (
    <div className="min-w-0">
      <p
        className="text-sm truncate"
        title={line.name ?? line.partNumber ?? line.index}
      >
        {line.name ?? line.partNumber ?? line.index}
        <span className="tabular-nums text-muted-foreground">
          {" "}
          × {quantity}
        </span>
      </p>
      <p className="text-xs text-muted-foreground truncate">
        {line.partNumber ?? "No part number"}
        {line.state === "matched" ? " · number already used in Carbon" : ""}
        {line.state === "released" && line.releasedRevision
          ? ` · released as Rev ${line.releasedRevision}`
          : ""}
        {note ? ` · ${note}` : ""}
      </p>
    </div>
  );
}

function PartsSection({
  parts,
  canPush,
  pushing,
  locked,
  pushOutcome,
  outcome,
  onRefresh,
  onPush,
  onOpenFields
}: {
  parts:
    | { status: "idle" }
    | { status: "loading" }
    | {
        status: "ready";
        rows: PanelPartStatus[];
        refreshing?: boolean;
        refreshFailure?: LoadFailure;
      }
    | {
        status: "error";
        message: string;
        forbidden?: boolean;
        diagnostics?: unknown;
      };
  canPush: boolean;
  pushing: Set<string> | null;
  locked: boolean;
  pushOutcome: Record<string, PartRowOutcome>;
  outcome: PushOutcome | null;
  onRefresh: () => void;
  onPush: (partIds: string[]) => void;
  /** Opens the Fields page; absent when this user can't edit fields. */
  onOpenFields?: () => void;
}) {
  // A stale HMR closure can deliver ready without rows.
  const rows =
    parts.status === "ready" && Array.isArray(parts.rows) ? parts.rows : [];
  const pushableIds = rows.filter((r) => r.partNumber).map((r) => r.partId);
  return (
    <VStack spacing={2} className="w-full">
      <HStack className="w-full justify-between">
        <span className="text-sm font-medium">Parts in this element</span>
        <HStack spacing={1}>
          {canPush && pushableIds.length > 0 ? (
            <Button
              size="sm"
              onClick={() => onPush(pushableIds)}
              isDisabled={
                !!pushing ||
                locked ||
                parts.status === "loading" ||
                (parts.status === "ready" && !!parts.refreshing)
              }
              isLoading={!!pushing && pushing.size > 1}
            >
              Push all
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            onClick={onRefresh}
            isDisabled={parts.status === "loading" || !!pushing}
            isLoading={parts.status === "ready" && !!parts.refreshing}
            leftIcon={<LuRefreshCw />}
          >
            Refresh
          </Button>
        </HStack>
      </HStack>

      {parts.status === "loading" || parts.status === "idle" ? (
        <PanelListSkeleton />
      ) : null}

      {parts.status === "error" ? (
        <PanelLoadError
          title="Couldn't load part status"
          failure={{
            message: parts.message,
            forbidden: !!parts.forbidden,
            diagnostics: parts.diagnostics
          }}
          onRetry={onRefresh}
          action={
            onOpenFields && missingBomColumns(parts.diagnostics) ? (
              <Button size="sm" onClick={onOpenFields}>
                Choose columns
              </Button>
            ) : null
          }
        />
      ) : null}

      {parts.status === "ready" && parts.refreshFailure ? (
        <PanelLoadError
          title="Couldn't refresh part status"
          failure={parts.refreshFailure}
          stale
          retrying={!!parts.refreshing}
          onRetry={onRefresh}
        />
      ) : null}

      {outcome &&
      !repeatsRefreshFailure(
        outcome,
        parts.status === "ready" ? parts.refreshFailure : undefined
      ) ? (
        <PushOutcomeView outcome={outcome} />
      ) : null}

      {parts.status === "ready" && rows.length === 0 ? (
        <PanelEmpty>This element has no parts</PanelEmpty>
      ) : null}

      {parts.status === "ready" && rows.length > 0 ? (
        <ul className="w-full divide-y divide-border rounded-md border border-border">
          {rows.map((part) => (
            <li
              key={part.partId}
              className="flex items-center justify-between gap-2 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="text-sm truncate" title={part.name}>
                  {part.name}
                </p>
                <p className="text-xs text-muted-foreground truncate">
                  {part.partNumber ?? "No part number"}
                  {part.revision ? ` · Rev ${part.revision}` : ""}
                  {part.state === "linked" && part.item
                    ? ` → ${part.item.readableId}`
                    : ""}
                  {part.state === "matched" && part.item
                    ? " · number already used in Carbon"
                    : ""}
                  {part.state === "released" && part.item
                    ? ` · released in Carbon as Rev ${part.item.revision}`
                    : ""}
                </p>
              </div>
              <HStack spacing={2} className="shrink-0">
                {pushOutcome[part.partId] ? (
                  <span
                    className={cn(
                      "text-xs",
                      pushOutcome[part.partId]?.kind === "error"
                        ? "font-medium text-destructive"
                        : pushOutcome[part.partId]?.kind === "skipped"
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-muted-foreground"
                    )}
                  >
                    {pushOutcome[part.partId]?.text}
                  </span>
                ) : null}
                <PartStateBadge state={part.state} />
                {canPush ? (
                  <DisabledReason
                    reason={
                      !part.partNumber
                        ? "Set a part number in Onshape first"
                        : part.state === "released"
                          ? "Released in Onshape: changes come through a release"
                          : undefined
                    }
                  >
                    <Button
                      size="sm"
                      variant={part.state === "linked" ? "ghost" : "secondary"}
                      onClick={() => onPush([part.partId])}
                      isDisabled={
                        !!pushing ||
                        locked ||
                        !part.partNumber ||
                        part.state === "released" ||
                        (parts.status === "ready" && !!parts.refreshing)
                      }
                      isLoading={!!pushing && pushing.has(part.partId)}
                    >
                      {part.state === "linked" ? "Re-push" : "Push"}
                    </Button>
                  </DisabledReason>
                ) : null}
              </HStack>
            </li>
          ))}
        </ul>
      ) : null}
    </VStack>
  );
}

function ReleasesSection({
  releases,
  pushingReleaseId,
  locked,
  outcome,
  onPush,
  onRefresh
}: {
  releases: PanelReleasesState;
  pushingReleaseId: string | null;
  locked: boolean;
  outcome: Record<string, PushOutcome>;
  onPush: (releaseId: string) => void;
  onRefresh: () => void;
}) {
  return (
    <VStack spacing={2} className="w-full">
      <HStack className="w-full justify-between">
        <span className="text-sm font-medium">Releases</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={onRefresh}
          isDisabled={releases.status === "loading" || !!pushingReleaseId}
          isLoading={releases.status === "ready" && !!releases.refreshing}
          leftIcon={<LuRefreshCw />}
        >
          Refresh
        </Button>
      </HStack>

      {releases.status === "loading" || releases.status === "idle" ? (
        <PanelListSkeleton rows={3} />
      ) : null}

      {releases.status === "error" ? (
        <PanelLoadError
          title="Couldn't load releases"
          failure={{
            message: releases.message,
            forbidden: !!releases.forbidden,
            diagnostics: releases.diagnostics
          }}
          onRetry={onRefresh}
        />
      ) : null}

      {releases.status === "ready" && releases.refreshFailure ? (
        <PanelLoadError
          title="Couldn't refresh releases"
          failure={releases.refreshFailure}
          stale
          retrying={!!releases.refreshing}
          onRetry={onRefresh}
        />
      ) : null}

      {releases.status === "ready" && releases.releases.length === 0 ? (
        <PanelEmpty>
          {releases.releaseManagementAvailable === false
            ? "No releases. Releases need an Onshape company account; a revision letter on a part is only a property."
            : "No releases yet"}
        </PanelEmpty>
      ) : null}

      {releases.status === "ready" && releases.releases.length > 0 ? (
        <ul className="w-full divide-y divide-border rounded-md border border-border">
          {releases.releases.map((release) => {
            const models = release.items.filter(
              (item) => item.elementType === 0 || item.elementType === 1
            );
            const drawings = release.items.length - models.length;
            const obsolete = release.items.filter(
              (item) => item.obsolete
            ).length;
            const releaseOutcome = outcome[release.releaseId];
            return (
              <li key={release.releaseId} className="px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p
                      className="text-sm truncate"
                      title={release.releaseName ?? "Release"}
                    >
                      {release.releaseName ?? "Release"}
                      {release.createdAt
                        ? ` · ${formatDate(release.createdAt)}`
                        : ""}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {models
                        .map(
                          (item) => `${item.partNumber} Rev ${item.revision}`
                        )
                        .join(", ")}
                      {drawings > 0 ? ` · ${plural(drawings, "drawing")}` : ""}
                      {obsolete > 0 ? ` · ${obsolete} obsolete in Onshape` : ""}
                    </p>
                  </div>
                  <HStack spacing={2} className="shrink-0">
                    <ReleaseStateBadge state={release.state} />
                    <Button
                      size="sm"
                      variant={
                        release.state === "pushed" ? "ghost" : "secondary"
                      }
                      onClick={() => onPush(release.releaseId)}
                      isDisabled={
                        !!pushingReleaseId ||
                        locked ||
                        (releases.status === "ready" && !!releases.refreshing)
                      }
                      isLoading={pushingReleaseId === release.releaseId}
                    >
                      {release.state === "pushed"
                        ? "Re-push release"
                        : "Push release"}
                    </Button>
                  </HStack>
                </div>
                {releaseOutcome ? (
                  <div className="mt-1 space-y-1">
                    <PushOutcomeView outcome={releaseOutcome} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </VStack>
  );
}

const MODE_LABEL: Record<MappingMode, string> = {
  create: "Set at creation",
  everyPush: "Update on every push"
};

function modeHelper(mode: MappingMode, cascades: boolean): string {
  if (mode === "create") return "Only items a push creates get it";
  return cascades
    ? "Every push overwrites it, Draft BOMs and jobs too"
    : "Every push overwrites Carbon's value";
}

/** Radix Select refuses an empty item value, so "No value" is named. */
const TRANSLATION_NO_VALUE = "__no-value__";
/** An Onshape option with no row: the review flags it. */
const TRANSLATION_UNSET = "__unset__";

const VALUE_TYPE_LABEL: Record<string, string> = {
  STRING: "Text",
  ENUM: "List",
  BOOL: "Yes/No",
  INT: "Number",
  DOUBLE: "Number",
  DATE: "Date",
  OBJECT: "Text (display name)"
};

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

// The company's property map; it lives in the panel because Onshape lists
// properties only inside a document.
function FieldsSection({
  state,
  onMap,
  onTargetSource,
  onEdit,
  onDescriptionMode,
  onPushDefaults,
  manualConfirmed,
  onConfirmManual,
  onRefresh,
  onSave
}: {
  state: Exclude<PanelFieldsState, { status: "closed" }>;
  onMap: (property: PanelFieldsProperty, selection: string) => void;
  onTargetSource: (
    target: PropertyMapTarget,
    property: PanelFieldsProperty | null
  ) => void;
  onEdit: (
    propertyId: string,
    patch: Partial<Pick<FieldsDraftEntry, "mode" | "translations">>
  ) => void;
  onDescriptionMode: (field: keyof DescriptionModes, mode: MappingMode) => void;
  onPushDefaults: (patch: Partial<OnshapePushDefaults>) => void;
  manualConfirmed: boolean;
  onConfirmManual: () => void;
  onRefresh: () => void;
  onSave: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [confirmingRefresh, setConfirmingRefresh] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  // Closed by the user while a refused save kept it open; the next save reopens it.
  const [manualDismissed, setManualDismissed] = useState(false);
  // Item and Quantity rows the user opened to change the column found.
  const [changingColumns, setChangingColumns] = useState<BomLineField[]>([]);
  // Unsaved edits: Refresh replaces the draft with the saved map, so it asks.
  const dirty =
    state.status === "ready" &&
    (!propertyMapEqual(state.entries, state.data.map) ||
      state.descriptionModes.name !== state.data.descriptionModes.name ||
      state.descriptionModes.description !==
        state.data.descriptionModes.description ||
      !pushDefaultsEqual(state.pushDefaults, state.data.pushDefaults));
  const header = (
    <HStack className="w-full justify-between">
      <span className="text-sm font-medium">Fields</span>
      <Modal
        open={confirmingRefresh}
        onOpenChange={(open) =>
          open ? undefined : setConfirmingRefresh(false)
        }
      >
        <ModalContent size="small" aria-describedby={undefined}>
          <ModalHeader>
            <ModalTitle>Discard unsaved changes?</ModalTitle>
          </ModalHeader>
          <ModalFooter>
            <Button
              variant="secondary"
              onClick={() => setConfirmingRefresh(false)}
            >
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmingRefresh(false);
                onRefresh();
              }}
            >
              Discard and refresh
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => (dirty ? setConfirmingRefresh(true) : onRefresh())}
        isDisabled={
          state.status === "loading" ||
          (state.status === "ready" && state.saving)
        }
        isLoading={state.status === "ready" && !!state.refreshing}
        leftIcon={<LuRefreshCw />}
      >
        Refresh
      </Button>
    </HStack>
  );

  if (state.status === "loading") {
    return (
      <VStack spacing={2} className="w-full">
        {header}
        <PanelListSkeleton />
      </VStack>
    );
  }
  if (state.status === "error") {
    return (
      <VStack spacing={2} className="w-full">
        {header}
        <PanelLoadError
          title="Couldn't load properties"
          failure={{
            message: state.message,
            forbidden: !!state.forbidden,
            diagnostics: state.diagnostics
          }}
          onRetry={onRefresh}
        />
      </VStack>
    );
  }

  const { data } = state;
  const propertyById = new Map(
    data.properties.map((property) => [property.propertyId, property])
  );
  // One property per Carbon field, and one field per property.
  const mappedFrom = new Map(
    state.entries.map((entry) => [targetKey(entry.target), entry])
  );
  const mappingOf = new Map(
    state.entries.map((entry) => [entry.onshapePropertyId, entry])
  );
  const offered = data.properties
    .filter(
      (property) =>
        // Onshape's own identity properties are each identity row's default.
        property.mappable && !isIdentityProperty(property)
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  // Item fields and standard sources with a row of their own are set in that row.
  const otherEntries = state.entries.filter(
    (entry) =>
      !(
        (entry.target.kind === "item" &&
          ITEM_FIELD_ROW_FIELDS.has(entry.target.field)) ||
        entry.target.kind === "identity" ||
        entry.target.kind === "bomLine"
      )
  );
  const bom = data.bom ?? null;
  const savedSource = (target: PropertyMapTarget) =>
    data.map.find((entry) => targetKey(entry.target) === targetKey(target));
  // Every entry has a row, so an error naming another property is a stray.
  const listed = new Set(state.entries.map((entry) => entry.onshapePropertyId));
  const strayErrors = Object.entries(state.fieldErrors)
    .filter(([propertyId]) => !listed.has(propertyId))
    .flatMap(([propertyId, messages]) =>
      messages.map((message) => ({ propertyId, message }))
    );
  const addable = offered.filter(
    (property) => !listed.has(property.propertyId)
  );
  const busy = state.saving || !!state.refreshing;
  // Includes the property a target holds even when it is not on this element.
  const candidatesFor = (
    target: PropertyMapTarget,
    entry: FieldsDraftEntry | undefined
  ): PanelFieldsProperty[] => {
    const takes = (valueType: string) => {
      if (target.kind === "item") {
        return !!standardField(target.field)?.valueTypes.includes(valueType);
      }
      if (target.kind === "identity") {
        return IDENTITY_VALUE_TYPES.includes(valueType);
      }
      if (target.kind === "bomLine") return false;
      const definition = data.definitions.find(
        (field) => field.id === target.fieldId
      );
      return (
        !!definition &&
        mappableTypesFor(valueType).includes(definition.dataTypeId)
      );
    };
    const candidates = offered.filter((property) => takes(property.valueType));
    return entry &&
      !candidates.some((c) => c.propertyId === entry.onshapePropertyId)
      ? [
          ...candidates,
          {
            propertyId: entry.onshapePropertyId,
            name: entry.onshapeName,
            valueType: entry.valueType,
            mappable: true
          }
        ]
      : candidates;
  };

  const identityRow = (field: IdentityField) => {
    const target: PropertyMapTarget = { kind: "identity", field };
    const entry = mappedFrom.get(targetKey(target));
    return (
      <IdentityRow
        key={field}
        field={field}
        entry={entry}
        saved={savedSource(target)}
        candidates={candidatesFor(target, entry)}
        mappingOf={mappingOf}
        definitions={data.definitions}
        linkedItems={data.linkedItems ?? 0}
        errors={entry ? state.fieldErrors[entry.onshapePropertyId] : undefined}
        disabled={busy}
        control={
          field === "name" || field === "description" ? (
            <ModeSelect
              mode={state.descriptionModes[field]}
              label={`${STANDARD_TARGET_LABEL[field]}: when Onshape writes it`}
              disabled={busy}
              onChange={(mode) => onDescriptionMode(field, mode)}
            />
          ) : (
            // Pushes match items by these, so a push never rewrites them.
            <ModeSelect
              mode="create"
              label={`${STANDARD_TARGET_LABEL[field]}: when Onshape writes it`}
              disabled
            />
          )
        }
        onSource={(property) => onTargetSource(target, property)}
      />
    );
  };
  const itemFieldRow = (row: (typeof ITEM_FIELD_ROWS)[number]) => {
    const target: PropertyMapTarget | null = row.field
      ? { kind: "item", field: row.field }
      : null;
    const entry = target ? mappedFrom.get(targetKey(target)) : undefined;
    return (
      <ItemFieldRow
        key={row.key}
        row={row}
        defaults={state.pushDefaults}
        entry={entry}
        property={entry ? propertyById.get(entry.onshapePropertyId) : undefined}
        candidates={target ? candidatesFor(target, entry) : []}
        mappingOf={mappingOf}
        definitions={data.definitions}
        units={data.units}
        errors={entry ? state.fieldErrors[entry.onshapePropertyId] : undefined}
        disabled={busy}
        onSource={(property) => target && onTargetSource(target, property)}
        onDefault={onPushDefaults}
        onEdit={(patch) => entry && onEdit(entry.onshapePropertyId, patch)}
      />
    );
  };
  // The column each BOM line field reads, as a push would read it.
  const bomReading = bom
    ? BOM_LINE_FIELDS.map((field) => {
        const entry = mappedFrom.get(
          targetKey({ kind: "bomLine", field } satisfies PropertyMapTarget)
        );
        const detected = bom.detected[field];
        const found = detected
          ? bom.columns.find((column) => column.propertyId === detected)
          : undefined;
        return {
          field,
          column: (chosenColumn(bom.columns, entry) ?? found)?.name ?? null,
          rowShown: !found || !!entry || changingColumns.includes(field)
        };
      })
    : [];
  // What Manual Mapping sets: Reset clears each to Onshape's own.
  const manualTargets: PropertyMapTarget[] = [
    ...MANUAL_IDENTITY_FIELDS.map(
      (field) => ({ kind: "identity", field }) as const
    ),
    ...BOM_LINE_FIELDS.map((field) => ({ kind: "bomLine", field }) as const)
  ];
  const manualKeys = new Set(manualTargets.map(targetKey));
  const manualIsDefault = !state.entries.some((entry) =>
    manualKeys.has(targetKey(entry.target))
  );
  // In the draft, like every other change: Save applies it.
  const resetManual = () => {
    for (const target of manualTargets) onTargetSource(target, null);
    setChangingColumns([]);
  };
  // A refused save inside the group keeps it open, so the error is seen.
  const manualHasErrors = state.entries.some(
    (entry) =>
      !!state.fieldErrors[entry.onshapePropertyId]?.length &&
      entry.target.kind === "identity" &&
      MANUAL_IDENTITY_FIELDS.includes(entry.target.field)
  );

  return (
    <VStack spacing={3} className="w-full">
      {header}
      {state.refreshFailure ? (
        <PanelLoadError
          title="Couldn't refresh properties"
          failure={state.refreshFailure}
          stale
          retrying={!!state.refreshing}
          onRetry={onRefresh}
        />
      ) : null}
      {state.warning ? (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>Custom field list may be out of date</AlertTitle>
          <AlertDescription>{state.warning}</AlertDescription>
        </Alert>
      ) : null}
      {state.error ? (
        <Alert variant="destructive">
          <LuTriangleAlert />
          <AlertTitle>Couldn't save the map</AlertTitle>
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}
      {strayErrors.map(({ propertyId, message }) => (
        <p
          key={`${propertyId}:${message}`}
          className="w-full text-xs text-destructive"
        >
          {message}
        </p>
      ))}

      <Accordion
        type="single"
        collapsible
        value={
          manualOpen || (manualHasErrors && !manualDismissed) ? "manual" : ""
        }
        onValueChange={(value) => {
          setManualOpen(value === "manual");
          setManualDismissed(value !== "manual");
        }}
        className="w-full"
      >
        <AccordionItem value="manual" className="border-none">
          <AccordionTrigger className="py-2 text-sm font-medium hover:no-underline">
            <span className="flex flex-1 items-baseline gap-2">
              Manual Mapping
              <span className="text-xs font-normal text-muted-foreground">
                {MANUAL_IDENTITY_FIELDS.length} fields
              </span>
            </span>
          </AccordionTrigger>
          <AccordionContent className="flex flex-col gap-2 pb-1">
            {manualConfirmed ? (
              <>
                <Alert variant="warning">
                  <LuTriangleAlert />
                  <AlertTitle>Danger zone</AlertTitle>
                  <AlertDescription>
                    Change these only on instruction from a Carbon employee.
                    Every push for the company reads them.
                  </AlertDescription>
                </Alert>
                <p className="px-1 text-xs text-muted-foreground">
                  Pushes link parts to Carbon items by these: read from the
                  Onshape property chosen here, otherwise from Onshape's own.
                </p>
                <FieldListHeader />
                <ul className="flex w-full flex-col divide-y divide-border rounded-lg border border-border">
                  {MANUAL_IDENTITY_FIELDS.map(identityRow)}
                </ul>
                <Button
                  variant="secondary"
                  size="sm"
                  className="self-start"
                  leftIcon={<LuRotateCcw />}
                  isDisabled={busy || manualIsDefault}
                  onClick={resetManual}
                >
                  Reset to defaults
                </Button>
                <OnshapeNames
                  bom={bom}
                  properties={data.properties}
                  reading={bomReading}
                  onChange={(field) =>
                    setChangingColumns((fields) => [...fields, field])
                  }
                />
              </>
            ) : (
              <Alert variant="warning">
                <LuTriangleAlert />
                <AlertTitle>Danger zone</AlertTitle>
                <AlertDescription className="flex flex-col gap-2">
                  <p>
                    Manual Mapping sets where every push reads Part ID and
                    Revision, and which BOM columns hold Item and Quantity, for
                    the whole company. A wrong change can link parts to the
                    wrong Carbon items or stop pushes. Use it only when a Carbon
                    employee asks you to.
                  </p>
                  <HStack spacing={2}>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setManualOpen(false);
                        setManualDismissed(true);
                      }}
                    >
                      Back
                    </Button>
                    <Button size="sm" onClick={onConfirmManual}>
                      I understand
                    </Button>
                  </HStack>
                </AlertDescription>
              </Alert>
            )}
          </AccordionContent>
        </AccordionItem>
      </Accordion>

      <FieldListHeader />
      <ul className="flex w-full flex-col divide-y divide-border rounded-lg border border-border">
        {identityRow("name")}
        {identityRow("description")}
        {ITEM_FIELD_ROWS.map(itemFieldRow)}
        {bom
          ? BOM_LINE_FIELDS.map((field) => {
              const target: PropertyMapTarget = { kind: "bomLine", field };
              const entry = mappedFrom.get(targetKey(target));
              return (
                <BomLineRow
                  key={field}
                  field={field}
                  entry={entry}
                  columns={bom.columns}
                  detected={bom.detected[field]}
                  changing={changingColumns.includes(field)}
                  mappingOf={mappingOf}
                  definitions={data.definitions}
                  errors={
                    entry
                      ? state.fieldErrors[entry.onshapePropertyId]
                      : undefined
                  }
                  disabled={busy}
                  onSource={(column) =>
                    onTargetSource(
                      target,
                      column ? { ...column, mappable: true } : null
                    )
                  }
                />
              );
            })
          : null}
        {otherEntries.map((entry) => (
          <MappingRow
            key={entry.onshapePropertyId}
            entry={entry}
            property={propertyById.get(entry.onshapePropertyId)}
            candidates={candidatesFor(entry.target, entry)}
            mappingOf={mappingOf}
            definitions={data.definitions}
            units={data.units}
            errors={state.fieldErrors[entry.onshapePropertyId]}
            disabled={busy}
            onSource={(property) => onTargetSource(entry.target, property)}
            onEdit={(patch) => onEdit(entry.onshapePropertyId, patch)}
          />
        ))}
        {adding ? (
          <AddMappingRow
            properties={addable}
            mappedFrom={mappedFrom}
            definitions={data.definitions}
            disabled={busy}
            onAdd={(property, selection) => {
              onMap(property, selection);
              setAdding(false);
            }}
            onCancel={() => setAdding(false)}
          />
        ) : null}
      </ul>
      {adding ? null : (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          leftIcon={<LuPlus />}
          isDisabled={busy || addable.length === 0}
          onClick={() => setAdding(true)}
        >
          Add mapping
        </Button>
      )}

      <PanelActionBar>
        <Button
          className="w-full"
          onClick={() => {
            setManualDismissed(false);
            onSave();
          }}
          isDisabled={!dirty || busy}
          isLoading={state.saving}
        >
          {dirty ? "Save" : "No changes"}
        </Button>
      </PanelActionBar>
    </VStack>
  );
}

function pushDefaultsEqual(
  a: OnshapePushDefaults,
  b: OnshapePushDefaults
): boolean {
  return (
    a.replenishmentSystem === b.replenishmentSystem &&
    a.methodTypeForMake === b.methodTypeForMake &&
    a.methodTypeForBuy === b.methodTypeForBuy &&
    a.itemTrackingType === b.itemTrackingType &&
    a.unitOfMeasureCode === b.unitOfMeasureCode
  );
}

/** Radix Select refuses an empty item value, so "the company's unit" is named. */
const DEFAULT_UNIT_AUTOMATIC = "__automatic__";

const SOURCE_DEFAULT = "__default__";
const SOURCE_NONE = "__none__";
const SOURCE_PROPERTY = "property:";

// Identity fields pushes link parts to Carbon items by: behind Manual Mapping.
const MANUAL_IDENTITY_FIELDS: IdentityField[] = ["partNumber", "revision"];

/** "On push": when a property's value is written, or the push default when
 * the row reads no property. */
function FieldListHeader() {
  return (
    <div
      className={cn(
        FIELD_ROW_GRID,
        "px-3 text-xs font-medium text-muted-foreground"
      )}
    >
      <span className="px-1">Onshape property</span>
      <span aria-hidden />
      <span className="px-1">Carbon field</span>
      <span className="px-1">On push</span>
      <span aria-hidden />
    </div>
  );
}

/** Onshape's raw names for this element, to troubleshoot a field not found. */
function OnshapeNames({
  bom,
  properties,
  reading,
  onChange
}: {
  bom: PanelFieldsData["bom"];
  properties: PanelFieldsProperty[];
  /** The column each BOM line field reads; its row may be hidden. */
  reading: { field: BomLineField; column: string | null; rowShown: boolean }[];
  /** Shows a hidden Item or Quantity row. */
  onChange: (field: BomLineField) => void;
}) {
  const propertyNames = properties
    .map((property) => property.name)
    .sort((a, b) => a.localeCompare(b));
  return (
    <div className="flex flex-col gap-1 px-1 text-xs text-muted-foreground">
      <span className="font-medium">What Onshape sends</span>
      {reading.map(({ field, column, rowShown }) => (
        <p key={field} className="break-words">
          {ONSHAPE_PROPERTIES[field].label} column:{" "}
          {column ? (
            <span className="text-foreground">{column}</span>
          ) : (
            <span className="text-destructive">none</span>
          )}
          {rowShown ? null : (
            <>
              {" "}
              <Button
                variant="link"
                size="sm"
                // Underlined: beside a column name, plain text reads as part of it.
                className="h-auto p-0 text-xs underline"
                onClick={() => onChange(field)}
              >
                Change
              </Button>
            </>
          )}
        </p>
      ))}
      {bom ? (
        <p className="break-words">
          BOM columns:{" "}
          <span className="text-foreground">
            {bom.columns.map((column) => column.name).join(", ") || "None"}
          </span>
        </p>
      ) : null}
      <p className="break-words">
        Properties:{" "}
        <span className="text-foreground">
          {propertyNames.join(", ") || "None"}
        </span>
      </p>
    </div>
  );
}

// Item fields a push always fills: a mapped property, else the push default
// under `key`. The Buy items method is a default only.
const ITEM_FIELD_ROWS: {
  key: keyof OnshapePushDefaults;
  field: StandardFieldId | null;
  label: string;
}[] = [
  {
    key: "replenishmentSystem",
    field: "replenishmentSystem",
    label: "Replenishment"
  },
  {
    key: "methodTypeForMake",
    field: "defaultMethodType",
    label: "Default Method Type"
  },
  {
    key: "methodTypeForBuy",
    field: null,
    label: "Default Method Type for Buy items"
  },
  {
    key: "itemTrackingType",
    field: "itemTrackingType",
    label: "Tracking Type"
  },
  {
    key: "unitOfMeasureCode",
    field: "unitOfMeasureCode",
    label: "Unit of Measure"
  }
];

// Add mapping does not offer these.
const ITEM_FIELD_ROW_FIELDS = new Set<string>(
  ITEM_FIELD_ROWS.flatMap((row) => (row.field ? [row.field] : []))
);

type SelectOption = { value: string; label: string; helper?: string };

function defaultValueOptions(
  key: keyof OnshapePushDefaults,
  defaults: OnshapePushDefaults,
  units: PlanUnitOfMeasure[]
): SelectOption[] {
  const plain = (values: readonly string[]) =>
    values.map((value) => ({ value, label: value }));
  switch (key) {
    case "replenishmentSystem":
      return plain(ITEM_REPLENISHMENT_SYSTEMS);
    case "methodTypeForMake":
      return plain(
        VALID_METHOD_TYPES_BY_REPLENISHMENT[defaults.replenishmentSystem]
      );
    case "methodTypeForBuy":
      return plain(VALID_METHOD_TYPES_BY_REPLENISHMENT.Buy);
    case "itemTrackingType":
      return plain(ITEM_TRACKING_TYPES);
    case "unitOfMeasureCode":
      return [
        {
          value: DEFAULT_UNIT_AUTOMATIC,
          label: "Automatic",
          helper: "EA, or the company's first unit"
        },
        ...units.map((unit) => ({
          value: unit.code,
          label: `${unit.code} · ${unit.name}`
        }))
      ];
  }
}

function defaultValueKey(
  key: keyof OnshapePushDefaults,
  defaults: OnshapePushDefaults
): string {
  return defaults[key] ?? DEFAULT_UNIT_AUTOMATIC;
}

function defaultPatch(
  key: keyof OnshapePushDefaults,
  value: string
): Partial<OnshapePushDefaults> {
  if (key === "unitOfMeasureCode") {
    return {
      unitOfMeasureCode: value === DEFAULT_UNIT_AUTOMATIC ? null : value
    };
  }
  return { [key]: value } as Partial<OnshapePushDefaults>;
}

function FieldRow({
  rowRef,
  source,
  carbon,
  required = false,
  control,
  action,
  notes
}: {
  rowRef?: RefObject<HTMLLIElement>;
  source: ReactNode;
  carbon: ReactNode;
  /** Marked as the custom fields list marks a required field. */
  required?: boolean;
  control?: ReactNode;
  action?: ReactNode;
  notes?: ReactNode;
}) {
  return (
    <li ref={rowRef} className="flex w-full flex-col gap-1 px-3 py-1.5">
      <div className={FIELD_ROW_GRID}>
        <div className="min-w-0 text-sm">{source}</div>
        <LuArrowRight
          aria-hidden
          className="size-3.5 justify-self-center text-muted-foreground"
        />
        <div className="flex min-w-0 items-center justify-between gap-2 text-sm">
          {typeof carbon === "string" ? (
            <FieldName>{carbon}</FieldName>
          ) : (
            carbon
          )}
          {required ? (
            <span className="shrink-0 text-xxs text-muted-foreground">
              Required
            </span>
          ) : null}
        </div>
        <div className="min-w-0">{control}</div>
        <div className="flex size-8 items-center justify-center">{action}</div>
      </div>
      {notes ? <div className="px-1">{notes}</div> : null}
    </li>
  );
}

// The panel is narrower than `md`, where the shared selects and comboboxes
// grow to touch size (h-11, text-base). Keep them at the rows' size.
const PANEL_CONTROL = "h-8 text-sm max-md:h-8 max-md:text-sm";

// The three text columns share the width, so a narrow panel shortens all three.
const FIELD_ROW_GRID =
  "grid w-full grid-cols-[minmax(0,1fr)_16px_minmax(0,1fr)_minmax(0,1fr)_32px] items-center gap-x-2";

function FieldName({
  children,
  emphasis
}: {
  children: string;
  emphasis?: boolean;
}) {
  return (
    <TruncatedTooltipText
      tooltip={children}
      className={cn(
        "line-clamp-2 break-words px-1 leading-snug",
        emphasis && "font-medium"
      )}
    >
      {children}
    </TruncatedTooltipText>
  );
}

function SourceText({ children }: { children: string }) {
  return <FieldName emphasis>{children}</FieldName>;
}

/**
 * Options another field holds (disabled) are left out. With `onCreate`, a typed
 * text that matches no option can be chosen too.
 */
function SourceSelect({
  value,
  label,
  groups,
  disabled,
  placeholder,
  onChange,
  onCreate,
  createText
}: {
  value: string | undefined;
  label: string;
  groups: {
    label?: string;
    options: (SelectOption & { disabled?: boolean })[];
  }[];
  disabled: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
  onCreate?: (text: string) => void;
  createText?: (search: string) => string;
}) {
  const options: ComboboxOption[] = groups.flatMap((group) =>
    group.options
      .filter((option) => !option.disabled)
      .map((option) => ({
        value: option.value,
        label: option.label,
        helper:
          [group.label, option.helper].filter(Boolean).join(" · ") || undefined
      }))
  );
  return (
    <div className="w-full min-w-0">
      {onCreate ? (
        <CreatableCombobox
          size="sm"
          value={value}
          options={options}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={label}
          className={`w-full min-w-0 ${PANEL_CONTROL}`}
          onChange={onChange}
          onCreateOption={onCreate}
          createOptionText={createText}
        />
      ) : (
        <Combobox
          size="sm"
          value={value}
          options={options}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={label}
          className={`w-full min-w-0 ${PANEL_CONTROL}`}
          onChange={onChange}
        />
      )}
    </div>
  );
}

function propertyOptions(
  candidates: PanelFieldsProperty[],
  own: FieldsDraftEntry | undefined,
  mappingOf: Map<string, FieldsDraftEntry>,
  definitions: PlanCustomFieldDefinition[]
): (SelectOption & { disabled?: boolean })[] {
  return candidates.map((candidate) => {
    const elsewhere = mappingOf.get(candidate.propertyId);
    const taken = elsewhere !== undefined && elsewhere !== own;
    return {
      value: `${SOURCE_PROPERTY}${candidate.propertyId}`,
      label: candidate.name,
      disabled: taken,
      helper: taken
        ? `Mapped to ${targetLabel(elsewhere.target, definitions)}`
        : (VALUE_TYPE_LABEL[candidate.valueType] ?? candidate.valueType)
    };
  });
}

function ModeSelect({
  mode,
  label,
  disabled,
  cascades = false,
  onChange
}: {
  mode: MappingMode;
  label: string;
  disabled: boolean;
  cascades?: boolean;
  onChange?: (mode: MappingMode) => void;
}) {
  return (
    <Select
      value={mode}
      onValueChange={(value) => onChange?.(value as MappingMode)}
      disabled={disabled}
    >
      <SelectTrigger
        size="sm"
        className={`w-full ${PANEL_CONTROL}`}
        aria-label={label}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="min-w-[300px]">
        {MAPPING_MODES.map((value) => (
          <SelectItem
            key={value}
            value={value}
            helper={modeHelper(value, cascades)}
          >
            {MODE_LABEL[value]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DefaultValueSelect({
  options,
  value,
  label,
  disabled,
  onChange
}: {
  options: SelectOption[];
  value: string;
  label: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        size="sm"
        className={`w-full ${PANEL_CONTROL}`}
        aria-label={label}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="min-w-[220px]">
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            helper={option.helper}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// The Carbon side of each standard source row.
const STANDARD_TARGET_LABEL: Record<IdentityField | BomLineField, string> = {
  partNumber: "Part ID",
  revision: "Revision",
  name: "Short Description",
  description: "Long Description",
  item: "BOM structure",
  quantity: "BOM quantity"
};

function targetLabel(
  target: PropertyMapTarget,
  definitions: PlanCustomFieldDefinition[]
): string {
  if (target.kind === "item") {
    return standardField(target.field)?.label ?? target.field;
  }
  if (target.kind === "identity" || target.kind === "bomLine") {
    return STANDARD_TARGET_LABEL[target.field];
  }
  return (
    definitions.find((definition) => definition.id === target.fieldId)?.name ??
    "Deleted field"
  );
}

function rowErrors(errors: string[] | undefined): ReactNode {
  return errors?.map((message) => (
    <p key={message} className="text-xs text-destructive">
      {message}
    </p>
  ));
}

// Amber while an Onshape option has no Carbon value. `fallback` is the push
// default: what a new item gets when Onshape gives no value.
function ValuesButton({
  entry,
  property,
  field,
  units,
  disabled,
  fallback,
  onEdit
}: {
  entry: FieldsDraftEntry;
  property: PanelFieldsProperty | undefined;
  field: StandardField;
  units: PlanUnitOfMeasure[];
  disabled: boolean;
  fallback?: {
    options: SelectOption[];
    value: string;
    onChange: (value: string) => void;
  };
  onEdit: (
    patch: Partial<Pick<FieldsDraftEntry, "mode" | "translations">>
  ) => void;
}) {
  const values = useDisclosure();
  const options = onshapeValueOptions(entry.valueType, property?.options);
  const translations = entry.translations ?? [];
  const untranslated = options
    ? untranslatedOptions(field, options, translations, units)
    : [];
  const summary = options
    ? `Values: ${options.length - untranslated.length} of ${options.length} mapped`
    : `Values: ${translations.length}`;
  return (
    <>
      <IconButton
        aria-label={summary}
        title={summary}
        icon={untranslated.length > 0 ? <LuTriangleAlert /> : <LuListChecks />}
        variant="ghost"
        size="sm"
        className={
          untranslated.length > 0
            ? "text-amber-600 dark:text-amber-400"
            : undefined
        }
        isDisabled={disabled}
        onClick={values.onOpen}
      />
      <ValuesModal
        open={values.isOpen}
        title={`${entry.onshapeName} → ${field.label}`}
        field={field}
        options={options}
        translations={translations}
        units={units}
        fallback={fallback}
        onApply={(next, fallbackValue) => {
          onEdit({ translations: next });
          if (fallback && fallbackValue !== undefined) {
            fallback.onChange(fallbackValue);
          }
          values.onClose();
        }}
        onClose={values.onClose}
      />
    </>
  );
}

// Unmapped, the control is the push default's value. Mapped, it is the mode, and
// a list field's default moves into its values window.
/**
 * Part number, Revision, Name or Description: Onshape's own property unless a
 * text or list property is chosen. A new Part number or Revision source warns
 * when items are linked, since the next push matches parts by it.
 */
function IdentityRow({
  field,
  entry,
  saved,
  candidates,
  mappingOf,
  definitions,
  linkedItems,
  errors,
  disabled,
  control,
  onSource
}: {
  field: IdentityField;
  entry: FieldsDraftEntry | undefined;
  /** The saved source, to tell a change from the page's starting state. */
  saved: PropertyMapEntry | undefined;
  candidates: PanelFieldsProperty[];
  mappingOf: Map<string, FieldsDraftEntry>;
  definitions: PlanCustomFieldDefinition[];
  linkedItems: number;
  errors: string[] | undefined;
  disabled: boolean;
  control: ReactNode;
  onSource: (property: PanelFieldsProperty | null) => void;
}) {
  const own = ONSHAPE_PROPERTIES[field].label;
  const carbon = STANDARD_TARGET_LABEL[field];
  const matchesItems = field === "partNumber" || field === "revision";
  const changed =
    (entry?.onshapePropertyId ?? null) !== (saved?.onshapePropertyId ?? null);
  const sourceName = entry?.onshapeName || own;
  return (
    <FieldRow
      source={
        <SourceSelect
          value={
            entry
              ? `${SOURCE_PROPERTY}${entry.onshapePropertyId}`
              : SOURCE_DEFAULT
          }
          label={`${carbon}: source`}
          groups={[
            {
              options: [
                {
                  value: SOURCE_DEFAULT,
                  label: own,
                  helper: "Onshape's own property"
                }
              ]
            },
            {
              label: "Onshape property",
              options: propertyOptions(
                candidates,
                entry,
                mappingOf,
                definitions
              )
            }
          ]}
          disabled={disabled}
          onChange={(value) => {
            if (value === SOURCE_DEFAULT) {
              if (entry) onSource(null);
              return;
            }
            const chosen = candidates.find(
              (c) => c.propertyId === value.slice(SOURCE_PROPERTY.length)
            );
            if (chosen) onSource(chosen);
          }}
        />
      }
      carbon={carbon}
      control={control}
      notes={
        <>
          {matchesItems && changed && linkedItems > 0 ? (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              {linkedItems === 1
                ? "1 Carbon item is"
                : `${linkedItems} Carbon items are`}{" "}
              linked to Onshape. After you save, pushes match parts to items by{" "}
              {sourceName}, so a part whose {sourceName} differs links to
              another item or creates one.
            </p>
          ) : null}
          {matchesItems && entry ? (
            <p className="text-xs text-muted-foreground">
              Release pushes keep Onshape's {own}.
            </p>
          ) : null}
          {rowErrors(errors)}
        </>
      }
    />
  );
}

/** The column a draft Item or Quantity choice reads in this BOM (`chosenBomColumn`). */
function chosenColumn(
  columns: PanelBomColumn[],
  entry: FieldsDraftEntry | undefined
): PanelBomColumn | undefined {
  if (!entry) return undefined;
  const id = chosenBomColumn(
    columns.map((column) => ({
      id: column.propertyId,
      name: column.name,
      propertyName: column.propertyName
    })),
    { headerId: entry.onshapePropertyId, name: entry.onshapeName }
  );
  return id ? columns.find((column) => column.propertyId === id) : undefined;
}

/**
 * Item or Quantity source row. The picker takes a column of this BOM or a
 * typed name, which every BOM is searched for.
 */
function BomLineRow({
  field,
  entry,
  columns,
  detected,
  changing,
  mappingOf,
  definitions,
  errors,
  disabled,
  onSource
}: {
  field: BomLineField;
  entry: FieldsDraftEntry | undefined;
  columns: PanelBomColumn[];
  detected: string | null;
  /** The user asked to change the column found. */
  changing: boolean;
  mappingOf: Map<string, FieldsDraftEntry>;
  definitions: PlanCustomFieldDefinition[];
  errors: string[] | undefined;
  disabled: boolean;
  onSource: (
    column: Pick<
      PanelFieldsProperty,
      "propertyId" | "name" | "valueType"
    > | null
  ) => void;
}) {
  // The column a typed name matched while another field reads it.
  const [typedTaken, setTypedTaken] = useState<string | null>(null);
  // Change sits in Manual Mapping, far above this row.
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (changing) rowRef.current?.scrollIntoView({ block: "center" });
  }, [changing]);
  const own = ONSHAPE_PROPERTIES[field].label;
  const carbon = STANDARD_TARGET_LABEL[field];
  const found = detected
    ? columns.find((column) => column.propertyId === detected)
    : undefined;
  // A found column needs no choice, so the row stays hidden until asked for.
  if (found && !entry && !changing) return null;
  const chosen = chosenColumn(columns, entry);
  // Refused as the picker disables it: taking it would drop that mapping.
  const takenBy = typedTaken ? mappingOf.get(typedTaken) : undefined;
  const taken =
    takenBy && takenBy !== entry
      ? `${
          columns.find((column) => column.propertyId === typedTaken)?.name ??
          takenBy.onshapeName
        } is mapped to ${targetLabel(
          takenBy.target,
          definitions
        )}. Choose another column, or change that mapping first.`
      : null;
  // What the save would refuse, said before the save; its own errors replace it.
  const refused = taken
    ? [taken]
    : entry && !errors?.length
      ? standardSourceErrors(entry)
      : [];
  // The map is company-wide: the saved column may be on another template only.
  const savedElsewhere =
    entry !== undefined &&
    !columns.some((column) => column.propertyId === entry.onshapePropertyId);
  // Onshape's own columns are never another field's source (`standardSourceErrors`).
  const candidates: PanelFieldsProperty[] = columns
    .filter(
      (column) =>
        onshapePropertyField({
          propertyId: column.propertyId,
          propertyName: column.propertyName
        }) === null &&
        !(savedElsewhere && column.propertyId === chosen?.propertyId)
    )
    .map(({ propertyName: _propertyName, ...column }) => ({
      ...column,
      mappable: true
    }));
  const nameKey = (name: string) => name.trim().toLowerCase();
  return (
    <FieldRow
      rowRef={rowRef}
      source={
        <SourceSelect
          value={
            entry
              ? `${SOURCE_PROPERTY}${entry.onshapePropertyId}`
              : found
                ? SOURCE_DEFAULT
                : undefined
          }
          label={`${carbon}: source`}
          placeholder={`Choose or type the ${own} column`}
          groups={[
            ...(entry || found
              ? [
                  {
                    options: [
                      found
                        ? {
                            value: SOURCE_DEFAULT,
                            label: found.name,
                            helper: `Onshape's ${own} column`
                          }
                        : {
                            value: SOURCE_DEFAULT,
                            label: "None",
                            helper: `Use Onshape's ${own} column when a BOM has one`
                          }
                    ]
                  }
                ]
              : []),
            {
              label: "BOM column",
              options: propertyOptions(
                candidates,
                entry,
                mappingOf,
                definitions
              )
            },
            ...(entry && savedElsewhere
              ? [
                  {
                    options: [
                      {
                        value: `${SOURCE_PROPERTY}${entry.onshapePropertyId}`,
                        label: entry.onshapeName,
                        helper: chosen
                          ? "Found by name in this BOM"
                          : "Not in this BOM"
                      }
                    ]
                  }
                ]
              : [])
          ]}
          disabled={disabled}
          onChange={(value) => {
            setTypedTaken(null);
            if (value === SOURCE_DEFAULT) {
              if (entry) onSource(null);
              return;
            }
            const chosenCandidate = candidates.find(
              (c) => c.propertyId === value.slice(SOURCE_PROPERTY.length)
            );
            if (chosenCandidate) onSource(chosenCandidate);
          }}
          createText={(search) => `Use a column named "${search}"`}
          onCreate={(typed) => {
            const name = typed.trim();
            if (name === "") return;
            setTypedTaken(null);
            // Onshape's own column is the default, not a choice.
            if (found && nameKey(found.name) === nameKey(name)) {
              if (entry) onSource(null);
              return;
            }
            // A name this BOM has picks that column.
            const column = candidates.find(
              (c) => nameKey(c.name) === nameKey(name)
            );
            const elsewhere = column && mappingOf.get(column.propertyId);
            if (column && elsewhere && elsewhere !== entry) {
              setTypedTaken(column.propertyId);
              return;
            }
            onSource(
              column ?? {
                propertyId: namedColumnId(name),
                name,
                valueType: "STRING"
              }
            );
          }}
        />
      }
      carbon={carbon}
      required
      control={
        // Every assembly push rewrites the BOM lines.
        <ModeSelect
          mode="everyPush"
          label={`${carbon}: when Onshape writes it`}
          disabled
        />
      }
      notes={
        <>
          {refused.length > 0 ? (
            rowErrors(refused)
          ) : errors?.length ? null : !entry ? (
            found ? (
              <p className="text-xs text-muted-foreground">
                Pushes read {found.name}, Onshape's {own} column. Choose or type
                another column to read {own} from.
              </p>
            ) : (
              <p className="text-xs text-destructive">
                This BOM has no {own} column the panel recognises. Choose the
                column that holds it, or type its name. Manual Mapping lists
                every column Onshape sends.
              </p>
            )
          ) : chosen ? null : found ? (
            <p className="text-xs text-muted-foreground">
              This BOM has no {entry.onshapeName} column, so pushes read{" "}
              {found.name}.
            </p>
          ) : (
            <p className="text-xs text-destructive">
              This BOM has no {entry.onshapeName} column. Choose the column that
              holds {own}, or type its name.
            </p>
          )}
          {rowErrors(errors)}
        </>
      }
    />
  );
}

function ItemFieldRow({
  row,
  defaults,
  entry,
  property,
  candidates,
  mappingOf,
  definitions,
  units,
  errors,
  disabled,
  onSource,
  onDefault,
  onEdit
}: {
  row: (typeof ITEM_FIELD_ROWS)[number];
  defaults: OnshapePushDefaults;
  entry: FieldsDraftEntry | undefined;
  property: PanelFieldsProperty | undefined;
  candidates: PanelFieldsProperty[];
  mappingOf: Map<string, FieldsDraftEntry>;
  definitions: PlanCustomFieldDefinition[];
  units: PlanUnitOfMeasure[];
  errors: string[] | undefined;
  disabled: boolean;
  onSource: (property: PanelFieldsProperty | null) => void;
  onDefault: (patch: Partial<OnshapePushDefaults>) => void;
  onEdit: (
    patch: Partial<Pick<FieldsDraftEntry, "mode" | "translations">>
  ) => void;
}) {
  const field = row.field ? standardField(row.field) : undefined;
  const defaultOptions = defaultValueOptions(row.key, defaults, units);
  const defaultValue = defaultValueKey(row.key, defaults);
  const setDefault = (value: string) => onDefault(defaultPatch(row.key, value));
  const source = field ? (
    <SourceSelect
      value={
        entry ? `${SOURCE_PROPERTY}${entry.onshapePropertyId}` : SOURCE_DEFAULT
      }
      label={`${row.label}: source`}
      groups={[
        {
          options: [
            {
              value: SOURCE_DEFAULT,
              label: "Default",
              helper: "The value you pick on this row"
            }
          ]
        },
        {
          label: "Onshape property",
          options: propertyOptions(candidates, entry, mappingOf, definitions)
        }
      ]}
      disabled={disabled}
      onChange={(value) => {
        if (value === SOURCE_DEFAULT) {
          if (entry) onSource(null);
          return;
        }
        const chosen = candidates.find(
          (c) => c.propertyId === value.slice(SOURCE_PROPERTY.length)
        );
        if (chosen) onSource(chosen);
      }}
    />
  ) : (
    <SourceText>Default</SourceText>
  );
  return (
    <FieldRow
      source={source}
      carbon={row.label}
      control={
        entry ? (
          <ModeSelect
            mode={entry.mode}
            label={`${row.label}: when Onshape writes it`}
            disabled={disabled}
            cascades={field?.cascades}
            onChange={(mode) => onEdit({ mode })}
          />
        ) : (
          <DefaultValueSelect
            options={defaultOptions}
            value={defaultValue}
            label={`${row.label}: default`}
            disabled={disabled}
            onChange={setDefault}
          />
        )
      }
      action={
        entry && field?.kind === "list" ? (
          <ValuesButton
            entry={entry}
            property={property}
            field={field}
            units={units}
            disabled={disabled}
            fallback={{
              options: defaultOptions,
              value: defaultValue,
              onChange: setDefault
            }}
            onEdit={onEdit}
          />
        ) : null
      }
      notes={rowErrors(errors)}
    />
  );
}

/** A mapped field with no push default: MPN, Sourcing, a part custom field. */
function MappingRow({
  entry,
  property,
  candidates,
  mappingOf,
  definitions,
  units,
  errors,
  disabled,
  onSource,
  onEdit
}: {
  entry: FieldsDraftEntry;
  /** Absent when the property is mapped from another element. */
  property: PanelFieldsProperty | undefined;
  candidates: PanelFieldsProperty[];
  mappingOf: Map<string, FieldsDraftEntry>;
  definitions: PlanCustomFieldDefinition[];
  units: PlanUnitOfMeasure[];
  errors: string[] | undefined;
  disabled: boolean;
  onSource: (property: PanelFieldsProperty | null) => void;
  onEdit: (
    patch: Partial<Pick<FieldsDraftEntry, "mode" | "translations">>
  ) => void;
}) {
  const itemField =
    entry.target.kind === "item"
      ? standardField(entry.target.field)
      : undefined;
  const carbon = targetLabel(entry.target, definitions);
  return (
    <FieldRow
      source={
        <SourceSelect
          value={`${SOURCE_PROPERTY}${entry.onshapePropertyId}`}
          label={`${carbon}: source`}
          groups={[
            {
              options: [
                {
                  value: SOURCE_NONE,
                  label: "Not mapped",
                  helper: "Removes this row"
                }
              ]
            },
            {
              label: "Onshape property",
              options: propertyOptions(
                candidates,
                entry,
                mappingOf,
                definitions
              )
            }
          ]}
          disabled={disabled}
          onChange={(value) => {
            if (value === SOURCE_NONE) {
              onSource(null);
              return;
            }
            const chosen = candidates.find(
              (c) => c.propertyId === value.slice(SOURCE_PROPERTY.length)
            );
            if (chosen) onSource(chosen);
          }}
        />
      }
      carbon={carbon}
      control={
        <ModeSelect
          mode={entry.mode}
          label={`${carbon}: when Onshape writes it`}
          disabled={disabled}
          cascades={itemField?.cascades}
          onChange={(mode) => onEdit({ mode })}
        />
      }
      action={
        itemField?.kind === "list" ? (
          <ValuesButton
            entry={entry}
            property={property}
            field={itemField}
            units={units}
            disabled={disabled}
            onEdit={onEdit}
          />
        ) : null
      }
      notes={rowErrors(errors)}
    />
  );
}

function AddMappingRow({
  properties,
  mappedFrom,
  definitions,
  disabled,
  onAdd,
  onCancel
}: {
  properties: PanelFieldsProperty[];
  mappedFrom: Map<string, FieldsDraftEntry>;
  definitions: PlanCustomFieldDefinition[];
  disabled: boolean;
  onAdd: (property: PanelFieldsProperty, selection: string) => void;
  onCancel: () => void;
}) {
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const property = properties.find((entry) => entry.propertyId === propertyId);
  const allowed = property ? mappableTypesFor(property.valueType) : [];
  const customOptions = property
    ? definitions.filter((definition) =>
        allowed.includes(definition.dataTypeId)
      )
    : [];
  const itemOptions = property
    ? STANDARD_FIELDS.filter(
        (field) =>
          !ITEM_FIELD_ROW_FIELDS.has(field.id) &&
          field.valueTypes.includes(property.valueType)
      )
    : [];
  // A field another property holds stays listed, disabled, so the clash shows before the save.
  const targetOption = (key: string, label: string) => {
    const holder = mappedFrom.get(key)?.onshapeName ?? null;
    return {
      value: key,
      label,
      disabled: holder !== null,
      helper: holder ? `Mapped from ${holder}` : undefined
    };
  };
  const neededTypes = allowed
    .map((dataTypeId) => CUSTOM_FIELD_TYPE_LABELS[dataTypeId])
    .filter(Boolean)
    .join(" or ");
  const noTarget =
    !!property && itemOptions.length === 0 && customOptions.length === 0;
  return (
    <FieldRow
      source={
        <SourceSelect
          value={propertyId ?? undefined}
          placeholder="Onshape property"
          label="Onshape property"
          groups={[
            {
              options: properties.map((entry) => ({
                value: entry.propertyId,
                label: entry.name,
                helper: VALUE_TYPE_LABEL[entry.valueType] ?? entry.valueType
              }))
            }
          ]}
          disabled={disabled}
          onChange={setPropertyId}
        />
      }
      carbon={
        <SourceSelect
          // Remounts on a new property, so no stale field stays picked.
          key={propertyId ?? ""}
          value={undefined}
          placeholder="Carbon field"
          label="Carbon field"
          groups={[
            {
              label: "Item fields",
              options: itemOptions.map((field) =>
                targetOption(
                  targetKey({ kind: "item", field: field.id }),
                  field.label
                )
              )
            },
            {
              label: "Custom fields",
              options: customOptions.map((definition) =>
                targetOption(
                  targetKey({ kind: "customField", fieldId: definition.id }),
                  definition.name
                )
              )
            }
          ]}
          disabled={disabled || !property || noTarget}
          onChange={(value) => property && onAdd(property, value)}
        />
      }
      action={
        <IconButton
          aria-label="Cancel the new mapping"
          icon={<LuX />}
          variant="ghost"
          size="sm"
          onClick={onCancel}
        />
      }
      notes={
        noTarget && property ? (
          <p className="text-xs text-muted-foreground">
            No Carbon field takes a {property.valueType} value
            {neededTypes
              ? `. Add a ${neededTypes} part custom field in Carbon to map it.`
              : "."}
          </p>
        ) : null
      }
    />
  );
}

type ValuesDraftRow = {
  onshape: string;
  /** A Carbon value, null for "No value", or TRANSLATION_UNSET for no row. */
  carbon: string | null;
  /** One of the Onshape list's own options. */
  fixed: boolean;
};

// Each known Onshape option is a fixed row; one left "Not mapped" gets no
// translation, so the review flags it. Typed rows cover values the options lack.
function ValuesModal({
  title,
  field,
  options,
  translations,
  units,
  fallback,
  onApply,
  open,
  onClose
}: {
  title: string;
  field: StandardField;
  options: string[] | null;
  translations: ValueTranslation[];
  units: PlanUnitOfMeasure[];
  fallback?: { options: SelectOption[]; value: string };
  onApply: (translations: ValueTranslation[], fallback?: string) => void;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => (isOpen ? undefined : onClose())}
    >
      <ModalContent size="medium" aria-describedby={undefined}>
        <ValuesBody
          title={title}
          field={field}
          options={options}
          translations={translations}
          units={units}
          fallback={fallback}
          onApply={onApply}
          onClose={onClose}
        />
      </ModalContent>
    </Modal>
  );
}

function ValuesBody({
  title,
  field,
  options,
  translations,
  units,
  fallback,
  onApply,
  onClose
}: {
  title: string;
  field: StandardField;
  options: string[] | null;
  translations: ValueTranslation[];
  units: PlanUnitOfMeasure[];
  fallback?: { options: SelectOption[]; value: string };
  onApply: (translations: ValueTranslation[], fallback?: string) => void;
  onClose: () => void;
}) {
  const [fallbackValue, setFallbackValue] = useState(fallback?.value);
  const [repeated, setRepeated] = useState<number[]>([]);
  const [rows, setRows] = useState<ValuesDraftRow[]>(() => [
    ...(options ?? []).map((option) => {
      const saved = translations.find((row) => sameText(row.onshape, option));
      return {
        onshape: option,
        carbon: saved ? saved.carbon : TRANSLATION_UNSET,
        fixed: true
      };
    }),
    ...translations
      .filter(
        (row) =>
          !(options ?? []).some((option) => sameText(option, row.onshape))
      )
      .map((row) => ({ ...row, fixed: false }))
  ]);
  const values = standardFieldValues(field, units);
  const unitName = new Map(units.map((unit) => [unit.code, unit.name]));
  const isUnit = field.id === "unitOfMeasureCode";
  const update = (index: number, patch: Partial<ValuesDraftRow>) => {
    setRepeated([]);
    setRows((current) =>
      current.map((row, at) => (at === index ? { ...row, ...patch } : row))
    );
  };
  const apply = () => {
    // The save refuses two rows for one value; stop it here, on the row.
    const repeats = repeatedTranslationRows(rows);
    if (repeats.length > 0) {
      setRepeated(repeats);
      return;
    }
    onApply(
      rows
        .filter(
          (row) => row.carbon !== TRANSLATION_UNSET && row.onshape.trim() !== ""
        )
        .map((row) => ({ onshape: row.onshape.trim(), carbon: row.carbon })),
      fallbackValue
    );
  };
  const unsetHelper = fallback
    ? "Uses the default, with a review warning"
    : "Not written, with a review warning";
  const noValueHelper = fallback ? "Uses the default" : "Not written";
  const valueOptions: ComboboxOption[] = values.map((value) => ({
    value,
    label: unitName.get(value) ? `${value} · ${unitName.get(value)}` : value
  }));
  // A unit option with no row still lands on the unit its code or name matches;
  // the row shows that unit muted, marked "(matched)".
  const optionsFor = (row: ValuesDraftRow): ComboboxOption[] => {
    const match = isUnit ? matchingUnit(row.onshape, units) : null;
    return [
      ...(row.fixed
        ? [
            match
              ? {
                  value: TRANSLATION_UNSET,
                  label: (
                    <span className="text-muted-foreground">
                      {`${match.unit.code} · ${match.unit.name} (matched)`}
                    </span>
                  ),
                  helper: `By unit ${match.by}`
                }
              : {
                  value: TRANSLATION_UNSET,
                  label: "Not mapped",
                  helper: unsetHelper
                }
          ]
        : []),
      { value: TRANSLATION_NO_VALUE, label: "No value", helper: noValueHelper },
      ...valueOptions
    ];
  };
  return (
    <>
      <ModalHeader>
        <ModalTitle>{title}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <div className="flex w-full flex-col gap-3">
          <div className="flex w-full flex-col gap-1">
            <div
              className={cn(
                VALUES_ROW_GRID,
                "px-3 text-xs font-medium text-muted-foreground"
              )}
            >
              <span className="px-1">Onshape value</span>
              <span />
              <span>Carbon value</span>
              <span />
            </div>
            <ul className="flex w-full flex-col divide-y divide-border rounded-lg border border-border">
              {rows.map((row, index) => (
                // Rows have no id of their own; their order is stable while editing.
                <li key={index} className={cn(VALUES_ROW_GRID, "px-3 py-1.5")}>
                  {row.fixed ? (
                    <SourceText>{row.onshape}</SourceText>
                  ) : (
                    <Input
                      size="sm"
                      value={row.onshape}
                      placeholder="Onshape value"
                      aria-label={`Onshape value ${index + 1}`}
                      onChange={(event) =>
                        update(index, { onshape: event.target.value })
                      }
                    />
                  )}
                  <LuArrowRight
                    aria-hidden
                    className="size-3.5 justify-self-center text-muted-foreground"
                  />
                  <Combobox
                    size="sm"
                    className={`min-w-[160px] ${PANEL_CONTROL}`}
                    value={
                      row.carbon === TRANSLATION_UNSET
                        ? TRANSLATION_UNSET
                        : (row.carbon ?? TRANSLATION_NO_VALUE)
                    }
                    options={optionsFor(row)}
                    aria-label={`Carbon value for ${row.onshape || "this row"}`}
                    onChange={(value) => {
                      if (!value) return;
                      update(index, {
                        carbon: value === TRANSLATION_NO_VALUE ? null : value
                      });
                    }}
                  />
                  <div className="flex size-8 items-center justify-center">
                    {row.fixed ? null : (
                      <IconButton
                        aria-label={`Remove ${row.onshape || "row"}`}
                        icon={<LuTrash />}
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setRows((current) =>
                            current.filter((_, at) => at !== index)
                          )
                        }
                      />
                    )}
                  </div>
                  {repeated.includes(index) ? (
                    <span className="col-span-full px-1 text-xs text-destructive">
                      "{row.onshape.trim()}" is already listed above
                    </span>
                  ) : null}
                </li>
              ))}
              {fallback ? (
                <li className={cn(VALUES_ROW_GRID, "px-3 py-1.5")}>
                  <span className="px-1 text-sm text-muted-foreground">
                    No Onshape value or unmapped value: new items get
                  </span>
                  <LuArrowRight
                    aria-hidden
                    className="size-3.5 justify-self-center text-muted-foreground"
                  />
                  <DefaultValueSelect
                    options={fallback.options}
                    value={fallbackValue ?? fallback.value}
                    label="Value a new item gets when Onshape gives none or an unmapped one"
                    disabled={false}
                    onChange={setFallbackValue}
                  />
                  <span />
                </li>
              ) : null}
            </ul>
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="self-start"
            leftIcon={<LuPlus />}
            onClick={() =>
              setRows((current) => [
                ...current,
                { onshape: "", carbon: null, fixed: false }
              ])
            }
          >
            Add value
          </Button>
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={apply}>Apply</Button>
      </ModalFooter>
    </>
  );
}

// The Carbon value column is wider: a unit reads "FOOT · Foot (matched)".
const VALUES_ROW_GRID =
  "grid w-full grid-cols-[minmax(0,2fr)_16px_minmax(0,3fr)_32px] items-center gap-x-2";

type ReviewSectionProps<R extends ReviewState> = {
  review: R;
  onCancel: () => void;
  onApply: () => void;
  onReplan: () => void;
  onEditItem: (key: string, patch: Partial<ItemFieldSnapshot>) => void;
  replanning: boolean;
  /** Names where the push lands on its button. */
  pushTarget: string;
};

// -bottom-4 cancels the body's p-4: sticky pins to the scrollport inset by its
// padding, so bottom-0 leaves a strip below the bar where rows scroll past.
function PanelActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky -bottom-4 -mx-4 mt-1 w-[calc(100%+--spacing(8))] border-t border-border bg-card px-4 py-2">
      {children}
    </div>
  );
}

function ReviewActionBar({
  review,
  replanning,
  pushTarget,
  onApply,
  onCancel
}: {
  review: ReviewState;
  replanning: boolean;
  pushTarget: string;
  onApply: () => void;
  onCancel: () => void;
}) {
  const count = applyCount(review);
  const repush = count === 0 && canRepushRelease(review);
  return (
    <PanelActionBar>
      <HStack spacing={2} className="w-full">
        <Button
          variant="secondary"
          onClick={onCancel}
          isDisabled={review.applying || replanning}
        >
          Cancel
        </Button>
        <Button
          className="min-w-0 flex-1"
          onClick={onApply}
          isDisabled={
            review.applying || review.expired || (count === 0 && !repush)
          }
          isLoading={review.applying || replanning}
        >
          <span className="truncate">
            {repush
              ? `Re-push to ${pushTarget}`
              : count === 0
                ? "Nothing to push"
                : `Push ${count} to ${pushTarget}`}
          </span>
        </Button>
      </HStack>
    </PanelActionBar>
  );
}

function ReviewError({
  review,
  replanning,
  onReplan
}: {
  review: ReviewState;
  replanning: boolean;
  onReplan: () => void;
}) {
  if (!review.error) return null;
  return (
    <Alert variant="destructive">
      <LuTriangleAlert />
      <AlertTitle>Couldn't push</AlertTitle>
      <AlertDescription>{review.error}</AlertDescription>
      {review.expired ? (
        <HStack className="mt-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={onReplan}
            isDisabled={replanning}
            isLoading={replanning}
          >
            Review again
          </Button>
        </HStack>
      ) : null}
    </Alert>
  );
}

// Cancel sits beside the push in the action bar, as in Carbon's modals.
function ReviewHeader() {
  return <span className="w-full text-sm font-medium">Review → Carbon</span>;
}

function ReviewSummary({ counts }: { counts: Array<[number, string]> }) {
  const parts = counts
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`);
  return (
    <p className="w-full text-sm">
      {parts.length > 0 ? parts.join(" · ") : "Nothing to change"}
    </p>
  );
}

// The selects' seed: what an "everyPush" mapping sets, else the item's current
// values, else the create proposal. Null for a row with no item.
function fieldBaseline(row: {
  proposed?: ProposedItem | null;
  current?: ItemFieldSnapshot | null;
  target?: ItemFieldSnapshot;
}): ItemFieldSnapshot | null {
  if (row.target) return row.target;
  if (row.current) return row.current;
  if (row.proposed) {
    return {
      replenishmentSystem: row.proposed.replenishmentSystem,
      defaultMethodType: row.proposed.defaultMethodType,
      itemTrackingType: row.proposed.itemTrackingType
    };
  }
  return null;
}

const TEXT_FIELD_LABEL: Record<OwnedFieldChange["field"], string> = {
  name: "short description",
  description: "long description"
};

function textChangeLine(changes: OwnedFieldChange[]): string {
  return changes
    .map(
      (change) =>
        `${TEXT_FIELD_LABEL[change.field]}: ${change.from ?? "—"} → ${change.to ?? "—"}`
    )
    .join(" · ");
}

function TextChanges({ changes }: { changes: OwnedFieldChange[] | undefined }) {
  if (!changes?.length) return null;
  const line = textChangeLine(changes);
  return (
    <p className="mt-1 truncate text-xs text-muted-foreground" title={line}>
      {line}
    </p>
  );
}

type MappedFieldLine = { key: string; text: string; tone: "muted" | "warn" };

/** What a push writes from Onshape's properties onto a row's item, and what it can't. */
function mappedFieldLines(
  isCreate: boolean,
  row: MappedRowPlan
): MappedFieldLine[] {
  const lines: MappedFieldLine[] = [];
  if (isCreate) {
    for (const field of row.itemFields ?? []) {
      lines.push({
        key: `item:${field.field}`,
        text: mappedValueText(field),
        tone: "muted"
      });
    }
  } else {
    for (const change of row.itemFieldChanges ?? []) {
      lines.push({
        key: `change:${change.field}`,
        text: itemFieldChangeText(change),
        tone: "muted"
      });
    }
  }
  for (const field of row.customFields ?? []) {
    lines.push({
      key: `custom:${field.fieldId}`,
      text: isCreate
        ? `${field.name}: ${customFieldDisplayValue(field)} · from Onshape "${field.onshapeName}"`
        : customFieldChangeText(field),
      tone: "muted"
    });
  }
  if (!isCreate) {
    for (const kept of row.keptDifferences ?? []) {
      lines.push({
        key: `kept:${kept.label}`,
        text: keptDifferenceText(kept),
        tone: "muted"
      });
    }
  }
  // A value the push cannot write is reported and skipped.
  for (const problem of row.mappedFieldProblems ?? []) {
    lines.push({ key: `problem:${problem}`, text: problem, tone: "warn" });
  }
  return lines;
}

function RowMappedFields({
  isCreate,
  row
}: {
  isCreate: boolean;
  row: MappedRowPlan;
}) {
  const lines = mappedFieldLines(isCreate, row);
  if (lines.length === 0) return null;
  return (
    <div className="mt-1 w-full">
      {lines.map((line) => (
        <p
          key={line.key}
          className={cn(
            "w-full text-xs",
            line.tone === "warn"
              ? "text-amber-600 dark:text-amber-400"
              : "truncate text-muted-foreground"
          )}
          title={line.text}
        >
          {line.text}
        </p>
      ))}
    </div>
  );
}

// An "update" with nothing listed re-exports the model and changes no field.
function rowHasDetails(row: PartPlanRow): boolean {
  return (
    row.changes.length > 0 ||
    (row.itemFieldChanges?.length ?? 0) > 0 ||
    (row.customFields?.length ?? 0) > 0 ||
    (row.keptDifferences?.length ?? 0) > 0 ||
    (row.mappedFieldProblems?.length ?? 0) > 0
  );
}

function CarbonOnlyNote() {
  return (
    <p className="w-full text-xs text-muted-foreground">{CARBON_ONLY_NOTE}</p>
  );
}

function PartPlanBadge({ row }: { row: PartPlanRow }) {
  switch (row.action) {
    case "released":
      return (
        <Status color="purple" disableTooltip>
          Released
        </Status>
      );
    case "create":
      return (
        <Status color="blue" disableTooltip>
          Create
        </Status>
      );
    case "adopt":
      return (
        <Status color="red" disableTooltip>
          Conflict
        </Status>
      );
    case "update":
      return (
        <Status color="green" disableTooltip>
          Update
        </Status>
      );
    case "unchanged":
      return (
        <Status color="gray" disableTooltip>
          Up to date
        </Status>
      );
    case "skip-no-part-number":
      return (
        <Status color="gray" disableTooltip>
          Skipped
        </Status>
      );
  }
}

function PartReviewSection({
  review,
  onCancel,
  onApply,
  onReplan,
  onEditItem,
  replanning,
  pushTarget
}: ReviewSectionProps<PartReview>) {
  const { plan } = review;
  const busy = review.applying || replanning;
  const count = (action: PartPlanRow["action"]) =>
    plan.rows.filter((row) => row.action === action).length;
  const conflicts = plan.rows.filter((row) => row.action === "adopt");

  return (
    <VStack spacing={2} className="w-full">
      <ReviewHeader />
      <ReviewError
        review={review}
        replanning={replanning}
        onReplan={onReplan}
      />

      {plan.rows.length === 0 ? (
        <PanelEmpty>None of the selected parts are in this element</PanelEmpty>
      ) : (
        <>
          <ReviewSummary
            counts={[
              [count("create"), "created"],
              [count("adopt"), "linked"],
              [count("update"), "updated"],
              [count("unchanged"), "up to date"],
              [count("released"), "released"],
              [count("skip-no-part-number"), "skipped"]
            ]}
          />

          {conflicts.length > 0 ? (
            <CappedWarningList
              variant="destructive"
              title={(n) =>
                n === 1
                  ? "1 part matches an existing Carbon item"
                  : `${n} parts match existing Carbon items`
              }
              description="Same part number. Pushing links them; renumber any that are different parts."
              lines={conflicts.map(
                (row) =>
                  `${row.partNumber} · ${row.item?.name ?? row.name} in Carbon`
              )}
            />
          ) : null}

          {count("skip-no-part-number") > 0 ? (
            <Alert variant="warning">
              <LuTriangleAlert />
              <AlertTitle>
                {count("skip-no-part-number") === 1
                  ? "1 part has no part number"
                  : `${count("skip-no-part-number")} parts have no part number`}
              </AlertTitle>
              <AlertDescription>
                Set a part number in Onshape, then review again.
              </AlertDescription>
            </Alert>
          ) : null}

          <ul className="w-full divide-y divide-border rounded-md border border-border">
            {plan.rows.map((row) => (
              <li key={row.partId} className="bg-card px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm" title={row.name}>
                      {row.name}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {row.partNumber ?? "No part number"}
                      {row.revision ? ` · Rev ${row.revision}` : ""}
                    </p>
                  </div>
                  <div className="shrink-0">
                    <PartPlanBadge row={row} />
                  </div>
                </div>
                {row.action === "update" || row.action === "adopt" ? (
                  <TextChanges changes={row.changes} />
                ) : null}
                {(() => {
                  const baseline = fieldBaseline(row);
                  return baseline ? (
                    <ItemFieldSelects
                      baseline={baseline}
                      existing={!!row.current}
                      edit={review.edits[row.partId]}
                      disabled={busy}
                      onChange={(patch) => onEditItem(row.partId, patch)}
                    />
                  ) : null;
                })()}
                {row.action === "update" && !rowHasDetails(row) ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Only the model is exported again.
                  </p>
                ) : null}
                {row.action === "released" ? (
                  <ReleasedNote revision={row.item?.revision} />
                ) : null}
                {row.action !== "skip-no-part-number" ? (
                  <RowMappedFields
                    isCreate={row.action === "create"}
                    row={row}
                  />
                ) : null}
              </li>
            ))}
          </ul>

          <CarbonOnlyNote />
          <ReviewActionBar
            review={review}
            replanning={replanning}
            pushTarget={pushTarget}
            onApply={onApply}
            onCancel={onCancel}
          />
        </>
      )}
    </VStack>
  );
}

function AssemblyReviewSection({
  review,
  onCancel,
  onApply,
  onReplan,
  onEditItem,
  onSetAssets,
  onKeepDuplicate,
  replanning,
  pushTarget
}: ReviewSectionProps<AssemblyReview> & {
  onSetAssets: (kind: AssetKind, partNumbers: string[], on: boolean) => void;
  onKeepDuplicate: (lineId: string, kept: boolean) => void;
}) {
  const { plan } = review;
  const busy = review.applying || replanning;
  const offers = assetOffers(plan, review.excluded);
  const [changedOnly, setChangedOnly] = useState(false);
  const skippedDrawings = (plan.skippedDrawings ?? []).map(skippedDrawingText);
  const fileWarnings = plan.fileWarnings ?? [];

  const conflicts = [
    ...(plan.root.conflict
      ? [`${plan.root.partNumber} · ${plan.root.name ?? "this assembly"}`]
      : []),
    ...plan.items
      .filter((item) => item.conflict)
      .map((item) =>
        item.name ? `${item.partNumber} · ${item.name}` : item.partNumber
      )
  ];

  const removing = new Set(
    [...removedDuplicates(review).values()].flatMap((lines) =>
      lines.map((line) => line.lineId as string)
    )
  );
  const described = plan.methods.map((method) =>
    describeMethod(method, review.excluded, removing)
  );
  const wontWrite = [
    ...described.filter((d) => d.tone === "warning").map((d) => d.text),
    ...plan.skipped
  ];
  const drafts = plan.methods.filter(
    (_, index) => described[index]?.tone === "notice"
  );
  const newDrafts = drafts.filter(
    (method) => method.reusedDraftVersion == null
  ).length;
  // A hand-added line for a part Onshape lists is taken over (quantity follows
  // Onshape; operation and scrap stay). Others, and an excluded part's, stay.
  const writtenMethods = plan.methods.filter(
    (method) =>
      method.status !== "missing" &&
      !review.excluded.has(method.parentPartNumber)
  );
  const takenOver = writtenMethods.flatMap((method) =>
    method.takesOver
      .filter((line) => !review.excluded.has(line.readableId))
      .map(
        (line) =>
          `${method.parentPartNumber}: ${line.readableId} ×${line.quantity}` +
          (line.quantity === line.onshapeQuantity
            ? ", quantity unchanged"
            : ` → ×${line.onshapeQuantity}`)
      )
  );
  const bomChanges = writtenMethods.map((method) => ({
    parent: method.parentPartNumber,
    isNew: method.status === "new",
    changes: methodBomChanges(method, review.excluded)
  }));
  const removedLines = bomChanges.flatMap(({ parent, changes }) =>
    changes.removed.map(
      (line) => `${parent}: ${line.readableId} ×${line.quantity}`
    )
  );
  const changedLines = bomChanges.flatMap(({ parent, isNew, changes }) => [
    ...changes.quantities.map(
      (line) => `${parent}: ${line.partNumber} ×${line.from} → ×${line.to}`
    ),
    // Every line of a new method is an addition; its rows show them.
    ...(isNew
      ? []
      : changes.added.map(
          (line) => `${parent}: adds ${line.partNumber} ×${line.quantity}`
        ))
  ]);
  const files = assetCounts(review);
  const exported = [
    files.models > 0 ? plural(files.models, "STEP model") : null,
    files.drawings > 0 ? plural(files.drawings, "drawing") : null
  ]
    .filter(Boolean)
    .join(" and ");
  const textChanges = [
    ...(plan.root.changes?.length && !review.excluded.has(plan.root.partNumber)
      ? [`${plan.root.partNumber}: ${textChangeLine(plan.root.changes)}`]
      : []),
    ...plan.items
      .filter(
        (item) => item.changes?.length && !review.excluded.has(item.partNumber)
      )
      .map(
        (item) => `${item.partNumber}: ${textChangeLine(item.changes ?? [])}`
      )
  ];
  const buyOrMake = replenishmentMismatches(
    plan,
    review.edits,
    review.excluded
  );
  // A repeated line is offered for removal only while the push writes the part.
  const duplicateRows = [...offeredDuplicates(review).entries()].flatMap(
    ([parent, lines]) => lines.map((line) => ({ parent, line }))
  );
  const offeredIds = new Set(duplicateRows.map(({ line }) => line.lineId));
  const keptManual = writtenMethods.flatMap((method) =>
    [
      ...method.keeps,
      ...method.takesOver.filter((line) =>
        review.excluded.has(line.readableId)
      ),
      ...(method.duplicates ?? []).filter(
        (line) => !offeredIds.has(line.lineId)
      )
    ].map(
      (line) =>
        `${method.parentPartNumber}: ${line.readableId} ×${line.quantity}`
    )
  );

  return (
    <VStack spacing={2} className="w-full">
      <ReviewHeader />
      <ReviewError
        review={review}
        replanning={replanning}
        onReplan={onReplan}
      />

      {conflicts.length > 0 ? (
        <CappedWarningList
          variant="destructive"
          title={(n) =>
            n === 1
              ? "1 part matches an existing Carbon item"
              : `${n} parts match existing Carbon items`
          }
          description="Same part number. The push uses them in the BOM; renumber any that are different parts."
          lines={conflicts}
        />
      ) : null}
      {wontWrite.length > 0 ? (
        <CappedWarningList
          title={(n) =>
            n === 1
              ? "1 thing won't be written"
              : `${n} things won't be written`
          }
          lines={wontWrite}
        />
      ) : null}
      {drafts.length > 0 ? (
        <Alert variant="info">
          <LuInfo />
          <AlertTitle>
            {newDrafts === drafts.length
              ? drafts.length === 1
                ? "1 released method gets a new Draft version"
                : `${drafts.length} released methods get new Draft versions`
              : newDrafts === 0
                ? drafts.length === 1
                  ? "1 released method is written into its Draft version"
                  : `${drafts.length} released methods are written into their Draft versions`
                : `${drafts.length} released methods are written into Draft versions, ${newDrafts} of them new`}
          </AlertTitle>
          <AlertDescription>
            Nothing live changes until someone releases them in Carbon.
          </AlertDescription>
        </Alert>
      ) : null}

      {buyOrMake.length > 0 ? (
        <CappedWarningList
          title={(n) =>
            n === 1
              ? "1 item's Buy or Make doesn't match Onshape"
              : `${n} items' Buy or Make doesn't match Onshape`
          }
          description="Pushed as shown. Change it below or in Onshape."
          lines={buyOrMake}
        />
      ) : null}

      {textChanges.length > 0 ? (
        <CappedWarningList
          title={(n) =>
            n === 1
              ? "1 item takes Onshape's short and long descriptions"
              : `${n} items take Onshape's short and long descriptions`
          }
          description="Their descriptions are set to Update on every push."
          lines={textChanges}
        />
      ) : null}

      {removedLines.length > 0 ? (
        <CappedWarningList
          title={(n) =>
            n === 1
              ? "1 BOM line will be removed"
              : `${n} BOM lines will be removed`
          }
          description="An earlier push wrote these, and this push doesn't."
          lines={removedLines}
        />
      ) : null}

      {changedLines.length > 0 ? (
        <MutedList
          title={
            changedLines.length === 1
              ? "1 BOM line changes"
              : `${changedLines.length} BOM lines change`
          }
          lines={changedLines}
        />
      ) : null}

      {takenOver.length > 0 ? (
        <CappedWarningList
          title={(n) =>
            n === 1
              ? "1 line added by hand in Carbon will follow Onshape"
              : `${n} lines added by hand in Carbon will follow Onshape`
          }
          description="Quantity follows Onshape; operation and scrap stay."
          lines={takenOver}
        />
      ) : null}

      {duplicateRows.length > 0 ? (
        <DuplicateLinesList
          rows={duplicateRows}
          kept={review.keptDuplicates}
          disabled={busy}
          onKeep={onKeepDuplicate}
        />
      ) : null}

      {keptManual.length > 0 ? (
        <CappedWarningList
          title={(n) =>
            n === 1
              ? "1 line added by hand in Carbon stays"
              : `${n} lines added by hand in Carbon stay`
          }
          description="Not in Onshape's BOM, so these BOMs won't match it."
          lines={keptManual}
        />
      ) : null}

      {plan.depth === "top" && plan.deeper ? (
        <Alert variant="info">
          <LuInfo />
          <AlertTitle>
            {plan.deeper.partCount > 0
              ? `This level only — ${plan.deeper.partCount} parts below are not in this push`
              : "This level only"}
          </AlertTitle>
          {plan.deeper.subAssemblies.length > 0 ? (
            <AlertDescription>
              Not included: {plan.deeper.subAssemblies.join(", ")}
            </AlertDescription>
          ) : null}
        </Alert>
      ) : null}

      {fileWarnings.length > 0 ? (
        <CappedWarningList
          title={() => "Not every Onshape file was read"}
          lines={fileWarnings}
        />
      ) : null}

      <ChangedOnlyFilter
        hasOffers={offers.model.length > 0 || offers.drawing.length > 0}
        changedOnly={changedOnly}
        disabled={busy}
        onChangedOnly={setChangedOnly}
      />

      {skippedDrawings.length > 0 ? (
        <MutedList
          title={
            skippedDrawings.length === 1
              ? "1 drawing isn't offered"
              : `${skippedDrawings.length} drawings aren't offered`
          }
          lines={skippedDrawings}
        />
      ) : null}

      <AssemblyReviewTable
        review={review}
        busy={busy}
        changedOnly={changedOnly}
        onEditItem={onEditItem}
        onSetAssets={onSetAssets}
      />

      <CarbonOnlyNote />
      {exported || files.current > 0 ? (
        <p className="w-full text-xs text-muted-foreground">
          {exported ? `Exports ${exported}` : "Exports no picked files"}
          {files.current > 0 ? ` · ${files.current} already current` : ""}
        </p>
      ) : null}
      <ReviewActionBar
        review={review}
        replanning={replanning}
        pushTarget={pushTarget}
        onApply={onApply}
        onCancel={onCancel}
      />
    </VStack>
  );
}

const FILE_STATE_HELP =
  "Current: Carbon already has the file from the document as it is now. Out of date: Carbon has it from before a change. Editing a Part Studio, Variable Studio or Feature Studio makes every model in the document out of date; editing an assembly, only assembly models; editing a drawing, only that drawing.";

/** The changed-only filter, and what "current" and "out of date" mean. */
function ChangedOnlyFilter({
  hasOffers,
  changedOnly,
  disabled,
  onChangedOnly
}: {
  hasOffers: boolean;
  changedOnly: boolean;
  disabled: boolean;
  onChangedOnly: (next: boolean) => void;
}) {
  return (
    <HStack spacing={2} className="w-full justify-end">
      {hasOffers ? (
        <Tooltip>
          <TooltipTrigger
            className="shrink-0 text-muted-foreground hover:text-foreground"
            aria-label="What current and out of date mean"
          >
            <LuInfo className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">
            {FILE_STATE_HELP}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
        <Checkbox
          checked={changedOnly}
          disabled={disabled}
          onCheckedChange={(next) => onChangedOnly(next === true)}
        />
        Changed only
      </label>
    </HStack>
  );
}

type ReviewRowPlan = AssemblyPlan["root"] | AssemblyPlan["items"][number];

// A long review opens on its modules; a short one shows every row.
const COLLAPSE_ABOVE_ROWS = 30;

// Narrower, the columns crowd the part number: rows stack, as in the BOM list.
const REVIEW_TABLE_MIN_WIDTH = 880;

// Indent per tree level, as the BOM list indents; deeper levels stay at the last step.
const REVIEW_INDENT_PX = 14;
const REVIEW_INDENT_MAX_DEPTH = 5;

// The items table's header and cells, in the panel's padding. The Table
// primitive drops the right padding of a cell holding a checkbox; these keep it.
const REVIEW_TH =
  "h-10 whitespace-nowrap bg-card px-3 py-0 text-sm font-medium text-foreground/80 [&:has([role=checkbox])]:pr-3";
const REVIEW_TD =
  "h-auto whitespace-nowrap px-3 py-2 text-sm [&:has([role=checkbox])]:pr-3";

/** An element's width, read before the first paint and again on every resize. */
function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** The assembly review as Onshape's tree; stacked when the panel is narrow. */
function AssemblyReviewTable({
  review,
  busy,
  changedOnly,
  onEditItem,
  onSetAssets
}: {
  review: AssemblyReview;
  busy: boolean;
  changedOnly: boolean;
  onEditItem: ReviewSectionProps<AssemblyReview>["onEditItem"];
  onSetAssets: (kind: AssetKind, partNumbers: string[], on: boolean) => void;
}) {
  const { plan } = review;
  const tree = useMemo(() => assemblyReviewTree(plan), [plan]);
  const rowByPart = useMemo(
    () =>
      new Map<string, ReviewRowPlan>([
        [plan.root.partNumber, plan.root],
        ...plan.items.map((item) => [item.partNumber, item] as const)
      ]),
    [plan]
  );
  const [containerRef, width] = useElementWidth<HTMLDivElement>();
  const stacked = width !== null && width < REVIEW_TABLE_MIN_WIDTH;

  // The rows the user opened or closed against the default.
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const collapseByDefault = tree.length > COLLAPSE_ABOVE_ROWS;
  const isOpen = (row: ReviewTreeRow) =>
    row.depth === 0
      ? !toggled.has(row.key)
      : collapseByDefault === toggled.has(row.key);
  const toggle = (key: string) =>
    setToggled((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const offers = assetOffers(plan, review.excluded);
  const changed = useMemo(() => changedPartNumbers(review), [review]);
  const rows = changedOnly
    ? rowsWithAncestors(tree, (row) => changed.has(row.partNumber))
    : visibleReviewRows(
        tree,
        new Set(tree.filter(isOpen).map((row) => row.key))
      );

  const modelPick = (
    <ColumnPick
      label="STEP"
      what="STEP model"
      offered={offers.model}
      picked={review.modelRows}
      disabled={busy}
      onPick={(on) => onSetAssets("model", offers.model, on)}
    />
  );
  const drawingPick = (
    <ColumnPick
      label="Drawings"
      what="drawing"
      offered={offers.drawing}
      picked={review.drawingRows}
      disabled={busy}
      onPick={(on) => onSetAssets("drawing", offers.drawing, on)}
    />
  );
  const renderRow = (row: ReviewTreeRow) => {
    const item = rowByPart.get(row.partNumber);
    if (!item) return null;
    return (
      <AssemblyReviewRow
        key={row.key}
        stacked={stacked}
        row={row}
        item={item}
        isRoot={row.depth === 0}
        open={changedOnly || isOpen(row)}
        canToggle={!changedOnly && row.childKeys.length > 0}
        groupPartNumbers={
          row.depth > 0 && row.childKeys.length > 0
            ? subtreePartNumbers(tree, row.key)
            : null
        }
        offers={offers}
        review={review}
        busy={busy}
        onToggle={() => toggle(row.key)}
        onEditItem={onEditItem}
        onSetAssets={onSetAssets}
      />
    );
  };

  return (
    <div
      ref={containerRef}
      className="w-full overflow-x-auto rounded-md border border-border"
    >
      {rows.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">
          Nothing here changes. Untick Changed only to see every part.
        </p>
      ) : stacked ? (
        <>
          <div className="flex h-10 items-center justify-between gap-3 border-b border-border px-3 text-sm font-medium text-foreground/80">
            <span>Part</span>
            <span className="flex items-center gap-4">
              {modelPick}
              {drawingPick}
            </span>
          </div>
          <ul className="divide-y divide-border">{rows.map(renderRow)}</ul>
        </>
      ) : (
        <Table full>
          <Thead>
            <Tr>
              <Th className={cn(REVIEW_TH, "w-full")}>Part</Th>
              <Th className={REVIEW_TH}>Item</Th>
              <Th className={REVIEW_TH}>Settings</Th>
              <Th className={REVIEW_TH}>{modelPick}</Th>
              <Th className={REVIEW_TH}>{drawingPick}</Th>
            </Tr>
          </Thead>
          <Tbody>{rows.map(renderRow)}</Tbody>
        </Table>
      )}
    </div>
  );
}

/** A file column's header: its name, and a checkbox that picks or clears every row. */
function ColumnPick({
  label,
  what,
  offered,
  picked,
  disabled,
  onPick
}: {
  label: string;
  what: string;
  offered: string[];
  picked: ReadonlySet<string>;
  disabled: boolean;
  onPick: (on: boolean) => void;
}) {
  const count = offered.filter((partNumber) => picked.has(partNumber)).length;
  const all = offered.length > 0 && count === offered.length;
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      {offered.length > 0 ? (
        <Checkbox
          aria-label={all ? `Clear every ${what}` : `Pick every ${what}`}
          checked={all ? true : count > 0 ? "indeterminate" : false}
          isIndeterminate={count > 0 && !all}
          disabled={disabled}
          onCheckedChange={() => onPick(!all)}
        />
      ) : null}
      {label}
    </span>
  );
}

type AssemblyReviewRowProps = {
  /** Stacked: a list row with its settings and files under the part. */
  stacked: boolean;
  row: ReviewTreeRow;
  item: ReviewRowPlan;
  isRoot: boolean;
  open: boolean;
  canToggle: boolean;
  /** A sub-assembly: every part number in it, for "Pick all files". */
  groupPartNumbers: string[] | null;
  offers: Record<AssetKind, string[]>;
  review: AssemblyReview;
  busy: boolean;
  onToggle: () => void;
  onEditItem: ReviewSectionProps<AssemblyReview>["onEditItem"];
  onSetAssets: (kind: AssetKind, partNumbers: string[], on: boolean) => void;
};

function AssemblyReviewRow({
  stacked,
  row,
  item,
  isRoot,
  open,
  canToggle,
  groupPartNumbers,
  offers,
  review,
  busy,
  onToggle,
  onEditItem,
  onSetAssets
}: AssemblyReviewRowProps) {
  const baseline = fieldBaseline(item);
  const indent = {
    paddingLeft: `${Math.min(row.depth, REVIEW_INDENT_MAX_DEPTH) * REVIEW_INDENT_PX}px`
  };
  const toggleButton = (
    <ReviewTreeToggle
      partNumber={item.partNumber}
      canToggle={canToggle}
      open={open}
      onToggle={onToggle}
    />
  );
  const pickAll = groupPartNumbers ? (
    <GroupFilesPick
      partNumbers={groupPartNumbers}
      hiddenBelow={open ? null : item.partNumber}
      offers={offers}
      review={review}
      disabled={busy}
      onSetAssets={onSetAssets}
    />
  ) : null;
  const settings = baseline ? (
    <ItemFieldSelects
      className="mt-0"
      baseline={baseline}
      existing={!!item.current}
      edit={review.edits[item.partNumber]}
      disabled={busy}
      onChange={(patch) => onEditItem(item.partNumber, patch)}
    />
  ) : null;
  const model = (
    <ModelCell
      item={item}
      isRoot={isRoot}
      labelled={stacked}
      picked={review.modelRows.has(item.partNumber)}
      disabled={busy}
      onPick={(on) => onSetAssets("model", [item.partNumber], on)}
    />
  );
  const drawings = (
    <DrawingsCell
      item={item}
      labelled={stacked}
      picked={review.drawingRows.has(item.partNumber)}
      disabled={busy}
      onPick={(on) => onSetAssets("drawing", [item.partNumber], on)}
    />
  );

  if (stacked) {
    return (
      <li className="px-3 py-2">
        <div className="flex items-start gap-1.5" style={indent}>
          {toggleButton}
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <ReviewPartText row={row} item={item} isRoot={isRoot} />
              <span className="shrink-0">
                <ReviewItemStatus item={item} />
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {settings}
              {model}
              {drawings}
            </div>
            {pickAll}
          </div>
        </div>
      </li>
    );
  }

  return (
    <Tr className="border-b border-border last:border-0">
      <Td className={cn(REVIEW_TD, "w-full max-w-0")}>
        <div className="flex items-start gap-1.5" style={indent}>
          {toggleButton}
          <div className="min-w-0 flex-1">
            <ReviewPartText row={row} item={item} isRoot={isRoot} />
            {pickAll}
          </div>
        </div>
      </Td>
      <Td className={REVIEW_TD}>
        <ReviewItemStatus item={item} />
      </Td>
      <Td className={REVIEW_TD}>{settings ?? <NoFile />}</Td>
      <Td className={REVIEW_TD}>{model}</Td>
      <Td className={REVIEW_TD}>{drawings}</Td>
    </Tr>
  );
}

function ReviewTreeToggle({
  partNumber,
  canToggle,
  open,
  onToggle
}: {
  partNumber: string;
  canToggle: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  // A spacer keeps leaf rows aligned with the rows that can open.
  if (!canToggle) return <span className="size-3.5 shrink-0" aria-hidden />;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={`${open ? "Collapse" : "Expand"} ${partNumber}`}
      className="mt-[3px] shrink-0 text-muted-foreground transition-transform hover:text-foreground active:scale-[0.96] active:duration-75"
    >
      <LuChevronRight
        className={cn("size-3.5 transition-transform", open && "rotate-90")}
      />
    </button>
  );
}

/** As Carbon writes a revision into an item's id: `P-100.A`; revision 0 adds nothing. */
function readableIdWithRevision(
  partNumber: string,
  revision: string | null | undefined
): string {
  return revision && revision !== "0"
    ? `${partNumber}.${revision}`
    : partNumber;
}

/** The part as the items table shows it: the id, then its name in muted text. */
function ReviewPartText({
  row,
  item,
  isRoot
}: {
  row: ReviewTreeRow;
  item: ReviewRowPlan;
  isRoot: boolean;
}) {
  const id = readableIdWithRevision(item.partNumber, item.revision);
  const details = [
    item.name && item.name !== item.partNumber && item.name !== id
      ? item.name
      : null,
    isRoot ? "This assembly" : null,
    "shownAsUnit" in item && item.shownAsUnit ? "One unit in Onshape" : null
  ].filter(Boolean);
  return (
    <div className="min-w-0">
      <p className="flex min-w-0 items-baseline gap-1.5">
        <span className="truncate font-medium text-foreground">{id}</span>
        {row.quantity !== null && row.quantity !== 1 ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            ×{row.quantity}
          </span>
        ) : null}
      </p>
      {details.length > 0 ? (
        <p className="truncate text-xs text-muted-foreground">
          {details.join(" · ")}
        </p>
      ) : null}
      <RowNotes item={item} />
    </div>
  );
}

/** A sub-assembly's "Pick all files"; once all are picked, it clears them. */
function GroupFilesPick({
  partNumbers,
  hiddenBelow,
  offers,
  review,
  disabled,
  onSetAssets
}: {
  partNumbers: string[];
  /** Collapsed: this row's part number, whose own picks stay on screen. */
  hiddenBelow: string | null;
  offers: Record<AssetKind, string[]>;
  review: AssemblyReview;
  disabled: boolean;
  onSetAssets: (kind: AssetKind, partNumbers: string[], on: boolean) => void;
}) {
  const inGroup = new Set(partNumbers);
  const models = offers.model.filter((partNumber) => inGroup.has(partNumber));
  const drawings = offers.drawing.filter((partNumber) =>
    inGroup.has(partNumber)
  );
  if (models.length + drawings.length === 0) return null;
  const all =
    models.every((partNumber) => review.modelRows.has(partNumber)) &&
    drawings.every((partNumber) => review.drawingRows.has(partNumber));
  const pickedBelow =
    hiddenBelow === null
      ? 0
      : models.filter(
          (partNumber) =>
            partNumber !== hiddenBelow && review.modelRows.has(partNumber)
        ).length +
        drawings.filter(
          (partNumber) =>
            partNumber !== hiddenBelow && review.drawingRows.has(partNumber)
        ).length;
  return (
    <span className="flex items-baseline gap-1.5">
      <Button
        variant="link"
        size="sm"
        className="h-auto p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
        isDisabled={disabled}
        onClick={() => {
          onSetAssets("model", models, !all);
          onSetAssets("drawing", drawings, !all);
        }}
      >
        {all ? "Clear files" : "Pick all files"}
      </Button>
      {pickedBelow > 0 ? (
        <span className="text-xs tabular-nums text-muted-foreground">
          {pickedBelow} picked below
        </span>
      ) : null}
    </span>
  );
}

function NoFile() {
  return <span className="text-xs text-muted-foreground">—</span>;
}

// disableTooltip: a review can run to hundreds of rows.
function ReviewItemStatus({ item }: { item: ReviewRowPlan }) {
  if ("bomOnly" in item && item.bomOnly) {
    return (
      <Status color="gray" tooltip={BOM_ONLY_HELP}>
        BOM only
      </Status>
    );
  }
  if (item.conflict) {
    return (
      <Status
        color="red"
        tooltip="Carbon already has an item with this part number, not linked to this one in Onshape. The push uses that item; renumber it if it is a different part."
      >
        Conflict
      </Status>
    );
  }
  if (item.released) {
    return (
      <Status
        color="purple"
        tooltip={`Released in Onshape as Rev ${item.released.revision}. Its fields change only through a release.`}
      >
        Released
      </Status>
    );
  }
  return item.action === "create" ? (
    <Status color="gray" disableTooltip>
      New
    </Status>
  ) : (
    <Status color="green" disableTooltip>
      In Carbon
    </Status>
  );
}

type FileState = "current" | "out-of-date" | "unchecked" | "exports";

/** A file's state, in the same pill as the item's. */
function FileStateStatus({
  state,
  label
}: {
  state: FileState;
  label?: string;
}) {
  return state === "current" ? (
    <Status color="green" disableTooltip>
      {label ?? "Current"}
    </Status>
  ) : state === "exports" ? (
    <Status color="blue" disableTooltip>
      {label ?? "Exports"}
    </Status>
  ) : state === "unchecked" ? (
    <Status color="gray" disableTooltip>
      {label ?? "Not checked"}
    </Status>
  ) : (
    <Status color="orange" disableTooltip>
      {label ?? "Out of date"}
    </Status>
  );
}

/** A file pick; stacked rows name the file beside the checkbox, as no header does. */
function FilePick({
  label,
  ariaLabel,
  labelled,
  picked,
  disabled,
  onPick,
  children
}: {
  label: ReactNode;
  ariaLabel: string;
  labelled: boolean;
  picked: boolean;
  disabled: boolean;
  onPick: (on: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <Checkbox
        aria-label={ariaLabel}
        checked={picked}
        disabled={disabled}
        onCheckedChange={(next) => onPick(next === true)}
      />
      {labelled ? (
        <span className="text-xs text-muted-foreground">{label}</span>
      ) : null}
      {children}
    </span>
  );
}

function ModelCell({
  item,
  isRoot,
  labelled,
  picked,
  disabled,
  onPick
}: {
  item: ReviewRowPlan;
  isRoot: boolean;
  labelled: boolean;
  picked: boolean;
  disabled: boolean;
  onPick: (on: boolean) => void;
}) {
  // The pushed assembly's own model goes with every push: no pick.
  if (isRoot) {
    if (item.released) return labelled ? null : <NoFile />;
    const current = "modelCurrent" in item && item.modelCurrent === true;
    return (
      <span className="flex items-center gap-1.5 whitespace-nowrap">
        {labelled ? (
          <span className="text-xs text-muted-foreground">STEP</span>
        ) : null}
        <FileStateStatus state={current ? "current" : "exports"} />
      </span>
    );
  }
  const assets = item.assets;
  if (!assets?.model) return labelled ? null : <NoFile />;
  return (
    <FilePick
      label="STEP"
      ariaLabel={`Export the STEP model of ${item.partNumber}`}
      labelled={labelled}
      picked={picked}
      disabled={disabled}
      onPick={onPick}
    >
      {assets.modelCurrent ? (
        <FileStateStatus state="current" />
      ) : assets.modelOutOfDate ? (
        <FileStateStatus state="out-of-date" />
      ) : assets.modelUnchecked ? (
        <FileStateStatus state="unchecked" />
      ) : null}
    </FilePick>
  );
}

function DrawingsCell({
  item,
  labelled,
  picked,
  disabled,
  onPick
}: {
  item: ReviewRowPlan;
  labelled: boolean;
  picked: boolean;
  disabled: boolean;
  onPick: (on: boolean) => void;
}) {
  const drawings = item.assets?.drawings ?? [];
  if (drawings.length === 0) return labelled ? null : <NoFile />;
  const summary = drawingsSummary(drawings);
  return (
    <FilePick
      label={null}
      ariaLabel={`Export the drawings of ${item.partNumber}`}
      labelled={false}
      picked={picked}
      disabled={disabled}
      onPick={onPick}
    >
      <Tooltip>
        <TooltipTrigger className="text-xs tabular-nums text-muted-foreground hover:text-foreground">
          {labelled ? plural(drawings.length, "drawing") : drawings.length}
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">
          {drawings.map((drawing) => (
            <p key={drawing.elementId}>{drawingStateLine(drawing)}</p>
          ))}
        </TooltipContent>
      </Tooltip>
      {summary?.state === "current" ? (
        <FileStateStatus state="current" />
      ) : summary?.state === "out-of-date" ? (
        <FileStateStatus
          state="out-of-date"
          label={
            summary.count === summary.total
              ? undefined
              : `${summary.count} of ${summary.total} out of date`
          }
        />
      ) : summary?.state === "unchecked" ? (
        <FileStateStatus
          state="unchecked"
          label={
            summary.count === summary.total
              ? undefined
              : `${summary.count} of ${summary.total} not checked`
          }
        />
      ) : summary ? (
        <FileStateStatus
          state="exports"
          label={`${summary.count} of ${summary.total} current`}
        />
      ) : null}
    </FilePick>
  );
}

function drawingStateLine(drawing: AssemblyRowDrawing): string {
  if (drawing.current) return `${drawing.name}: current`;
  if (drawing.outOfDate) return `${drawing.name}: out of date`;
  if (drawing.unchecked) return `${drawing.name}: not checked`;
  return `${drawing.name}: not in Carbon`;
}

/** One muted line per kind of detail; the details themselves in a tooltip. */
function RowNotes({ item }: { item: ReviewRowPlan }) {
  const lines = mappedFieldLines(item.action === "create", item);
  const values = lines.filter((line) => line.tone === "muted");
  const problems = lines.filter((line) => line.tone === "warn");
  const descriptions = item.changes?.length
    ? textChangeLine(item.changes)
    : null;
  if (values.length === 0 && problems.length === 0 && !descriptions) {
    return null;
  }
  return (
    <div className="flex min-w-0 flex-wrap gap-x-2">
      {values.length > 0 ? (
        <NoteWithDetails
          text={
            values.length === 1
              ? "1 value from Onshape"
              : `${values.length} values from Onshape`
          }
          lines={values.map((line) => line.text)}
        />
      ) : null}
      {descriptions ? (
        <NoteWithDetails text="Descriptions change" lines={[descriptions]} />
      ) : null}
      {problems.length > 0 ? (
        <NoteWithDetails
          warn
          text={
            problems.length === 1
              ? "1 value can't be written"
              : `${problems.length} values can't be written`
          }
          lines={problems.map((line) => line.text)}
        />
      ) : null}
    </div>
  );
}

function NoteWithDetails({
  text,
  lines,
  warn = false
}: {
  text: string;
  lines: string[];
  warn?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        className={cn(
          "text-xs underline decoration-dotted underline-offset-2",
          warn
            ? "text-amber-600 dark:text-amber-400"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        {text}
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">
        {lines.map((line, index) => (
          // Two values can read the same, so the text is not a key.
          <p key={index}>{line}</p>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

function MutedList({ title, lines }: { title: string; lines: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? lines : lines.slice(0, CAPPED_WARNING_VISIBLE);
  const hidden = lines.length - visible.length;
  return (
    <div className="w-full text-xs text-muted-foreground">
      <p>{title}</p>
      <ul className="list-disc space-y-0.5 pl-4">
        {visible.map((line, index) => (
          // Two drawings can share a name, so the text is not a key.
          <li key={index}>{line}</li>
        ))}
      </ul>
      {hidden > 0 || expanded ? (
        <Button
          variant="link"
          size="sm"
          className="mt-0.5 h-auto p-0 text-xs"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show fewer" : `Show ${hidden} more`}
        </Button>
      ) : null}
    </div>
  );
}

function releaseItemLabel(item: ReleasePlanItem): string {
  switch (item.action) {
    case "revision":
      return `Rev ${item.revision} from Rev ${item.baseRevision ?? "?"}`;
    case "create":
      return "new item";
    case "reuse":
      return `already Rev ${item.revision}`;
    case "drawing":
      return `drawing → ${item.drawingOf?.partNumber ?? item.partNumber}${
        item.drawingOf?.revision ? ` Rev ${item.drawingOf.revision}` : ""
      }`;
    case "drawing-unmatched":
      return item.drawingOf
        ? `drawing → ${item.drawingOf.partNumber}${
            item.drawingOf.revision ? ` Rev ${item.drawingOf.revision}` : ""
          } isn't in Carbon; push its release first`
        : "drawing has no model item";
  }
}

function ReleasePlanBadge({ item }: { item: ReleasePlanItem }) {
  switch (item.action) {
    case "revision":
      return (
        <Status color="blue" disableTooltip>
          New revision
        </Status>
      );
    case "create":
      return (
        <Status color="blue" disableTooltip>
          Create
        </Status>
      );
    case "reuse":
      return (
        <Status color="green" disableTooltip>
          In Carbon
        </Status>
      );
    case "drawing":
    case "drawing-unmatched":
      return (
        <Status color="gray" disableTooltip>
          Drawing
        </Status>
      );
  }
}

function ReleaseReviewSection({
  review,
  onCancel,
  onApply,
  onReplan,
  onEditItem,
  replanning,
  pushTarget
}: ReviewSectionProps<ReleaseReview>) {
  const { plan } = review;
  const busy = review.applying || replanning;
  const count = (action: ReleasePlanItem["action"]) =>
    plan.items.filter((item) => item.action === action).length;
  const childrenCreated = plan.children.filter(
    (child) => child.action === "create"
  ).length;
  const activeCount = plan.items.filter(
    (item) => item.methodStatus === "active"
  ).length;
  const outcomes = [
    review.changeNotice
      ? review.plan.existingChangeNotice
        ? `Adds to change notice ${review.plan.existingChangeNotice}, which an earlier push of this release made`
        : `Records change notice "${review.changeNotice.name}"`
      : null,
    review.changeNotice
      ? "New revisions stay inactive until it is released in Carbon"
      : count("revision") + count("create") > 0
        ? "New revisions become the default"
        : null
  ].filter((line): line is string => !!line);

  return (
    <VStack spacing={2} className="w-full">
      <ReviewHeader />
      <ReviewError
        review={review}
        replanning={replanning}
        onReplan={onReplan}
      />

      <p className="w-full text-xs text-muted-foreground">
        {plan.releaseName ?? "Release"}
      </p>
      <ReviewSummary
        counts={[
          [
            count("revision"),
            count("revision") === 1 ? "new revision" : "new revisions"
          ],
          [count("create") + childrenCreated, "created"],
          [count("reuse"), "already in Carbon"],
          [count("drawing"), count("drawing") === 1 ? "drawing" : "drawings"]
        ]}
      />
      {outcomes.length > 0 ? (
        <p className="w-full text-xs text-muted-foreground">
          {outcomes.join(" · ")}
        </p>
      ) : null}

      {/* Not a failure: the apply leaves a method whose BOM could not be read as it is. */}
      {review.warnings.length > 0 ? (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>
            {review.warnings.length === 1
              ? "Couldn't read 1 BOM from Onshape"
              : `Couldn't read ${review.warnings.length} BOMs from Onshape`}
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {review.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
            <p className="mt-1">
              Their BOM lines stay as they are. Review again to retry.
            </p>
            {review.diagnostics ? (
              <PanelDiagnostics diagnostics={review.diagnostics} />
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {activeCount > 0 ? (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>
            {activeCount === 1
              ? "1 item is released in Carbon"
              : `${activeCount} items are released in Carbon`}
          </AlertTitle>
          <AlertDescription>
            Their BOM lines won't change. Use a change notice in Carbon.
          </AlertDescription>
        </Alert>
      ) : null}

      <ul className="w-full divide-y divide-border rounded-md border border-border">
        {plan.items.map((item) => (
          <li
            key={`${item.elementId}:${item.partNumber}:${item.revision}`}
            className="bg-card px-3 py-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm">
                  {item.partNumber}
                  <span className="text-muted-foreground">
                    {" "}
                    Rev {item.revision}
                  </span>
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {releaseItemLabel(item)}
                  {item.obsolete ? " · obsolete in Onshape" : ""}
                </p>
              </div>
              <ReleasePlanBadge item={item} />
            </div>
            {item.methodStatus === "active" ? (
              <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                Released — BOM lines won't change
              </p>
            ) : null}
            {item.locked ? (
              <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                The push leaves this revision as it is: {item.locked}
              </p>
            ) : null}
            {(() => {
              const baseline = item.locked ? null : fieldBaseline(item);
              return baseline ? (
                <ItemFieldSelects
                  baseline={baseline}
                  existing={!!item.current}
                  edit={review.edits[item.partNumber]}
                  disabled={busy}
                  onChange={(patch) => onEditItem(item.partNumber, patch)}
                />
              ) : null;
            })()}
            <TextChanges changes={item.locked ? undefined : item.changes} />
            {!item.locked &&
            (item.action === "create" ||
              item.action === "reuse" ||
              item.action === "revision") ? (
              <RowMappedFields isCreate={item.action === "create"} row={item} />
            ) : null}
            {item.action === "revision" &&
            (item.customFields?.length ?? 0) > 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Custom fields belong to the part, not to one revision, so this
                change shows on every revision now.
              </p>
            ) : null}
          </li>
        ))}
      </ul>

      {plan.children.length > 0 ? (
        <VStack spacing={1} className="w-full">
          <span className="text-xs font-medium">
            BOM children not in this release
          </span>
          <ul className="w-full divide-y divide-border rounded-md border border-border">
            {plan.children.map((child) => (
              <li key={child.partNumber} className="bg-card px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p
                      className="truncate text-sm"
                      title={child.name ?? child.partNumber}
                    >
                      {child.name ?? child.partNumber}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {child.partNumber}
                      {child.revision ? ` · Rev ${child.revision}` : ""}
                    </p>
                  </div>
                  <ItemActionBadge
                    action={child.action === "create" ? "create" : "reuse"}
                  />
                </div>
                {child.missingRevision ? (
                  <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                    Rev {child.missingRevision} isn't in Carbon, so the line
                    uses Rev {child.itemRevision ?? "0"}. Push the release that
                    has Rev {child.missingRevision} first.
                  </p>
                ) : null}
                {(() => {
                  const baseline = fieldBaseline(child);
                  return baseline ? (
                    <ItemFieldSelects
                      baseline={baseline}
                      existing={!!child.current}
                      edit={review.edits[child.partNumber]}
                      disabled={busy}
                      onChange={(patch) => onEditItem(child.partNumber, patch)}
                    />
                  ) : null;
                })()}
                <RowMappedFields
                  isCreate={child.action === "create"}
                  row={child}
                />
              </li>
            ))}
          </ul>
        </VStack>
      ) : null}

      <CarbonOnlyNote />
      <ReviewActionBar
        review={review}
        replanning={replanning}
        pushTarget={pushTarget}
        onApply={onApply}
        onCancel={onCancel}
      />
    </VStack>
  );
}

// disableTooltip: Status otherwise wraps each badge in a Radix Tooltip repeating
// its label, and a review can run to hundreds of rows.
function ReleaseStateBadge({ state }: { state: PanelRelease["state"] }) {
  if (state === "pushed")
    return (
      <Status color="green" disableTooltip>
        In Carbon
      </Status>
    );
  if (state === "partial")
    return (
      <Status color="yellow" disableTooltip>
        Partial
      </Status>
    );
  return (
    <Status color="gray" disableTooltip>
      Not in Carbon
    </Status>
  );
}

/** A row a workspace push leaves alone because a release push made a revision of it. */
function ReleasedNote({ revision }: { revision: string | null | undefined }) {
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      Released in Onshape as Rev {revision ?? "?"}. Its fields change only
      through a release.
    </p>
  );
}

// A BOM row with no part in Onshape (a non-geometric BOM item) has no source
// to link, so it is never a conflict.
const BOM_ONLY_HELP =
  "This row has no part in Onshape, so it can't be linked. The push writes its BOM line with the Carbon item that has this part number.";

function PartStateBadge({
  state
}: {
  state: PanelPartStatus["state"] | PanelAssemblyLine["state"];
}) {
  if (state === "bomOnly")
    return (
      <Status color="gray" tooltip={BOM_ONLY_HELP}>
        BOM only
      </Status>
    );
  if (state === "released")
    return (
      <Status
        color="purple"
        tooltip="Released in Onshape. A workspace push leaves it as it is; its changes come through a release."
      >
        Released
      </Status>
    );
  if (state === "linked")
    return (
      <Status color="green" disableTooltip>
        Linked
      </Status>
    );
  if (state === "matched")
    return (
      <Status
        color="red"
        tooltip="Carbon already has an item with this part number, not linked to this one in Onshape. Pushing uses that item."
      >
        Conflict
      </Status>
    );
  return (
    <Status color="gray" disableTooltip>
      Unlinked
    </Status>
  );
}

function ItemActionBadge({
  action,
  conflict
}: {
  action: "create" | "reuse";
  conflict?: boolean;
}) {
  if (action === "reuse" && conflict) {
    return (
      <Status color="red" disableTooltip>
        Conflict
      </Status>
    );
  }
  return action === "create" ? (
    <Status color="blue" disableTooltip>
      Create
    </Status>
  ) : (
    <Status color="green" disableTooltip>
      Reuse
    </Status>
  );
}

// The panel is served from the app's origin, so the mark's absolute path resolves
// without bundling an asset.
function PanelSignIn({
  onSignIn,
  disabled
}: {
  onSignIn: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex w-full max-w-[220px] flex-col items-center gap-6">
      <img
        src={CONTROLLED_ENVIRONMENT ? "/flag.png" : "/carbon-mark-light.svg"}
        alt="Carbon"
        className="w-24 dark:hidden"
      />
      <img
        src={CONTROLLED_ENVIRONMENT ? "/flag.png" : "/carbon-mark-dark.svg"}
        alt="Carbon"
        className="hidden w-24 dark:block"
      />
      <Button className="w-full" onClick={onSignIn} isDisabled={disabled}>
        Sign in to Carbon
      </Button>
    </div>
  );
}
