// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { patchIntegrationState } from "../../integrations/secrets";
import { getMountClient } from "./client";
import { MOUNT_INTEGRATION_ID } from "./constants";
import {
  type MountEnumValue,
  type MountIssueField,
  type MountIssueStatus,
  type MountIssueType,
  type MountNcConfig,
  type MountNcDispositionAction,
  type MountNcFields,
  type MountNcStatusMatch,
  type MountObjectField
} from "./nc-types";
import { matchCompanyType } from "./publish";
import { getMountIntegration } from "./service";

const logger = getLogger("ee", "mount-nc-setup");

/**
 * Mount's standard NC template ("Incidents and nonconformities") keeps this
 * id on every tenant seen so far. A tenant without it is matched by title.
 */
const MOUNT_STANDARD_NC_DEFINITION_ID = "fec50ee1-70f1-4164-85a4-e493c2a60af7";

const FILLED_BY_CARBON =
  "Filled by Carbon from the NC raised there. Change it in Carbon.";

const MOUNT_NC_HELP_TEXT = {
  parts: `${FILLED_BY_CARBON} It is the part with the problem, which can be a component of the job's part.`,
  customer: FILLED_BY_CARBON,
  supplier: FILLED_BY_CARBON,
  quantity: `${FILLED_BY_CARBON} The number of affected units.`,
  serials: `${FILLED_BY_CARBON} Every affected serial or batch number, separated by commas.`,
  closureDisposition:
    "Choose what happens to the affected parts. Carbon acts on it when the NC closes."
} as const;

/** The closure disposition values Carbon creates, and what each one does. */
export const MOUNT_NC_DISPOSITION_VALUES: {
  title: string;
  action: MountNcDispositionAction;
  description: string;
}[] = [
  {
    title: "Use as is",
    action: "useAsIs",
    description: "Carbon sets Use As Is on every part and completes the NC."
  },
  {
    title: "Rework",
    action: "rework",
    description: "Carbon sets Rework on every part and completes the NC."
  },
  {
    title: "Scrap, serial part",
    action: "scrapSerial",
    description:
      "Carbon completes the NC and scraps each unit on it. A part without serial numbers goes to a person in Carbon."
  },
  {
    title: "Scrap, batch or non-serial part",
    action: "person",
    description:
      "Carbon lists the NC under Ready to complete. A person enters what was scrapped."
  },
  {
    title: "Return to supplier",
    action: "person",
    description:
      "Carbon lists the NC under Ready to complete. A person raises the supplier return."
  },
  {
    title: "Mixed",
    action: "person",
    description:
      "Carbon lists the NC under Ready to complete. A person sets each part."
  }
];

const CARBON_DISPOSITION_LIST = "Carbon closure disposition";

/**
 * The standard values to create on a closure disposition list: all of them
 * on an empty list, and the missing ones on Carbon's own list while it holds
 * only standard values, so a setup that failed part-way finishes it. A list
 * a person changed is left as it is.
 */
export function missingDispositionValues(
  values: { title: string }[],
  ownList: boolean
) {
  const standard = MOUNT_NC_DISPOSITION_VALUES.map((value, index) => ({
    ...value,
    sort: index + 1
  }));
  const titles = new Set(values.map((value) => value.title));
  const fill =
    values.length === 0 ||
    (ownList &&
      values.every((value) => standard.some((s) => s.title === value.title)));
  return fill ? standard.filter((value) => !titles.has(value.title)) : [];
}

/** What a closure disposition value says it makes Carbon do. */
export function describeDisposition(title: string): string {
  const known = MOUNT_NC_DISPOSITION_VALUES.find(
    (entry) => entry.title.toLowerCase() === title.trim().toLowerCase()
  );
  if (known) return known.description;
  const action = suggestDispositionAction(title);
  return (
    MOUNT_NC_DISPOSITION_VALUES.find(
      (entry) => entry.action === action && action !== "person"
    )?.description ??
    "Carbon lists the NC under Ready to complete. A person sets each part."
  );
}

/** Suggest the match of each status from its stage and its name. */
export function suggestStatusMatch(
  status: Pick<MountIssueStatus, "title" | "systemStatus">
): MountNcStatusMatch {
  const title = status.title.toLowerCase();
  if (/reject|cancel|void|withdrawn/.test(title)) return "rejected";
  if (status.systemStatus === "published") return "closed";
  if (status.systemStatus === "archived") return "rejected";
  return "open";
}

/** Suggest what Carbon does with a closure disposition value, from its title. */
export function suggestDispositionAction(
  title: string
): MountNcDispositionAction {
  const normalized = title
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
  if (normalized === "use as is") return "useAsIs";
  if (normalized === "rework") return "rework";
  if (
    /scrap/.test(normalized) &&
    /serial/.test(normalized) &&
    !/non serial/.test(normalized)
  ) {
    return "scrapSerial";
  }
  return "person";
}

/**
 * The company links an NC cannot carry because the template has no field for
 * them. A template holds one company link, so one side is usually missing.
 */
export function unsentCompanyFields(
  fields: Pick<MountNcFields, "customer" | "supplier">
): ("customer" | "supplier")[] {
  return (["customer", "supplier"] as const).filter((key) => !fields[key]);
}

/**
 * Suggest the Carbon-owned fields by type and name. A field that two
 * candidates could fill is left unmatched: never guess a match.
 */
export function suggestFields(
  fields: MountIssueField[],
  partDefinitionId: string | null
): MountNcFields {
  const enabled = fields.filter((field) => field.enabled !== false);
  const pick = (test: (field: MountIssueField) => boolean) => {
    const matches = enabled.filter(test);
    return matches.length === 1 ? (matches[0]?.id ?? null) : null;
  };
  const titled = (field: MountIssueField, pattern: RegExp) =>
    pattern.test(field.title.toLowerCase());
  const selects = (field: MountIssueField, type: string) =>
    /selector$/i.test(field.valueType) &&
    !/^enum/i.test(field.valueType) &&
    field.selectorOptions?.type === type;

  return {
    severity: pick(
      (f) => f.valueType === "enumSelector" && titled(f, /^severity$/)
    ),
    parts: pick(
      (f) =>
        selects(f, "object") &&
        (partDefinitionId
          ? f.selectorOptions?.definitionId === partDefinitionId
          : titled(f, /^parts?$/))
    ),
    customer: pick((f) => selects(f, "company") && titled(f, /customer/)),
    supplier: pick((f) => selects(f, "company") && titled(f, /supplier/)),
    quantity: pick((f) => f.valueType === "number" && titled(f, /quantity/)),
    serials: pick(
      (f) =>
        (f.valueType === "string" || f.valueType === "text") &&
        titled(f, /serial/)
    ),
    closureDisposition: pick(
      (f) => f.valueType === "enumSelector" && titled(f, /closure disposition/)
    ),
    closingComment: pick(
      (f) =>
        (f.valueType === "text" || f.valueType === "string") &&
        titled(f, /closing comment/)
    )
  };
}

/** Carbon priority to Mount severity: Low to Minor, Medium to Serious, High to Critical, Critical to Blocker. */
export function suggestSeverity(
  values: MountEnumValue[]
): MountNcConfig["severity"] {
  const byTitle = (title: string) =>
    values.find((value) => value.title.trim().toLowerCase() === title)?.id ??
    null;
  // A three-level scale (the standard template's) gives Carbon's Critical its
  // highest level too.
  return {
    Low: byTitle("minor"),
    Medium: byTitle("serious"),
    High: byTitle("critical"),
    Critical: byTitle("blocker") ?? byTitle("critical")
  };
}

export function suggestTypes(types: MountIssueType[]): MountNcConfig["types"] {
  const one = (pattern: RegExp) => {
    const matches = types.filter((type) =>
      pattern.test(type.title.trim().toLowerCase())
    );
    return matches.length === 1 ? (matches[0]?.id ?? null) : null;
  };
  // Named for production first, then the standard template's own names.
  return {
    production: one(/production/) ?? one(/^product$/) ?? one(/^quality$/),
    customer: one(/customer/) ?? one(/^complaint$/)
  };
}

/** The production order field that lists a template's NCs: Mount only accepts the link from there. */
export function findProductionOrderLink(
  objectFields: MountObjectField[],
  ncDefinitionId: string
): { definitionId: string; fieldId: string } | null {
  const field = objectFields.find(
    (entry) =>
      entry.selectorOptions?.type === "issue" &&
      entry.selectorOptions?.definitionId === ncDefinitionId
  );
  return field ? { definitionId: field.definitionId, fieldId: field.id } : null;
}

export type MountNcSetupResult = {
  config: MountNcConfig;
  created: string[];
  warnings: string[];
};

type StoredSettings = {
  partDefinitionSlug?: string;
  customerTypeTitle?: string;
  supplierTypeTitle?: string;
};

/**
 * Read the NC template from Mount, add what the loop needs (the closure
 * disposition list, quantity and serial number fields, with help text), and
 * store every match on the integration. NCs are sent from when the switch
 * goes on, never from the setup (`loadMountNcState`).
 */
export async function runMountNcSetup({
  serviceRole,
  companyId,
  userId
}: {
  serviceRole: SupabaseClient<Database>;
  companyId: string;
  userId: string;
}): Promise<MountNcSetupResult> {
  const api = getMountClient();
  const integration = await getMountIntegration(serviceRole, companyId);
  if (integration.error) throw integration.error;
  const row = integration.data?.[0];
  if (!row) throw new Error("Mount integration not found for company");
  const stored = (row.metadata ?? {}) as StoredSettings;

  const created: string[] = [];
  const warnings: string[] = [];

  const definitions = await api.listIssueDefinitions(companyId);
  const definition =
    definitions.find((entry) => entry.id === MOUNT_STANDARD_NC_DEFINITION_ID) ??
    oneOf(
      definitions.filter((entry) =>
        /non-?conformit|incidents?/i.test(entry.title)
      )
    );
  if (!definition) {
    throw new Error(
      "Mount has no NC template Carbon can recognise. Its standard template is called Incidents and nonconformities."
    );
  }
  const definitionId = definition.id;

  const partDefinition = stored.partDefinitionSlug
    ? await api.findObjectDefinitionBySlug(companyId, stored.partDefinitionSlug)
    : null;
  const partDefinitionId = partDefinition?.id ?? null;

  let fields = await api.listIssueFields(companyId, definitionId);
  let matched = suggestFields(fields, partDefinitionId);

  const ensureField = async (
    key: keyof MountNcFields,
    spec: Parameters<typeof api.createIssueField>[1]
  ) => {
    if (matched[key]) return;
    const field = await api.createIssueField(companyId, spec);
    created.push(`Field "${spec.title}"`);
    fields = [...fields, field];
    matched = { ...matched, [key]: field.id };
  };

  if (!matched.closureDisposition) {
    // A list a setup that failed part-way made is used again, not made twice.
    const existing = (await api.listEnumDefinitions(companyId)).find(
      (definition) => definition.title === CARBON_DISPOSITION_LIST
    );
    const enumDefinition =
      existing ??
      (await api.createEnumDefinition(companyId, CARBON_DISPOSITION_LIST));
    if (!existing) created.push(`Choice list "${CARBON_DISPOSITION_LIST}"`);
    await ensureField("closureDisposition", {
      definitionId,
      title: CARBON_DISPOSITION_LIST,
      valueType: "enumSelector",
      enumDefinitionId: enumDefinition.id,
      helpText: MOUNT_NC_HELP_TEXT.closureDisposition
    });
  }
  await ensureField("quantity", {
    definitionId,
    title: "Quantity",
    valueType: "number",
    helpText: MOUNT_NC_HELP_TEXT.quantity
  });
  await ensureField("serials", {
    definitionId,
    title: "Serial and batch numbers",
    valueType: "string",
    helpText: MOUNT_NC_HELP_TEXT.serials
  });
  if (partDefinitionId) {
    await ensureField("parts", {
      definitionId,
      title: "Parts",
      valueType: "multiSelector",
      twoWayRelation: true,
      selectorOptions: {
        type: "object",
        definitionId: partDefinitionId,
        allowCreate: false
      },
      helpText: MOUNT_NC_HELP_TEXT.parts
    });
  } else {
    warnings.push(
      "Parts are not sent: set the part definition slug in the integration settings."
    );
  }
  // Mount allows one company link per template, so only a template with
  // neither gets one, for customers.
  if (!matched.customer && !matched.supplier) {
    await ensureField("customer", {
      definitionId,
      title: "Customer",
      valueType: "multiSelector",
      selectorOptions: { type: "company", allowCreate: false },
      helpText: MOUNT_NC_HELP_TEXT.customer
    });
  }
  for (const missing of unsentCompanyFields(matched)) {
    warnings.push(
      missing === "customer"
        ? "Customers are not sent: the template has no customer field, and Mount allows only one company field per template."
        : "Suppliers are not sent: the template has no supplier field, and Mount allows only one company field per template."
    );
  }

  await writeHelpText(companyId, fields, matched, warnings);

  const dispositionField = fields.find(
    (field) => field.id === matched.closureDisposition
  );
  const dispositions = dispositionField?.enumDefinitionId
    ? await ensureDispositionValues(
        companyId,
        dispositionField.enumDefinitionId,
        dispositionField.title === CARBON_DISPOSITION_LIST,
        created,
        warnings
      )
    : [];

  const severityField = fields.find((field) => field.id === matched.severity);
  const severity = severityField?.enumDefinitionId
    ? suggestSeverity(
        await api.listEnumValues(companyId, severityField.enumDefinitionId)
      )
    : { Low: null, Medium: null, High: null, Critical: null };
  if (!matched.severity)
    warnings.push("Priority is not sent: the template has no Severity field.");

  const statuses = (await api.listIssueStatuses(companyId, definitionId))
    .toSorted((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
    .map((status) => ({
      id: status.id,
      title: status.title,
      match: suggestStatusMatch(status),
      isDefault: status.isDefault === true
    }));
  if (!statuses.some((status) => status.match === "closed")) {
    warnings.push(
      "No status is matched as Closed, so Carbon will never complete an NC from Mount."
    );
  }

  const types = suggestTypes(await api.listIssueTypes(companyId, definitionId));
  if (!types.production) {
    warnings.push("No production NC type found: NCs are sent without a type.");
  }

  const productionOrder = await findProductionOrder(companyId, definitionId);
  if (!productionOrder) {
    warnings.push(
      "Jobs are not linked: no production order field in Mount lists NCs of this template."
    );
  }

  const companyTypes = await api.listCompanyTypes(companyId);
  const customerType = matchCompanyType(
    companyTypes,
    stored.customerTypeTitle?.trim() || "Customer"
  );
  const supplierType = matchCompanyType(
    companyTypes,
    stored.supplierTypeTitle?.trim() || "Supplier"
  );

  const now = datetime.timestamp();
  const config: MountNcConfig = {
    version: 1,
    definitionId,
    definitionTitle: definition.title,
    configuredAt: now,
    types,
    statuses,
    fields: matched,
    severity,
    dispositions,
    partDefinitionId,
    customerTypeId: customerType?.id ?? null,
    supplierTypeId: supplierType?.id ?? null,
    productionOrder,
    warnings
  };

  await patchIntegrationState(serviceRole, companyId, MOUNT_INTEGRATION_ID, {
    metadata: { nc: config },
    updatedBy: userId
  });

  logger.info("Mount NC setup stored", {
    companyId,
    created: created.length,
    warnings: warnings.length
  });
  return { config, created, warnings };
}

async function ensureDispositionValues(
  companyId: string,
  enumDefinitionId: string,
  ownList: boolean,
  created: string[],
  warnings: string[]
): Promise<MountNcConfig["dispositions"]> {
  const api = getMountClient();
  let values = await api.listEnumValues(companyId, enumDefinitionId);
  const missing = missingDispositionValues(values, ownList);
  for (const value of missing) {
    values.push(
      await api.createEnumValue(companyId, {
        definitionId: enumDefinitionId,
        title: value.title,
        description: value.description,
        sort: value.sort
      })
    );
  }
  if (missing.length > 0) {
    created.push(`${missing.length} closure disposition values`);
  }
  values = values.toSorted((a, b) => (a.sort ?? 0) - (b.sort ?? 0));

  const dispositions = values.map((value) => ({
    id: value.id,
    title: value.title,
    action: suggestDispositionAction(value.title)
  }));

  for (const value of values) {
    const description = describeDisposition(value.title);
    if (value.description === description) continue;
    try {
      await api.updateEnumValue(companyId, value.id, { description });
    } catch (error) {
      logger.warning("Failed to write a closure disposition description", {
        companyId,
        error
      });
      warnings.push(
        `Mount refused the description of "${value.title}". Add it in Mount: ${description}`
      );
    }
  }
  return dispositions;
}

/** Help text on every field Carbon fills; one refused write is a warning, not a failed setup. */
async function writeHelpText(
  companyId: string,
  fields: MountIssueField[],
  matched: MountNcFields,
  warnings: string[]
) {
  const api = getMountClient();
  const keys = [
    "parts",
    "customer",
    "supplier",
    "quantity",
    "serials",
    "closureDisposition"
  ] as const;
  for (const key of keys) {
    const field = fields.find((entry) => entry.id === matched[key]);
    const helpText = MOUNT_NC_HELP_TEXT[key];
    if (!field || field.helpText === helpText) continue;
    try {
      await api.updateIssueField(companyId, field.id, { helpText });
    } catch (error) {
      logger.warning("Failed to write Mount field help text", {
        companyId,
        error
      });
      warnings.push(
        `Mount refused the help text of "${field.title}". Add it in Mount: ${helpText}`
      );
    }
  }
}

async function findProductionOrder(companyId: string, ncDefinitionId: string) {
  const api = getMountClient();
  const definition = await api.findObjectDefinitionBySlug(
    companyId,
    "production-order"
  );
  if (!definition) return null;
  return findProductionOrderLink(
    await api.listObjectFields(companyId, definition.id),
    ncDefinitionId
  );
}

function oneOf<T>(entries: T[]): T | null {
  return entries.length === 1 ? (entries[0] ?? null) : null;
}
