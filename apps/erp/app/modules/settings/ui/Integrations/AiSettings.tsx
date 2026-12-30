// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Choice } from "@carbon/ai/choose";
import {
  AI_FEATURES,
  AI_PROVIDER_LABELS,
  AI_PROVIDERS,
  type AiProviderId,
  CONFIGURABLE_AI_FEATURES,
  type ConfigurableAiFeature,
  featureEnabledKey,
  featureModelKey
} from "@carbon/ai/features";
import { type AiSettingsContext, previewAiSettings } from "@carbon/ee";
import {
  CreatableCombobox,
  Input,
  Password,
  useControlField,
  useFormValues
} from "@carbon/form";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  cn,
  Status,
  Switch
} from "@carbon/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useMemo, useState } from "react";
import { LuCircleCheck, LuTriangleAlert } from "react-icons/lu";
import { FormSwitch } from "./IntegrationForm";

type ModelOption = { value: string; label: string; helper?: string };

const PROVIDER_HINTS: Record<AiProviderId, MessageDescriptor> = {
  openai: msg`API key from platform.openai.com`,
  anthropic: msg`API key from console.anthropic.com`,
  gemini: msg`API key from Google AI Studio`,
  bedrock: msg`API key and region from the Amazon Bedrock console`,
  azure: msg`Key and resource name from the Azure portal`,
  openrouter: msg`API key from openrouter.ai`,
  compatible: msg`Ollama, or any server with an OpenAI-compatible API`
};

// A feature's switch is named by its title, as the e2e tests find it.
const FEATURE_COPY: Record<
  ConfigurableAiFeature,
  { title: MessageDescriptor; description: MessageDescriptor }
> = {
  agentChat: {
    title: msg`Assistant chat`,
    description: msg`Answers questions in the assistant panel and opens pages.`
  },
  agentTitle: {
    title: msg`Thread titles`,
    description: msg`Names each assistant conversation.`
  },
  documentExtraction: {
    title: msg`Document extraction`,
    description: msg`Reads purchase invoices and RFQs from PDFs.`
  },
  inspectionBalloon: {
    title: msg`Balloon reading`,
    description: msg`Reads a dimension and its tolerances from a drawing.`
  },
  quoteLineFromFile: {
    title: msg`Quote lines from files`,
    description: msg`Reads the part number and revision from the name of a file dropped on a quote.`
  },
  importColumnMapping: {
    title: msg`CSV column matching`,
    description: msg`Matches the columns of an imported CSV to Carbon's fields.`
  },
  accountMapping: {
    title: msg`Account mapping`,
    description: msg`Matches Carbon's accounts to your accounting system's.`
  },
  materialLookup: {
    title: msg`Paperless Parts materials`,
    description: msg`Matches a Paperless Parts material to your materials.`
  }
};

const isOn = (value: unknown) => value === true || value === "true";

/**
 * The AI integration's settings: a health strip, a grid of provider tiles,
 * the Smart and Fast models, and one row per feature with its switch and
 * model. Every readout is the server's own choice, run on the unsaved form.
 */
export function AiSettings({
  models,
  context
}: {
  models: ModelOption[];
  /** Null when the server could not read it: the readout is then left out. */
  context: AiSettingsContext | null;
}) {
  const { t } = useLingui();
  const values = useFormValues();
  const preview = context ? previewAiSettings(values, context) : null;
  const savedKeys = new Set(context?.savedKeys ?? []);
  const routes = CONFIGURABLE_AI_FEATURES.map((feature) => ({
    feature,
    on: isOn(values[featureEnabledKey(feature)]),
    choice: preview?.choose(feature) ?? null
  }));
  const onCount = routes.filter((route) => route.on).length;
  const broken = routes.filter(
    (route) => route.on && route.choice?.kind === "off"
  ).length;
  const defaultModel = preview?.providerDefault?.model;
  const slotPlaceholder = defaultModel
    ? t`${defaultModel} (default)`
    : t`Pick a model`;

  // The grids size to the drawer, not the window: their @md: and @3xl:
  // variants match this container.
  return (
    <div className="@container flex w-full flex-col gap-4">
      <HealthStrip
        onCount={onCount}
        broken={broken}
        on={onCount > 0}
        fallback={t`Built-in AI`}
      />

      <ProviderGrid savedKeys={savedKeys} />

      <ModelsCard models={models} slotPlaceholder={slotPlaceholder} />

      <FeaturesCard routes={routes} models={models} />

      <FallbackCard context={context} />
    </div>
  );
}

/** The first thing you see: whether the AI can run, and what it will use. */
function HealthStrip({
  onCount,
  broken,
  on,
  fallback
}: {
  onCount: number;
  broken: number;
  on: boolean;
  fallback: string;
}) {
  const { t } = useLingui();
  return (
    <Card>
      <CardContent className="flex-row flex-wrap items-center gap-x-6 gap-y-2 py-3 max-md:py-3">
        {broken > 0 ? (
          <Status color="red">{t`${broken} can't run`}</Status>
        ) : !on ? (
          <Status color="gray">{t`AI is off`}</Status>
        ) : (
          <Status color="green">{t`Ready`}</Status>
        )}
        <span className="text-sm text-muted-foreground">
          {t`${onCount} of ${CONFIGURABLE_AI_FEATURES.length} features on`}
        </span>
        <span className="text-sm text-muted-foreground">
          {t`Fallback: ${fallback}`}
        </span>
      </CardContent>
    </Card>
  );
}

/** The providers as a grid of tiles, with one key field open below. */
function ProviderGrid({ savedKeys }: { savedKeys: Set<AiProviderId> }) {
  const { t, i18n } = useLingui();
  const [openId, setOpenId] = useState<AiProviderId | null>(
    AI_PROVIDERS.find((provider) => savedKeys.has(provider)) ?? null
  );
  const open = openId
    ? AI_PROVIDERS.find((provider) => provider === openId)
    : null;
  const values = useFormValues();

  const providerState = (provider: AiProviderId) => {
    if (!isOn(values[`${provider}Enabled`])) return "off" as const;
    if (savedKeys.has(provider) || provider === "compatible")
      return "ready" as const;
    return "needsKey" as const;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Providers`}</CardTitle>
        <CardDescription>
          {t`Turn on a provider you have an account with. Carbon sends requests there with your key.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2 @3xl:grid-cols-3">
          {AI_PROVIDERS.map((provider) => {
            const state = providerState(provider);
            const name = AI_PROVIDER_LABELS[provider];
            const selected = openId === provider;
            return (
              <ProviderTile
                key={provider}
                name={name}
                state={state}
                selected={selected}
                onSelect={() => setOpenId(selected ? null : provider)}
                hint={i18n._(PROVIDER_HINTS[provider])}
                switchControl={
                  <FormSwitch
                    name={`${provider}Enabled`}
                    label={t`Use ${name}`}
                  />
                }
              />
            );
          })}
        </div>
        {open && (
          <div
            className={cn(
              "rounded-lg border border-border bg-muted/30 p-3",
              "grid gap-3",
              open in EXTRA_FIELDS && "@md:grid-cols-2"
            )}
          >
            <ProviderFields provider={open} keySaved={savedKeys.has(open)} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

type ProviderState = "off" | "needsKey" | "ready";

function ProviderTile({
  name,
  state,
  selected,
  onSelect,
  hint,
  switchControl
}: {
  name: string;
  state: ProviderState;
  selected: boolean;
  onSelect: () => void;
  hint: string;
  switchControl: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <div
      data-selected={selected}
      className={cn(
        "flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3 transition-colors",
        "cursor-pointer hover:bg-accent/40",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected && "border-ring/50 bg-accent/40"
      )}
      onClick={(event) => {
        // The switch toggles on its own; clicking elsewhere selects the tile.
        if ((event.target as HTMLElement).closest("[data-switch]")) return;
        onSelect();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      role="button"
      tabIndex={0}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-sm font-medium">{name}</span>
          <span className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {hint}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2" data-switch>
          {state === "ready" && (
            <LuCircleCheck className="size-4 text-emerald-500" />
          )}
          {state === "needsKey" && (
            <LuTriangleAlert className="size-4 text-amber-500" />
          )}
          {switchControl}
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        {state === "off" && <Badge variant="gray">{t`Off`}</Badge>}
        {state === "needsKey" && (
          <Badge variant="orange">{t`Needs a key`}</Badge>
        )}
        {state === "ready" && <Badge variant="green">{t`Ready`}</Badge>}
        {selected && (
          <span className="text-xs text-muted-foreground">{t`Hide key`}</span>
        )}
      </div>
    </div>
  );
}

/** Providers with a field besides the key: their fields take two columns. */
const EXTRA_FIELDS = { bedrock: true, azure: true, compatible: true } as const;

const SLOT_TITLES: Record<"smart" | "fast", MessageDescriptor> = {
  smart: msg`Smart model`,
  fast: msg`Fast model`
};

function ModelsCard({
  models,
  slotPlaceholder
}: {
  models: ModelOption[];
  slotPlaceholder: string;
}) {
  const { t, i18n } = useLingui();
  const locale = i18n.locale;
  const slotUsers = useMemo(() => {
    const list = (slot: "smart" | "fast") => {
      const titles = CONFIGURABLE_AI_FEATURES.filter(
        (feature) => AI_FEATURES[feature].slot === slot
      ).map((feature) => i18n._(FEATURE_COPY[feature].title));
      return new Intl.ListFormat(locale, {
        style: "long",
        type: "conjunction"
      }).format(titles);
    };
    return { smart: list("smart"), fast: list("fast") };
  }, [i18n, locale]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Models`}</CardTitle>
        <CardDescription>
          {t`Each feature uses the Smart or the Fast model, unless you pick a model for it below.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 @md:grid-cols-2">
        {(["smart", "fast"] as const).map((slot) => (
          // justify-between lines both pickers up when one "Used by" list wraps more.
          <div key={slot} className="flex flex-col justify-between gap-1.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">
                {i18n._(SLOT_TITLES[slot])}
              </span>
              <span className="text-xs text-muted-foreground">
                {t`Used by ${slotUsers[slot]}.`}
              </span>
            </div>
            <ModelPicker
              name={slot === "smart" ? "smartModel" : "fastModel"}
              label={i18n._(SLOT_TITLES[slot])}
              models={models}
              placeholder={slotPlaceholder}
            />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** The features, one row each. */
function FeaturesCard({
  routes,
  models
}: {
  routes: Array<{
    feature: ConfigurableAiFeature;
    on: boolean;
    choice: Choice | null;
  }>;
  models: ModelOption[];
}) {
  const { t } = useLingui();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Features`}</CardTitle>
        <CardDescription>
          {t`A feature shows the model it will use. Leave it empty to use the Smart or Fast model.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {routes.map((route) => (
          <FeatureRow key={route.feature} route={route} models={models} />
        ))}
      </CardContent>
    </Card>
  );
}

/**
 * One feature: its switch, the model it will use (or why none), and a model
 * field to override it. The "Will use" readout is computed by the server on
 * the unsaved form, not repeated here.
 */
function FeatureRow({
  route,
  models
}: {
  route: { feature: ConfigurableAiFeature; on: boolean; choice: Choice | null };
  models: ModelOption[];
}) {
  const { t, i18n } = useLingui();
  const title = i18n._(FEATURE_COPY[route.feature].title);
  const description = i18n._(FEATURE_COPY[route.feature].description);
  const hasReason = route.on && route.choice?.kind === "off";

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm font-medium">{title}</span>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="shrink-0">
          <FormSwitch name={featureEnabledKey(route.feature)} label={title} />
        </div>
      </div>
      <div className="flex flex-col gap-1.5 @xl:flex-row @xl:items-center @xl:gap-3">
        <div className="min-w-0 flex-1">
          <ModelPicker
            name={featureModelKey(route.feature)}
            label={t`Model for ${title}`}
            models={models}
            placeholder={
              route.choice?.kind === "model"
                ? route.choice.ref.model
                : t`Pick a model`
            }
            isDisabled={!route.on}
          />
        </div>
        <WillUse choice={route.choice} on={route.on} />
      </div>
      {hasReason && route.choice?.kind === "off" && (
        <p className="flex items-start gap-1.5 text-xs text-destructive">
          <LuTriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          {route.choice.reason}
        </p>
      )}
    </div>
  );
}

function WillUse({ choice, on }: { choice: Choice | null; on: boolean }) {
  const { t } = useLingui();
  if (!on)
    return <span className="text-sm text-muted-foreground">{t`Off`}</span>;
  if (!choice) return null;
  if (choice.kind === "off") return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
      <span className="text-muted-foreground">{t`Will use`}</span>
      <span className="font-mono text-xs text-foreground">
        {choice.ref.model}
      </span>
      <span className="text-xs">
        {choice.keySource === "instance"
          ? t`Built-in AI`
          : AI_PROVIDER_LABELS[choice.ref.provider]}
      </span>
    </span>
  );
}

function FallbackCard({ context }: { context: AiSettingsContext | null }) {
  const { t } = useLingui();
  const title = t`Only use your providers`;

  return (
    <Card>
      <CardContent className="flex-row items-center gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm font-medium">{title}</span>
          <span className="text-xs text-muted-foreground">
            {context && !context.instanceModel
              ? t`This server has no built-in AI, so each feature needs one of your providers either way.`
              : t`When off, a feature with no model from your providers uses the built-in AI.`}
          </span>
        </div>
        <div className="shrink-0">
          {context?.controlled ? (
            <>
              <Switch checked disabled aria-label={title} />
              <input type="hidden" name="ownProvidersOnly" value="true" />
            </>
          ) : (
            <FormSwitch name="ownProvidersOnly" label={title} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function ProviderFields({
  provider,
  keySaved
}: {
  provider: AiProviderId;
  keySaved: boolean;
}) {
  const { t } = useLingui();
  const key = (
    <KeyField
      name={`${provider}ApiKey`}
      keySaved={keySaved}
      needed={provider !== "compatible"}
    />
  );

  switch (provider) {
    case "bedrock":
      return (
        <>
          <Input
            name="bedrockRegion"
            label={t`Region`}
            placeholder="us-east-1"
            isRequired
          />
          {key}
        </>
      );
    case "azure":
      return (
        <>
          <Input
            name="azureResourceName"
            label={t`Resource name`}
            helperText={t`Azure lists no models. Type a deployment in a model field as azure:name.`}
            isRequired
          />
          {key}
        </>
      );
    case "compatible":
      return (
        <>
          <Input
            name="compatibleBaseUrl"
            label={t`Server URL`}
            placeholder="http://localhost:11434/v1"
            isRequired
          />
          {key}
          <div className="flex items-center gap-4 @md:col-span-2">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-medium">{t`Models read images`}</span>
              <span className="text-xs text-muted-foreground">
                {t`Turn on if they do. Balloon reading needs it.`}
              </span>
            </div>
            <div className="shrink-0">
              <FormSwitch
                name="compatibleSupportsImages"
                label={t`Models read images`}
              />
            </div>
          </div>
        </>
      );
    case "openai":
    case "anthropic":
    case "gemini":
    case "openrouter":
      return key;
    default: {
      // A new provider fails to compile here until it has its fields.
      const unhandled: never = provider;
      return unhandled;
    }
  }
}

function KeyField({
  name,
  keySaved,
  needed
}: {
  name: string;
  keySaved: boolean;
  needed: boolean;
}) {
  const { t } = useLingui();

  return (
    <div className="flex flex-col gap-1.5">
      <Password
        name={name}
        label={t`API key`}
        placeholder={keySaved ? "••••••••••••••••" : undefined}
        isRequired={needed && !keySaved}
      />
      {keySaved && (
        <p className="text-xs text-muted-foreground">
          {t`A key is saved. Leave this empty to keep it.`}
        </p>
      )}
    </div>
  );
}

/**
 * A model field: the connected providers' models, or one typed as
 * provider:model. The saved value is always an option, so a model the list
 * no longer has still shows.
 */
function ModelPicker({
  name,
  label,
  models,
  placeholder,
  isDisabled = false
}: {
  name: string;
  label: string;
  models: ModelOption[];
  placeholder: string;
  isDisabled?: boolean;
}) {
  const { t } = useLingui();
  const [value, setValue] = useControlField<string>(name);
  const current = value == null ? "" : String(value);
  const options =
    current && !models.some((model) => model.value === current)
      ? [...models, { value: current, label: current }]
      : models;

  return (
    <CreatableCombobox
      name={name}
      aria-label={label}
      options={options}
      value={current}
      placeholder={placeholder}
      isReadOnly={isDisabled}
      onCreateOption={(input) => setValue(input.trim())}
      createOptionText={(search) => t`Use ${search}`}
    />
  );
}
