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
  Collapsible,
  CollapsibleContent,
  cn,
  Subheading,
  Switch
} from "@carbon/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useMemo } from "react";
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

// A Radix Collapsible sets its own height variable; the accordion keyframes
// read the accordion's, so the expand reuses their 200 ms ease-out. The
// global reduced-motion rule does not cover height, so it is turned off here.
const EXPAND =
  "overflow-hidden [--radix-accordion-content-height:var(--radix-collapsible-content-height)] data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down motion-reduce:animate-none";

const isOn = (value: unknown) => value === true || value === "true";

/**
 * The AI integration's settings: providers, the Smart and Fast models, each
 * feature, and the fallback. Each feature's model field shows, while empty,
 * the model it will use once saved: the server's own choice, run on the form.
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
  const anyProviderOn = AI_PROVIDERS.some((provider) =>
    isOn(values[`${provider}Enabled`])
  );
  const defaultModel = preview?.providerDefault?.model;
  let slotPlaceholder = t`Turn on a provider first`;
  if (defaultModel) slotPlaceholder = t`${defaultModel} (default)`;
  else if (anyProviderOn) slotPlaceholder = t`Pick a model`;

  return (
    <div className="flex w-full flex-col gap-6">
      <Section
        title={t`Providers`}
        description={t`Turn on each provider you have an account with. Carbon sends its requests there, with your key.`}
      >
        {AI_PROVIDERS.map((provider) => (
          <ProviderRow
            key={provider}
            provider={provider}
            keySaved={savedKeys.has(provider)}
          />
        ))}
      </Section>

      <Section
        title={t`Models`}
        description={t`Each feature uses the Smart or the Fast model, unless you pick a model for it below.`}
      >
        {(["smart", "fast"] as const).map((slot) => (
          <SlotRow
            key={slot}
            slot={slot}
            models={models}
            placeholder={slotPlaceholder}
          />
        ))}
      </Section>

      <Section
        title={t`Features`}
        description={t`An empty model field shows the model the feature will use once you save.`}
      >
        {CONFIGURABLE_AI_FEATURES.map((feature) => (
          <FeatureRow
            key={feature}
            feature={feature}
            models={models}
            choice={preview?.choose(feature) ?? null}
          />
        ))}
      </Section>

      <Section title={t`Fallback`}>
        <FallbackRow context={context} />
      </Section>
    </div>
  );
}

function Section({
  title,
  description,
  children
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex w-full flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-col gap-1">
        <Subheading variant="light" className="block">
          {title}
        </Subheading>
        {description && (
          <p className="text-xs text-muted-foreground">{description}</p>
        )}
      </div>
      <div className="@container w-full divide-y divide-border rounded-lg border border-border">
        {children}
      </div>
    </section>
  );
}

function RowText({
  title,
  description,
  problem
}: {
  title: string;
  description?: string;
  problem?: string;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="text-sm font-medium">{title}</span>
      {description && (
        <span className="text-xs text-muted-foreground">{description}</span>
      )}
      {problem && <span className="text-xs text-destructive">{problem}</span>}
    </div>
  );
}

function ProviderRow({
  provider,
  keySaved
}: {
  provider: AiProviderId;
  keySaved: boolean;
}) {
  const { t, i18n } = useLingui();
  const name = AI_PROVIDER_LABELS[provider];
  const [enabled] = useControlField<boolean | string>(`${provider}Enabled`);

  return (
    <Collapsible open={isOn(enabled)}>
      <div className="flex items-center gap-4 px-3 py-2.5">
        <RowText title={name} description={i18n._(PROVIDER_HINTS[provider])} />
        <div className="shrink-0">
          <FormSwitch name={`${provider}Enabled`} label={t`Use ${name}`} />
        </div>
      </div>
      <CollapsibleContent className={EXPAND}>
        <div
          className={cn(
            "grid gap-3 border-t border-border bg-muted/30 p-3",
            provider in EXTRA_FIELDS && "@lg:grid-cols-2"
          )}
        >
          <ProviderFields provider={provider} keySaved={keySaved} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Providers with a field besides the key, laid out in two columns. */
const EXTRA_FIELDS = { bedrock: true, azure: true, compatible: true } as const;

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
          <div className="flex items-center gap-4 @lg:col-span-2">
            <RowText
              title={t`Models read images`}
              description={t`Turn on if they do. Balloon reading needs it.`}
            />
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
  /** A compatible server may need no key. */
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

function SlotRow({
  slot,
  models,
  placeholder
}: {
  slot: "smart" | "fast";
  models: ModelOption[];
  placeholder: string;
}) {
  const { t, i18n } = useLingui();
  // The drawer renders again on every keystroke; the list changes only with
  // the locale. `i18n` keeps its identity when the locale changes.
  const locale = i18n.locale;
  const users = useMemo(() => {
    const titles = CONFIGURABLE_AI_FEATURES.filter(
      (feature) => AI_FEATURES[feature].slot === slot
    ).map((feature) => i18n._(FEATURE_COPY[feature].title));
    const list = new Intl.ListFormat(locale, {
      style: "long",
      type: "conjunction"
    });
    return list.format(titles);
  }, [i18n, locale, slot]);
  const title = slot === "smart" ? t`Smart model` : t`Fast model`;

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5 @lg:flex-row @lg:items-center @lg:gap-4">
      <RowText title={title} description={t`Used by ${users}.`} />
      <div className="w-full shrink-0 @lg:w-72">
        <ModelPicker
          name={slot === "smart" ? "smartModel" : "fastModel"}
          label={title}
          models={models}
          placeholder={placeholder}
        />
      </div>
    </div>
  );
}

function FeatureRow({
  feature,
  models,
  choice
}: {
  feature: ConfigurableAiFeature;
  models: ModelOption[];
  choice: Choice | null;
}) {
  const { t, i18n } = useLingui();
  const title = i18n._(FEATURE_COPY[feature].title);
  const [enabled] = useControlField<boolean | string>(
    featureEnabledKey(feature)
  );
  const on = isOn(enabled);
  const slot = AI_FEATURES[feature].slot;

  let readout: string;
  if (!on) readout = t`Off`;
  else if (!choice) readout = slot === "smart" ? t`Smart model` : t`Fast model`;
  else if (choice.kind === "off") readout = t`No model`;
  else {
    const model = choice.ref.model;
    readout =
      choice.keySource === "instance"
        ? t`Built-in · ${model}`
        : slot === "smart"
          ? t`Smart · ${model}`
          : t`Fast · ${model}`;
  }

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5 @lg:flex-row @lg:items-center @lg:gap-4">
      <RowText
        title={title}
        description={i18n._(FEATURE_COPY[feature].description)}
        problem={on && choice?.kind === "off" ? choice.reason : undefined}
      />
      <div className="flex w-full shrink-0 items-center gap-3 @lg:w-72">
        <div className="min-w-0 flex-1">
          <ModelPicker
            name={featureModelKey(feature)}
            label={t`Model for ${title}`}
            models={models}
            placeholder={readout}
            isDisabled={!on}
          />
        </div>
        <FormSwitch name={featureEnabledKey(feature)} label={title} />
      </div>
    </div>
  );
}

function FallbackRow({ context }: { context: AiSettingsContext | null }) {
  const { t } = useLingui();
  const title = t`Only use your providers`;

  if (context?.controlled) {
    return (
      <div className="flex items-center gap-4 px-3 py-2.5">
        <RowText
          title={title}
          description={t`Always on: this is a controlled environment.`}
        />
        <div className="shrink-0">
          <Switch checked disabled aria-label={title} />
          <input type="hidden" name="ownProvidersOnly" value="true" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-4 px-3 py-2.5">
      <RowText
        title={title}
        description={
          context && !context.instanceModel
            ? t`This server has no built-in AI, so each feature needs one of your providers either way.`
            : t`When off, a feature with no model from your providers uses the built-in AI.`
        }
      />
      <div className="shrink-0">
        <FormSwitch name="ownProvidersOnly" label={title} />
      </div>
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
