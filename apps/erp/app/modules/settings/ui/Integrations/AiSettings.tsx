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
  SegmentedControl,
  SegmentedControlItem,
  Status,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from "@carbon/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import type { IconType } from "react-icons";
import { FaAws } from "react-icons/fa";
import {
  LuArrowRight,
  LuBrain,
  LuRoute,
  LuServer,
  LuSparkles,
  LuTriangleAlert,
  LuZap
} from "react-icons/lu";
import { SiAnthropic, SiGooglegemini, SiOpenai } from "react-icons/si";
import { VscAzure } from "react-icons/vsc";
import { AiRouteMap, Led, type MapFeature } from "./AiRouteMap";
import { FormSwitch } from "./IntegrationForm";

type ModelOption = { value: string; label: string; helper?: string };

const PROVIDER_ICONS: Record<AiProviderId, IconType> = {
  openai: SiOpenai,
  anthropic: SiAnthropic,
  gemini: SiGooglegemini,
  bedrock: FaAws,
  azure: VscAzure,
  openrouter: LuRoute,
  compatible: LuServer
};

/** The dock's one-word names; the panel shows the full one. */
const DOCK_LABELS: Record<AiProviderId, MessageDescriptor> = {
  openai: msg`OpenAI`,
  anthropic: msg`Anthropic`,
  gemini: msg`Gemini`,
  bedrock: msg`Bedrock`,
  azure: msg`Azure`,
  openrouter: msg`OpenRouter`,
  compatible: msg`Compatible`
};

const PROVIDER_HINTS: Record<AiProviderId, MessageDescriptor> = {
  openai: msg`API key from platform.openai.com`,
  anthropic: msg`API key from console.anthropic.com`,
  gemini: msg`API key from Google AI Studio`,
  bedrock: msg`API key and region from the Amazon Bedrock console`,
  azure: msg`Key and resource name from the Azure portal`,
  openrouter: msg`API key from openrouter.ai`,
  compatible: msg`Ollama, or any server with an OpenAI-compatible API`
};

// A feature's Off / Auto / Custom control is named by its title, as the e2e
// tests find it.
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
const featureRowId = (feature: ConfigurableAiFeature) =>
  `ai-feature-${feature}`;

type Route = {
  feature: ConfigurableAiFeature;
  on: boolean;
  choice: Choice | null;
};

/**
 * The AI integration's settings: a map of where each feature's requests go,
 * a dock of providers, the Smart and Fast models, and one row per feature.
 * Every readout is the server's own choice, run on the unsaved form.
 */
export function AiSettings({
  models,
  context
}: {
  models: ModelOption[];
  /** Null when the server could not read it: the readouts are then left out. */
  context: AiSettingsContext | null;
}) {
  const { t } = useLingui();
  const values = useFormValues();
  const preview = context ? previewAiSettings(values, context) : null;
  const savedKeys = new Set(context?.savedKeys ?? []);
  const routes: Route[] = CONFIGURABLE_AI_FEATURES.map((feature) => ({
    feature,
    on: isOn(values[featureEnabledKey(feature)]),
    choice: preview?.choose(feature) ?? null
  }));
  const defaultModel = preview?.providerDefault?.model;
  const slotPlaceholder = defaultModel
    ? t`${defaultModel} (default)`
    : t`Pick a model`;

  return (
    // The layouts size to the drawer, not the window: their @ variants match
    // this container.
    <div className="@container flex w-full flex-col gap-4">
      <RoutingCard routes={routes} context={context} />
      <ProviderDock savedKeys={savedKeys} />
      <ModelPlates models={models} slotPlaceholder={slotPlaceholder} />
      <FeatureList routes={routes} models={models} />
    </div>
  );
}

function ProviderMark({
  provider,
  className
}: {
  provider: AiProviderId;
  className?: string;
}) {
  const Icon = PROVIDER_ICONS[provider];
  return <Icon aria-hidden className={cn("size-3.5", className)} />;
}

/** The map, the health of the whole setup, and the fallback policy. */
function RoutingCard({
  routes,
  context
}: {
  routes: Route[];
  context: AiSettingsContext | null;
}) {
  const { t, i18n } = useLingui();
  const onCount = routes.filter((route) => route.on).length;
  const broken = routes.filter(
    (route) => route.on && route.choice?.kind === "off"
  ).length;

  const features: MapFeature[] = routes.map(({ feature, on, choice }) => {
    const title = i18n._(FEATURE_COPY[feature].title);
    if (!on) return { id: feature, title, state: "off" };
    if (!choice) return { id: feature, title, state: "on" };
    if (choice.kind === "off")
      return { id: feature, title, state: "broken", reason: choice.reason };
    const builtIn = choice.keySource === "instance";
    return {
      id: feature,
      title,
      state: "on",
      model: choice.ref.model,
      providerKey: builtIn ? "instance" : choice.ref.provider,
      // The map's column is narrow: the dock's one-word name fits it.
      providerLabel: builtIn
        ? t`Built-in AI`
        : i18n._(DOCK_LABELS[choice.ref.provider]),
      providerMark: builtIn ? (
        <LuSparkles aria-hidden className="size-3.5" />
      ) : (
        <ProviderMark provider={choice.ref.provider} />
      )
    };
  });

  const focusFeature = (id: string) => {
    const row = document.getElementById(
      featureRowId(id as ConfigurableAiFeature)
    );
    row?.scrollIntoView({ behavior: "smooth", block: "center" });
    row?.querySelector<HTMLElement>("[role=radio][data-state=checked]")?.focus({
      preventScroll: true
    });
  };

  const fallbackTitle = t`Only use your providers`;

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          {/* Not "Routing": in Carbon that word is a part's sequence of operations. */}
          <CardTitle>{t`Where requests go`}</CardTitle>
          <CardDescription>
            {t`Where each feature sends its requests. It follows your changes before you save.`}
          </CardDescription>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {broken > 0 ? (
            <Status color="red">{t`${broken} can't run`}</Status>
          ) : onCount === 0 ? (
            <Status color="gray">{t`AI is off`}</Status>
          ) : (
            <Status color="green">{t`Ready`}</Status>
          )}
          <span className="text-xs text-muted-foreground">
            {t`${onCount} of ${CONFIGURABLE_AI_FEATURES.length} on`}
          </span>
        </div>
      </CardHeader>
      <CardContent className="gap-4">
        <AiRouteMap features={features} onSelect={focusFeature} />
        <div className="flex items-center gap-4 border-t border-border pt-4">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
            <LuSparkles className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm font-medium">{fallbackTitle}</span>
            <span className="text-xs text-muted-foreground">
              {context && !context.instanceModel
                ? t`This server has no built-in AI, so each feature needs one of your providers either way.`
                : t`When off, a feature with no model from your providers uses the built-in AI.`}
            </span>
          </div>
          <div className="shrink-0">
            {context?.controlled ? (
              <>
                <Switch checked disabled aria-label={fallbackTitle} />
                <input type="hidden" name="ownProvidersOnly" value="true" />
              </>
            ) : (
              <FormSwitch name="ownProvidersOnly" label={fallbackTitle} />
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

type ProviderState = "off" | "needsKey" | "ready";

/**
 * The providers as a dock of keys, each with a status lamp, over one panel
 * for the selected key. Every panel stays in the form while hidden: the save
 * replaces each field it receives, so a panel left out would post its region
 * or URL as empty.
 */
function ProviderDock({ savedKeys }: { savedKeys: Set<AiProviderId> }) {
  const { t, i18n } = useLingui();
  const values = useFormValues();
  const providerState = (provider: AiProviderId): ProviderState => {
    if (!isOn(values[`${provider}Enabled`])) return "off";
    if (savedKeys.has(provider) || provider === "compatible") return "ready";
    return "needsKey";
  };
  const [selected, setSelected] = useState<AiProviderId>(
    () =>
      AI_PROVIDERS.find((provider) => isOn(values[`${provider}Enabled`])) ??
      AI_PROVIDERS.find((provider) => savedKeys.has(provider)) ??
      AI_PROVIDERS[0]
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Providers`}</CardTitle>
        <CardDescription>
          {t`Turn on a provider you have an account with. Carbon sends requests there with your key.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="gap-0 p-0 max-md:p-0">
        <Tabs
          value={selected}
          onValueChange={(value) => setSelected(value as AiProviderId)}
        >
          <TabsList
            aria-label={t`Providers`}
            className={cn(
              "grid w-full grid-cols-4 gap-1 rounded-none rounded-t-xl border-0 border-b border-border bg-transparent p-2 @xl:grid-cols-7",
              "max-md:grid max-md:gap-1 max-md:overflow-visible max-md:rounded-t-xl max-md:border-b max-md:px-2 max-md:py-2"
            )}
          >
            {AI_PROVIDERS.map((provider) => {
              const state = providerState(provider);
              return (
                <TabsTrigger
                  key={provider}
                  value={provider}
                  className={cn(
                    "relative flex h-auto min-w-0 flex-col gap-1.5 rounded-lg border border-transparent px-1 py-2.5 text-[11px] font-medium text-muted-foreground",
                    "hover:bg-accent hover:text-foreground",
                    "data-[state=active]:border-border data-[state=active]:bg-background data-[state=active]:text-foreground",
                    "max-md:min-h-0 max-md:rounded-lg max-md:border max-md:border-transparent max-md:px-1 max-md:text-[11px] max-md:data-[state=active]:border-border max-md:data-[state=active]:bg-background"
                  )}
                >
                  <ProviderMark
                    provider={provider}
                    className={cn("size-5", state === "off" && "opacity-50")}
                  />
                  <span className="w-full truncate text-center">
                    {i18n._(DOCK_LABELS[provider])}
                  </span>
                  {state !== "off" && (
                    <span
                      aria-hidden
                      className={cn(
                        "absolute right-1.5 top-1.5 size-1.5 rounded-full",
                        state === "ready" ? "bg-emerald-500" : "bg-amber-500"
                      )}
                    />
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
          {AI_PROVIDERS.map((provider) => (
            <TabsContent
              key={provider}
              value={provider}
              forceMount
              className="p-4 data-[state=inactive]:hidden @xl:p-5"
            >
              <ProviderPanel
                provider={provider}
                state={providerState(provider)}
                keySaved={savedKeys.has(provider)}
              />
            </TabsContent>
          ))}
        </Tabs>
      </CardContent>
    </Card>
  );
}

const EXTRA_FIELDS: Partial<Record<AiProviderId, true>> = {
  bedrock: true,
  azure: true,
  compatible: true
};

function ProviderPanel({
  provider,
  state,
  keySaved
}: {
  provider: AiProviderId;
  state: ProviderState;
  keySaved: boolean;
}) {
  const { t, i18n } = useLingui();
  const name = AI_PROVIDER_LABELS[provider];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted">
          <ProviderMark provider={provider} className="size-5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{name}</span>
            {state === "off" && <Badge variant="gray">{t`Off`}</Badge>}
            {state === "needsKey" && (
              <Badge variant="orange">{t`Needs a key`}</Badge>
            )}
            {state === "ready" && <Badge variant="green">{t`Ready`}</Badge>}
          </div>
          <span className="text-xs text-muted-foreground">
            {i18n._(PROVIDER_HINTS[provider])}
          </span>
        </div>
        <div className="shrink-0">
          <FormSwitch name={`${provider}Enabled`} label={t`Use ${name}`} />
        </div>
      </div>
      <div
        className={cn(
          "grid gap-3",
          EXTRA_FIELDS[provider] && "@lg:grid-cols-2"
        )}
      >
        <ProviderFields provider={provider} keySaved={keySaved} />
      </div>
    </div>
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
          <div className="flex items-center gap-4 rounded-lg border border-border px-3 py-2.5 @lg:col-span-2">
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

const SLOTS = {
  smart: {
    field: "smartModel",
    title: msg`Smart model`,
    description: msg`Reads documents and answers questions.`,
    icon: LuBrain
  },
  fast: {
    field: "fastModel",
    title: msg`Fast model`,
    description: msg`Short tasks: names, matches and part numbers.`,
    icon: LuZap
  }
} as const;

/** The two slots side by side, each with the features that use it. */
function ModelPlates({
  models,
  slotPlaceholder
}: {
  models: ModelOption[];
  slotPlaceholder: string;
}) {
  const { t, i18n } = useLingui();
  const users = useMemo(() => {
    const titles = (slot: "smart" | "fast") =>
      CONFIGURABLE_AI_FEATURES.filter(
        (feature) => AI_FEATURES[feature].slot === slot
      ).map((feature) => i18n._(FEATURE_COPY[feature].title));
    return { smart: titles("smart"), fast: titles("fast") };
  }, [i18n]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Models`}</CardTitle>
        <CardDescription>
          {t`A feature on Auto uses its slot's model.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 @lg:grid-cols-2">
        {(["smart", "fast"] as const).map((slot) => {
          const { field, title, description, icon: Icon } = SLOTS[slot];
          return (
            <div
              key={slot}
              className="flex flex-col gap-3 rounded-lg border border-border bg-background/40 p-3"
            >
              <div className="flex items-start gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted">
                  <Icon aria-hidden className="size-4" />
                </span>
                <div className="flex min-w-0 flex-col">
                  <span className="text-sm font-medium">{i18n._(title)}</span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {i18n._(description)}
                  </span>
                </div>
              </div>
              <ModelPicker
                name={field}
                label={i18n._(title)}
                models={models}
                placeholder={slotPlaceholder}
              />
              <div className="flex flex-wrap gap-1">
                {users[slot].map((user) => (
                  <span
                    key={user}
                    className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground"
                  >
                    {user}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

/** The features, one row each. */
function FeatureList({
  routes,
  models
}: {
  routes: Route[];
  models: ModelOption[];
}) {
  const { t } = useLingui();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Features`}</CardTitle>
        <CardDescription>
          {t`Auto uses the slot's model. Custom picks one for this feature.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="gap-0 divide-y divide-border p-0 max-md:p-0">
        {routes.map((route) => (
          <FeatureRow key={route.feature} route={route} models={models} />
        ))}
      </CardContent>
    </Card>
  );
}

type FeatureMode = "off" | "auto" | "custom";

/**
 * One feature: a lamp, what it does, Off / Auto / Custom, and the model it
 * will use or why none. Off keeps a picked model for when it comes back on;
 * Auto clears it.
 */
function FeatureRow({
  route,
  models
}: {
  route: Route;
  models: ModelOption[];
}) {
  const { t, i18n } = useLingui();
  const title = i18n._(FEATURE_COPY[route.feature].title);
  const description = i18n._(FEATURE_COPY[route.feature].description);
  const enabledKey = featureEnabledKey(route.feature);
  const modelKey = featureModelKey(route.feature);
  const [, setEnabled] = useControlField<boolean | string>(enabledKey);
  const [model, setModel] = useControlField<string>(modelKey);
  const pinned = model == null ? "" : String(model);
  // Custom with no model picked yet still reads as Custom while you pick.
  const [picking, setPicking] = useState(false);
  const mode: FeatureMode = !route.on
    ? "off"
    : pinned || picking
      ? "custom"
      : "auto";
  const state: MapFeature["state"] = !route.on
    ? "off"
    : route.choice?.kind === "off"
      ? "broken"
      : "on";

  const changeMode = (next: string) => {
    if (next === "off") {
      setEnabled(false);
      setPicking(false);
    } else if (next === "auto") {
      setEnabled(true);
      setModel("");
      setPicking(false);
    } else {
      setEnabled(true);
      setPicking(true);
    }
  };

  return (
    <div
      id={featureRowId(route.feature)}
      className={cn(
        "flex scroll-mt-4 flex-col gap-2.5 px-4 py-3.5 @xl:px-5",
        "first:rounded-t-xl last:rounded-b-xl",
        state === "broken" && "bg-destructive/5"
      )}
    >
      <input
        type="hidden"
        name={enabledKey}
        value={route.on ? "true" : "false"}
      />
      <div className="flex items-center gap-3">
        <Led state={state} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn(
              "truncate text-sm font-medium",
              state === "off" && "text-muted-foreground"
            )}
          >
            {title}
          </span>
          <span className="line-clamp-1 text-xs text-muted-foreground">
            {description}
          </span>
        </div>
        <SegmentedControl
          aria-label={title}
          value={mode}
          onValueChange={changeMode}
        >
          <SegmentedControlItem value="off">{t`Off`}</SegmentedControlItem>
          <SegmentedControlItem value="auto">{t`Auto`}</SegmentedControlItem>
          <SegmentedControlItem value="custom">{t`Custom`}</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <div className="flex flex-col gap-2 pl-5 @lg:flex-row @lg:items-center @lg:gap-3">
        {mode === "custom" ? (
          <div className="min-w-0 @lg:w-64 @lg:shrink-0">
            <ModelPicker
              name={modelKey}
              label={t`Model for ${title}`}
              models={models}
              placeholder={t`Pick a model`}
            />
          </div>
        ) : (
          <input type="hidden" name={modelKey} value={pinned} />
        )}
        <Readout choice={route.choice} on={route.on} />
      </div>
    </div>
  );
}

function Readout({ choice, on }: { choice: Choice | null; on: boolean }) {
  const { t } = useLingui();
  if (!on)
    return (
      <span className="text-xs text-muted-foreground">{t`Not running`}</span>
    );
  if (!choice) return null;
  if (choice.kind === "off")
    return (
      <span className="flex items-start gap-1.5 text-xs text-destructive">
        <LuTriangleAlert className="mt-0.5 size-3.5 shrink-0" />
        {choice.reason}
      </span>
    );
  const builtIn = choice.keySource === "instance";
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <LuArrowRight aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate font-mono text-foreground">
        {choice.ref.model}
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {builtIn ? (
          <LuSparkles aria-hidden className="size-3.5" />
        ) : (
          <ProviderMark provider={choice.ref.provider} />
        )}
        {builtIn ? t`Built-in AI` : AI_PROVIDER_LABELS[choice.ref.provider]}
      </span>
    </span>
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
  placeholder
}: {
  name: string;
  label: string;
  models: ModelOption[];
  placeholder: string;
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
      onCreateOption={(input) => setValue(input.trim())}
      createOptionText={(search) => t`Use ${search}`}
    />
  );
}
