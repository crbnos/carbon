// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState
} from "react";
import { LuCode } from "react-icons/lu";
import { ConfigurationEditor } from "~/components/Configurator/ConfigurationEditor";
import type {
  Configuration,
  ParameterInput,
  ReturnType as RuleReturnType
} from "~/components/Configurator/types";
import { isWaitingId } from "~/modules/items/items.utils";
import type {
  ConfigurationParameter,
  ConfigurationParameterGroup,
  ConfigurationRule
} from "~/modules/items/types";
import ConfigurationParametersForm from "~/modules/items/ui/Parts/ConfigurationParameters";
import { type RowView, useLabels, useMethodEditor } from "./state/hooks";

/** A configurable item's parameters and rules, as the method route loads them. */
export type MethodConfiguration = {
  itemId: string;
  parameters: ConfigurationParameter[];
  groups: ConfigurationParameterGroup[];
  rules: Pick<ConfigurationRule, "field" | "code">[];
  /** May change rules: the rule route's own gate. A hint only. */
  canEdit: boolean;
};

type ConfigurationApi = MethodConfiguration & {
  /** The rule's code by its field key. */
  codeByField: Map<string, string>;
  /** Opens the rule editor for one field key. */
  open: (configuration: Configuration) => void;
};

const ConfigurationContext = createContext<ConfigurationApi | null>(null);

/** The configuration of the method's item; null when the item is not configurable. */
export function useMethodConfiguration(): ConfigurationApi | null {
  return useContext(ConfigurationContext);
}

/**
 * Makes a configurable item's rules editable in the method editor: every
 * rule button opens the one rule editor here. Rules save at once, apart
 * from the method's draft, because they belong to the item.
 */
export function MethodConfigurationProvider({
  value,
  children
}: {
  value: MethodConfiguration | null;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const [isOpen, setOpen] = useState(false);
  const [configuration, setConfiguration] = useState<Configuration | null>(
    null
  );
  const api = useMemo<ConfigurationApi | null>(
    () =>
      value && {
        ...value,
        codeByField: new Map(
          value.rules.map((rule) => [rule.field, rule.code])
        ),
        open: (next) => {
          setConfiguration(next);
          setOpen(true);
        }
      },
    [value]
  );
  const parameters = useMemo<ParameterInput[]>(
    () =>
      (value?.parameters ?? []).map((parameter) => ({
        key: parameter.key,
        dataType: parameter.dataType as ParameterInput["dataType"],
        listOptions: parameter.listOptions
      })),
    [value?.parameters]
  );
  return (
    <ConfigurationContext.Provider value={api}>
      {children}
      {value && configuration && (
        <ConfigurationEditor
          // A rule of another field starts from its own code.
          key={configuration.field}
          configuration={{
            ...configuration,
            code: api?.codeByField.get(configuration.field)
          }}
          open={isOpen}
          parameters={parameters}
          itemId={value.itemId}
          note={t`Rules belong to the item, not this version. A rule saves at once, apart from the method's changes.`}
          onClose={() => setOpen(false)}
        />
      )}
    </ConfigurationContext.Provider>
  );
}

/**
 * The key a rule of the row's field is stored under, as the method copy
 * reads it (`getMethod`): `<field>:<line id>` for a part or operation,
 * `attribute:<step id>:<field>:<operation id>` for a step's limits and
 * `parameter:<parameter id>:value:<operation id>` for a parameter. Null
 * while the row, or its operation, has no id of its own yet: a new one, or
 * one that waits for approval.
 */
export function useRuleField(row: RowView, name: string): string | null {
  const operationId = useMethodEditor((s) => {
    const parent = s.model.parent.get(row.key);
    return parent ? (s.model.rows.get(parent)?.id ?? null) : null;
  });
  if (row.id === null || isWaitingId(row.id) || isWaitingId(operationId))
    return null;
  if (row.entity === "step") {
    return operationId ? `attribute:${row.id}:${name}:${operationId}` : null;
  }
  if (row.entity === "parameter") {
    return operationId ? `parameter:${row.id}:${name}:${operationId}` : null;
  }
  return `${name}:${row.id}`;
}

/** Whether the row's fields take rules: a configurable item's own rows, not a correction's. */
export function useTakesRules(row: RowView): boolean {
  const configuration = useMethodConfiguration();
  return configuration !== null && row.level === null;
}

/** The rule button of one field of the selected row. */
export function FieldRuleButton({
  row,
  name,
  label,
  returnType,
  className
}: {
  row: RowView;
  name: string;
  label: string;
  returnType: RuleReturnType;
  className?: string;
}) {
  const field = useRuleField(row, name);
  const value = row.values[name];
  return (
    <RuleButton
      field={field}
      label={label}
      returnType={returnType}
      defaultValue={
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
          ? value
          : null
      }
      className={className}
    />
  );
}

/**
 * A part line's description on a configured quote or job: an item method's
 * line has no description of its own (the item names it), so it is no field
 * here, only the rule `getMethod` reads as `description:<line id>`.
 */
export function MaterialDescriptionRule({ row }: { row: RowView }) {
  const { t } = useLingui();
  const labels = useLabels();
  const takesRules = useTakesRules(row);
  const field = useRuleField(row, "description");
  if (!takesRules) return null;
  const itemName = labels.items[String(row.values.itemId ?? "")]?.name ?? null;
  return (
    <div className="flex min-w-0 items-center gap-3 @md:grid @md:grid-cols-[8rem_minmax(0,1fr)_auto]">
      <span className="text-xs font-medium text-muted-foreground">
        <Trans>Description</Trans>
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        <Trans>
          The configured line's description. Without a rule, the item's name.
        </Trans>
      </span>
      <RuleButton
        field={field}
        label={t`Description`}
        returnType={{ type: "text" }}
        defaultValue={itemName}
        className="shrink-0"
      />
    </div>
  );
}

/**
 * Opens the rule for one field key. Filled when the field has a rule.
 * Disabled, with the reason, for a row that is not saved yet.
 */
export function RuleButton({
  field,
  label,
  returnType,
  defaultValue,
  className
}: {
  field: string | null;
  label: string;
  returnType: RuleReturnType;
  defaultValue?: Configuration["defaultValue"];
  className?: string;
}) {
  const { t } = useLingui();
  const configuration = useMethodConfiguration();
  if (!configuration) return null;
  if (field === null) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          {/* A disabled button gets no pointer events: the span holds the tooltip. */}
          <span tabIndex={0} className={cn("inline-flex", className)}>
            <IconButton
              variant="ghost"
              size="sm"
              icon={<LuCode />}
              aria-label={t`Rule for ${label}`}
              isDisabled
            />
          </span>
        </TooltipTrigger>
        <TooltipContent side="left">
          <Trans>Save the method first</Trans>
        </TooltipContent>
      </Tooltip>
    );
  }
  const ruled = configuration.codeByField.has(field);
  const action = ruled
    ? t`Edit the rule for ${label}`
    : t`Add a rule for ${label}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconButton
          variant="ghost"
          size="sm"
          icon={<LuCode />}
          aria-label={action}
          isDisabled={!configuration.canEdit}
          className={cn(
            ruled &&
              "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
            className
          )}
          onClick={() =>
            configuration.open({ field, label, returnType, defaultValue })
          }
        />
      </TooltipTrigger>
      <TooltipContent side="left">{action}</TooltipContent>
    </Tooltip>
  );
}

/**
 * With nothing selected, a configurable item's parameters and the rules of
 * the method as a whole: which parts and which operations a configured
 * quote or job takes, and in what order.
 */
export function ConfigurationOverview() {
  const { t } = useLingui();
  const configuration = useMethodConfiguration();
  const makeMethodId = useMethodEditor((s) => s.root.id);
  const head = useMethodEditor((s) => s.head);
  const labels = useLabels();
  const parts = useMemo(
    () =>
      head.rows.material
        .map(
          (material) =>
            labels.items[String(material.itemId)]?.readableIdWithRevision
        )
        .filter((id): id is string => !!id),
    [head, labels]
  );
  const operations = useMemo(
    () =>
      head.rows.operation
        .map((operation) => String(operation.description ?? ""))
        .filter(Boolean),
    [head]
  );
  if (!configuration) return null;
  // The root's lists, as the method copy reads them: `<list>:<make method>:undefined`.
  const lists = [
    {
      field: `billOfMaterial:${makeMethodId}:undefined`,
      label: t`Parts`,
      hint: t`Which parts, by part number, in order`,
      options: parts
    },
    {
      field: `billOfProcess:${makeMethodId}:undefined`,
      label: t`Operations`,
      hint: t`Which operations, by name, in order`,
      options: operations
    }
  ];
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium">
          <Trans>Configuration</Trans>
        </h3>
        <p className="text-xs text-muted-foreground text-pretty">
          <Trans>
            A quote or job of this part is configured from these parameters. A
            field's rule sets its value from them; a field with a rule shows a
            filled mark.
          </Trans>
        </p>
      </div>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {lists.map((list) => (
          <li key={list.field} className="flex items-center gap-3 px-3 py-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm">{list.label}</span>
              <span className="truncate text-xs text-muted-foreground">
                {list.hint}
              </span>
            </span>
            <RuleButton
              field={list.field}
              label={list.label}
              returnType={{ type: "list", listOptions: list.options }}
              className="shrink-0"
            />
          </li>
        ))}
      </ul>
      <ConfigurationParametersForm
        itemId={configuration.itemId}
        parameters={configuration.parameters}
        groups={configuration.groups}
      />
    </section>
  );
}
