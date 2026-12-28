// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { resolveDate, resolveTimestamp } from "../dates.ts";
import { inspectionPlan } from "../helpers/inspection.ts";
import { addBomLine, addBopOperation, createItem } from "../helpers/items.ts";
import { allItemSpecs } from "../item-tables.ts";
import {
  insertId,
  insertRow,
  need,
  one,
  RICH,
  richWithMentions,
  rows
} from "../sql.ts";
import type {
  AssemblySpec,
  BopOperationSpec,
  AssemblyStepSpec,
  Ctx,
  EnforcementRuleSpec,
  InspectionPlanSpec,
  ItemRef,
  MakeMethodSpec,
  RuleConditionValue
} from "../types.ts";

// A file-less plan document + its features, the shape post-receipt leaves.
async function seedInspectionPlan(
  ctx: Ctx,
  spec: InspectionPlanSpec
): Promise<string> {
  const rule = inspectionPlan(spec);
  const documentId = await insertId(ctx, "inspectionDocument", {
    partId: need(ctx.refs.items, spec.item).id,
    name: spec.name,
    // Receipts and jobs use it, so it is the plan's published version.
    status: "Active",
    samplingPlanType: rule.type,
    samplingAql: rule.aql,
    samplingInspectionLevel: rule.inspectionLevel,
    samplingSeverity: rule.severity
  });
  for (const feature of spec.features) {
    await insertRow(ctx, "inspectionFeature", {
      inspectionDocumentId: documentId,
      pageNumber: 1,
      label: feature.label,
      description: feature.description,
      nominalValue: feature.nominalValue,
      tolerancePlus: feature.tolerancePlus,
      toleranceMinus: feature.toleranceMinus,
      unit: feature.unit,
      type: "Measurement"
    });
  }
  return documentId;
}

// `_templates/` paths resolve via getDatasetAssetUrl, not the storage proxy: the
// modelUpload row points at a bundled file, so nothing is uploaded and the assembler never runs.
async function seedAssembly(ctx: Ctx, spec: AssemblySpec): Promise<void> {
  const industryId = ctx.dataset.assetIndustryId ?? ctx.dataset.industryId;
  if (!industryId) return;

  const base = `_templates/${industryId}/models/${spec.model}`;
  const modelUploadId = await insertId(ctx, "modelUpload", {
    name: `${spec.name}.glb`,
    // Already converted, so the source and the render artifact are the same file.
    modelPath: `${base}.glb`,
    glbPath: `${base}.glb`,
    graphPath: `${base}.graph.json`,
    componentCount: spec.componentCount,
    processingStatus: "Success",
    processedAt: resolveTimestamp(ctx.anchor, 0, "09:00")
  });

  const item = spec.item ? need(ctx.refs.items, spec.item) : undefined;
  const itemId = item?.id;
  // Published is what the floor runs; editing it means cutting a new version.
  const instructionId = await insertId(ctx, "assemblyInstruction", {
    name: spec.name,
    modelUploadId,
    itemId: itemId ?? null,
    status: "Published",
    version: 1,
    publishedAt: resolveTimestamp(ctx.anchor, -1, "16:00:00")
  });

  let sortOrder = 1;
  const stepIds: string[] = [];
  const stepIdByKey = new Map<string, string>();
  for (const step of spec.steps) {
    const stepId = await insertId(ctx, "assemblyInstructionStep", {
      assemblyInstructionId: instructionId,
      title: step.title,
      instructionText: step.instruction ?? step.title,
      componentNodeIds: step.componentNodeIds,
      isSubAssembly: step.isSubAssembly ?? false,
      sortOrder: sortOrder++,
      ...(step.motion ? { motion: JSON.stringify(step.motion) } : {}),
      ...(step.view
        ? { camera: JSON.stringify({ source: "plan", direction: step.view }) }
        : {}),
      ...(step.blockedBy?.length
        ? {
            warnings: JSON.stringify({
              flagged: true,
              blockedBy: step.blockedBy
            })
          }
        : {})
    });
    stepIds.push(stepId);
    if (step.key) stepIdByKey.set(step.key, stepId);
    for (const [index, material] of (step.materials ?? []).entries()) {
      await insertRow(ctx, "assemblyInstructionStepMaterial", {
        stepId,
        itemId: need(ctx.refs.items, material.item).id,
        quantity: material.quantity,
        sortOrder: index + 1
      });
    }
    for (const [index, tool] of (step.tools ?? []).entries()) {
      await insertRow(ctx, "assemblyInstructionStepTool", {
        stepId,
        itemId: need(ctx.refs.items, tool.item).id,
        quantity: tool.quantity,
        sortOrder: index + 1
      });
    }
  }

  // Sub-assembly links point both ways in sortOrder (members precede their
  // header, a header's using step follows it), so they are set once every row exists.
  const stepIdFor = (step: AssemblyStepSpec, key: string) => {
    const id = stepIdByKey.get(key);
    if (!id) {
      throw new Error(
        `Seed: assembly step "${step.title}" names unknown step key "${key}"`
      );
    }
    return id;
  };
  for (const [index, step] of spec.steps.entries()) {
    if (!step.parent && !step.usedIn) continue;
    await ctx.client.query(
      `UPDATE "assemblyInstructionStep"
       SET "parentStepId" = $1, "usedInStepId" = $2
       WHERE id = $3 AND "companyId" = $4`,
      [
        step.parent ? stepIdFor(step, step.parent) : null,
        step.usedIn ? stepIdFor(step, step.usedIn) : null,
        stepIds[index],
        ctx.companyId
      ]
    );
  }

  for (const mapping of spec.componentMappings) {
    await insertRow(ctx, "assemblyComponentMapping", {
      modelUploadId,
      geometryHash: mapping.geometryHash,
      itemId: need(ctx.refs.items, mapping.item).id,
      confidence: "high"
    });
  }

  if (itemId) {
    await ctx.client.query(
      `UPDATE "item" SET "modelUploadId" = $1 WHERE "id" = $2 AND "companyId" = $3`,
      [modelUploadId, itemId, ctx.companyId]
    );
  }

  // The method's Assembly operation plays this instruction in the MES. Linked
  // here, so quote lines (tier 04) and jobs (tier 06) copy it.
  if (!item?.makeMethodId) {
    throw new Error(
      `Seed: assembly "${spec.name}" needs an item with a make method to link operation ${spec.operation} to`
    );
  }
  const operations = await rows<{ id: string }>(
    ctx.client,
    `SELECT id FROM "methodOperation"
     WHERE "makeMethodId" = $1 AND "companyId" = $2
       AND "methodCorrectionId" IS NULL
     ORDER BY "order"`,
    [item.makeMethodId, ctx.companyId]
  );
  const operation = operations[spec.operation - 1];
  if (!operation) {
    throw new Error(
      `Seed: assembly "${spec.name}" names operation ${spec.operation}, but ${spec.item} has only ${operations.length}`
    );
  }
  await ctx.client.query(
    `UPDATE "methodOperation" SET "assemblyInstructionId" = $1
     WHERE id = $2 AND "companyId" = $3`,
    [instructionId, operation.id, ctx.companyId]
  );
}

type SeededOperation = { id: string; stepIds: Record<string, string> };

// One method operation with its tools, parameters and steps. A correction's
// operation carries its methodCorrectionId, which keeps it off the routing.
async function seedOperation(
  ctx: Ctx,
  makeMethodId: string,
  op: BopOperationSpec,
  inspectionPlanIds: Record<string, string>,
  methodCorrectionId?: string
): Promise<SeededOperation> {
  const needItem = (readableId: string) =>
    need(ctx.refs.items, readableId, "item");
  const operationId = await addBopOperation(
    ctx,
    makeMethodId,
    need(ctx.refs.processes, op.process),
    op.workCenter ? need(ctx.refs.workCenters, op.workCenter) : undefined,
    op.description,
    op.order,
    {
      laborTime: op.laborTime,
      laborUnit: op.laborUnit,
      setupTime: op.setupTime,
      setupUnit: op.setupUnit,
      machineTime: op.machineTime,
      machineUnit: op.machineUnit,
      operationType: op.operationType,
      // An Outside Processing step with no supplier process blocks job release,
      // so an unresolved name must stop the seed rather than write null.
      operationSupplierProcessId: op.supplierProcess
        ? need(ctx.refs.misc, op.supplierProcess)
        : undefined,
      operationLeadTime: op.operationLeadTime,
      operationUnitCost: op.operationUnitCost,
      procedureId: op.procedure ? need(ctx.refs.misc, op.procedure) : undefined,
      inspectionDocumentId: op.inspectionPlan
        ? need(inspectionPlanIds, op.inspectionPlan, "inspection plan")
        : undefined,
      workInstruction: op.workInstruction
        ? richWithMentions(op.workInstruction, needItem)
        : undefined,
      methodCorrectionId,
      operationOrder: op.operationOrder
    }
  );
  const stepIds: Record<string, string> = {};
  for (const [index, step] of (op.steps ?? []).entries()) {
    stepIds[step.name] = await insertId(ctx, "methodOperationStep", {
      operationId,
      name: step.name,
      type: step.type,
      sortOrder: index + 1,
      required: step.required ?? false,
      active: step.active ?? true,
      unitOfMeasureCode: step.unitOfMeasureCode ?? null,
      minValue: step.minValue ?? null,
      maxValue: step.maxValue ?? null,
      listValues: step.listValues ?? null,
      description: step.instruction ? RICH(step.instruction) : undefined
    });
  }
  for (const tool of op.tools ?? []) {
    const toolId = await insertId(ctx, "methodOperationTool", {
      operationId,
      toolId: needItem(tool.tool).id,
      quantity: tool.quantity,
      order: tool.order
    });
    for (const step of tool.steps ?? []) {
      await ctx.client.query(
        `INSERT INTO "methodOperationToolStep" ("methodOperationToolId", "methodOperationStepId")
         VALUES ($1, $2)`,
        [toolId, need(stepIds, step, "operation step")]
      );
    }
  }
  for (const parameter of op.parameters ?? []) {
    await insertRow(ctx, "methodOperationParameter", {
      operationId,
      key: parameter.key,
      value: parameter.value
    });
  }
  return { id: operationId, stepIds };
}

/**
 * One method's operations, steps, tools, BOM lines, step links, kit uses and
 * corrections, written into the make method `mm`.
 */
export async function seedMakeMethod(
  ctx: Ctx,
  mm: string,
  method: MakeMethodSpec,
  inspectionPlanIds: Record<string, string>
): Promise<void> {
  const needItem = (id: string): ItemRef => need(ctx.refs.items, id, "item");
  const opByOrder: Record<string, SeededOperation> = {};
  for (const op of method.bop) {
    opByOrder[String(op.order)] = await seedOperation(
      ctx,
      mm,
      op,
      inspectionPlanIds
    );
  }
  const opAt = (order: number) => need(opByOrder, String(order), "bop order");
  for (const line of method.bom) {
    const operation =
      line.operation === undefined ? undefined : opAt(line.operation);
    const materialId = await addBomLine(
      ctx,
      mm,
      needItem(line.component),
      line.quantity,
      line.order,
      {
        methodType: line.methodType,
        kit: line.kit,
        methodOperationId: operation?.id
      }
    );
    // NULL quantity: the step uses the whole line.
    for (const step of line.steps ?? []) {
      await ctx.client.query(
        `INSERT INTO "methodMaterialStep" ("methodMaterialId", "methodOperationStepId")
         VALUES ($1, $2)`,
        [materialId, need(operation!.stepIds, step, "operation step")]
      );
    }
    for (const use of line.uses ?? []) {
      await insertRow(ctx, "methodMaterialUse", {
        kitMaterialId: materialId,
        itemId: needItem(use.item).id,
        methodOperationStepId: need(
          (use.operation === undefined ? operation! : opAt(use.operation))
            .stepIds,
          use.step,
          "operation step"
        ),
        quantity: use.quantity
      });
    }
  }
  for (const [index, correction] of (method.corrections ?? []).entries()) {
    const correctionId = await insertId(ctx, "methodCorrection", {
      makeMethodId: mm,
      name: correction.name,
      description: correction.description ?? null,
      returnTo: correction.returnTo,
      maxAttempts: correction.maxAttempts ?? null,
      order: index + 1,
      targetMethodOperationId:
        correction.backTo === undefined ? null : opAt(correction.backTo).id,
      targetMethodOperationStepId:
        correction.backToStep === undefined
          ? null
          : need(
              opAt(correction.backTo ?? correction.triggers[0]!.operation)
                .stepIds,
              correction.backToStep,
              "operation step"
            )
    });
    for (const trigger of correction.triggers) {
      await insertRow(ctx, "methodCorrectionTrigger", {
        methodCorrectionId: correctionId,
        methodOperationStepId: need(
          opAt(trigger.operation).stepIds,
          trigger.step,
          "operation step"
        ),
        listValue: "listValue" in trigger ? trigger.listValue : null,
        measurementCondition:
          "measurementCondition" in trigger
            ? trigger.measurementCondition
            : null
      });
    }
    for (const op of correction.operations) {
      await seedOperation(ctx, mm, op, inspectionPlanIds, correctionId);
    }
  }
  // Last: the version's label is the one an item's first release takes.
  if (method.released) {
    await ctx.client.query(
      `UPDATE "makeMethod"
       SET status = 'Active', "versionLabel" = '1.0.0', "updatedBy" = $3
       WHERE id = $1 AND "companyId" = $2`,
      [mm, ctx.companyId, ctx.userId]
    );
  }
}

export async function runTier2(ctx: Ctx): Promise<void> {
  const data = ctx.dataset.items;

  // ── Buy parts ─────────────────────────────────────────────────────────────
  ctx.log("buy parts");
  for (const spec of data.buyParts) {
    const ref = await createItem(ctx, spec);
    ctx.refs.items[spec.readableId] = ref;
  }

  // ── Materials ─────────────────────────────────────────────────────────────
  ctx.log("materials");
  for (const spec of data.materials) {
    const ref = await createItem(ctx, spec);
    ctx.refs.items[spec.readableId] = ref;
  }

  // ── Consumables ───────────────────────────────────────────────────────────
  ctx.log("consumables");
  for (const spec of data.consumables) {
    const ref = await createItem(ctx, spec);
    ctx.refs.items[spec.readableId] = ref;
  }

  // ── Tools ─────────────────────────────────────────────────────────────────
  ctx.log("tools");
  for (const spec of data.tools) {
    const ref = await createItem(ctx, spec);
    ctx.refs.items[spec.readableId] = ref;
  }

  // ── Services ──────────────────────────────────────────────────────────────
  ctx.log("services");
  for (const spec of data.services) {
    const ref = await createItem(ctx, spec);
    ctx.refs.items[spec.readableId] = ref;
  }

  // ── Make parts ────────────────────────────────────────────────────────────
  ctx.log("make parts");
  for (const spec of data.makeParts) {
    const ref = await createItem(ctx, spec);
    ctx.refs.items[spec.readableId] = ref;
  }

  // ── BOMs and BOPs ─────────────────────────────────────────────────────────
  ctx.log("BOMs and BOPs");
  const i = ctx.refs.items;

  function needItem(id: string): ItemRef {
    const ref = i[id];
    if (!ref) throw new Error(`Seed: item "${id}" not in refs`);
    return ref;
  }

  const inspectionPlanIds: Record<string, string> = {};
  for (const plan of data.inspectionPlans) {
    ctx.log(`inspection plan ${plan.name}`);
    inspectionPlanIds[plan.key] = await seedInspectionPlan(ctx, plan);
  }

  for (const method of data.methods) {
    await seedMakeMethod(
      ctx,
      needMM(i, method.readableId),
      method,
      inspectionPlanIds
    );
  }

  if (data.assembly) {
    ctx.log(`assembly ${data.assembly.name}`);
    await seedAssembly(ctx, data.assembly);
  }

  // Authored methods stay Draft (the interceptor's default), so a demo user can
  // open any BOM/BOP and edit it — an Active method is read-only. With no Active
  // version, `activeMakeMethods` falls back to the Draft, so quotes, jobs and MRP
  // read it all the same. A method marked `released` is Active, and a Version
  // change notice (tier 08) promotes its base to Active, as the app does.

  // ── Supplier parts (which supplier can supply what) ────────────────────────
  ctx.log("supplier parts");
  for (const sl of data.supplierLinks) {
    const itemRef = needItem(sl.item);
    const supplierId = need(ctx.refs.suppliers, sl.supplier);

    // Authored in the company's base currency: currencyCode stays NULL, which
    // every reader takes as base.
    const spId = await insertId(ctx, "supplierPart", {
      itemId: itemRef.id,
      supplierId,
      supplierUnitPrice: sl.price,
      minimumOrderQuantity: 1
    });
    await insertRow(ctx, "supplierPartPrice", {
      supplierPartId: spId,
      quantity: 1,
      supplierUnitPrice: sl.price,
      leadTime: sl.leadTime,
      sourceType: "Manual Entry"
    });
  }

  // Every revision keeps the Design default: nothing in the app sets a
  // revision status, and a Production revision locks its BOM/BOP. The rungs
  // share the active revision's readableId and stay out of ctx.refs.items so
  // later tiers keep resolving the active revision.
  ctx.log("revision ladder");
  const itemSpecs = allItemSpecs(data);
  for (const ladder of data.revisionLadder) {
    const baseSpec = itemSpecs.find((spec) => spec.readableId === ladder.item);
    if (!baseSpec) {
      throw new Error(
        `Seed: revisionLadder item "${ladder.item}" is not a seeded item spec`
      );
    }
    await createItem(ctx, {
      ...baseSpec,
      revision: ladder.obsoleteRevision,
      active: false,
      description: `Rev ${ladder.obsoleteRevision} — superseded; kept for historical jobs`
    });
    await createItem(ctx, {
      ...baseSpec,
      revision: ladder.nextRevision,
      active: false,
      description: `Rev ${ladder.nextRevision} — in work, not yet released`
    });
  }

  // PK is itemId ALONE — the row lives on the predecessor.
  ctx.log("supersessions");
  for (const spec of data.supersessions) {
    await insertRow(ctx, "itemSupersession", {
      itemId: needItem(spec.predecessor).id,
      successorItemId: needItem(spec.successor).id,
      supersessionMode: spec.mode,
      // undefined keys are dropped, keeping the column default (1).
      conversionFactor: spec.conversionFactor,
      successorEffectivityDate:
        spec.successorEffectivityOffset !== undefined
          ? resolveDate(ctx.anchor, spec.successorEffectivityOffset)
          : undefined,
      discontinuationDate:
        spec.discontinuationOffset !== undefined
          ? resolveDate(ctx.anchor, spec.discontinuationOffset)
          : undefined
    });
  }

  ctx.log("customer part numbers");
  for (const spec of data.customerParts) {
    await insertRow(ctx, "customerPartToItem", {
      itemId: needItem(spec.item).id,
      customerId: need(ctx.refs.customers, spec.customer, "customer"),
      customerPartId: spec.customerPartId,
      customerPartRevision: spec.customerRevision ?? null
    });
  }

  ctx.log("customer price overrides");
  for (const spec of data.priceOverrides) {
    const overrideId = await insertId(ctx, "customerItemPriceOverride", {
      itemId: needItem(spec.item).id,
      customerId: need(ctx.refs.customers, spec.customer, "customer"),
      notes: spec.notes ?? null
    });
    for (const priceBreak of spec.breaks) {
      await insertRow(ctx, "customerItemPriceOverrideBreak", {
        customerItemPriceOverrideId: overrideId,
        quantity: priceBreak.quantity,
        overridePrice: priceBreak.overridePrice
      });
    }
  }

  ctx.log("pricing rules");
  for (const spec of data.pricingRules) {
    await insertRow(ctx, "pricingRule", {
      name: spec.name,
      ruleType: spec.ruleType,
      amountType: spec.amountType,
      // The dataset states a percentage in points (5 = 5%); the pricing
      // engine multiplies by a fraction (price × amount), as the rule form
      // stores it.
      amount:
        spec.amountType === "Percentage" ? spec.amount / 100 : spec.amount,
      priority: spec.priority,
      customerIds: spec.customer
        ? [need(ctx.refs.customers, spec.customer, "customer")]
        : undefined,
      customerTypeIds: spec.customerType
        ? [need(ctx.refs.misc, `ctype:${spec.customerType}`, "customer type")]
        : undefined,
      itemIds: spec.items?.map((item) => needItem(item).id),
      minQuantity: spec.minQuantity
    });
  }

  // requiresConfiguration is what shows the Configure button and the rules
  // panel; a rule's field is `${field}:${methodRowId}`, as the BoM/BoP
  // editors key it.
  const cfg = data.configuration;
  if (cfg) {
    ctx.log("configuration parameters + rules");
    const cfgItem = needItem(cfg.item);
    const flagged = await ctx.client.query(
      `UPDATE "itemReplenishment" SET "requiresConfiguration" = true, "updatedBy" = $3
       WHERE "itemId" = $1 AND "companyId" = $2`,
      [cfgItem.id, ctx.companyId, ctx.userId]
    );
    if (flagged.rowCount !== 1) {
      throw new Error(`Seed: "${cfg.item}" has no itemReplenishment row`);
    }
    const groupId = await insertId(ctx, "configurationParameterGroup", {
      itemId: cfgItem.id,
      name: cfg.group,
      sortOrder: 1
    });
    for (const [index, parameter] of cfg.parameters.entries()) {
      await insertRow(ctx, "configurationParameter", {
        itemId: cfgItem.id,
        configurationParameterGroupId: groupId,
        key: parameter.key,
        label: parameter.label,
        dataType: parameter.dataType,
        listOptions: parameter.listOptions ?? null,
        sortOrder: index + 1
      });
    }
    const cfgMethodId = needMM(i, cfg.item);
    for (const rule of cfg.rules) {
      const row =
        "component" in rule.target
          ? await one<{ id: string }>(
              ctx.client,
              `SELECT id FROM "methodMaterial"
               WHERE "makeMethodId" = $1 AND "itemId" = $2 AND "companyId" = $3
                 AND "methodCorrectionId" IS NULL`,
              [cfgMethodId, needItem(rule.target.component).id, ctx.companyId]
            )
          : await one<{ id: string }>(
              ctx.client,
              `SELECT id FROM "methodOperation"
               WHERE "makeMethodId" = $1 AND "companyId" = $2
                 AND "methodCorrectionId" IS NULL
               ORDER BY "order" OFFSET $3 LIMIT 1`,
              [cfgMethodId, ctx.companyId, rule.target.operation - 1]
            );
      await insertRow(ctx, "configurationRule", {
        itemId: cfgItem.id,
        field: `${rule.field}:${row.id}`,
        code: rule.code,
        updatedBy: ctx.userId
      });
    }
    // The shape normalizePricingRule (sales.service.ts) gives a Configuration
    // rule: one item, Fixed 0, the prices carrying the parameter's label so the
    // price trace can name it.
    if (cfg.prices?.length) {
      const labelByKey = new Map(cfg.parameters.map((p) => [p.key, p.label]));
      await insertRow(ctx, "pricingRule", {
        name: `${cfg.item} Configuration`,
        ruleType: "Configuration",
        amountType: "Fixed",
        amount: 0,
        priority: 0,
        itemIds: [cfgItem.id],
        configurationPrices: JSON.stringify(
          cfg.prices.map((price) => ({
            key: price.key,
            value: price.value ?? null,
            amount: price.amount,
            label: labelByKey.get(price.key)
          }))
        )
      });
    }
  }

  ctx.log("enforcement rules");
  for (const spec of data.enforcementRules) {
    await seedEnforcementRule(ctx, spec);
  }

  ctx.log("batch properties");
  const nextSortOrder = new Map<string, number>();
  for (const property of data.batchProperties) {
    const sortOrder = (nextSortOrder.get(property.item) ?? 0) + 1;
    nextSortOrder.set(property.item, sortOrder);
    await insertRow(ctx, "batchProperty", {
      itemId: needItem(property.item).id,
      label: property.label,
      dataType: property.dataType,
      listOptions: property.listOptions ?? null,
      sortOrder
    });
  }
}

function resolveRuleValue(
  ctx: Ctx,
  value: RuleConditionValue | undefined
): unknown {
  if (value === undefined || value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) return value;
  if ("storageType" in value) {
    return need(
      ctx.refs.misc,
      `storagetype:${value.storageType}`,
      "storage type"
    );
  }
  if ("customerTypes" in value) {
    return value.customerTypes.map((name) =>
      need(ctx.refs.misc, `ctype:${name}`, "customer type")
    );
  }
  return need(ctx.refs.locations, value.location, "location");
}

// The row upsertEnforcementRule writes, plus the assignment rows the item /
// work-center rules panels list.
async function seedEnforcementRule(
  ctx: Ctx,
  spec: EnforcementRuleSpec
): Promise<void> {
  const targetType = spec.family === "sales" ? "item" : spec.targetType;
  const ruleId = await insertId(ctx, "enforcementRule", {
    family: spec.family,
    name: spec.name,
    description: spec.description,
    message: spec.message,
    severity: spec.severity,
    conditionAst: JSON.stringify({
      kind: spec.match,
      conditions: spec.conditions.map((condition) => ({
        field: condition.field,
        op: condition.op,
        ...(condition.value === undefined
          ? {}
          : { value: resolveRuleValue(ctx, condition.value) })
      }))
    }),
    surfaces: spec.surfaces,
    targetType,
    active: true
  });
  if ("workCenters" in spec) {
    for (const workCenter of spec.workCenters) {
      await insertRow(ctx, "enforcementRuleWorkCenterAssignment", {
        ruleId,
        workCenterId: need(ctx.refs.workCenters, workCenter, "work center")
      });
    }
    return;
  }
  for (const item of spec.items) {
    await insertRow(ctx, "enforcementRuleItemAssignment", {
      ruleId,
      itemId: need(ctx.refs.items, item, "item").id
    });
  }
}

function needMM(items: Record<string, ItemRef>, readableId: string): string {
  const ref = items[readableId];
  if (!ref) throw new Error(`Seed: item "${readableId}" not in refs`);
  if (!ref.makeMethodId)
    throw new Error(`Seed: item "${readableId}" has no makeMethodId`);
  return ref.makeMethodId;
}
