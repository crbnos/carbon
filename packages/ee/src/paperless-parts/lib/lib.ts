// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { openai } from "@ai-sdk/openai";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { storage } from "@carbon/files";
import { supportedModelTypes } from "@carbon/files/cad";
import { TiptapText } from "@carbon/files/markdown";
import { processImage } from "@carbon/files/media";
import { initNodeImageCodecs } from "@carbon/files/media/node";
import { getLogger } from "@carbon/logger";
import { getMaterialDescription, getMaterialId } from "@carbon/utils/items";
import { openAiCategorizationModel } from "@carbon/utils/llm";
import { stripSpecialCharacters } from "@carbon/utils/string";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText, Output } from "ai";
import { nanoid } from "nanoid";
import { z } from "zod";
import type {
  ComponentChild,
  PaperlessPartsClient,
  QuoteComponent,
  QuoteCostingVariable,
  QuoteItem
} from "./client";
import type {
  AddressSchema,
  ContactSchema,
  FacilitySchema,
  OrderItemSchema,
  OrderSchema,
  SalesPersonSchema
} from "./schemas";
import { calculatePromisedDate } from "./utils";

const logger = getLogger("ee", "paperless-parts");

/**
 * A write an import needs did not save. The import stops, and the job removes
 * the quote or sales order it was filling (`removeImportedDocument`), so no
 * run reports success over a partial one.
 * Files (thumbnails, supporting files, models) are not such writes: they are
 * downloads from Paperless Parts, and a quote stands without them.
 */
class PaperlessImportError extends Error {
  override name = "PaperlessImportError";
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Returns `result` when it carries no error, narrowed to its success
 *  branch.
 *
 *  @throws PaperlessImportError saying `what` failed, with the database error
 *  as its cause. */
function orThrow<T extends { error: { message: string } | null }>(
  result: T,
  what: string
): Extract<T, { error: null }> {
  if (result.error) {
    throw new PaperlessImportError(`${what}: ${result.error.message}`, {
      cause: result.error
    });
  }
  return result as Extract<T, { error: null }>;
}

/** The documents an import fills, by table: each is mapped to Paperless
 *  Parts under its table name. */
type ImportedDocument = "quote" | "salesOrder";

/**
 * Removes a quote or sales order an import could not finish, with its
 * Paperless Parts mapping. The mapping has no foreign key to the document:
 * left behind, it makes a replay report "already exists" for a document that
 * is gone. The document goes first: if the mapping then fails to go, a replay
 * finds it and stops, which is better than a replay importing a second copy
 * beside a document left behind.
 *
 * @throws PaperlessImportError when either delete fails.
 */
export async function removeImportedDocument(
  carbon: SupabaseClient<Database>,
  {
    table,
    id,
    companyId
  }: { table: ImportedDocument; id: string; companyId: string }
) {
  orThrow(
    await carbon.from(table).delete().eq("id", id).eq("companyId", companyId),
    `Failed to remove the ${table}`
  );
  orThrow(
    await carbon
      .from("externalIntegrationMapping")
      .delete()
      .eq("entityType", table)
      .eq("entityId", id)
      .eq("integration", "paperlessId")
      .eq("companyId", companyId),
    `Failed to remove the ${table}'s Paperless Parts mapping`
  );
}

/** How far an import of a document got, kept on its mapping. A mapping
 *  written before this existed has none, and counts as finished. */
type ImportProgress = "started" | "finished";

/**
 * Maps a quote or sales order the import just made to its Paperless Parts id,
 * marked started. Written before the lines, so a replay finds it and does not
 * import a second copy; `markImportFinished` marks it once the lines are in.
 *
 * @throws PaperlessImportError when the mapping does not save.
 */
export async function mapImportedDocument(
  carbon: SupabaseClient<Database>,
  args: {
    table: ImportedDocument;
    id: string;
    externalId: string;
    companyId: string;
  }
) {
  orThrow(
    await carbon.from("externalIntegrationMapping").insert({
      entityType: args.table,
      entityId: args.id,
      integration: "paperlessId",
      externalId: args.externalId,
      companyId: args.companyId,
      allowDuplicateExternalId: false,
      metadata: { import: "started" satisfies ImportProgress }
    }),
    `Failed to map the ${args.table} to Paperless Parts`
  );
}

/**
 * Marks the import of a quote or sales order finished: every line is in.
 *
 * @throws PaperlessImportError when the mapping is not updated.
 */
export async function markImportFinished(
  carbon: SupabaseClient<Database>,
  {
    table,
    id,
    companyId
  }: { table: ImportedDocument; id: string; companyId: string }
) {
  orThrow(
    await carbon
      .from("externalIntegrationMapping")
      .update({ metadata: { import: "finished" satisfies ImportProgress } })
      .eq("entityType", table)
      .eq("entityId", id)
      .eq("integration", "paperlessId")
      .eq("companyId", companyId)
      .select("id")
      .single(),
    `Failed to mark the ${table}'s import finished`
  );
}

/**
 * The quote or sales order a finished import of `externalId` made, or null
 * when there is none and the caller should import it. What an unfinished
 * import left (one stopped part way, or whose removal failed) is removed
 * first: a mapping alone is no proof the import finished. Imports run one per
 * company at a time, so a started mapping is never another run's work.
 *
 * @throws PaperlessImportError when a read or a removal fails.
 */
export async function finishedImportOf(
  carbon: SupabaseClient<Database>,
  {
    table,
    externalId,
    companyId
  }: { table: ImportedDocument; externalId: string; companyId: string }
): Promise<string | null> {
  const mapping = orThrow(
    await carbon
      .from("externalIntegrationMapping")
      .select("entityId, metadata")
      .eq("entityType", table)
      .eq("integration", "paperlessId")
      .eq("externalId", externalId)
      .eq("companyId", companyId)
      .maybeSingle(),
    `Failed to read the ${table}'s Paperless Parts mapping`
  ).data;
  if (!mapping) return null;

  const document = orThrow(
    await carbon
      .from(table)
      .select("id")
      .eq("id", mapping.entityId)
      .eq("companyId", companyId)
      .maybeSingle(),
    `Failed to read the mapped ${table}`
  ).data;
  const progress = (mapping.metadata as { import?: ImportProgress } | null)
    ?.import;
  if (document && progress !== "started") return document.id;

  await removeImportedDocument(carbon, {
    table,
    id: mapping.entityId,
    companyId
  });
  return null;
}

async function lookupEntityByPaperlessId(
  carbon: SupabaseClient<Database>,
  entityType: string,
  integration: string,
  externalId: string,
  companyId: string
): Promise<string | null> {
  const { data } = await carbon
    .from("externalIntegrationMapping")
    .select("entityId")
    .eq("entityType", entityType)
    .eq("integration", integration)
    .eq("externalId", externalId)
    .eq("companyId", companyId)
    .maybeSingle();
  return data?.entityId ?? null;
}

async function createPaperlessMapping(
  carbon: SupabaseClient<Database>,
  entityType: string,
  entityId: string,
  integration: string,
  externalId: string,
  companyId: string
): Promise<void> {
  orThrow(
    await getCarbonServiceRole()
      .from("externalIntegrationMapping")
      .delete()
      .eq("entityType", entityType)
      .eq("entityId", entityId)
      .eq("integration", integration)
      // A part's entityId is its readableId, which other companies share.
      .eq("companyId", companyId),
    `Failed to clear the ${entityType} mapping`
  );
  // The external id moves to this entity. A row left on another one (an item
  // deleted in Carbon keeps its mapping) would break the unique external id.
  orThrow(
    await getCarbonServiceRole()
      .from("externalIntegrationMapping")
      .delete()
      .eq("entityType", entityType)
      .eq("integration", integration)
      .eq("externalId", String(externalId))
      .eq("companyId", companyId),
    `Failed to clear the ${entityType} mapping of ${externalId}`
  );

  orThrow(
    await carbon.from("externalIntegrationMapping").insert({
      entityType,
      entityId,
      integration,
      externalId: String(externalId),
      companyId,
      allowDuplicateExternalId: false
    }),
    `Failed to map the ${entityType} to Paperless Parts`
  );
}

/**
 * Download file from external URL and convert to File object
 */
async function downloadFileFromUrl(
  url: string,
  filename: string
): Promise<File | null> {
  try {
    logger.info("Downloading a file", { url });
    const response = await fetch(url);

    if (!response.ok) {
      logger.error("Failed to download file from {url}: {responseStatusText}", {
        url,
        responseStatusText: response.statusText
      });
      return null;
    }

    const blob = await response.blob();
    const file = new File([blob], filename, { type: blob.type });

    logger.info("Downloaded a file", { filename, size: blob.size });
    return file;
  } catch (error) {
    logger.error("Error downloading file", { url, error });
    return null;
  }
}

/**
 * Check if file extension is a supported model type
 */
function isModelFile(filename: string): boolean {
  const extension = filename.toLowerCase().split(".").pop() || "";
  return supportedModelTypes.includes(extension);
}

const substanceSchema = z.object({
  substanceId: z
    .string()
    .describe("The ID of the best matching material substance"),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe("Confidence level of the match (0-1)"),
  reasoningText: z
    .string()
    .describe("Brief explanation of why this substance was chosen")
});

async function determineMaterialSubstance(
  carbon: SupabaseClient<Database>,
  materialInfo: {
    description: string;
    materialName: string;
    materialDisplayName: string;
    materialFamily: string;
    materialClass: string;
    processName: string;
  }
): Promise<z.infer<typeof substanceSchema> | null> {
  const substances = await carbon
    .from("materialSubstance")
    .select("id, name")
    .is("companyId", null);

  if (substances.error || !substances.data?.length) {
    logger.error("Failed to fetch material substances", {
      error: substances.error
    });
    return null;
  }

  try {
    const availableSubstances = substances.data
      .map((s) => `${s.id}: ${s.name}`)
      .join("\n");

    const { output: object } = await generateText({
      model: openai(openAiCategorizationModel),
      output: Output.object({ schema: substanceSchema }),
      prompt: `
      Based on the following material information, determine the best matching material substance from the available options.
      
      Material Information:
      - Description: ${materialInfo.description}
      - Material Name: ${materialInfo.materialName}
      - Material Display Name: ${materialInfo.materialDisplayName}
      - Material Family: ${materialInfo.materialFamily}
      - Material Class: ${materialInfo.materialClass}
      - Process Name: ${materialInfo.processName}
      
      Available Material Substances:
      ${availableSubstances}
      
      Select the substance that best matches the material information provided. Consider material type, grade, and common industry terminology.
      `,
      temperature: 0.2
    });

    return object;
  } catch (error) {
    logger.error("Failed to determine material substance using AI", {
      error
    });
    return null;
  }
}

const materialPropertiesSchema = z.object({
  gradeId: z
    .string()
    .describe("The ID of the best matching material grade")
    .nullable(),
  dimensionId: z
    .string()
    .describe("The ID of the best matching material dimension")
    .nullable(),
  finishId: z
    .string()
    .describe("The ID of the best matching material finish")
    .nullable(),
  typeId: z
    .string()
    .describe("The ID of the best matching material type")
    .nullable(),
  quantity: z.number().describe("The quantity of the material properties"),
  confidence: z.number().describe("Confidence level of the match (0-1)"),
  reasoningText: z
    .string()
    .describe("Brief explanation of why this material properties were chosen")
});

// Cache for material properties by substance ID
type MaterialPropertiesCache = {
  grades: Array<{ id: string; name: string }>;
  dimensions: Array<{ id: string; name: string; materialFormId: string }>;
  finishes: Array<{ id: string; name: string }>;
  types: Array<{ id: string; name: string; code: string }>;
  forms: Array<{ id: string; name: string; code: string }>;
  substance: { id: string; name: string; code: string };
  timestamp: number;
};

const materialPropertiesCache = new Map<string, MaterialPropertiesCache>();

// Cache TTL in milliseconds (30 minutes)
const CACHE_TTL = 30 * 60 * 1000;

/**
 * Clean expired cache entries
 */
function cleanExpiredCache(): void {
  const now = Date.now();
  for (const [key, value] of materialPropertiesCache.entries()) {
    if (now - value.timestamp > CACHE_TTL) {
      materialPropertiesCache.delete(key);
    }
  }
}

/**
 * Get cached material properties or fetch from database if not cached
 */
async function getCachedMaterialProperties(
  carbon: SupabaseClient<Database>,
  substanceId: string
): Promise<MaterialPropertiesCache | null> {
  // Clean expired entries periodically
  if (materialPropertiesCache.size > 0) {
    cleanExpiredCache();
  }

  const cached = materialPropertiesCache.get(substanceId);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached;
  }

  const [grades, dimensions, finishes, types, forms, substance] =
    await Promise.all([
      carbon
        .from("materialGrade")
        .select("id, name")
        .is("companyId", null)
        .eq("materialSubstanceId", substanceId),
      carbon
        .from("materialDimension")
        .select("id, name, materialFormId")
        .is("companyId", null)
        .or("materialFormId.eq.plate,materialFormId.eq.sheet"),
      carbon
        .from("materialFinish")
        .select("id, name")
        .is("companyId", null)
        .eq("materialSubstanceId", substanceId),
      carbon
        .from("materialType")
        .select("id, name, code")
        .is("companyId", null)
        .eq("materialSubstanceId", substanceId),
      carbon
        .from("materialForm")
        .select("id, name, code")
        .or("code.eq.plate,code.eq.sheet")
        .is("companyId", null),
      carbon
        .from("materialSubstance")
        .select("id, name, code")
        .eq("id", substanceId)
        .single()
    ]);

  // Check for any errors
  if (
    grades.error ||
    dimensions.error ||
    finishes.error ||
    types.error ||
    forms.error ||
    substance.error
  ) {
    logger.error("Error fetching material properties:", {
      grades: grades.error,
      dimensions: dimensions.error,
      finishes: finishes.error,
      types: types.error,
      forms: forms.error,
      substance: substance.error
    });
    return null;
  }

  if (!substance.data) {
    logger.error("Substance not found for ID: {substanceId}", { substanceId });
    return null;
  }

  // Create cache entry
  const cacheEntry: MaterialPropertiesCache = {
    grades: grades.data || [],
    dimensions: dimensions.data || [],
    finishes: finishes.data || [],
    types: types.data || [],
    forms: forms.data || [],
    substance: substance.data,
    timestamp: Date.now()
  };

  // Cache the result
  materialPropertiesCache.set(substanceId, cacheEntry);

  return cacheEntry;
}

/**
 * Clear all cached material properties
 */
export function clearMaterialPropertiesCache(): void {
  materialPropertiesCache.clear();
  logger.info("Material properties cache cleared");
}

/**
 * Get current cache statistics
 */
export function getMaterialPropertiesCacheStats(): {
  size: number;
  substances: string[];
  oldestEntry?: number;
  newestEntry?: number;
} {
  const substances = Array.from(materialPropertiesCache.keys());
  const timestamps = Array.from(materialPropertiesCache.values()).map(
    (v) => v.timestamp
  );

  return {
    size: materialPropertiesCache.size,
    substances,
    oldestEntry: timestamps.length > 0 ? Math.min(...timestamps) : undefined,
    newestEntry: timestamps.length > 0 ? Math.max(...timestamps) : undefined
  };
}

export type MaterialNamingDetails = {
  // IDs for database operations
  gradeId?: string | null;
  dimensionId?: string | null;
  finishId?: string | null;
  formId?: string;
  typeId?: string | null;

  // Names for getMaterialDescription
  materialType?: string;
  substance?: string;
  grade?: string;
  shape?: string;
  dimensions?: string;
  finish?: string;

  // Codes for getMaterialId
  materialTypeCode?: string;
  substanceCode?: string;
  shapeCode?: string;

  // Other properties
  quantity?: number;
  confidence?: number;
  reasoningText?: string;
};

type PaperlessPartsMaterialInput = {
  description?: string;
  material?: {
    display_name?: string;
    family?: string;
    material_class?: string;
    name?: string;
  };
  material_operations?: {
    costing_variables?: QuoteCostingVariable[];
  }[];
  process?: {
    name?: string;
  };
  quantities?: {
    quantity?: number;
  }[];
};

async function determineMaterialProperties(
  carbon: SupabaseClient<Database>,
  substanceId: string,
  materialInfo: PaperlessPartsMaterialInput
): Promise<MaterialNamingDetails | null> {
  // Get cached or fresh material properties
  const materialProperties = await getCachedMaterialProperties(
    carbon,
    substanceId
  );

  if (!materialProperties) {
    return null;
  }

  const { grades, dimensions, finishes, types, forms, substance } =
    materialProperties;

  // An AI failure is no match, as in determineMaterialSubstance: the import
  // goes on without the material rather than failing on OpenAI. Reading the
  // output can throw too (NoOutputGeneratedError on an empty response).
  const object = await generateText({
    model: openai(openAiCategorizationModel),
    output: Output.object({ schema: materialPropertiesSchema }),
    prompt: `
    Based on the following material information, determine the best matching material properties from the available options.

    If the material is sheet metal, the quantity returned should be the parts per sheet. Use the materialFormId from the dimension to determine the formId to return.
    
    Material Information:
    - Description: ${materialInfo.description}
    - Material Name: ${materialInfo.material?.name}
    - Material Display Name: ${materialInfo.material?.display_name}
    - Material Family: ${materialInfo.material?.family}
    - Material Class: ${materialInfo.material?.material_class}
    - Process Name: ${materialInfo.process?.name}

    - Material Metadata:
    ${materialInfo.material_operations
      ?.map((op) =>
        op.costing_variables
          ?.map((cv) => `- ${cv.label}: ${cv.value}`)
          .join("\n")
      )
      .filter(Boolean)
      .join("\n")}
    
    Available Material Properties:
    - Grades: ${grades.map((g) => `${g.id}: ${g.name}`).join("\n")}
    - Dimensions: ${dimensions
      .map((d) => `${d.id}: ${d.name}, ${d.materialFormId}`)
      .join("\n")}
    - Finishes: ${finishes.map((f) => `${f.id}: ${f.name}`).join("\n")}
    - Types: ${types.map((t) => `${t.id}: ${t.name}`).join("\n")}
    
    Select the properties that best match the material information provided. Consider material type, grade, and common industry terminology.
    `,
    temperature: 0.2
  })
    .then((generated) => generated.output)
    .catch((error: unknown) => {
      logger.error("Failed to determine material properties using AI", {
        error
      });
      return null;
    });
  if (!object) return null;

  if (object.confidence < 0.5) {
    return null;
  }

  const dimension = dimensions.find((d) => d.id === object.dimensionId);
  const form = forms.find((f) => f.id === dimension?.materialFormId);
  const grade = grades.find((g) => g.id === object.gradeId);
  const finish = finishes.find((f) => f.id === object.finishId);
  const type = types.find((t) => t.id === object.typeId);

  // Return enhanced structure with both IDs, names, and codes
  return {
    // IDs for database operations
    gradeId: object.gradeId,
    dimensionId: object.dimensionId,
    finishId: object.finishId,
    formId: dimension?.materialFormId,
    typeId: object.typeId,

    // Names for getMaterialDescription
    materialType: type?.name,
    substance: substance.name,
    grade: grade?.name,
    shape: form?.name,
    dimensions: dimension?.name,
    finish: finish?.name,

    // Codes for getMaterialId
    materialTypeCode: type?.code,
    substanceCode: substance.code,
    shapeCode: form?.code,

    // Other properties
    quantity: object.quantity,
    confidence: object.confidence,
    reasoningText: object.reasoningText
  };
}

/**
 * Get material properties with names and codes needed for getMaterialId and getMaterialDescription
 *
 * @example
 * ```typescript
 * const materialProps = await getMaterialProperties(client, materialId, companyId);
 * if (materialProps) {
 *   const newMaterialId = getMaterialId(materialProps);
 *   const newDescription = getMaterialDescription(materialProps);
 * }
 * ```
 *
 * @param carbon - Supabase client
 * @param materialId - The material ID (readableId)
 * @param companyId - The company ID
 * @returns Material naming details with both names and codes
 */
export async function getMaterialProperties(
  carbon: SupabaseClient<Database>,
  materialId: string,
  companyId: string
): Promise<MaterialNamingDetails | null> {
  try {
    const materialNamingDetails = await carbon
      .rpc("get_material_naming_details", { readable_id: materialId })
      .single();

    if (materialNamingDetails.error || !materialNamingDetails.data) {
      logger.error("Failed to get material naming details", {
        error: materialNamingDetails.error
      });
      return null;
    }

    const details = materialNamingDetails.data;

    return {
      // IDs for database operations (not available from this function)
      gradeId: null,
      dimensionId: null,
      finishId: null,
      formId: undefined,
      typeId: null,

      // Names for getMaterialDescription
      materialType: details.materialType,
      substance: details.substance,
      grade: details.grade,
      shape: details.shape,
      dimensions: details.dimensions,
      finish: details.finish,

      // Codes for getMaterialId
      materialTypeCode: details.materialTypeCode,
      substanceCode: details.substanceCode,
      shapeCode: details.shapeCode,

      // Other properties
      quantity: undefined,
      confidence: undefined,
      reasoningText: undefined
    };
  } catch (error) {
    logger.error("Error getting material properties", { error });
    return null;
  }
}

/**
 * Finds or creates the material a laser, plasma or waterjet component is cut
 * from, with how much of it one part uses. Null when the component is cut by
 * another process, or the material cannot be identified (AI included).
 *
 * @throws PaperlessImportError when a read or write of the material fails.
 */
export async function getOrCreateMaterial(
  carbon: SupabaseClient<Database>,
  args: {
    input: PaperlessPartsMaterialInput;
    createdBy: string;
    companyId: string;
    defaultMethodType: "Purchase to Order" | "Pull from Inventory";
    defaultTrackingType: "Inventory" | "Non-Inventory" | "Batch";
  }
): Promise<{
  itemId: string;
  unitOfMeasureCode: string;
  quantity: number;
} | null> {
  if (
    args.input.process?.name?.toLowerCase().includes("laser") ||
    args.input.process?.name?.toLowerCase().includes("plasma") ||
    args.input.process?.name?.toLowerCase().includes("jet")
  ) {
    logger.info("Found material with laser, plasma, or jet process");
    const materialInfo = {
      description: args.input.description || "",
      materialName: args.input.material?.name || "",
      materialDisplayName: args.input.material?.display_name || "",
      materialFamily: args.input.material?.family || "",
      materialClass: args.input.material?.material_class || "",
      processName: args.input.process?.name || ""
    };

    const substanceResult = await determineMaterialSubstance(
      carbon,
      materialInfo
    );

    if (!substanceResult) {
      return null;
    }

    const materialPropertiesResult = await determineMaterialProperties(
      carbon,
      substanceResult.substanceId,
      args.input
    );

    if (!materialPropertiesResult) {
      return null;
    }

    // Use quantity from material properties AI determination, fallback to input quantity
    const quantity = materialPropertiesResult.quantity
      ? 1 / materialPropertiesResult.quantity
      : args.input.quantities?.[0]?.quantity || 1;

    let materialQuery = carbon
      .from("material")
      .select("id")
      .eq("companyId", args.companyId);

    if (substanceResult.substanceId) {
      materialQuery = materialQuery.eq(
        "materialSubstanceId",
        substanceResult.substanceId
      );
    } else {
      materialQuery = materialQuery.is("materialSubstanceId", null);
    }

    if (materialPropertiesResult?.gradeId) {
      materialQuery = materialQuery.eq(
        "gradeId",
        materialPropertiesResult.gradeId
      );
    } else {
      materialQuery = materialQuery.is("gradeId", null);
    }

    if (materialPropertiesResult?.dimensionId) {
      materialQuery = materialQuery.eq(
        "dimensionId",
        materialPropertiesResult.dimensionId
      );
    } else {
      materialQuery = materialQuery.is("dimensionId", null);
    }

    if (materialPropertiesResult?.finishId) {
      materialQuery = materialQuery.eq(
        "finishId",
        materialPropertiesResult.finishId
      );
    } else {
      materialQuery = materialQuery.is("finishId", null);
    }

    if (materialPropertiesResult?.typeId) {
      materialQuery = materialQuery.eq(
        "materialTypeId",
        materialPropertiesResult.typeId
      );
    } else {
      materialQuery = materialQuery.is("materialTypeId", null);
    }

    // The material's id includes its form, so match the form too. Without
    // it two materials can match, and treating that as "none" made a second
    // item collide with the existing one.
    if (materialPropertiesResult?.formId) {
      materialQuery = materialQuery.eq(
        "materialFormId",
        materialPropertiesResult.formId
      );
    } else {
      materialQuery = materialQuery.is("materialFormId", null);
    }

    const materialResult = orThrow(
      await materialQuery.limit(1).maybeSingle(),
      "Failed to look up the material"
    );

    if (materialResult.data) {
      const item = await carbon
        .from("item")
        .select("id, revision, unitOfMeasureCode")
        .eq("companyId", args.companyId)
        .eq("readableId", materialResult.data.id);

      orThrow(
        item,
        `Failed to read the item of material ${materialResult.data.id}`
      );
      if (!item.data?.length) {
        throw new PaperlessImportError(
          `Material ${materialResult.data.id} has no item`
        );
      }

      return {
        itemId: item.data[0]?.id ?? "",
        unitOfMeasureCode: item.data[0]?.unitOfMeasureCode ?? "EA",
        quantity
      };
    } else {
      const readableId = getMaterialId({
        materialTypeCode: materialPropertiesResult?.materialTypeCode,
        substanceCode: materialPropertiesResult?.substanceCode,
        grade: materialPropertiesResult?.grade,
        shapeCode: materialPropertiesResult?.shapeCode,
        dimensions: materialPropertiesResult?.dimensions,
        finish: materialPropertiesResult?.finish
      });
      const description = getMaterialDescription({
        materialType: materialPropertiesResult?.materialType,
        substance: materialPropertiesResult?.substance,
        grade: materialPropertiesResult?.grade,
        shape: materialPropertiesResult?.shape,
        dimensions: materialPropertiesResult?.dimensions,
        finish: materialPropertiesResult?.finish
      });

      const itemInsert = await carbon
        .from("item")
        .insert({
          readableId,
          name: description,
          type: "Material",
          replenishmentSystem: "Buy",
          defaultMethodType: args.defaultMethodType,
          itemTrackingType: args.defaultTrackingType,
          unitOfMeasureCode: "EA",
          active: true,
          companyId: args.companyId,
          createdBy: args.createdBy
        })
        .select("id, unitOfMeasureCode")
        .single();

      const createdItem = orThrow(
        itemInsert,
        `Failed to create material item ${readableId}`
      ).data;

      const materialData = {
        id: readableId,
        companyId: args.companyId,
        materialSubstanceId: substanceResult.substanceId,
        materialFormId: materialPropertiesResult?.formId,
        gradeId: materialPropertiesResult?.gradeId,
        dimensionId: materialPropertiesResult?.dimensionId,
        finishId: materialPropertiesResult?.finishId,
        materialTypeId: materialPropertiesResult?.typeId,
        createdBy: args.createdBy
      };

      const materialInsert = await carbon
        .from("material")
        .upsert(materialData)
        .select("id")
        .single();

      if (materialInsert.error) {
        // The item is new and nothing uses it yet: remove it, so the next
        // import makes the material again rather than finding half of it.
        const removed = await carbon
          .from("item")
          .delete()
          .eq("id", createdItem.id)
          .eq("companyId", args.companyId);
        if (removed.error) {
          logger.error("Failed to remove material item {readableId}", {
            readableId,
            error: removed.error
          });
        }
        orThrow(materialInsert, `Failed to create material ${readableId}`);
      }

      return {
        itemId: createdItem.id,
        unitOfMeasureCode: createdItem.unitOfMeasureCode ?? "EA",
        quantity
      };
    }
  }

  return null;
}

/**
 * Upload CAD model file and create model record
 */
async function uploadModelFile(
  carbon: SupabaseClient<Database>,
  args: {
    file: File;
    companyId: string;
    itemId: string;
    salesOrderLineId: string;
    createdBy: string;
  }
): Promise<boolean> {
  const { file, companyId, itemId, salesOrderLineId, createdBy } = args;

  try {
    // If the item already has a model linked, reuse it for the line so item and
    // line stay in sync — and so we don't overwrite the existing model's
    // thumbnail with a freshly uploaded one that hasn't been processed yet.
    const existingItem = await carbon
      .from("item")
      .select("modelUploadId")
      .eq("id", itemId)
      .single();

    if (existingItem.error) {
      logger.error("Failed to read item {itemId} before model upload", {
        itemId,
        error: existingItem.error
      });
      return false;
    }

    if (existingItem.data.modelUploadId) {
      const lineUpdate = await carbon
        .from("salesOrderLine")
        .update({ modelUploadId: existingItem.data.modelUploadId })
        .eq("id", salesOrderLineId);

      if (lineUpdate.error) {
        logger.error("Failed to link existing model to sales order line", {
          error: lineUpdate.error
        });
        return false;
      }

      logger.info(
        "Item already has a model; skipped the upload and linked the line to the existing model",
        {
          itemId,
          modelUploadId: existingItem.data.modelUploadId,
          fileName: file.name,
          salesOrderLineId
        }
      );
      return true;
    }

    const modelId = nanoid();
    const fileExtension = file.name.split(".").pop();
    const modelPath = `${companyId}/models/${modelId}.${fileExtension}`;

    logger.info("Uploading a CAD model", { fileName: file.name, modelPath });

    // Upload model to storage
    const modelUpload = await storage(carbon)
      .company(companyId)
      .upload(modelPath, file, {
        upsert: true
      });

    if (modelUpload.error) {
      logger.error("Failed to upload model {fileName}", {
        fileName: file.name,
        error: modelUpload.error
      });
      return false;
    }

    if (!modelUpload.data?.path) {
      logger.error("No path returned for uploaded model {fileName}", {
        fileName: file.name
      });
      return false;
    }

    // Create model record
    const modelRecord = await carbon.from("modelUpload").insert({
      id: modelId,
      modelPath: modelUpload.data.path,
      name: file.name,
      size: file.size,
      companyId,
      createdBy
    });

    if (modelRecord.error) {
      logger.error("Failed to create model record for {fileName}", {
        fileName: file.name,
        error: modelRecord.error
      });
      return false;
    }

    // Link the new model to both the line and the item so they stay in sync.
    const [lineUpdate, itemUpdate] = await Promise.all([
      carbon
        .from("salesOrderLine")
        .update({ modelUploadId: modelId })
        .eq("id", salesOrderLineId),
      carbon.from("item").update({ modelUploadId: modelId }).eq("id", itemId)
    ]);

    if (lineUpdate.error) {
      logger.error("Failed to link model to sales order line", {
        error: lineUpdate.error
      });
      return false;
    }

    if (itemUpdate.error) {
      logger.error("Failed to link model to item", { error: itemUpdate.error });
      return false;
    }

    logger.info("Uploaded a CAD model and linked it to the line and item", {
      fileName: file.name,
      salesOrderLineId,
      itemId
    });
    return true;
  } catch (error) {
    logger.error("Error uploading model", { fileName: file.name, error });
    return false;
  }
}

/**
 * Upload file to Carbon storage and create document record using upsertDocument
 */
async function uploadFileToItem(
  carbon: SupabaseClient<Database>,
  args: {
    file: File;
    companyId: string;
    itemId: string;
    createdBy: string;
  }
): Promise<boolean> {
  const { file, companyId, itemId } = args;

  if (file.name === "flat.step") return false;

  try {
    const storagePath = `${companyId}/parts/${itemId}/${stripSpecialCharacters(
      file.name
    )}`;

    logger.info("Uploading a file", { fileName: file.name, storagePath });

    const fileUpload = await storage(carbon)
      .company(companyId)
      .upload(storagePath, file, {
        cacheControl: `${12 * 60 * 60}`,
        upsert: true
      });

    if (fileUpload.error) {
      logger.error("Failed to upload file", {
        fileName: file.name,
        error: fileUpload.error
      });
      return false;
    }

    if (!fileUpload.data?.path) {
      logger.error("No path returned for uploaded file {fileName}", {
        fileName: file.name
      });
      return false;
    }

    return true;
  } catch (error) {
    logger.error("Error uploading file", { fileName: file.name, error });
    return false;
  }
}

/**
 * Download and upload supporting files for a component
 */
async function processSupportingFiles(
  carbon: SupabaseClient<Database>,
  args: {
    supportingFiles: Array<{ filename?: string; url?: string }>;
    companyId: string;
    lineId: string;
    itemId: string;
    sourceDocumentType: string;
    sourceDocumentId: string;
    createdBy: string;
  }
): Promise<void> {
  const { supportingFiles, companyId, lineId, itemId, createdBy } = args;

  if (!supportingFiles?.length) {
    return;
  }

  logger.info("Processing supporting files", {
    count: supportingFiles.length,
    lineId
  });

  let hasModel = false;

  for (const supportingFile of supportingFiles) {
    if (!supportingFile.url || !supportingFile.filename) {
      logger.warning("Skipping a supporting file with no URL or filename", {
        supportingFile
      });
      continue;
    }

    try {
      // Download the file
      const file = await downloadFileFromUrl(
        supportingFile.url,
        supportingFile.filename
      );

      if (!file) {
        logger.error(
          "Failed to download supporting file: {supportingFileFilename}",
          { supportingFileFilename: supportingFile.filename }
        );
        continue;
      }

      if (isModelFile(file.name) && !hasModel) {
        logger.info("Processing a file as a CAD model", {
          fileName: file.name
        });
        const uploadSuccess = await uploadModelFile(carbon, {
          file,
          companyId,
          itemId,
          salesOrderLineId: lineId,
          createdBy
        });

        if (uploadSuccess) {
          hasModel = true;
        } else {
          logger.error("Failed to upload CAD model: {supportingFileFilename}", {
            supportingFileFilename: supportingFile.filename
          });
        }
      } else {
        logger.info("Processing a file as a document", { fileName: file.name });
        const uploadSuccess = await uploadFileToItem(carbon, {
          file,
          companyId,
          itemId,
          createdBy
        });

        if (!uploadSuccess) {
          logger.error(
            "Failed to upload supporting file: {supportingFileFilename}",
            { supportingFileFilename: supportingFile.filename }
          );
        }
      }
    } catch (error) {
      logger.error("Error processing supporting file", {
        filename: supportingFile.filename,
        error
      });
    }
  }
}

export async function getCustomerIdAndContactId(
  carbon: SupabaseClient<Database>,
  paperless: PaperlessPartsClient<unknown>,
  args: {
    company: Database["public"]["Tables"]["company"]["Row"];
    contact: z.infer<typeof ContactSchema>;
    createdBy?: string;
  }
) {
  let customerId: string;
  let customerContactId: string | undefined;

  const { company, contact, createdBy = "system" } = args;

  if (!contact) {
    throw new Error("Missing contact from Paperless Parts");
  }

  // If the Paperless Parts quote contact has an account, get the customer from Carbon
  // based on the Paperless Parts ID
  // If the customer does not exist, create a new customer in Carbon

  if (contact.account) {
    const paperlessPartsCustomerId = contact.account?.id;

    const existingCustomerId = await lookupEntityByPaperlessId(
      carbon,
      "customer",
      "paperlessPartsId",
      String(paperlessPartsCustomerId!),
      company.id
    );

    if (existingCustomerId) {
      customerId = existingCustomerId;
    } else {
      const customerName = contact.account?.name!;

      // Try to find existing customer by name
      const existingCustomerByName = await carbon
        .from("customer")
        .select("id")
        .eq("companyId", company.id)
        .eq("name", customerName)
        .maybeSingle();

      if (existingCustomerByName.data) {
        customerId = existingCustomerByName.data.id;

        // Create the mapping for the existing customer
        await createPaperlessMapping(
          carbon,
          "customer",
          customerId,
          "paperlessPartsId",
          String(contact.account.id),
          company.id
        );
      } else {
        const newCustomer = await carbon
          .from("customer")
          .upsert(
            {
              companyId: company.id,
              name: customerName,
              currencyCode: company.baseCurrencyCode,
              createdBy
            },
            {
              onConflict: "name, companyId"
            }
          )
          .select()
          .single();

        if (newCustomer.error || !newCustomer.data) {
          logger.error("Failed to create customer in Carbon", {
            error: newCustomer.error
          });
          throw new Error("Failed to create customer in Carbon");
        }

        customerId = newCustomer.data.id;

        // Create the mapping for the new customer
        await createPaperlessMapping(
          carbon,
          "customer",
          customerId,
          "paperlessPartsId",
          String(contact.account.id),
          company.id
        );
      }
    }
  } else {
    // If the quote contact does not have an account, first search for existing accounts
    // in Paperless Parts by name before creating a new one
    const customerName = `${contact.first_name} ${contact.last_name}`.trim();

    // Search for existing accounts in Paperless Parts by name first
    const existingAccountsResponse = await paperless.accounts.listAccounts({
      search: customerName
    });

    let paperlessPartsAccountId: number = 0;
    let existingPaperlessAccount:
      | NonNullable<typeof existingAccountsResponse.data>[number]
      | undefined = undefined;

    if (
      existingAccountsResponse.data &&
      existingAccountsResponse.data.length > 0
    ) {
      // Look for an exact name match
      existingPaperlessAccount = existingAccountsResponse.data.find(
        (account) =>
          account.name?.trim().toLowerCase() === customerName.toLowerCase()
      );
    }

    if (existingPaperlessAccount) {
      // Use the existing account ID
      paperlessPartsAccountId = existingPaperlessAccount.id!;
    } else {
      // Create a new account in Paperless Parts
      let newPaperlessPartsAccount;
      try {
        newPaperlessPartsAccount = await paperless.accounts.createAccount({
          name: customerName
        });
      } catch (err) {
        // If an exception is thrown, try to read the error details
        if (err instanceof Response) {
          try {
            const errorBody = await err.text();
            logger.warning("Paperless Parts error response body", {
              errorBody
            });
          } catch (e) {
            logger.warning("Could not read the Paperless Parts error body", {
              error: e
            });
          }
        }
        // Set to an error state to trigger the fallback logic
        newPaperlessPartsAccount = { error: err, data: null };
      }

      if (newPaperlessPartsAccount.error) {
        // If we get an error creating the account (e.g., "An account with this name already exists"),
        // search again more thoroughly to find the existing account
        logger.warning(
          "Account creation failed in Paperless Parts; searching more thoroughly",
          { customerName }
        );

        // If the error is a Response object, try to get the actual error message
        if (newPaperlessPartsAccount.error instanceof Response) {
          try {
            const errorBody = await newPaperlessPartsAccount.error.text();
            logger.warning("Paperless Parts error response body", {
              errorBody
            });
          } catch (e) {
            logger.warning("Could not read the Paperless Parts error body", {
              error: e
            });
          }
        }

        // Try multiple search strategies to find the account
        const searchStrategies = [
          customerName.split(" ")[0], // First name only
          customerName.split(" ").pop() || customerName, // Last name only
          customerName // Full name again (in case initial search had timing issues)
        ];

        for (const searchTerm of searchStrategies) {
          const searchResponse = await paperless.accounts.listAccounts({
            search: searchTerm
          });

          if (searchResponse.data && searchResponse.data.length > 0) {
            // Look for an exact or close match
            existingPaperlessAccount = searchResponse.data.find((account) => {
              const accountNameLower = account.name?.trim().toLowerCase() || "";
              const customerNameLower = customerName.toLowerCase();
              return (
                accountNameLower === customerNameLower ||
                accountNameLower.includes(customerNameLower) ||
                customerNameLower.includes(accountNameLower)
              );
            });

            if (existingPaperlessAccount) {
              break;
            }
          }
        }

        // If still not found after all searches, try listing ALL accounts (with pagination if needed)
        if (!existingPaperlessAccount) {
          const allAccountsResponse = await paperless.accounts.listAccounts({});

          if (allAccountsResponse.data && allAccountsResponse.data.length > 0) {
            // Look for exact name match
            existingPaperlessAccount = allAccountsResponse.data.find(
              (account) =>
                account.name?.trim().toLowerCase() ===
                customerName.toLowerCase()
            );
          }
        }

        if (existingPaperlessAccount) {
          paperlessPartsAccountId = existingPaperlessAccount.id!;
        }

        // If we still haven't found an account, log the error but continue without throwing
        if (!existingPaperlessAccount) {
          logger.error(
            "Could not create or find account in Paperless Parts for: {customerName}",
            { customerName, error: newPaperlessPartsAccount.error }
          );
          // Use a fallback approach - we'll create the customer in Carbon without a Paperless Parts account ID
          paperlessPartsAccountId = 0; // Use 0 as a fallback to indicate no Paperless Parts account
        }
      } else if (!newPaperlessPartsAccount.data) {
        logger.error(
          "Failed to create account in Paperless Parts - no data returned"
        );
        paperlessPartsAccountId = 0; // Use 0 as a fallback
      } else {
        paperlessPartsAccountId = newPaperlessPartsAccount.data.id!;
      }
    }

    // Check if customer already exists in Carbon with this paperless account ID (if we have one)
    let existingCustomerIdByPaperless: string | null = null;
    if (paperlessPartsAccountId > 0) {
      existingCustomerIdByPaperless = await lookupEntityByPaperlessId(
        carbon,
        "customer",
        "paperlessPartsId",
        String(paperlessPartsAccountId),
        company.id
      );
    }

    if (existingCustomerIdByPaperless) {
      customerId = existingCustomerIdByPaperless;
    } else {
      // Try to find existing customer by name in Carbon
      const existingCustomerByName = await carbon
        .from("customer")
        .select("id")
        .eq("companyId", company.id)
        .eq("name", customerName)
        .maybeSingle();

      if (existingCustomerByName.data) {
        customerId = existingCustomerByName.data.id;

        // Create the mapping if we have a valid Paperless Parts account ID
        if (paperlessPartsAccountId > 0) {
          await createPaperlessMapping(
            carbon,
            "customer",
            customerId,
            "paperlessPartsId",
            String(paperlessPartsAccountId),
            company.id
          );
        }
      } else {
        // Create a new customer in Carbon
        const customerData: any = {
          companyId: company.id,
          name: customerName,
          currencyCode: company.baseCurrencyCode,
          createdBy
        };

        const newCustomer = await carbon
          .from("customer")
          .upsert(customerData, {
            onConflict: "name, companyId"
          })
          .select()
          .single();

        if (newCustomer.error || !newCustomer.data) {
          logger.error("Failed to create customer in Carbon", {
            error: newCustomer.error
          });
          throw new Error("Failed to create customer in Carbon");
        }

        customerId = newCustomer.data.id;

        // Create the mapping if we have a valid Paperless Parts account ID
        if (paperlessPartsAccountId > 0) {
          await createPaperlessMapping(
            carbon,
            "customer",
            customerId,
            "paperlessPartsId",
            String(paperlessPartsAccountId),
            company.id
          );
        }
      }
    }
  }

  // Get the contact ID from Carbon based on the Paperless Parts ID
  const paperlessPartsContactId = contact.id;

  // Look up the contact via the mapping table
  const existingContactId = await lookupEntityByPaperlessId(
    carbon,
    "contact",
    "paperlessPartsId",
    String(paperlessPartsContactId!),
    company.id
  );

  if (existingContactId) {
    // Find the customerContact for this contact
    const existingCustomerContact = await carbon
      .from("customerContact")
      .select("id")
      .eq("contactId", existingContactId)
      .maybeSingle();

    if (existingCustomerContact.data) {
      customerContactId = existingCustomerContact.data.id;
    }
  }

  if (!customerContactId) {
    // If there is no matching contact in Carbon, check if contact exists by email first.
    // Contacts may share an email: reuse one already on this customer, or the only match.
    const existingContactByEmail = await carbon
      .from("contact")
      .select("id, customerContact(customerId)")
      .eq("companyId", company.id)
      .eq("email", contact.email!)
      .eq("isCustomer", true)
      .order("id");

    if (existingContactByEmail.error) {
      logger.error("Failed to look up contact by email in Carbon", {
        error: existingContactByEmail.error
      });
      return {
        customerContactId: null,
        customerId
      };
    }

    const contactsWithEmail = existingContactByEmail.data;
    const reusableContact =
      contactsWithEmail.find((c) =>
        c.customerContact.some((link) => link.customerId === customerId)
      ) ??
      // Several contacts with this email and none on the customer: they are
      // other people's, so create a new one rather than take one over.
      (contactsWithEmail.length === 1 ? contactsWithEmail[0] : undefined);

    let contactId: string;

    if (reusableContact) {
      // Update the existing contact
      const updatedContact = await carbon
        .from("contact")
        .update({
          firstName: contact.first_name!,
          lastName: contact.last_name!
        })
        .eq("id", reusableContact.id)
        .select()
        .single();

      if (updatedContact.error || !updatedContact.data) {
        logger.error("Failed to update contact in Carbon", {
          error: updatedContact.error
        });
        return {
          customerContactId: null,
          customerId
        };
      }

      contactId = updatedContact.data.id;

      // Create the mapping for the existing contact
      await createPaperlessMapping(
        carbon,
        "contact",
        contactId,
        "paperlessPartsId",
        String(contact.id),
        company.id
      );
    } else {
      // Create a new contact in Carbon
      const newContact = await carbon
        .from("contact")
        .insert({
          companyId: company.id,
          firstName: contact.first_name!,
          lastName: contact.last_name!,
          email: contact.email!,
          isCustomer: true
        })
        .select()
        .single();

      if (newContact.error || !newContact.data) {
        logger.error("Failed to create contact in Carbon", {
          error: newContact.error
        });
        return {
          customerContactId: null,
          customerId
        };
      }

      contactId = newContact.data.id;

      // Create the mapping for the new contact
      await createPaperlessMapping(
        carbon,
        "contact",
        contactId,
        "paperlessPartsId",
        String(contact.id),
        company.id
      );
    }

    // Check if customerContact already exists for this customer and contact
    const existingCustomerContactLink = await carbon
      .from("customerContact")
      .select("id")
      .eq("customerId", customerId)
      .eq("contactId", contactId)
      .maybeSingle();

    if (existingCustomerContactLink.data) {
      customerContactId = existingCustomerContactLink.data.id;
    } else {
      const newCustomerContact = await carbon
        .from("customerContact")
        .insert({
          customerId,
          contactId,
          companyId: company.id
        })
        .select()
        .single();

      if (newCustomerContact.error || !newCustomerContact.data) {
        logger.error("Failed to create customerContact", {
          error: newCustomerContact.error
        });
        return {
          customerContactId: null,
          customerId
        };
      }

      customerContactId = newCustomerContact.data.id;
    }
  }

  return {
    customerId,
    customerContactId
  };
}

export async function getCustomerLocationIds(
  carbon: SupabaseClient<Database>,
  args: {
    customerId: string;
    company: Database["public"]["Tables"]["company"]["Row"];
    billingInfo?: z.infer<typeof AddressSchema>;
    shippingInfo?: z.infer<typeof AddressSchema>;
  }
) {
  let invoiceLocationId: string | null = null;
  let shipmentLocationId: string | null = null;

  const { customerId, company, billingInfo, shippingInfo } = args;

  // Handle billing info / invoice location
  if (billingInfo) {
    const paperlessPartsBillingId = billingInfo.id;

    const existingInvoiceLocationId = await lookupEntityByPaperlessId(
      carbon,
      "customerLocation",
      "paperlessPartsId",
      String(paperlessPartsBillingId!),
      company.id
    );

    if (existingInvoiceLocationId) {
      invoiceLocationId = existingInvoiceLocationId;
    } else {
      // Try to find existing address by addressLine1 and city
      const existingAddress = await carbon
        .from("address")
        .select("id")
        .eq("companyId", company.id)
        .ilike("addressLine1", billingInfo.address1!)
        .ilike("city", billingInfo.city!)
        .maybeSingle();

      let addressId: string | null = null;

      if (existingAddress.data) {
        // Check if there's already a customer location for this address and customer
        const existingCustomerLocation = await carbon
          .from("customerLocation")
          .select("id")
          .eq("customerId", customerId)
          .eq("addressId", existingAddress.data.id)
          .maybeSingle();

        if (existingCustomerLocation.data) {
          invoiceLocationId = existingCustomerLocation.data.id;
        } else {
          addressId = existingAddress.data.id;
        }
      }

      if (!invoiceLocationId) {
        if (!addressId) {
          let countryCode = billingInfo.country;

          if (countryCode && countryCode.length == 3) {
            const country = await carbon
              .from("country")
              .select("alpha2")
              .eq("alpha3", countryCode)
              .maybeSingle();

            if (country.data) {
              countryCode = country.data.alpha2;
            }
          }

          if (countryCode && countryCode.length > 3) {
            countryCode = countryCode.slice(0, 2);
          }

          // Create new address
          const newAddress = await carbon
            .from("address")
            .insert({
              companyId: company.id,
              addressLine1: billingInfo.address1!,
              addressLine2: billingInfo.address2 || null,
              city: billingInfo.city!,
              stateProvince: billingInfo.state!,
              postalCode: billingInfo.postal_code!,
              countryCode
            })
            .select()
            .single();

          if (newAddress.error || !newAddress.data) {
            logger.error("Failed to create billing address in Carbon", {
              error: newAddress.error
            });
            throw new Error("Failed to create billing address in Carbon");
          }

          addressId = newAddress.data.id;
        }

        // Create customer location
        const newCustomerLocation = await carbon
          .from("customerLocation")
          .insert({
            name:
              billingInfo.city && billingInfo.state
                ? `${billingInfo.city}, ${billingInfo.state}`
                : billingInfo.city || billingInfo.state || "",
            customerId,
            addressId,
            companyId: company.id
          })
          .select()
          .single();

        if (newCustomerLocation.error || !newCustomerLocation.data) {
          throw new Error(
            "Failed to create customer billing location in Carbon"
          );
        }

        invoiceLocationId = newCustomerLocation.data.id;

        // Create the mapping for the new billing location
        await createPaperlessMapping(
          carbon,
          "customerLocation",
          invoiceLocationId,
          "paperlessPartsId",
          String(billingInfo.id),
          company.id
        );
      }
    }
  }

  // Handle shipping info / shipment location
  if (shippingInfo) {
    const paperlessPartsShippingId = shippingInfo.id;

    const existingShipmentLocationId = await lookupEntityByPaperlessId(
      carbon,
      "customerLocation",
      "paperlessPartsId",
      String(paperlessPartsShippingId!),
      company.id
    );

    if (existingShipmentLocationId) {
      shipmentLocationId = existingShipmentLocationId;
    } else {
      // Try to find existing address by addressLine1 and city
      const existingAddress = await carbon
        .from("address")
        .select("id")
        .eq("companyId", company.id)
        .ilike("addressLine1", shippingInfo.address1!)
        .ilike("city", shippingInfo.city!)
        .maybeSingle();

      let addressId: string | null = null;

      if (existingAddress.data) {
        // Check if there's already a customer location for this address and customer
        const existingCustomerLocation = await carbon
          .from("customerLocation")
          .select("id")
          .eq("customerId", customerId)
          .eq("addressId", existingAddress.data.id)
          .maybeSingle();

        if (existingCustomerLocation.data) {
          shipmentLocationId = existingCustomerLocation.data.id;
        } else {
          addressId = existingAddress.data.id;
        }
      }

      if (!shipmentLocationId) {
        if (!addressId) {
          let countryCode = shippingInfo.country;

          if (countryCode && countryCode.length == 3) {
            const country = await carbon
              .from("country")
              .select("alpha2")
              .eq("alpha3", countryCode)
              .maybeSingle();

            if (country.data) {
              countryCode = country.data.alpha2;
            }
          }

          if (countryCode && countryCode.length > 3) {
            countryCode = countryCode.slice(0, 2);
          }
          // Create new address
          const newAddress = await carbon
            .from("address")
            .insert({
              companyId: company.id,
              addressLine1: shippingInfo.address1!,
              addressLine2: shippingInfo.address2 || null,
              city: shippingInfo.city!,
              stateProvince: shippingInfo.state!,
              postalCode: shippingInfo.postal_code!,
              countryCode
            })
            .select()
            .single();

          if (newAddress.error || !newAddress.data) {
            logger.error("Failed to create shipping address in Carbon", {
              error: newAddress.error
            });
            throw new Error("Failed to create shipping address in Carbon");
          }

          addressId = newAddress.data.id;
        }

        let name = shippingInfo.facility_name || shippingInfo.business_name;
        if (!name) {
          name = shippingInfo.city || shippingInfo.state || "";
        }
        // Create customer location
        const newCustomerLocation = await carbon
          .from("customerLocation")
          .insert({
            name,
            customerId,
            addressId,
            companyId: company.id
          })
          .select()
          .single();

        if (newCustomerLocation.error || !newCustomerLocation.data) {
          throw new Error(
            "Failed to create customer shipping location in Carbon"
          );
        }

        shipmentLocationId = newCustomerLocation.data.id;

        // Create the mapping for the new shipping location
        await createPaperlessMapping(
          carbon,
          "customerLocation",
          shipmentLocationId,
          "paperlessPartsId",
          String(shippingInfo.id),
          company.id
        );
      }
    }
  }

  return {
    invoiceLocationId,
    shipmentLocationId
  };
}

export async function getEmployeeAndSalesPersonId(
  carbon: SupabaseClient<Database>,
  args: {
    company: Database["public"]["Tables"]["company"]["Row"];
    estimator?: z.infer<typeof SalesPersonSchema>;
    salesPerson?: z.infer<typeof SalesPersonSchema>;
    createdBy?: string;
  }
) {
  const { company, estimator, salesPerson, createdBy = "system" } = args;

  const employees = await carbon
    .from("employees")
    .select("id, email")
    .or(`email.eq.${estimator?.email},email.eq.${salesPerson?.email}`)
    .eq("companyId", company.id);

  if (employees.error) {
    logger.error("Failed to fetch employees", { error: employees.error });
    return {
      salesPersonId: null,
      estimatorId: null,
      createdBy
    };
  }

  const salesPersonId = employees.data?.find(
    (employee) => employee.email === salesPerson?.email
  )?.id;
  const estimatorId = employees.data?.find(
    (employee) => employee.email === estimator?.email
  )?.id;

  return {
    salesPersonId,
    estimatorId,
    createdBy: estimatorId ?? createdBy
  };
}

export async function getOrderLocationId(
  carbon: SupabaseClient<Database>,
  args: {
    company: Database["public"]["Tables"]["company"]["Row"];
    sendFrom?: z.infer<typeof FacilitySchema>;
  }
): Promise<string | null> {
  const { company, sendFrom } = args;

  const locations = await carbon
    .from("location")
    .select("id, name")
    .eq("companyId", company.id)
    .order("createdAt", { ascending: true });

  if (sendFrom) {
    const location = locations.data?.find(
      (location) =>
        location.name?.toLowerCase() === sendFrom.name?.toLowerCase()
    );

    if (location) {
      return location.id;
    }
  }

  // Fallback to the first created location
  if (locations.data && locations.data.length > 0 && locations.data[0]?.id) {
    return locations.data[0].id;
  }

  return null;
}

export function getCarbonOrderStatus(
  status: z.infer<typeof OrderSchema>["status"]
): Database["public"]["Enums"]["salesOrderStatus"] {
  switch (status) {
    case "confirmed":
      return "Confirmed";
    case "pending":
    case "on_hold":
      return "Needs Approval";
    case "in_process":
      return "Confirmed";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    default:
      return "Draft";
  }
}

/**
 * Find existing part by Paperless Parts external ID
 */
export async function getPaperlessPart(
  carbon: SupabaseClient<Database>,
  args: {
    companyId: string;
    paperlessPartsId: string | number;
    paperlessPartNumber?: string;
    paperlessPartRevision?: string;
    paperlessPartName?: string;
  }
): Promise<{ itemId: string; partId: string; revision: string | null } | null> {
  const {
    companyId,
    paperlessPartsId,
    paperlessPartNumber,
    paperlessPartRevision,
    paperlessPartName
  } = args;

  const existingItemId = await lookupEntityByPaperlessId(
    carbon,
    "item",
    "paperlessPartsId",
    String(paperlessPartsId),
    companyId
  );

  if (existingItemId) {
    const existingItem = await carbon
      .from("item")
      .select("id, readableId, revision")
      .eq("id", existingItemId)
      .single();

    if (existingItem.data) {
      return {
        itemId: existingItem.data.id,
        partId: existingItem.data.readableId,
        revision: existingItem.data.revision
      };
    }
  }

  if (paperlessPartNumber && paperlessPartRevision && paperlessPartName) {
    const existingPart = await carbon
      .from("item")
      .select("id, readableId, revision, name")
      .eq("companyId", companyId)
      .eq("readableId", paperlessPartNumber)
      .eq("revision", paperlessPartRevision)
      .eq("name", paperlessPartName)
      .maybeSingle();

    if (existingPart.data) {
      return {
        itemId: existingPart.data.id,
        partId: existingPart.data.readableId,
        revision: existingPart.data.revision
      };
    }
  }

  return null;
}

/**
 * Download and process thumbnail from URL, upload to Carbon storage
 */
async function downloadAndUploadThumbnail(
  carbon: SupabaseClient<Database>,
  args: {
    thumbnailUrl: string;
    companyId: string;
    itemId: string;
  }
): Promise<string | null> {
  const { thumbnailUrl, companyId, itemId } = args;

  try {
    // Download the thumbnail from the URL
    const response = await fetch(thumbnailUrl);
    if (!response.ok) {
      logger.error("Failed to download thumbnail: {responseStatusText}", {
        responseStatusText: response.statusText
      });
      return null;
    }

    const imageBuffer = await response.arrayBuffer();
    const sourceType = response.headers.get("Content-Type") ?? "image/png";
    const sourceExtension = sourceType.includes("jpeg")
      ? "jpg"
      : sourceType.includes("webp")
        ? "webp"
        : "png";

    await initNodeImageCodecs();
    const processed = await processImage(
      new Uint8Array(imageBuffer),
      sourceExtension,
      { contained: true }
    );

    // Generate filename and create File object
    const fileName = `${nanoid()}.${processed.extension}`;
    const thumbnailFile = new File([processed.data as BufferSource], fileName, {
      type: processed.contentType
    });

    // Upload to the company's private bucket
    const storagePath = `${companyId}/thumbnails/${itemId}/${fileName}`;
    const { data, error } = await storage(carbon)
      .company(companyId)
      .upload(storagePath, thumbnailFile, {
        upsert: true
      });

    if (error) {
      logger.error("Failed to upload thumbnail to storage", { error });
      return null;
    }

    return data?.path || null;
  } catch (error) {
    logger.error("Error processing thumbnail", { error });
    return null;
  }
}

/**
 * Create new item and part from Paperless Parts component data. A part left
 * half made is removed before the error is thrown, so the next import makes
 * it again.
 *
 * @throws PaperlessImportError when a write of the part, its child parts or
 * its bill of materials fails.
 */
export async function createPartFromComponent(
  carbon: SupabaseClient<Database>,
  args: {
    companyId: string;
    createdBy: string;
    component: NonNullable<
      z.infer<typeof OrderItemSchema>["components"]
    >[number];
    componentsIndex?: Map<
      number,
      NonNullable<z.infer<typeof OrderItemSchema>["components"]>[number]
    >;
    defaultMethodType: "Purchase to Order" | "Pull from Inventory";
    defaultTrackingType: "Inventory" | "Non-Inventory" | "Batch";
    billOfProcessBlackList?: string[];
  }
): Promise<{ itemId: string; partId: string }> {
  const {
    companyId,
    createdBy,
    component,
    defaultMethodType,
    defaultTrackingType,
    billOfProcessBlackList = []
  } = args;

  const operations: Omit<
    Database["public"]["Tables"]["methodOperation"]["Insert"],
    "makeMethodId"
  >[] = [];
  const materials: Omit<
    Database["public"]["Tables"]["methodMaterial"]["Insert"],
    "makeMethodId"
  >[] = [];

  if (component.material_operations || component.material) {
    const material = await getOrCreateMaterial(carbon, {
      companyId,
      createdBy,
      input: {
        ...(component as any),
        description: component.description || component.part_name || ""
      },
      defaultMethodType,
      defaultTrackingType
    });

    if (material) {
      materials.push({
        itemId: material.itemId,
        itemType: "Material",
        quantity: material.quantity,
        methodType: defaultMethodType,
        companyId,
        createdBy,
        unitOfMeasureCode: "EA"
      });
    }
  }

  if (component.shop_operations) {
    for await (const [
      index,
      operation
    ] of component.shop_operations.entries()) {
      if (operation.category === "operation") {
        const operationName =
          operation.operation_definition_name ?? operation.name;
        if (billOfProcessBlackList.length > 0 && operationName) {
          const isBlacklisted = billOfProcessBlackList.some((blacklistedName) =>
            operationName.toLowerCase().includes(blacklistedName.toLowerCase())
          );
          if (isBlacklisted) {
            logger.info("Skipping a blacklisted operation", { operationName });
            continue;
          }
        }

        const process = await getOrCreateProcess(
          carbon,
          operation,
          companyId,
          createdBy
        );
        if (process) {
          operations.push({
            order: operation.position ?? index + 1,
            operationOrder: "After Previous",
            operationType: process.processType,
            description:
              operation.operation_definition_name ??
              operation.name ??
              `Operation ${operation.position ?? index + 1}`,
            processId: process.id,
            companyId,
            createdBy,
            setupTime: (operation.setup_time ?? 0) * 60,
            setupUnit: "Total Minutes",
            // laborTime: // TODO: we'd have to standardize on a costing variable to use for this
            machineTime: (operation.runtime ?? 0) * 60,
            machineUnit: "Minutes/Piece",
            workInstruction: operation.notes
              ? TiptapText(operation.notes, { format: "text" }).toDocument()
              : {}
          });
        }
      } else {
        logger.error("operation.category is not operation", { operation });
      }
      // if (operation.costing_variables) {
      //   operation.costing_variables.forEach((cv: any) => {
      //     logger.info("shop costing_variable", cv);
      //   });
      // }
      // if (operation.quantities) {
      //   operation.quantities.forEach((q: any) => {
      //     logger.info("shop quantity", q.quantity);
      //   });
      // }
    }
  }

  // If the component has child components (nested BOM), add them as method materials (itemType: "Part").
  // Recurse so children-of-children also get their own make methods and method materials.
  if (Array.isArray(component.children) && component.children.length > 0) {
    const index = args.componentsIndex;
    for await (const childRef of component.children as Array<{
      child_id?: number;
      quantity?: number;
    }>) {
      if (!childRef?.child_id || !index) continue;
      const childComponent = index.get(childRef.child_id);
      if (!childComponent) continue;

      // A child that cannot be made fails the parent too: a parent without
      // it would be reused later with a bill of materials missing a line.
      const { itemId: childItemId } = await getOrCreatePart(carbon, {
        companyId,
        createdBy,
        component: childComponent as any,
        componentsIndex: index,
        defaultMethodType,
        defaultTrackingType,
        billOfProcessBlackList
      });

      const childIsPurchased =
        (childComponent as any)?.obtain_method === "purchased";
      const methodType = childIsPurchased
        ? "Purchase to Order"
        : "Make to Order";

      let materialMakeMethodId: string | undefined;
      if (methodType === "Make to Order") {
        // A made part keeps one make method per version: link the active one.
        const materialMakeMethod = await carbon
          .from("activeMakeMethods")
          .select("id")
          .eq("itemId", childItemId)
          .eq("companyId", companyId)
          .maybeSingle();
        materialMakeMethodId =
          orThrow(
            materialMakeMethod,
            "Failed to read the child part's make method"
          ).data?.id ?? undefined;
      }

      materials.push({
        itemId: childItemId,
        itemType: "Part",
        methodType: methodType ?? "Pull from Inventory",
        materialMakeMethodId,
        quantity:
          childRef.quantity ?? (childComponent as any)?.innate_quantity ?? 1,
        companyId,
        createdBy,
        unitOfMeasureCode: "EA"
      });
    }
  }

  // Determine purchasing vs make
  const isPurchased =
    (component as any).obtain_method === "purchased" ||
    (component as any).process?.name === "Purchased Components" ||
    (component as any).process?.external_name === "Purchased Components";

  // Generate a stable readable ID and user-friendly name
  const partId = String(
    component.part_number || component.part_name || `PP-${component.id}`
  ).trim();
  const revision =
    component.revision && /[a-zA-Z0-9]/.test(component.revision)
      ? component.revision
      : "0";
  const rawName =
    component.part_number ||
    (component.part_name
      ? component.part_name
          .replace(/:[^/\\]*$/g, "")
          .replace(/\.(step|stp|sldprt|iges|igs|dxf|dwg)$/i, "")
      : undefined) ||
    component.description ||
    `Part ${component.id}`;
  const name = String(rawName).trim();

  // Check if part already exists by partId (readableId)
  const existingItem = await carbon
    .from("item")
    .select("id")
    .eq("companyId", companyId)
    .eq("readableId", partId)
    .eq("revision", revision)
    .maybeSingle();

  if (existingItem.data) {
    // Update itemCost for existing purchased components
    if (isPurchased && (component as any).purchased_component?.piece_price) {
      const unitCost = parseFloat(
        String((component as any).purchased_component.piece_price)
      );

      if (unitCost > 0) {
        logger.info("Updating itemCost for an existing purchased component", {
          partId,
          unitCost
        });

        orThrow(
          await carbon
            .from("itemCost")
            .update({
              unitCost
            })
            .eq("itemId", existingItem.data.id)
            .eq("companyId", companyId)
            .select("itemId")
            .single(),
          `Failed to update the cost of ${partId}`
        );
        logger.info("Updated itemCost for an existing part", { partId });
      }
    }

    return {
      itemId: existingItem.data.id,
      partId: partId
    };
  }

  // Create the item first
  const itemInsert = await carbon
    .from("item")
    .insert({
      readableId: partId,
      revision,
      name,
      description: component.description,
      type: "Part",
      replenishmentSystem: isPurchased ? "Buy" : "Make",
      defaultMethodType: isPurchased ? "Purchase to Order" : "Make to Order",
      itemTrackingType: "Non-Inventory",
      unitOfMeasureCode: "EA",
      // Inactive until fillCreatedPart finishes: an item picker hides it, so
      // nobody puts a half-made part on an order a rollback would cascade.
      active: false,
      companyId,
      createdBy
    })
    .select("id")
    .single();

  const itemId = orThrow(itemInsert, `Failed to create item ${partId}`).data.id;

  try {
    await fillCreatedPart(carbon, {
      itemId,
      partId,
      companyId,
      createdBy,
      isPurchased,
      component,
      operations,
      materials
    });
    orThrow(
      await carbon
        .from("item")
        .update({ active: true })
        .eq("id", itemId)
        .eq("companyId", companyId)
        .select("id")
        .single(),
      `Failed to activate part ${partId}`
    );
  } catch (error) {
    // A part left half made would be found by the next import and reused as
    // it is: remove it, so that import makes it again.
    const leftover = await removeCreatedPart(carbon, { itemId, companyId });
    if (leftover) {
      throw new PaperlessImportError(
        `${errorText(error)}; removing the half-made part ${partId} also failed: ${leftover}`,
        { cause: error }
      );
    }
    throw error;
  }

  return { itemId, partId };
}

/** Everything a new part gets after its item: its mappings, cost, thumbnail,
 *  part record, operations and bill of materials. Throws on a write that does
 *  not save; the thumbnail is a download and only logs. */
async function fillCreatedPart(
  carbon: SupabaseClient<Database>,
  args: {
    itemId: string;
    partId: string;
    companyId: string;
    createdBy: string;
    isPurchased: boolean;
    component: Parameters<typeof createPartFromComponent>[1]["component"];
    operations: Omit<
      Database["public"]["Tables"]["methodOperation"]["Insert"],
      "makeMethodId"
    >[];
    materials: Omit<
      Database["public"]["Tables"]["methodMaterial"]["Insert"],
      "makeMethodId"
    >[];
  }
) {
  const {
    itemId,
    partId,
    companyId,
    createdBy,
    isPurchased,
    component,
    operations,
    materials
  } = args;
  const partUuid = String(component.part_uuid);

  // Create the mapping for the new item
  await createPaperlessMapping(
    carbon,
    "item",
    itemId,
    "paperlessPartsId",
    partUuid,
    companyId
  );

  // Update itemCost for purchased components
  if (isPurchased && (component as any).purchased_component?.piece_price) {
    const unitCost = parseFloat(
      String((component as any).purchased_component.piece_price)
    );

    if (unitCost > 0) {
      logger.info("Updating itemCost for a purchased component", {
        partId,
        unitCost
      });

      orThrow(
        await carbon
          .from("itemCost")
          .update({
            unitCost
          })
          .eq("itemId", itemId)
          .eq("companyId", companyId)
          .select("itemId")
          .single(),
        `Failed to update the cost of ${partId}`
      );
      logger.info("Updated itemCost", { partId });
    }
  }

  // Download and upload thumbnail if available
  let thumbnailPath: string | null = null;
  if (!component.export_controlled && component.thumbnail_url) {
    thumbnailPath = await downloadAndUploadThumbnail(carbon, {
      thumbnailUrl: component.thumbnail_url,
      companyId,
      itemId
    });

    // Update the item with the thumbnail path
    if (thumbnailPath) {
      const thumbnailUpdate = await carbon
        .from("item")
        .update({ thumbnailPath })
        .eq("id", itemId);

      if (thumbnailUpdate.error) {
        logger.error("Failed to update item with thumbnail path", {
          error: thumbnailUpdate.error
        });
        // Don't throw here, just log the error and continue
      }
    }
  }

  // Create the part record (always), and only fetch makeMethod for non-purchased items
  orThrow(
    await carbon.from("part").upsert({
      id: partId,
      companyId,
      createdBy
    }),
    `Failed to create part ${partId}`
  );

  // Create the mapping for the part
  await createPaperlessMapping(
    carbon,
    "part",
    partId,
    "paperlessPartsId",
    partUuid,
    companyId
  );

  if (isPurchased) return;

  // The item's insert made its make method.
  const makeMethodId = orThrow(
    await carbon
      .from("makeMethod")
      .select("id")
      .eq("itemId", itemId)
      .eq("companyId", companyId)
      .single(),
    `Failed to read the make method of ${partId}`
  ).data.id;

  if (operations.length) {
    orThrow(
      await carbon.from("methodOperation").insert(
        operations.map((operation) => ({
          ...operation,
          makeMethodId
        }))
      ),
      `Failed to create the operations of ${partId}`
    );
  }

  if (materials.length) {
    orThrow(
      await carbon.from("methodMaterial").insert(
        materials.map((material) => ({
          ...material,
          makeMethodId
        }))
      ),
      `Failed to create the bill of materials of ${partId}`
    );
  }
}

/**
 * Removes a part this import made and could not finish: its item (the make
 * method, operations, bill of materials and costs go with it) and the item's
 * mapping. Left behind, the mapping would point at nothing and block the next
 * import's own mapping (its externalId is unique). The part record and its
 * mapping stay: the next import upserts the one and replaces the other.
 * The item is still inactive, so no item picker offered it, and the job runs
 * one import per company at a time (its concurrency key), so no other import
 * can have put it on a line the delete would cascade away. Both deletes are
 * tried, each whatever the other did.
 *
 * @returns what failed, or null when both deletes went through.
 */
async function removeCreatedPart(
  carbon: SupabaseClient<Database>,
  { itemId, companyId }: { itemId: string; companyId: string }
): Promise<string | null> {
  const results = await Promise.all([
    carbon
      .from("externalIntegrationMapping")
      .delete()
      .eq("entityType", "item")
      .eq("entityId", itemId)
      .eq("companyId", companyId),
    carbon.from("item").delete().eq("id", itemId).eq("companyId", companyId)
  ]);
  const failures = results.flatMap(({ error }) =>
    error ? [error.message] : []
  );
  if (failures.length === 0) return null;
  logger.error("Failed to remove a part the import could not finish", {
    itemId,
    failures
  });
  return failures.join("; ");
}

/**
 * Get or create part from Paperless Parts component
 *
 * @throws PaperlessImportError when the part cannot be created or its cost
 * updated; Error when the component has no part_uuid.
 */
export async function getOrCreatePart(
  carbon: SupabaseClient<Database>,
  args: {
    companyId: string;
    createdBy: string;
    component: {
      id?: number;
      part_number?: string;
      part_name?: string;
      part_uuid?: string;
      revision?: string;
      description?: string | null;
      thumbnail_url?: string;
      part_url?: string;
      material_operations?: any[];
      material?: {
        display_name?: string;
        family?: string;
        material_class?: string;
        name?: string;
      };
      process?: {
        name?: string;
      };
      quantities?: {
        quantity?: number;
      }[];
      shop_operations?: any[];
      children?: any[];
      obtain_method?: string;
      export_controlled?: boolean;
    };
    componentsIndex?: Map<
      number,
      NonNullable<z.infer<typeof OrderItemSchema>["components"]>[number]
    >;
    defaultMethodType: "Purchase to Order" | "Pull from Inventory";
    defaultTrackingType: "Inventory" | "Non-Inventory" | "Batch";
    billOfProcessBlackList?: string[];
  }
): Promise<{ itemId: string; partId: string }> {
  const {
    companyId,
    component,
    // oxlint-disable-next-line no-unused-vars -- suppressed due to migration
    defaultMethodType,
    // oxlint-disable-next-line no-unused-vars -- suppressed due to migration
    defaultTrackingType,
    // oxlint-disable-next-line no-unused-vars -- suppressed due to migration
    billOfProcessBlackList = []
  } = args;

  if (!component.part_uuid) {
    throw new Error("Component part_uuid is required");
  }

  // First, try to find existing part by external ID
  const existingPart = await getPaperlessPart(carbon, {
    companyId,
    paperlessPartsId: component.part_uuid,
    paperlessPartNumber: component.part_number,
    paperlessPartRevision: component.revision,
    paperlessPartName: component.part_name
  });

  if (existingPart) {
    // Update itemCost for existing purchased components found by external ID
    const isPurchased =
      (component as any).obtain_method === "purchased" ||
      (component as any).process?.name === "Purchased Components" ||
      (component as any).process?.external_name === "Purchased Components";

    if (isPurchased && (component as any).purchased_component?.piece_price) {
      const unitCost = parseFloat(
        String((component as any).purchased_component.piece_price)
      );

      if (unitCost > 0) {
        logger.info(
          "Updating itemCost for an existing purchased component (external ID)",
          { partId: existingPart.partId, unitCost }
        );

        orThrow(
          await carbon
            .from("itemCost")
            .update({
              unitCost
            })
            .eq("itemId", existingPart.itemId)
            .eq("companyId", companyId)
            .select("itemId")
            .single(),
          `Failed to update the cost of ${existingPart.partId}`
        );
        logger.info("Updated itemCost for an existing part (external ID)", {
          partId: existingPart.partId
        });
      }
    }

    return existingPart;
  }

  // If not found, create new part
  return createPartFromComponent(carbon, args);
}

let servicePrefix = "Service: ";

async function getOrCreateProcess(
  carbon: SupabaseClient<Database>,
  operation: any,
  companyId: string,
  createdBy: string
) {
  let operationName = operation.name;
  if (operation.name?.startsWith(servicePrefix)) {
    operationName = operation.name.substring(servicePrefix.length);
  }
  // An operation with no name has no process to be: it is skipped.
  if (!operationName) {
    logger.warning("Skipping an operation with no name", { operation });
    return null;
  }
  const process = await carbon
    .from("process")
    .select("id, processType")
    .eq("name", operationName)
    .eq("companyId", companyId)
    .single();
  if (process.data) {
    return process.data;
  }

  const processInsert = await carbon
    .from("process")
    .insert({
      name: operationName,
      processType:
        operation.is_outside_service === true
          ? "Outside Processing"
          : "Process",
      companyId,
      createdBy,
      defaultStandardFactor: "Minutes/Piece"
    })
    .select("id, processType")
    .single();

  return orThrow(processInsert, `Failed to create process ${operationName}`)
    .data;
}

/**
 * Insert sales order lines from Paperless Parts order items. Supporting files
 * are best-effort; any other failure stops the import.
 *
 * @throws PaperlessImportError when a part, a line or the order's dates fail
 * to save. The caller removes the sales order (`removeImportedDocument`).
 */
export async function insertOrderLines(
  carbon: SupabaseClient<Database>,
  args: {
    salesOrderId: string;
    opportunityId: string;
    locationId: string;
    companyId: string;
    createdBy: string;
    orderItems: z.infer<typeof OrderSchema>["order_items"];
    defaultMethodType: "Purchase to Order" | "Pull from Inventory";
    defaultTrackingType: "Inventory" | "Non-Inventory" | "Batch";
    billOfProcessBlackList?: string[];
  }
): Promise<void> {
  const {
    salesOrderId,
    locationId,
    companyId,
    createdBy,
    orderItems,
    defaultMethodType,
    defaultTrackingType,
    billOfProcessBlackList = []
  } = args;

  if (!orderItems?.length) {
    return;
  }

  let maxPromisedDate: string | null = null;
  let insertedLinesCount = 0;
  const holidays = await carbon
    .from("holiday")
    .select("*")
    .eq("companyId", companyId)
    .gte("date", new Date().toISOString())
    .lte(
      "date",
      new Date(new Date().setDate(new Date().getDate() + 30)).toISOString()
    );

  for (const orderItem of orderItems) {
    if (!orderItem.components?.length) {
      // Handle order items without components as comment lines
      if (orderItem.description || orderItem.public_notes) {
        const commentLine: Database["public"]["Tables"]["salesOrderLine"]["Insert"] =
          {
            salesOrderId,
            salesOrderLineType: "Comment",
            description: orderItem.description || orderItem.public_notes || "",
            companyId,
            createdBy
          };

        const result = await carbon
          .from("salesOrderLine")
          .insert(commentLine)
          .select("id")
          .single();
        orThrow(result, "Failed to insert a comment line");

        insertedLinesCount++;
      }
      continue;
    }

    // Build an index of all components by id for quick child lookup
    const componentsIndex = new Map<
      number,
      (typeof orderItem.components)[number]
    >();
    for (const c of orderItem.components) {
      if (typeof c.id === "number") componentsIndex.set(c.id, c);
    }

    // Only create a sales line for root components (is_root_component === true)
    // All child components should be added as methodMaterials to their parents during part creation.
    const rootComponents = orderItem.components.filter(
      (c: any) => c.is_root_component === true || !c.parent_ids?.length
    );

    // Process only root components for sales order lines
    // A component that fails throws out of the import: the job removes the
    // sales order rather than keep it without that line.
    for (const component of rootComponents) {
      const { itemId } = await getOrCreatePart(carbon, {
        companyId,
        createdBy,
        component: component as any,
        componentsIndex,
        defaultMethodType,
        defaultTrackingType,
        billOfProcessBlackList
      });

      const leadTime = orderItem.lead_days ?? 7;
      const updateLeadTime = await carbon
        .from("itemReplenishment")
        .update({
          leadTime
        })
        .eq("itemId", itemId)
        .eq("companyId", companyId)
        .select("itemId")
        .single();
      orThrow(updateLeadTime, "Failed to update the part's lead time");

      const promisedDate = calculatePromisedDate(leadTime, holidays.data ?? []);

      // Update max promised date if this one is later
      if (
        !maxPromisedDate ||
        (promisedDate && promisedDate > maxPromisedDate)
      ) {
        maxPromisedDate = promisedDate;
      }

      const saleQuantity =
        component.deliver_quantity || orderItem.quantity || 1;
      const unitPrice = orderItem.unit_price
        ? parseFloat(orderItem.unit_price)
        : 0;
      const addOnCost = orderItem.add_on_fees
        ? parseFloat(String(orderItem.add_on_fees))
        : 0;

      const salesOrderLine: Database["public"]["Tables"]["salesOrderLine"]["Insert"] =
        {
          salesOrderId,
          salesOrderLineType: "Part",
          itemId,
          locationId,
          unitOfMeasureCode: "EA",
          description: component.description || orderItem.description,
          saleQuantity,
          unitPrice,
          addOnCost,
          companyId,
          createdBy,
          quantitySent: component.deliver_quantity,
          promisedDate:
            (promisedDate ?? orderItem.ships_on)
              ? new Date(promisedDate ?? orderItem.ships_on!).toISOString()
              : null,
          internalNotes: orderItem.private_notes
            ? TiptapText(orderItem.private_notes, {
                format: "text"
              }).toDocument()
            : null,
          externalNotes: orderItem.public_notes
            ? TiptapText(orderItem.public_notes, {
                format: "text"
              }).toDocument()
            : null
        };

      // Insert the line first to get the line ID
      const lineResult = await carbon
        .from("salesOrderLine")
        .insert(salesOrderLine)
        .select("id")
        .single();
      const lineId = orThrow(
        lineResult,
        `Failed to insert the sales order line of ${component.part_uuid}`
      ).data.id;
      insertedLinesCount++;

      // Now process supporting files with the actual line ID
      if (!orderItem.export_controlled) {
        try {
          let supportingFiles = [
            {
              filename: orderItem.filename,
              url: component.part_url
            }
          ];

          if (component.supporting_files) {
            const validSupportingFiles = (
              component.supporting_files as unknown as Array<{
                filename?: string;
                url?: string;
              }>
            ).filter((file): file is { filename: string; url: string } =>
              Boolean(file.filename && file.url)
            );
            supportingFiles.push(...validSupportingFiles);
          }
          const supportingFilesArray = supportingFiles.filter(
            (file): file is { filename: string; url: string } =>
              Boolean(file.filename && file.url)
          );

          await processSupportingFiles(carbon, {
            supportingFiles: supportingFilesArray,
            companyId,
            itemId,
            lineId, // Use the actual line ID
            sourceDocumentType: "Sales Order",
            sourceDocumentId: salesOrderId,
            createdBy
          });
        } catch (error) {
          logger.error("Failed to process supporting files for component", {
            partUuid: component.part_uuid,
            error
          });
          // Files are downloads: the order stands without them.
        }
      }
    }
  }

  if (maxPromisedDate) {
    orThrow(
      await carbon
        .from("salesOrderShipment")
        .update({ receiptPromisedDate: maxPromisedDate })
        .eq("id", salesOrderId)
        .eq("companyId", companyId)
        .select("id")
        .single(),
      "Failed to set the order's promised date"
    );
  }

  if (insertedLinesCount === 0) {
    logger.warning("No valid order lines were inserted");
    return;
  }
}

/**
 * Insert quote lines from Paperless Parts quote items. Supporting files are
 * best-effort; any other failure stops the import.
 *
 * @throws PaperlessImportError when a part, line, price, operation or material
 * fails to save. The caller removes the quote (`removeImportedDocument`).
 */
export async function insertQuoteLines(
  carbon: SupabaseClient<Database>,
  args: {
    quoteId: string;
    opportunityId: string | undefined;
    locationId: string | null;
    companyId: string;
    createdBy: string;
    quoteItems: QuoteItem[];
    defaultMethodType: "Purchase to Order" | "Pull from Inventory";
    defaultTrackingType: "Inventory" | "Non-Inventory" | "Batch";
    billOfProcessBlackList?: string[];
  }
): Promise<void> {
  const {
    quoteId,
    locationId,
    companyId,
    createdBy,
    quoteItems,
    defaultMethodType,
    defaultTrackingType,
    billOfProcessBlackList = []
  } = args;

  if (!quoteItems?.length) {
    return;
  }

  // Fetch work centers for the company to calculate operation rates
  // Read once: without them every operation would be priced at no rate.
  const workCenters = orThrow(
    await carbon.from("workCenters").select("*").eq("companyId", companyId),
    "Failed to read the work centers"
  ).data;

  /**
   * Get labor and overhead rates for an operation based on its process.
   * If a specific workCenterId is provided, uses that work center's rates.
   * Otherwise, calculates blended (average) rates from all work centers
   * that have the process assigned to them.
   */
  function getOperationRates(
    processId: string,
    workCenterId: string | null = null
  ): { laborRate: number; overheadRate: number; machineRate: number } {
    if (!workCenters) {
      return { laborRate: 0, overheadRate: 0, machineRate: 0 };
    }

    // If a specific work center is provided, use its rates
    if (workCenterId) {
      const workCenter = workCenters.find(
        (wc) => wc.id === workCenterId && wc.active
      );
      if (workCenter) {
        return {
          laborRate: workCenter.laborRate ?? 0,
          overheadRate: workCenter.overheadRate ?? 0,
          machineRate: workCenter.machineRate ?? 0
        };
      }
    }

    // Find all active work centers that have this process assigned
    const relatedWorkCenters = workCenters.filter((wc) => {
      const processes = wc.processes ?? [];
      return wc.active && processes.some((p: string) => p === processId);
    });

    // Calculate blended (average) rates from related work centers
    if (relatedWorkCenters.length > 0) {
      const laborRate =
        relatedWorkCenters.reduce((acc, wc) => acc + (wc.laborRate ?? 0), 0) /
        relatedWorkCenters.length;

      const overheadRate =
        relatedWorkCenters.reduce(
          (acc, wc) => acc + (wc.overheadRate ?? 0),
          0
        ) / relatedWorkCenters.length;

      const machineRate =
        relatedWorkCenters.reduce((acc, wc) => acc + (wc.machineRate ?? 0), 0) /
        relatedWorkCenters.length;

      return { laborRate, overheadRate, machineRate };
    }

    return { laborRate: 0, overheadRate: 0, machineRate: 0 };
  }

  let insertedLinesCount = 0;

  for (const quoteItem of quoteItems) {
    // Skip manual quote items (no actual part)
    if (quoteItem.type === "manual") {
      continue;
    }

    if (!quoteItem.components?.length) {
      continue;
    }

    // Build an index of all components by id for quick child lookup
    const componentsIndex = new Map<number, QuoteComponent>();
    for (const c of quoteItem.components) {
      if (typeof c.id === "number") {
        componentsIndex.set(c.id, c);
      } else if (typeof c.id === "string") {
        componentsIndex.set(parseInt(c.id), c);
      }
    }

    // Only create a quote line for root components
    const rootComponents = quoteItem.components.filter(
      (c: any) => c.is_root_component === true || !c.parent_ids?.length
    );

    // A component that fails throws out of the import: the job removes the
    // quote rather than keep it without that line.
    for (const component of rootComponents) {
      const { itemId } = await getOrCreatePart(carbon, {
        companyId,
        createdBy,
        component: component as any,
        componentsIndex: componentsIndex as any,
        defaultMethodType,
        defaultTrackingType,
        billOfProcessBlackList
      });

      // Extract quantities array from component
      const quantities =
        component.quantities?.map((q) => q.quantity ?? 1) ?? [];

      // Determine method type
      const isPurchased =
        (component as any).obtain_method === "purchased" ||
        component.type === "purchased" ||
        component.process?.name === "Purchased Components";
      const rootMethodType = isPurchased
        ? "Purchase to Order"
        : "Make to Order";

      // Insert quote line
      const quoteLine: Database["public"]["Tables"]["quoteLine"]["Insert"] = {
        quoteId,
        itemId,
        description: component.description || component.part_name || "",
        methodType: rootMethodType,
        quantity: quantities.length > 0 ? quantities : null,
        unitOfMeasureCode: "EA",
        status: "Not Started",
        locationId,
        companyId,
        createdBy,
        internalNotes: quoteItem.private_notes
          ? TiptapText(quoteItem.private_notes, {
              format: "text"
            }).toDocument()
          : null,
        externalNotes: quoteItem.public_notes
          ? TiptapText(quoteItem.public_notes, {
              format: "text"
            }).toDocument()
          : null
      };

      const lineResult = await carbon
        .from("quoteLine")
        .insert(quoteLine)
        .select("id")
        .single();
      const quoteLineId = orThrow(
        lineResult,
        `Failed to insert the quote line of ${component.part_uuid}`
      ).data.id;
      insertedLinesCount++;

      // Insert quote line prices for each quantity break
      if (component.quantities?.length) {
        const quoteLinePrices: Database["public"]["Tables"]["quoteLinePrice"]["Insert"][] =
          component.quantities.map((qp) => ({
            quoteId,
            quoteLineId,
            companyId,
            quantity: qp.quantity ?? 1,
            unitPrice: qp.unit_price ?? 0,
            leadTime: qp.lead_time ?? 0,
            discountPercent: 0,
            // Paperless is the pricing source of truth for imported quotes —
            // mark the price manual so no Carbon recalc ever overwrites it.
            priceSource: "manual",
            createdBy
          }));

        const priceResult = await carbon
          .from("quoteLinePrice")
          .insert(quoteLinePrices);
        orThrow(
          priceResult,
          `Failed to insert the prices of ${component.part_uuid}`
        );
      }

      // For Make items, get the auto-created quoteMakeMethod and add materials/operations
      if (rootMethodType === "Make to Order") {
        // The line's insert made it; without it the line would lose its
        // operations and materials.
        const makeMethodResult = await carbon
          .from("quoteMakeMethod")
          .select("id")
          .eq("quoteLineId", quoteLineId)
          .is("parentMaterialId", null)
          .single();
        const rootQuoteMakeMethodId = orThrow(
          makeMethodResult,
          `Failed to read the make method of the quote line of ${component.part_uuid}`
        ).data.id;

        // Recursive function to traverse component tree and add operations/materials
        async function traverseComponent(
          comp: QuoteComponent,
          quoteMakeMethodId: string
        ) {
          let materialOrder = 1;

          // 1. Insert quote operations from shop_operations FIRST
          if (
            Array.isArray(comp.shop_operations) &&
            comp.shop_operations.length > 0
          ) {
            let operationOrder = 1;

            for (const operation of comp.shop_operations) {
              if (operation.category !== "operation") continue;

              const operationName =
                operation.operation_definition_name ?? operation.name;

              // Check blacklist
              if (operationName && billOfProcessBlackList.length > 0) {
                const isBlacklisted = billOfProcessBlackList.some((bl) =>
                  operationName.toLowerCase().includes(bl.toLowerCase())
                );
                if (isBlacklisted) continue;
              }

              // Get or create process
              const process = await getOrCreateProcess(
                carbon,
                operation,
                companyId,
                createdBy
              );
              if (!process) continue;

              // Get labor and overhead rates for this operation
              const operationRates = getOperationRates(process.id);

              const quoteOperation: Database["public"]["Tables"]["quoteOperation"]["Insert"] =
                {
                  quoteId,
                  quoteLineId,
                  quoteMakeMethodId,
                  processId: process.id,
                  order: operation.position ?? operationOrder++,
                  operationType: process.processType,
                  description: operationName ?? `Operation ${operationOrder}`,
                  setupTime: (operation.setup_time ?? 0) * 60,
                  setupUnit: "Total Minutes",
                  laborTime: 0,
                  laborUnit: "Minutes/Piece",
                  machineTime: (operation.runtime ?? 0) * 60,
                  machineUnit: "Minutes/Piece",
                  laborRate: operationRates.laborRate,
                  overheadRate: operationRates.overheadRate,
                  machineRate: operationRates.machineRate,
                  workInstruction: operation.notes
                    ? TiptapText(operation.notes, {
                        format: "text"
                      }).toDocument()
                    : {},
                  companyId,
                  createdBy
                };

              const opResult = await carbon
                .from("quoteOperation")
                .insert(quoteOperation);
              orThrow(
                opResult,
                `Failed to insert quote operation ${operationName}`
              );
            }
          }

          // 2. Insert raw material from component.material (always Buy/Pick, no child quoteMakeMethod)
          if (comp.material?.display_name || comp.material?.name) {
            const materialResult = await getOrCreateMaterial(carbon, {
              input: comp as any,
              createdBy,
              companyId,
              defaultMethodType,
              defaultTrackingType
            });

            if (materialResult) {
              const materialItemResult = await carbon
                .from("item")
                .select("readableId, name")
                .eq("id", materialResult.itemId)
                .single();

              const quoteMaterial: Database["public"]["Tables"]["quoteMaterial"]["Insert"] =
                {
                  quoteId,
                  quoteLineId,
                  quoteMakeMethodId,
                  itemId: materialResult.itemId,
                  itemType: "Material",
                  methodType: defaultMethodType,
                  description:
                    materialItemResult.data?.name ??
                    comp.material?.display_name ??
                    comp.material?.name ??
                    "",
                  quantity: materialResult.quantity,
                  unitCost: 0,
                  unitOfMeasureCode: materialResult.unitOfMeasureCode,
                  order: materialOrder++,
                  companyId,
                  createdBy
                };

              orThrow(
                await carbon.from("quoteMaterial").insert(quoteMaterial),
                `Failed to insert the material of ${comp.part_uuid}`
              );
            }
          }

          // 3. Process child components - separate into Make vs non-Make
          if (Array.isArray(comp.children) && comp.children.length > 0) {
            const madeChildren: {
              childRef: ComponentChild;
              childComponent: QuoteComponent;
              childItemId: string;
            }[] = [];
            const pickedOrBoughtChildren: {
              childRef: ComponentChild;
              childComponent: QuoteComponent;
              childItemId: string;
            }[] = [];

            // First pass: categorize children
            for (const childRef of comp.children) {
              if (!childRef?.child_id) continue;
              const childComponent = componentsIndex.get(childRef.child_id);
              if (!childComponent) continue;

              const { itemId: childItemId } = await getOrCreatePart(carbon, {
                companyId,
                createdBy,
                component: childComponent as any,
                componentsIndex: componentsIndex as any,
                defaultMethodType,
                defaultTrackingType,
                billOfProcessBlackList
              });

              const childMethodType =
                (childComponent as any)?.obtain_method === "purchased" ||
                (childComponent as any)?.type === "purchased"
                  ? "Purchase to Order"
                  : "Make to Order";

              if (childMethodType === "Make to Order") {
                madeChildren.push({
                  childRef,
                  childComponent,
                  childItemId
                });
              } else {
                pickedOrBoughtChildren.push({
                  childRef,
                  childComponent,
                  childItemId
                });
              }
            }

            // 4. Insert "Make" materials first - a trigger will create quoteMakeMethod for each
            if (madeChildren.length > 0) {
              const madeMaterialInserts: Database["public"]["Tables"]["quoteMaterial"]["Insert"][] =
                [];

              for (const { childComponent, childItemId } of madeChildren) {
                const childItemResult = await carbon
                  .from("item")
                  .select("readableId, name")
                  .eq("id", childItemId)
                  .single();

                madeMaterialInserts.push({
                  quoteId,
                  quoteLineId,
                  quoteMakeMethodId,
                  itemId: childItemId,
                  itemType: "Part",
                  methodType: "Make to Order",
                  description:
                    childItemResult.data?.name ??
                    (childComponent as any).description ??
                    "",
                  quantity:
                    madeChildren.find((c) => c.childItemId === childItemId)
                      ?.childRef.quantity ??
                    (childComponent as any)?.innate_quantity ??
                    1,
                  unitCost: 0,
                  unitOfMeasureCode: "EA",
                  order: materialOrder++,
                  companyId,
                  createdBy
                });
              }

              const madeMaterialResult = orThrow(
                await carbon
                  .from("quoteMaterial")
                  .insert(madeMaterialInserts)
                  .select("id"),
                `Failed to insert the made materials of ${comp.part_uuid}`
              );
              // Query for auto-created quoteMakeMethod records
              const childQuoteMakeMethods = orThrow(
                await carbon
                  .from("quoteMakeMethod")
                  .select("id, parentMaterialId")
                  .in(
                    "parentMaterialId",
                    madeMaterialResult.data.map((m) => m.id)
                  ),
                `Failed to read the make methods of the made materials of ${comp.part_uuid}`
              );

              // Create mapping from parentMaterialId to quoteMakeMethodId
              const materialIdToQuoteMakeMethodId: Record<string, string> = {};
              for (const qmm of childQuoteMakeMethods.data) {
                if (qmm.parentMaterialId && qmm.id) {
                  materialIdToQuoteMakeMethodId[qmm.parentMaterialId] = qmm.id;
                }
              }

              // Recursively process each "Make" child
              for (const [
                index,
                { childComponent }
              ] of madeChildren.entries()) {
                const materialId = madeMaterialResult.data[index]?.id;
                const childQuoteMakeMethodId = materialId
                  ? materialIdToQuoteMakeMethodId[materialId]
                  : null;

                if (!childQuoteMakeMethodId) {
                  throw new PaperlessImportError(
                    `A made material of ${comp.part_uuid} has no make method`
                  );
                }
                await traverseComponent(childComponent, childQuoteMakeMethodId);
              }
            }

            // 5. Insert non-Make (Buy/Pick) materials
            if (pickedOrBoughtChildren.length > 0) {
              for (const {
                childRef,
                childComponent,
                childItemId
              } of pickedOrBoughtChildren) {
                const childItemResult = await carbon
                  .from("item")
                  .select("readableId, name")
                  .eq("id", childItemId)
                  .single();

                const childMaterial: Database["public"]["Tables"]["quoteMaterial"]["Insert"] =
                  {
                    quoteId,
                    quoteLineId,
                    quoteMakeMethodId,
                    itemId: childItemId,
                    itemType: "Part",
                    methodType: "Pull from Inventory",
                    description:
                      childItemResult.data?.name ??
                      (childComponent as any).description ??
                      "",
                    quantity:
                      childRef.quantity ??
                      (childComponent as any)?.innate_quantity ??
                      1,
                    unitCost: 0,
                    unitOfMeasureCode: "EA",
                    order: materialOrder++,
                    companyId,
                    createdBy
                  };

                orThrow(
                  await carbon.from("quoteMaterial").insert(childMaterial),
                  `Failed to insert a material of ${comp.part_uuid}`
                );
              }
            }
          }
        }

        // Start traversing from the root component
        await traverseComponent(component, rootQuoteMakeMethodId);
      }

      // Process supporting files (non-ITAR items)
      if (!quoteItem.export_controlled && !component.export_controlled) {
        try {
          let supportingFiles = [
            {
              filename: component.part_name ?? "",
              url: component.part_url
            }
          ];

          if (component.supporting_files) {
            const validSupportingFiles = (
              component.supporting_files as unknown as Array<{
                filename?: string;
                url?: string;
              }>
            ).filter((file): file is { filename: string; url: string } =>
              Boolean(file.filename && file.url)
            );
            supportingFiles.push(...validSupportingFiles);
          }

          await processSupportingFiles(carbon, {
            supportingFiles,
            companyId,
            itemId,
            lineId: quoteLineId,
            sourceDocumentType: "Quote",
            sourceDocumentId: quoteId,
            createdBy
          });
        } catch (error) {
          // Files are downloads: the quote stands without them.
          logger.error("Failed to process supporting files for component", {
            partUuid: component.part_uuid,
            error
          });
        }
      }
    }
  }

  if (insertedLinesCount === 0) {
    logger.warning("No valid quote lines were inserted");
    return;
  }

  logger.info("Inserted quote lines", { count: insertedLinesCount });
}
