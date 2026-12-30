// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  CARBON_API_URL,
  getAppUrl,
  getMESUrl,
  SUPABASE_URL
} from "@carbon/auth";
import { requestReferrer } from "@carbon/utils/headers";
import { generatePath } from "react-router";

const x = "/x"; // from ~/routes/x+ folder
const api = "/api"; // from ~/routes/api+ folder
const file = "/file"; // from ~/routes/file+ folder
const share = "/share"; // from ~/routes/shared+ folder
const onboarding = "/onboarding"; // from ~/routes/onboarding+ folder
const selectCompany = "/select-company"; // from ~/routes/select-company+ folder
// Set per build in vite.config.ts (absent under vitest). On a URL whose response
// the browser keeps for a day (`keptForADay`), it makes each deploy ask again.
const build = `v=${import.meta.env?.VITE_BUILD_ID ?? "dev"}`;
export const MES_URL = getMESUrl();
export const ERP_URL = getAppUrl();

/** Append this deployment's origins to a docs link, so the docs site can show the
 *  reader their own hosts rather than assuming Carbon Cloud. Both are sent because
 *  they are configured independently (`CARBON_API_URL` serves the REST API, ERP_URL
 *  the app) and need not share a domain, so neither can be derived from the other.
 *  Purely additive: with neither set the plain URL is returned and the docs fall back
 *  to their `<your-host>` placeholder. Safe when signed out — both values are public
 *  config already exposed on `window.env`. */
function withDocsHost(url: string): string {
  const params = new URLSearchParams();
  if (CARBON_API_URL) params.set("host", CARBON_API_URL);
  if (ERP_URL) params.set("app", ERP_URL);
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

export const path = {
  to: {
    abilities: `${x}/resources/abilities`,
    ability: (id: string) => generatePath(`${x}/resources/ability/${id}`),
    abilityDetails: (id: string) =>
      generatePath(`${x}/resources/ability/${id}/details`),
    account: `${x}/account`,
    accounting: `${x}/accounting`,
    accountingActivation: `${x}/accounting/activation`,
    accountingActivationStep: (
      step:
        | "chart"
        | "readiness"
        | "inventory"
        | "fixed-assets"
        | "trial-balance"
        | "enable"
    ) => generatePath(`${x}/accounting/activation/${step}`),
    accountingDefaults: `${x}/accounting/defaults`,
    accountingGroupsBankAccounts: `${x}/accounting/groups/bank-accounts`,
    accountingGroupsFixedAssets: `${x}/accounting/groups/fixed-assets`,
    accountingGroupsInventory: `${x}/accounting/groups/inventory`,
    accountingGroupsPurchasing: `${x}/accounting/groups/purchasing`,
    accountingGroupsSales: `${x}/accounting/groups/sales`,
    accountingJournals: `${x}/accounting/journals`,
    accountingPeriodClose: (id: string) =>
      generatePath(`${x}/accounting/periods/${id}/close`),
    accountingPeriodDelete: (id: string) =>
      generatePath(`${x}/accounting/periods/${id}/delete`),
    accountingPeriods: `${x}/accounting/periods`,
    accountingPeriodsGenerate: `${x}/accounting/periods/generate`,
    accountingRoot: `${x}/accounting`,
    accountingSettings: `${x}/settings/accounting`,
    accountingSyncTieOut: `${x}/accounting/sync-tieout`,
    accountingSyncTieOutCell: (id: string) =>
      generatePath(`${x}/accounting/sync-tieout/${id}`),
    accountPassword: `${x}/account/password`,
    accountPersonal: `${x}/account/personal`,
    accountSecurity: `${x}/account/security`,
    accountSettings: (tab: string) => `${x}?account=${tab}`,
    acknowledge: `${x}/acknowledge`,
    activateGauge: (id: string) =>
      generatePath(`${x}/quality/gauges/activate/${id}`),
    activeMethodVersion: (id: string) =>
      generatePath(`${x}/items/methods/versions/activate/${id}`),
    addAndIssueMaintenanceDispatchItem: (dispatchId: string) =>
      generatePath(`${x}/maintenance/${dispatchId}/add-and-issue`),
    addAndIssueServiceJobItem: (jobId: string) =>
      generatePath(`${x}/service-job/${jobId}/add-and-issue`),
    analyticsReport: (key: string) =>
      generatePath(`${x}/reports/analytics/${key}`),
    apAging: `${x}/reports/ap-aging`,
    apAgingCsv: `${x}/reports/ap-aging.csv`,
    apAgingExcel: `${x}/reports/ap-aging.xlsx`,
    api: {
      abilities: `${api}/resources/abilities`,
      accessHolders: (page: string, level: string) =>
        `${api}/users/access-holders?${new URLSearchParams({ level, page })}`,
      accountNotifications: `${api}/account/notifications`,
      accountProfile: `${api}/account/profile`,
      accountSecurity: `${api}/account/security`,
      accounts: `${api}/accounting/accounts`,
      agentChat: `${api}/agent/chat`,
      agentFeedback: `${api}/agent/feedback`,
      agentThread: (id: string) => `${api}/agent/thread/${id}`,
      agentThreads: `${api}/agent/threads`,
      analyticsReportLines: (key: string) =>
        generatePath(`${api}/accounting/analytics-lines?reportKey=${key}`),
      assemblyForItem: (itemId: string) =>
        generatePath(`${api}/production/assembly-for-item/${itemId}`),
      assemblyInstructions: (itemId: string) =>
        generatePath(`${api}/production/assembly-instructions/${itemId}`),
      assetClasses: `${api}/accounting/asset-classes`,
      assign: `${api}/assign`,
      batchableOperations: (locationId: string, processId: string) =>
        generatePath(
          `${api}/production/batchable-operations?location=${locationId}&process=${processId}`
        ),
      batchNumbers: (itemId: string) =>
        generatePath(`${api}/inventory/batch-numbers?itemId=${itemId}`),
      batchPropertyValues: (key: string) =>
        `${api}/inventory/batch-property-values?${new URLSearchParams({ key })}`,
      batchReleaseReadiness: (
        target: { batchId: string } | { jobIds: string[] }
      ) =>
        `${api}/production/release-readiness?${
          "batchId" in target
            ? new URLSearchParams({ batchId: target.batchId })
            : new URLSearchParams(target.jobIds.map((id) => ["jobId", id]))
        }`,
      billOfMaterials: (methodId: string, withOperations: boolean = false) =>
        generatePath(
          `${api}/items/methods/${methodId}/bom?withOperations=${withOperations}`
        ),
      billOfMaterialsCsv: (methodId: string, withOperations: boolean = false) =>
        generatePath(
          `${api}/items/methods/${methodId}/bom.csv?withOperations=${withOperations}`
        ),
      chartOfAccountsCsv: `${api}/accounting/chart-of-accounts.csv`,
      chat: `${api}/ai/chat`,
      costCenters: `${api}/accounting/cost-centers`,
      countries: `${api}/countries?${build}`,
      createCsvLookup: `${api}/csv/create-lookup`,
      currencies: `${api}/accounting/currencies`,
      customerContacts: (id: string) =>
        generatePath(`${api}/sales/customer-contacts/${id}`),
      customerLocations: (id: string) =>
        generatePath(`${api}/sales/customer-locations/${id}`),
      customerStatuses: `${api}/sales/customer-statuses`,
      customerTypes: `${api}/sales/customer-types`,
      customFieldOptions: (table: string, fieldId: string) =>
        generatePath(`${api}/settings/custom-fields/${table}/${fieldId}`),
      defaultAccountsCsv: `${api}/accounting/default-accounts.csv`,
      departments: `${api}/people/departments`,
      digitalQuote: (id: string) =>
        generatePath(`${api}/sales/digital-quote/${id}`),
      digitalSupplierQuote: (id: string) =>
        generatePath(`${api}/purchasing/digital-quote/${id}`),
      docs: `${api}/docs?${build}`,
      documentEdit: (type: string, id: string) =>
        generatePath(`${api}/document-edit/${type}/${id}`),
      documentEditPreview: (type: string, id: string) =>
        generatePath(`${api}/document-edit/${type}/${id}/preview`),
      documentEditValues: (type: string, id: string) =>
        generatePath(`${api}/document-edit/${type}/${id}/values`),
      documentLines: (list: string, id: string) =>
        generatePath(`${api}/document-lines/${list}/${id}`),
      earnedValueAcwpCsv: (periodId: string, projectId?: string) =>
        `${api}/earned-value/acwp.csv?${new URLSearchParams(
          projectId ? { periodId, projectId } : { periodId }
        )}`,
      employeeTypes: `${api}/users/employee-types`,
      failureModes: `${api}/resources/failure-modes`,
      gauges: `${api}/quality/gauges`,
      generateCsvColumns: (table: string) =>
        generatePath(`${api}/ai/csv/${table}/columns`),
      indirectRatesIceCsv: (fiscalYear: number, schedule: string) =>
        `${api}/indirect-rates/ice.csv?${new URLSearchParams({
          fiscalYear: String(fiscalYear),
          schedule
        })}`,
      inspectionDocumentBalloonAnalyze: (inspectionDocumentId: string) =>
        generatePath(
          `${api}/quality/inspection-document/${inspectionDocumentId}/balloon-analyze`
        ),
      inspectionDocuments: (itemId: string) =>
        generatePath(`${api}/quality/inspection-documents/${itemId}`),
      inspectionTrackedEntities: (itemId: string) =>
        generatePath(`${api}/quality/inspection-tracked-entities/${itemId}`),
      integrationConnect: (piece: string) =>
        generatePath(`${api}/integrations/connections/${piece}/connect`),
      // An OAuth integration's connect start (`integrations.$id.connect`).
      integrationOAuthConnect: (id: string) =>
        generatePath(`${api}/integrations/${id}/connect`),
      integrationConnectionCallback: `${api}/integrations/connections/callback`,
      // The Sync Activity pages after the first; the tab adds `after`.
      integrationSyncActivity: (id: string, status?: string | null) =>
        `${generatePath(`${api}/integrations/${id}/sync-activity`)}${
          status ? `?${new URLSearchParams({ status })}` : ""
        }`,
      integrationSyncActivityCsv: (id: string, status?: string | null) =>
        `${generatePath(`${api}/integrations/${id}/sync-activity.csv`)}${
          status ? `?${new URLSearchParams({ status })}` : ""
        }`,
      inventoryCountCsv: (inventoryCountId: string) =>
        generatePath(`${api}/inventory-count/${inventoryCountId}.csv`),
      inventoryCountGroup: (
        inventoryCountId: string,
        itemId: string,
        storageUnitId: string | null
      ) =>
        `${generatePath(`${api}/inventory-count/${inventoryCountId}/group`)}?${new URLSearchParams(
          { itemId, storageUnitId: storageUnitId ?? "" }
        )}`,
      issueTypes: `${api}/quality/issue-types`,
      item: (type: string) => generatePath(`${api}/item/${type}`),
      itemBuildable: (
        itemId: string,
        locationId: string,
        targetQuantity?: number
      ) =>
        `${generatePath(`${api}/items/${itemId}/buildable`)}?${new URLSearchParams(
          {
            locationId,
            ...(targetQuantity
              ? { targetQuantity: String(targetQuantity) }
              : {})
          }
        )}`,
      itemConfigurable: `${api}/items/configurable`,
      itemCostRecalculate: (itemId: string) =>
        generatePath(`${api}/items/${itemId}/recalculate-cost`),
      itemDrawing: `${api}/item/drawing`,
      itemForecast: (itemId: string, locationId: string) =>
        generatePath(`${api}/items/${itemId}/${locationId}/forecast`),
      itemMakeMethodStatus: (itemId: string) =>
        generatePath(`${api}/items/${itemId}/make-method-status`),
      itemMpns: `${api}/items/mpns`,
      itemPostingGroups: `${api}/items/groups`,
      itemQuantities: (locationId: string) =>
        generatePath(`${api}/items/quantities/${locationId}`),
      itemRecipeProcesses: (itemId: string) =>
        generatePath(`${api}/items/${itemId}/recipe-processes`),
      itemSerialCosts: (itemId: string, locationId: string) =>
        `${generatePath(`${api}/items/${itemId}/serial-costs`)}?${new URLSearchParams(
          { locationId }
        )}`,
      jiraCreateIssue: `${api}/integrations/jira/issue/create`,
      jiraLinkExistingIssue: `${api}/integrations/jira/issue/link`,
      jobBillOfMaterials: (id: string, withOperations: boolean = false) =>
        generatePath(
          `${api}/production/methods/${id}/bom?withOperations=${withOperations}`
        ),
      jobBillOfMaterialsCsv: (id: string, withOperations: boolean = false) =>
        generatePath(
          `${api}/production/methods/${id}/bom.csv?withOperations=${withOperations}`
        ),
      jobProductionRecordCsv: (jobId: string, version?: number) =>
        `${generatePath(`${api}/job/${jobId}/record.csv`)}${version ? `?version=${version}` : ""}`,
      jobProductionRecordJson: (jobId: string, version?: number) =>
        `${generatePath(`${api}/job/${jobId}/record.json`)}${version ? `?version=${version}` : ""}`,
      jobReceipts: (jobId: string) =>
        generatePath(`${api}/production/job/${jobId}/receipts`),
      jobSalesOrderLines: (jobId: string) =>
        generatePath(`${api}/production/job/${jobId}/sales-order-lines`),
      jobSupplierCurrencies: (jobId: string) =>
        generatePath(`${api}/production/job/${jobId}/supplier-currencies`),
      jobs: `${api}/production/jobs`,
      kanban: (id: string) => generatePath(`${api}/kanban/${id}`),
      kanbanCollision: (id: string) =>
        generatePath(`${api}/kanban/collision/${id}`),
      kanbanComplete: (id: string) =>
        generatePath(`${api}/kanban/complete/${id}`),
      kanbanJobLink: (id: string) => generatePath(`${api}/kanban/link/${id}`),
      kanbanStart: (id: string) => generatePath(`${api}/kanban/start/${id}`),
      laborCategories: `${api}/projects/labor-categories`,
      linearCreateIssue: `${api}/integrations/linear/issue/create`,
      linearLinkExistingIssue: `${api}/integrations/linear/issue/link`,
      link: (companyId: string) => `${api}/link?companyId=${companyId}`,
      locationEmployees: (locationId: string) =>
        generatePath(`${api}/people/employees/${locationId}`),
      locations: `${api}/resources/locations`,
      loginVerifyCode: `${api}/login/verify-code`,
      maintenanceDispatches: `${api}/resources/maintenance`,
      maintenanceSchedules: `${api}/resources/scheduled-maintenance`,
      materialDimensions: (formId: string) =>
        generatePath(`${api}/items/dimensions/${formId}`),
      materialFinishes: (substanceId: string) =>
        generatePath(`${api}/items/finishes/${substanceId}`),
      materialForms: `${api}/items/forms`,
      materialGrades: (substanceId: string) =>
        generatePath(`${api}/items/grades/${substanceId}`),
      materialSubstances: `${api}/items/substances`,
      materials: (materialFormId?: string) =>
        generatePath(
          `${api}/items/materials${
            materialFormId ? `?materialFormId=${materialFormId}` : ""
          }`
        ),
      materialTypes: (substanceId: string, formId: string) =>
        generatePath(`${api}/items/types/${substanceId}/${formId}`),
      messagingNotify: `${api}/messaging/notify`,
      modelArtifacts: (modelUploadId: string) =>
        generatePath(`${api}/model/artifacts/${modelUploadId}`),
      modelConvertStatus: (modelUploadId: string) =>
        generatePath(`${api}/model/convert-status/${modelUploadId}`),
      modelDownload: (modelUploadId: string) =>
        generatePath(`${api}/model/download/${modelUploadId}`),
      modelOptimizeCancel: `${api}/model/optimize-cancel`,
      modelReoptimize: `${api}/model/reoptimize`,
      modelUpload: `${api}/model/upload`,
      mountNcOverview: `${api}/integrations/mount/nc-overview`,
      mountNcSetup: `${api}/integrations/mount/nc-setup`,
      mountNcSync: `${api}/integrations/mount/nc-sync`,
      mountNcPanel: (id: string) =>
        generatePath(`${api}/integrations/mount/nc/${id}`),
      mountNcRetry: (id: string) =>
        generatePath(`${api}/integrations/mount/nc/${id}/retry`),
      mrp: (locationId?: string) =>
        generatePath(
          `${api}/mrp${locationId ? `?location=${locationId}` : ""}`
        ),
      nonNettableStorageUnits: `${api}/inventory/non-nettable-storage-units`,
      onShapeBom: (documentId: string, versionId: string, elementId: string) =>
        generatePath(
          `${api}/integrations/onshape/d/${documentId}/v/${versionId}/e/${elementId}/bom`
        ),
      onShapeDetach: `${api}/integrations/onshape/detach`,
      onShapeDocuments: `${api}/integrations/onshape/documents`,
      onShapeElements: (documentId: string, versionId: string) =>
        generatePath(
          `${api}/integrations/onshape/d/${documentId}/v/${versionId}/elements`
        ),
      onShapePanelFields: `${api}/integrations/onshape/panel/fields`,
      onShapePanelMe: `${api}/integrations/onshape/panel/me`,
      onShapePanelPlanAssembly: `${api}/integrations/onshape/panel/plan-assembly`,
      onShapePanelPlanPart: `${api}/integrations/onshape/panel/plan-part`,
      onShapePanelPlanRelease: `${api}/integrations/onshape/panel/plan-release`,
      onShapePanelPushAssembly: `${api}/integrations/onshape/panel/push-assembly`,
      onShapePanelPushPart: `${api}/integrations/onshape/panel/push-part`,
      onShapePanelPushRelease: `${api}/integrations/onshape/panel/push-release`,
      onShapePanelReleases: `${api}/integrations/onshape/panel/releases`,
      onShapePanelSession: `${api}/integrations/onshape/panel/session`,
      onShapePanelStatus: `${api}/integrations/onshape/panel/status`,
      onShapeSync: `${api}/integrations/onshape/sync`,
      onShapeVersions: (documentId: string) =>
        generatePath(`${api}/integrations/onshape/d/${documentId}/versions`),
      outsideOperations: (jobId: string) =>
        generatePath(`${api}/production/outside-operations/${jobId}`),
      outstandingTrainings: `${api}/resources/trainings`,
      paymentTerms: `${api}/accounting/payment-terms`,

      plannedOrders: (args: {
        itemId: string;
        locationId: string;
        orderType: "Make" | "Buy";
      }) => `${api}/production/planned-orders?${new URLSearchParams(args)}`,
      planningOpenJobs: (args: { itemId: string; locationId: string }) =>
        `${api}/production/planning-open-jobs?${new URLSearchParams(args)}`,
      planningOpenPurchaseLines: (args: {
        itemId: string;
        locationId: string;
      }) =>
        `${api}/purchasing/planning-open-lines?${new URLSearchParams(args)}`,
      planningSupplierParts: (itemId: string) =>
        `${api}/purchasing/planning-supplier-parts?${new URLSearchParams({ itemId })}`,
      procedures: `${api}/production/procedures`,
      processes: `${api}/resources/processes`,
      productionKpi: (key: string) =>
        generatePath(`${api}/production/kpi/${key}`),
      projectBillingElements: (projectId: string) =>
        `${api}/projects/billing-elements?projectId=${encodeURIComponent(projectId)}`,
      projectChargeNumbers: `${api}/projects/charge-numbers`,
      projectMspdi: (projectId: string) =>
        generatePath(`${api}/projects/${projectId}/mspdi.xml`),
      projectReport: (reportKey: string, params: Record<string, string>) =>
        `${generatePath(`${api}/projects/reports/${reportKey}.csv`)}?${new URLSearchParams(params)}`,
      projectWbsCsv: (projectId: string) =>
        generatePath(`${api}/projects/${projectId}/wbs.csv`),
      pullFromLocations: `${api}/items/pull-from-locations`,
      purchaseInvoice: (id: string) =>
        generatePath(`${api}/purchase-invoice/${id}`),
      purchaseInvoiceLedgerPreview: (invoiceId: string) =>
        generatePath(`${api}/purchase-invoice/${invoiceId}/ledger-preview`),
      purchaseInvoiceLineAccount: (invoiceId: string, lineId: string) =>
        generatePath(`${api}/purchase-invoice/${invoiceId}/${lineId}/account`),
      purchaseInvoicePostingDate: (
        invoiceId: string,
        date: string,
        fallback?: "today"
      ) =>
        `${generatePath(`${api}/purchase-invoice/${invoiceId}/posting-date`)}?${new URLSearchParams({ date, ...(fallback ? { ifDateRefused: fallback } : {}) })}`,
      purchaseOrderFinalize: (id: string) =>
        generatePath(`${api}/purchasing/purchase-order/${id}/finalize`),
      purchasesReportLines: `${api}/accounting/purchase-lines`,
      purchasingKpi: (key: string) =>
        generatePath(`${api}/purchasing/kpi/${key}`),
      pushSubscription: `${api}/push-subscription`,
      qualityKpi: (key: string) => generatePath(`${api}/quality/kpi/${key}`),
      quoteBillOfMaterials: (
        methodId: string,
        withOperations: boolean = false
      ) =>
        generatePath(
          `${api}/sales/quote/line/${methodId}/bom?withOperations=${withOperations}`
        ),
      quoteBillOfMaterialsCsv: (
        methodId: string,
        withOperations: boolean = false
      ) =>
        generatePath(
          `${api}/sales/quote/line/${methodId}/bom.csv?withOperations=${withOperations}`
        ),
      quoteDeliveryDate: (quoteId: string, entries: string[]) =>
        `${generatePath(`${api}/quote/${quoteId}/delivery-date`)}?${new URLSearchParams(
          entries.map((entry) => ["entry", entry])
        )}`,
      quoteLines: (quoteId: string) =>
        generatePath(`${api}/sales/quotes/${quoteId}/lines`),
      quotes: `${api}/sales/quotes`,
      rentalAgreementInvoicePreview: (id: string, periods: number) =>
        `${generatePath(`${api}/rental-agreement/${id}/invoice-preview`)}?${new URLSearchParams({ periods: String(periods) })}`,
      requestQuoteRows: (itemId: string) =>
        generatePath(`${api}/purchasing/request-quote/${itemId}`),
      resourcesKpi: (key: string) =>
        generatePath(`${api}/resources/kpi/${key}`),
      rollback: (table: string, id: string) =>
        generatePath(
          `${api}/settings/sequence/rollback?table=${table}&currentSequence=${id}`
        ),
      root: api,
      salesCustomerOverride: `${api}/sales/customer-override`,
      salesInvoicePostingDate: (
        invoiceId: string,
        date: string,
        refresh?: string
      ) =>
        `${generatePath(`${api}/sales-invoice/${invoiceId}/posting-date`)}?${new URLSearchParams({ date, ...(refresh && { refresh }) })}`,
      salesInvoiceLineAccount: (invoiceId: string, lineId: string) =>
        generatePath(`${api}/sales-invoice/${invoiceId}/${lineId}/account`),
      salesInvoicePostFacts: (invoiceId: string) =>
        generatePath(`${api}/sales-invoice/${invoiceId}/post-facts`),
      salesKpi: (key: string) => generatePath(`${api}/sales/kpi/${key}`),
      salesOrderDeliveryDate: (orderId: string, line: Record<string, string>) =>
        `${generatePath(`${api}/sales-order/${orderId}/delivery-date`)}?${new URLSearchParams(
          line
        )}`,
      salesOrders: `${api}/sales/orders`,
      salesResolvePrice: `${api}/sales/resolve-price`,
      salesRfq: (id: string) => generatePath(`${api}/sales-rfq/${id}`),
      schedule: (locationId?: string) =>
        generatePath(
          `${api}/schedule${locationId ? `?location=${locationId}` : ""}`
        ),
      pauseReasons: `${api}/production/pause-reasons`,
      scrapReasons: `${api}/production/scrap-reasons`,
      search: `${api}/search`,
      seedQualityDocuments: `${api}/quality/documents/seed`,
      sequences: (table: string) => `${api}/settings/sequences?table=${table}`,
      serialNumbers: (itemId: string, isReadOnly: boolean) =>
        generatePath(
          `${api}/inventory/serial-numbers?itemId=${itemId}&isReadOnly=${isReadOnly}`
        ),
      services: `${api}/items/services`,
      shifts: (id: string) =>
        generatePath(`${api}/people/shifts?location=${id}`),
      shippingMethods: `${api}/inventory/shipping-methods`,
      ssoCheck: `${api}/sso/check`,
      storageTypes: `${api}/inventory/storage-types`,
      storageUnitChildren: (parentId: string) =>
        generatePath(
          `${api}/inventory/storage-unit-children?parentId=${parentId}`
        ),
      storageUnitDescendants: (id: string) =>
        generatePath(`${api}/inventory/storage-unit-descendants?id=${id}`),
      storageUnits: (id: string) =>
        generatePath(`${api}/inventory/storage-units?locationId=${id}`),
      storageUnitsTree: (id: string) =>
        generatePath(`${api}/inventory/storage-units-tree?locationId=${id}`),
      storageUnitsWithQuantities: (locationId: string, itemId?: string) =>
        generatePath(
          `${api}/inventory/storage-units-with-quantities?locationId=${locationId}${
            itemId ? `&itemId=${itemId}` : ""
          }`
        ),
      stripeConnectCustomer: (
        invoiceId: string,
        customerContactId: string,
        email?: string
      ) => {
        const params = new URLSearchParams({ contact: customerContactId });
        if (email) params.set("email", email);
        return generatePath(
          `${api}/stripe-connect/customer/${invoiceId}?${params.toString()}`
        );
      },
      stripeConnectCustomerByCustomer: (
        customerId: string,
        customerContactId?: string | null,
        email?: string
      ) => {
        const params = new URLSearchParams();
        if (customerContactId) params.set("contact", customerContactId);
        if (email) params.set("email", email);
        const query = params.toString();
        return generatePath(
          `${api}/stripe-connect/customer/by-customer/${customerId}${
            query ? `?${query}` : ""
          }`
        );
      },
      stripeConnectOnboard: `${api}/integrations/stripe-connect/connect`,
      supplierContacts: (id: string) =>
        generatePath(`${api}/purchasing/supplier-contacts/${id}`),
      supplierFiles: (itemIds: string[]) =>
        `${api}/purchasing/supplier-files?${new URLSearchParams(
          itemIds.map((itemId) => ["itemId", itemId])
        )}`,
      supplierLocations: (id: string) =>
        generatePath(`${api}/purchasing/supplier-locations/${id}`),
      supplierProcesses: (id: string) =>
        generatePath(`${api}/purchasing/supplier-processes/${id}`),
      supplierStages: `${api}/purchasing/supplier-stages`,
      supplierTypes: `${api}/purchasing/supplier-types`,
      systemStatus: `${api}/system-status`,
      tableExport: `${api}/table/export`,
      tags: (table?: string) =>
        generatePath(`${api}/shared/tags?table=${table}`),
      taxCodes: `${api}/accounting/tax-codes`,
      timecard: `${api}/people/timecard`,
      timezones: `${api}/timezones?${build}`,
      unitOfMeasures: `${api}/items/uoms`,
      userSelectGroupEmails: (groupId: string) =>
        generatePath(`${api}/users/select/groups/${groupId}/emails`),
      userSelectGroupMembers: (groupId: string) =>
        generatePath(`${api}/users/select/groups/${groupId}/members`),
      userSelectGroups: (
        type: string | undefined,
        offset: number,
        limit = 25
      ) =>
        generatePath(
          `${api}/users/select/groups?type=${type ?? ""}&offset=${offset}&limit=${limit}`
        ),
      userSelectResolve: (ids: string[]) =>
        generatePath(`${api}/users/select/resolve?ids=${ids.join(",")}`),
      userSelectSearch: (q: string, type?: string) =>
        generatePath(
          `${api}/users/select/search?q=${encodeURIComponent(q)}&type=${type ?? ""}`
        ),
      webhookStripe: `${api}/webhook/stripe`,
      webhookTables: `${api}/webhook/tables?${build}`,
      workCenters: `${api}/resources/work-centers`,
      workCentersByLocation: (id: string) =>
        generatePath(`${api}/resources/work-centers?location=${id}`),
      workflowOptions: `${api}/workflows/options`
    },
    // The docs render every endpoint against a host. Hand them this deployment's
    // REST origin so a self-hosted or non-default-region reader sees their own
    // host instead of rest.carbon.ms; with none set the docs show `<your-host>`.
    apiDocs: withDocsHost("https://docs.carbon.ms/api"),
    apiKey: (id: string) => generatePath(`${x}/settings/api-keys/${id}`),
    apiKeys: `${x}/settings/api-keys`,
    approvalRule: (id: string) =>
      generatePath(`${x}/settings/approval-rules/${id}`),
    approvalRules: `${x}/settings/approval-rules`,
    arAging: `${x}/reports/ar-aging`,
    arAgingCsv: `${x}/reports/ar-aging.csv`,
    arAgingExcel: `${x}/reports/ar-aging.xlsx`,
    assemblyInstruction: (id: string) => generatePath(`${x}/assembly/${id}`),
    assemblyInstructionActivate: (id: string) =>
      generatePath(`${x}/assembly/${id}/activate`),
    assemblyInstructionStatus: (id: string) =>
      generatePath(`${x}/assembly/${id}/status`),
    assemblyInstructionStep: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/steps/${stepId}`),
    assemblyInstructionStepComponents: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/steps/components/${stepId}`),
    assemblyInstructionStepComponentsReassign: (id: string) =>
      generatePath(`${x}/assembly/${id}/steps/components/reassign`),
    assemblyInstructionStepHiddenComponents: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/steps/hidden/${stepId}`),
    assemblyInstructionStepMotion: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/steps/motion/${stepId}`),
    assemblyInstructionStepOrder: (id: string) =>
      generatePath(`${x}/assembly/${id}/steps/order`),
    assemblyInstructionStepStatus: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/steps/status/${stepId}`),
    assemblyInstructions: `${x}/production/assemblies`,
    assemblyInstructionVersionNew: (id: string) =>
      generatePath(`${x}/assembly/${id}/version/new`),
    assemblyJobsCancel: (id: string) =>
      generatePath(`${x}/assembly/${id}/jobs/cancel`),
    assemblyModelConvert: (id: string) =>
      generatePath(`${x}/assembly/${id}/model/convert`),
    assemblyModelInvalidate: (id: string) =>
      generatePath(`${x}/assembly/${id}/model/invalidate`),
    assemblyPlanRerun: (id: string) =>
      generatePath(`${x}/assembly/${id}/plan/rerun`),
    assemblyStepMaterial: (id: string, materialId: string) =>
      generatePath(`${x}/assembly/${id}/materials/${materialId}`),
    assemblyStepMaterialOrder: (id: string) =>
      generatePath(`${x}/assembly/${id}/materials/order`),
    assemblySubAssembly: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/sub-assemblies/${stepId}`),
    assemblySubAssemblyDelete: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/sub-assemblies/${stepId}/delete`),
    assemblySubAssemblyNew: (id: string) =>
      generatePath(`${x}/assembly/${id}/sub-assemblies/new`),
    assemblySubAssemblyUngroup: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/sub-assemblies/${stepId}/ungroup`),
    assemblySyncBop: (id: string) =>
      generatePath(`${x}/assembly/${id}/sync-bop`),
    assetClass: (id: string) =>
      generatePath(`${x}/accounting/asset-class/${id}`),
    assetClasses: `${x}/accounting/asset-classes`,
    assignIssueItemEntities: `${x}/issue/item/assign-entities`,
    attribute: (id: string) => generatePath(`${x}/people/attribute/${id}`),
    attributeCategory: (id: string) =>
      generatePath(`${x}/people/attributes/${id}`),
    attributeCategoryList: (id: string) =>
      generatePath(`${x}/people/attributes/list/${id}`),
    attributes: `${x}/people/attributes`,
    auditLog: `${x}/settings/audit-logs`,
    auditLogDetails: `${x}/settings/audit-logs/details`,
    authenticatedRoot: x,
    autoMatchAssemblyComponents: (id: string) =>
      generatePath(`${x}/assembly/${id}/component-mappings/auto`),
    backups: `${x}/settings/backups`,
    balanceSheet: `${x}/reports/balance-sheet`,
    balanceSheetLedger: (id: string) =>
      generatePath(`${x}/reports/balance-sheet/${id}`),
    bankFeeds: `${x}/accounting/bank-accounts/feeds`,
    bankReconciliation: (
      id: string,
      bankAccountId: string,
      openingPage?: number
    ) =>
      `${generatePath(`${x}/bank-reconciliation/${id}`)}?${new URLSearchParams({ bankAccountId, ...(openingPage ? { openingPage: String(openingPage) } : {}) })}`,
    bankReconciliationAction: (
      id: string,
      action:
        | "match"
        | "unmatch"
        | "complete"
        | "reopen"
        | "delete"
        | "opening"
        | "correct-balance"
    ) => generatePath(`${x}/bank-reconciliation/${id}/${action}`),
    bankReconciliations: `${x}/accounting/bank-reconciliations`,
    batchProperty: (itemId: string) =>
      generatePath(`${x}/inventory/batch-property/${itemId}/property`),
    batchPropertyOrder: (itemId: string) =>
      generatePath(`${x}/inventory/batch-property/${itemId}/property/order`),
    billing: `${x}/settings/billing`,
    bulkEditPermissions: `${x}/users/bulk-edit-permissions`,
    bulkReleaseJob: `${x}/job/release`,
    bulkUpdateCustomers: `${x}/customer/update`,
    bulkUpdateIssue: `${x}/issue/update`,
    bulkUpdateIssueWorkflow: `${x}/issue-workflow/update`,
    bulkUpdateItems: `${x}/items/update`,
    bulkUpdateJob: `${x}/job/update`,
    bulkUpdateProcedure: `${x}/procedure/update`,
    bulkUpdateProductionPlanning: `${x}/production/planning/update`,
    bulkUpdatePurchaseInvoice: `${x}/purchase-invoice/update`,
    bulkUpdatePurchaseOrder: `${x}/purchase-order/update`,
    bulkUpdatePurchasingPlanning: `${x}/purchasing/planning/update`,
    bulkUpdatePurchasingRfq: `${x}/purchasing-rfq/update`,
    bulkUpdateQualityDocument: `${x}/quality-document/update`,
    bulkUpdateQuote: `${x}/quote/update`,
    bulkUpdateReceiptLine: `${x}/receipt/lines/update`,
    bulkUpdateSalesInvoice: `${x}/sales-invoice/update`,
    bulkUpdateSalesOrder: `${x}/sales-order/update`,
    bulkUpdateSalesRfq: `${x}/sales-rfq/update`,
    bulkUpdateShipmentLine: `${x}/shipment/lines/update`,
    bulkUpdateStockTransferLine: `${x}/stock-transfer/lines/update`,
    bulkUpdateSupplierQuote: `${x}/supplier-quote/update`,
    bulkUpdateSuppliers: `${x}/supplier/update`,
    bulkUpdateTraining: `${x}/training/update`,
    calibrations: `${x}/quality/calibrations`,
    callback: "/callback",
    cancelPurchasingRfq: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/cancel`),
    cashFlowStatement: `${x}/reports/cash-flow-statement`,
    cashFlowStatementAccount: (id: string) =>
      generatePath(`${x}/reports/cash-flow-statement/${id}`),
    // The `?app=` hint lets the docs' Subscribe popover link to this instance.
    changelog: withDocsHost("https://docs.carbon.ms/changelog"),
    changelogEntry: (slug: string) =>
      withDocsHost(`https://docs.carbon.ms/changelog/${slug}`),
    changeNotice: (id: string) =>
      generatePath(`${x}/items/change-notice/${id}`),
    changeNoticeAction: (id: string) =>
      generatePath(`${x}/items/change-notice/${id}/action`),
    changeNoticeActionOrder: (id: string) =>
      generatePath(`${x}/items/change-notice/${id}/action/order`),
    changeNoticeActionStatus: (id: string, actionId: string) =>
      generatePath(`${x}/items/change-notice/${id}/action/${actionId}/status`),
    // Change Notice content (Phase 2): BOM change rows + per-assembly targets, and
    // freeform actions. Top-to-bottom: affected items selected first, then
    // per-item staged BOM/BOP/attributes edited in place.
    changeNoticeAffected: (id: string) =>
      generatePath(`${x}/items/change-notice/${id}/affected`),
    changeNoticeAffectedChangeType: (id: string, affectedId: string) =>
      generatePath(
        `${x}/items/change-notice/${id}/affected/${affectedId}/change-type`
      ),
    changeNoticeAffectedCutover: (id: string, affectedId: string) =>
      generatePath(
        `${x}/items/change-notice/${id}/affected/${affectedId}/cutover`
      ),
    // Each affected item is its own line-item detail route (mirrors the sales
    // order line detail `${x}/sales-order/${orderId}/${lineId}/details`). The URL
    // drives selection — refresh + back/forward reselect it.
    changeNoticeAffectedItem: (id: string, affectedId: string) =>
      generatePath(`${x}/items/change-notice/${id}/${affectedId}/details`),
    changeNoticeApproval: (id: string) =>
      generatePath(`${x}/items/change-notice/${id}/approval`),
    changeNoticeContent: (id: string) =>
      generatePath(`${x}/items/change-notice/${id}/content`),
    // Delete action for a supplier part managed on a CO line (Buy Revision/New
    // Part). Create/edit are reached relatively from the SupplierParts grid.
    changeNoticeDeleteSupplierPart: (
      id: string,
      affectedId: string,
      supplierPartId: string
    ) =>
      generatePath(
        `${x}/items/change-notice/${id}/${affectedId}/details/${supplierPartId}/delete`
      ),
    changeNoticeDetails: (id: string) =>
      generatePath(`${x}/items/change-notice/${id}/details`),
    changeNoticeRequiredAction: (id: string) =>
      generatePath(`${x}/items/change-notice-actions/${id}`),
    // Change Notice Actions config (the changeNoticeRequiredAction default-action
    // templates) — a sibling of the CO list, like change-notice-types above.
    changeNoticeRequiredActions: `${x}/items/change-notice-actions`,
    changeNoticeStatus: (id: string) =>
      generatePath(`${x}/items/change-notice/${id}/status`),
    // Change Notices — a sub-area of the Items module. List + config live under
    // /x/items/change-notices; the detail record lives under /x/items/change-notice/:id.
    changeNotices: `${x}/items/change-notices`,
    changeNoticeType: (id: string) =>
      generatePath(`${x}/items/change-notice-types/${id}`),
    // Change Notice Types — a sibling of the CO list (not nested under it), so the
    // Items sidebar doesn't highlight both entries via prefix matching.
    changeNoticeTypes: `${x}/items/change-notice-types`,
    charge: (id: string) => generatePath(`${x}/invoicing/charges/${id}`),
    charges: `${x}/invoicing/charges`,
    chargeVoid: (id: string) =>
      generatePath(`${x}/invoicing/charges/${id}/void`),
    chartOfAccount: (id: string) =>
      generatePath(`${x}/accounting/charts/${id}`),
    chartOfAccounts: `${x}/accounting/charts`,
    chartOfAccountsImport: `${x}/accounting/chart-import`,
    chartOfAccountsLedger: (id: string) =>
      generatePath(`${x}/accounting/charts/ledger/${id}`),
    closeIssue: (id: string) => generatePath(`${x}/issue/${id}/close`),
    companies: `${x}/settings/companies`,
    company: `${x}/settings/company`,
    companyBankAccount: (id: string) =>
      generatePath(`${x}/accounting/bank-accounts/${id}`),
    companyBankAccounts: `${x}/accounting/bank-accounts`,
    companySwitch: (companyId: string) =>
      generatePath(`${x}/settings/company/switch/${companyId}`),
    completeTrainingAssignment: (id: string) =>
      generatePath(`${share}/training/${id}`),
    configurationParameter: (itemId: string) =>
      generatePath(`${x}/part/${itemId}/parameter`),
    configurationParameterGroup: (itemId: string) =>
      generatePath(`${x}/part/${itemId}/parameter/group`),
    configurationParameterGroupOrder: (itemId: string) =>
      generatePath(`${x}/part/${itemId}/parameter/group/order`),
    configurationParameterOrder: (itemId: string) =>
      generatePath(`${x}/part/${itemId}/parameter/order`),
    configurationRule: (itemId: string) =>
      generatePath(`${x}/part/${itemId}/rule`),
    consumable: (id: string) => generatePath(`${x}/consumable/${id}`),
    consumableCosting: (id: string) =>
      generatePath(`${x}/consumable/${id}/costing`),
    consumableDetails: (id: string) =>
      generatePath(`${x}/consumable/${id}/details`),
    consumableInventory: (id: string) =>
      generatePath(`${x}/consumable/${id}/inventory`),
    consumableInventoryLocation: (id: string, locationId: string) =>
      generatePath(`${x}/consumable/${id}/inventory?location=${locationId}`),
    consumablePlanning: (id: string) =>
      generatePath(`${x}/consumable/${id}/planning`),
    consumablePlanningLocation: (id: string, locationId: string) =>
      generatePath(`${x}/consumable/${id}/planning?location=${locationId}`),
    consumablePurchasing: (id: string) =>
      generatePath(`${x}/consumable/${id}/purchasing`),
    consumableQuality: (id: string) =>
      generatePath(`${x}/consumable/${id}/quality`),
    consumableRoot: `${x}/consumable`,
    consumableRules: (id: string) =>
      generatePath(`${x}/consumable/${id}/rules`),
    consumableSales: (id: string) =>
      generatePath(`${x}/consumable/${id}/sales`),
    consumableSupplier: (itemId: string, id: string) =>
      generatePath(`${x}/consumable/${itemId}/purchasing/${id}`),
    consumableSuppliers: (id: string) =>
      generatePath(`${x}/consumable/${id}/suppliers`),
    consumables: `${x}/items/consumables`,
    contact: `${x}/people/contact`,
    contract: (id: string) => generatePath(`${x}/contract/${id}`),
    contractAmend: (id: string) => generatePath(`${x}/contract/${id}/amend`),
    contractBillingBackup: (id: string, invoiceId: string) =>
      generatePath(`${x}/contract/${id}/billing-backup/${invoiceId}`),
    contractCancel: (id: string) => generatePath(`${x}/contract/${id}/cancel`),
    contractConfirm: (id: string) =>
      generatePath(`${x}/contract/${id}/confirm`),
    contractDetails: (id: string) =>
      generatePath(`${x}/contract/${id}/details`),
    contractFinancing: (id: string) =>
      generatePath(`${x}/contract/${id}/financing`),
    contractFinancingRequest: (id: string, requestId: string) =>
      generatePath(`${x}/contract/${id}/financing/${requestId}`),
    contractInvoice: (id: string) =>
      generatePath(`${x}/contract/${id}/invoice`),
    contractLine: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/details`),
    contractLineBilling: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/billing`),
    contractLineBuild: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/build`),
    contractLineDeliver: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/deliver`),
    contractLineFunding: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/funding`),
    contractLineFundingActions: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/funding-actions`),
    contractLineGenerate: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/generate`),
    contractLineLaborRates: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/labor-rates`),
    contractLinesAdd: (id: string) =>
      generatePath(`${x}/contract/${id}/lines/add`),
    contractLineUpdate: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/update`),
    contractor: (id: string) =>
      generatePath(`${x}/resources/contractors/${id}`),
    contractors: `${x}/resources/contractors`,
    contractRevenue: (id: string) =>
      generatePath(`${x}/contract/${id}/revenue`),
    contractRevertCancellation: (id: string) =>
      generatePath(`${x}/contract/${id}/revert-cancellation`),
    contractSchedule: (id: string) =>
      generatePath(`${x}/contract/${id}/schedule`),
    contractSetup: (
      id: string,
      step: "details" | "products" | "invoicing" | "revenue" | "review"
    ) => generatePath(`${x}/contract/${id}/setup/${step}`),
    contracts: `${x}/sales/contracts`,
    contractUpdate: `${x}/contract/update`,
    convertQuoteToOrder: (id: string) =>
      generatePath(`${x}/quote/${id}/convert`),
    convertSupplierQuoteToOrder: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/convert`),
    costCenter: (id: string) =>
      generatePath(`${x}/accounting/cost-centers/${id}`),
    costCenters: `${x}/accounting/cost-centers`,
    creditMemos: `${x}/invoicing/credit-memos`,
    customer: (id: string) => generatePath(`${x}/customer/${id}`),
    customerAccounting: (id: string) =>
      generatePath(`${x}/customer/${id}/accounting`),
    customerAccounts: `${x}/users/customers`,
    customerAsset: (id: string) => generatePath(`${x}/customer-asset/${id}`),
    customerAssets: `${x}/service-jobs/assets`,
    customerAssetsTab: (customerId: string) =>
      generatePath(`${x}/customer/${customerId}/assets`),
    customerBankAccount: (customerId: string, id: string) =>
      generatePath(`${x}/customer/${customerId}/bank-accounts/${id}`),
    customerBankAccounts: (id: string) =>
      generatePath(`${x}/customer/${id}/bank-accounts`),
    customerContact: (customerId: string, id: string) =>
      generatePath(`${x}/customer/${customerId}/contacts/${id}`),
    customerContacts: (id: string) =>
      generatePath(`${x}/customer/${id}/contacts`),
    customerDetails: (id: string) =>
      generatePath(`${x}/customer/${id}/details`),
    customerDocuments: (id: string) =>
      generatePath(`${x}/customer/${id}/documents`),
    customerLocation: (customerId: string, id: string) =>
      generatePath(`${x}/customer/${customerId}/locations/${id}`),
    customerLocations: (id: string) =>
      generatePath(`${x}/customer/${id}/locations`),
    customerPart: (id: string, customerPartToItemId: string) =>
      generatePath(
        `${x}/part/${id}/sales/customer-parts/${customerPartToItemId}`
      ),
    customerPayment: (id: string) =>
      generatePath(`${x}/customer/${id}/payments`),
    customerPortal: (id: string) =>
      generatePath(`${x}/sales/customer-portals/${id}`),
    customerPortals: `${x}/sales/customer-portals`,
    customerRentalRate: (id: string, customerItemRentalRateId: string) =>
      generatePath(
        `${x}/part/${id}/sales/rental-rates/${customerItemRentalRateId}`
      ),
    customerRisks: (id: string) => generatePath(`${x}/customer/${id}/risks`),
    customerRoot: `${x}/customer`,
    customerShipping: (id: string) =>
      generatePath(`${x}/customer/${id}/shipping`),
    customerStatus: (id: string) =>
      generatePath(`${x}/sales/customer-statuses/${id}`),
    customerStatuses: `${x}/sales/customer-statuses`,
    customers: `${x}/sales/customers`,
    customerTax: (id: string) => generatePath(`${x}/customer/${id}/tax`),
    customerType: (id: string) =>
      generatePath(`${x}/sales/customer-types/${id}`),
    customerTypes: `${x}/sales/customer-types`,
    customField: (tableId: string, id: string) =>
      generatePath(`${x}/settings/custom-fields/${tableId}/${id}`),
    customFieldList: (id: string) =>
      generatePath(`${x}/settings/custom-fields/${id}`),
    customFields: `${x}/settings/custom-fields`,
    customFieldsTable: (table: string) =>
      generatePath(`${x}/settings/custom-fields/${table}`),

    deactivateUsers: `${x}/users/deactivate`,
    defaultRevision: (id: string) =>
      generatePath(`${x}/items/revisions/default/${id}`),
    deleteAbility: (id: string) =>
      generatePath(`${x}/resources/abilities/delete/${id}`),
    deleteAccountingCharts: (id: string) =>
      generatePath(`${x}/accounting/charts/delete/${id}`),
    deleteApiKey: (id: string) =>
      generatePath(`${x}/settings/api-keys/delete/${id}`),
    deleteApprovalRule: (id: string) =>
      generatePath(`${x}/settings/approval-rules/${id}/delete`),
    deleteAssemblyComponentMapping: (id: string, mappingId: string) =>
      generatePath(
        `${x}/assembly/${id}/component-mappings/delete/${mappingId}`
      ),
    deleteAssemblyInstruction: (id: string) =>
      generatePath(`${x}/assembly/delete/${id}`),
    deleteAssemblyInstructionStep: (id: string, stepId: string) =>
      generatePath(`${x}/assembly/${id}/steps/delete/${stepId}`),
    deleteAssemblyStepMaterial: (id: string, materialId: string) =>
      generatePath(`${x}/assembly/${id}/materials/delete/${materialId}`),
    deleteAssemblyStepSlide: (id: string, slideId: string) =>
      generatePath(`${x}/assembly/${id}/slides/delete/${slideId}`),
    deleteAssemblyStepTool: (id: string, toolId: string) =>
      generatePath(`${x}/assembly/${id}/tools/delete/${toolId}`),
    deleteAssemblyUnit: (id: string, unitId: string) =>
      generatePath(`${x}/assembly/${id}/units/delete/${unitId}`),
    deleteAssetClass: (id: string) =>
      generatePath(`${x}/accounting/asset-class/${id}/delete`),
    deleteAttribute: (id: string) =>
      generatePath(`${x}/people/attribute/delete/${id}`),
    deleteAttributeCategory: (id: string) =>
      generatePath(`${x}/people/attributes/delete/${id}`),
    deleteBatchProperty: (itemId: string, id: string) =>
      generatePath(
        `${x}/inventory/batch-property/${itemId}/property/delete/${id}`
      ),
    deleteChangeNotice: (id: string) =>
      generatePath(`${x}/items/change-notice/delete/${id}`),
    deleteChangeNoticeAction: (id: string, actionId: string) =>
      generatePath(`${x}/items/change-notice/${id}/action/delete/${actionId}`),
    deleteChangeNoticeAffected: (id: string, affectedId: string) =>
      generatePath(
        `${x}/items/change-notice/${id}/affected/delete/${affectedId}`
      ),
    deleteChangeNoticeRequiredAction: (id: string) =>
      generatePath(`${x}/items/change-notice-actions/delete/${id}`),
    deleteChangeNoticeType: (id: string) =>
      generatePath(`${x}/items/change-notice-types/delete/${id}`),
    deleteCompany: (id: string) =>
      generatePath(`${x}/settings/companies/delete/${id}`),
    deleteConfigurationParameter: (itemId: string, id: string) =>
      generatePath(`${x}/part/${itemId}/parameter/delete/${id}`),
    deleteConfigurationParameterGroup: (itemId: string, id: string) =>
      generatePath(`${x}/part/${itemId}/parameter/group/delete/${id}`),
    deleteConfigurationRule: (itemId: string, field: string) =>
      generatePath(`${x}/part/${itemId}/rule/delete/${field}`),
    deleteConsumableSupplier: (itemId: string, id: string) =>
      generatePath(`${x}/consumable/${itemId}/purchasing/${id}/delete`),
    deleteContract: (id: string) => generatePath(`${x}/contract/${id}/delete`),
    deleteContractLine: (id: string, lineId: string) =>
      generatePath(`${x}/contract/${id}/${lineId}/delete`),
    deleteContractor: (id: string) =>
      generatePath(`${x}/resources/contractors/delete/${id}`),
    deleteCostCenter: (id: string) =>
      generatePath(`${x}/accounting/cost-centers/delete/${id}`),
    deleteCustomer: (id: string) => generatePath(`${x}/customer/${id}/delete`),
    deleteCustomerBankAccount: (customerId: string, id: string) =>
      generatePath(`${x}/customer/${customerId}/bank-accounts/delete/${id}`),
    deleteCustomerContact: (customerId: string, id: string) =>
      generatePath(`${x}/customer/${customerId}/contacts/delete/${id}`),
    deleteCustomerLocation: (customerId: string, id: string) =>
      generatePath(`${x}/customer/${customerId}/locations/delete/${id}`),
    deleteCustomerPart: (id: string, customerPartToItemId: string) =>
      generatePath(
        `${x}/part/${id}/sales/customer-parts/delete/${customerPartToItemId}`
      ),
    deleteCustomerPortal: (id: string) =>
      generatePath(`${x}/sales/customer-portals/delete/${id}`),
    deleteCustomerRentalRate: (id: string, customerItemRentalRateId: string) =>
      generatePath(
        `${x}/part/${id}/sales/rental-rates/delete/${customerItemRentalRateId}`
      ),
    deleteCustomerStatus: (id: string) =>
      generatePath(`${x}/sales/customer-statuses/delete/${id}`),
    deleteCustomerType: (id: string) =>
      generatePath(`${x}/sales/customer-types/delete/${id}`),
    deleteCustomField: (tableId: string, id: string) =>
      generatePath(`${x}/settings/custom-fields/${tableId}/delete/${id}`),
    deleteDemandProjections: (itemId: string, locationId: string) =>
      generatePath(
        `${x}/production/demand-forecasts/delete/${itemId}/${locationId}`
      ),
    deleteDepartment: (id: string) =>
      generatePath(`${x}/people/departments/delete/${id}`),
    deleteDepreciationRun: (id: string) =>
      generatePath(`${x}/depreciation-run/${id}/delete`),
    deleteDimension: (id: string) =>
      generatePath(`${x}/accounting/dimensions/delete/${id}`),
    deleteDocument: (id: string) => generatePath(`${x}/documents/${id}/trash`),
    deleteDocumentPermanently: (id: string) =>
      generatePath(`${x}/documents/${id}/delete`),
    deleteEmployeeAbility: (abilityId: string, id: string) =>
      generatePath(`${x}/resources/ability/${abilityId}/employee/delete/${id}`),
    deleteEmployeeType: (id: string) =>
      generatePath(`${x}/users/employee-types/delete/${id}`),
    deleteExchangeRate: (id: string) =>
      generatePath(`${x}/accounting/exchange-rates/delete/${id}`),
    deleteFailureMode: (id: string) =>
      generatePath(`${x}/resources/failure-modes/delete/${id}`),
    deleteFixedAsset: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/delete`),
    deleteGauge: (id: string) =>
      generatePath(`${x}/quality/gauges/delete/${id}`),
    deleteGaugeCalibrationRecord: (id: string) =>
      generatePath(`${x}/quality/calibrations/delete/${id}`),
    deleteGaugeType: (id: string) =>
      generatePath(`${x}/quality/gauge-types/delete/${id}`),
    deleteGroup: (id: string) => generatePath(`${x}/users/groups/delete/${id}`),
    deleteHoliday: (id: string) =>
      generatePath(`${x}/people/holidays/delete/${id}`),
    deleteIndirectPool: (id: string) =>
      generatePath(`${x}/accounting/indirect-pools/delete/${id}`),
    deleteInspectionDocument: (id: string) =>
      generatePath(`${x}/inspection-document/${id}/delete`),
    deleteInvestigationType: (id: string) =>
      generatePath(`${x}/quality/investigation-types/delete/${id}`),
    deleteIssue: (id: string) => generatePath(`${x}/issue/delete/${id}`),
    deleteIssueAssociation: (id: string, type: string, associationId: string) =>
      generatePath(
        `${x}/issue/${id}/association/delete/${type}/${associationId}`
      ),
    deleteIssueType: (id: string) =>
      generatePath(`${x}/quality/issue-types/delete/${id}`),
    deleteIssueWorkflow: (id: string) =>
      generatePath(`${x}/issue-workflow/delete/${id}`),
    deleteItem: (id: string) => generatePath(`${x}/items/delete/${id}`),
    deleteItemPostingGroup: (id: string) =>
      generatePath(`${x}/items/groups/delete/${id}`),
    deleteJob: (id: string) => generatePath(`${x}/job/${id}/delete`),
    deleteJobMaterials: (jobId: string) =>
      generatePath(`${x}/job/methods/${jobId}/material/delete`),
    deleteJobOperationParameter: (id: string) =>
      generatePath(`${x}/job/methods/operation/parameter/delete/${id}`),
    deleteJobOperationStep: (id: string) =>
      generatePath(`${x}/job/methods/operation/step/delete/${id}`),
    deleteJobOperationStepSlide: (id: string) =>
      generatePath(`${x}/job/methods/operation/step/slide/delete/${id}`),
    deleteJobOperationTool: (id: string) =>
      generatePath(`${x}/job/methods/operation/tool/delete/${id}`),
    copyJournalEntry: (id: string) =>
      generatePath(`${x}/journal-entry/${id}/copy`),
    deleteJournalEntry: (id: string) =>
      generatePath(`${x}/journal-entry/${id}/delete`),
    deleteKanban: (id: string) =>
      generatePath(`${x}/inventory/kanbans/delete/${id}`),
    deleteLabelTemplate: (id: string) =>
      generatePath(`${x}/settings/printing/templates/${id}/delete`),
    deleteLease: (id: string) => generatePath(`${x}/lease/${id}/delete`),
    deleteLocation: (id: string) =>
      generatePath(`${x}/resources/locations/delete/${id}`),
    deleteMaintenanceDispatch: (id: string) =>
      generatePath(`${x}/resources/maintenance/delete/${id}`),
    deleteMaintenanceDispatchEvent: (dispatchId: string, eventId: string) =>
      generatePath(`${x}/maintenance/${dispatchId}/event/${eventId}/delete`),
    deleteMaintenanceDispatchItem: (dispatchId: string, itemId: string) =>
      generatePath(`${x}/maintenance/${dispatchId}/item/${itemId}/delete`),
    deleteMaintenanceSchedule: (id: string) =>
      generatePath(`${x}/resources/scheduled-maintenance/delete/${id}`),
    deleteMaterialDimension: (id: string) =>
      generatePath(`${x}/items/dimensions/delete/${id}`),
    deleteMaterialFinish: (id: string) =>
      generatePath(`${x}/items/finishes/delete/${id}`),
    deleteMaterialForm: (id: string) =>
      generatePath(`${x}/items/forms/delete/${id}`),
    deleteMaterialGrade: (id: string) =>
      generatePath(`${x}/items/grades/delete/${id}`),
    deleteMaterialSubstance: (id: string) =>
      generatePath(`${x}/items/substances/delete/${id}`),
    deleteMaterialSupplier: (itemId: string, id: string) =>
      generatePath(`${x}/material/${itemId}/purchasing/${id}/delete`),
    deleteMaterialType: (id: string) =>
      generatePath(`${x}/items/types/delete/${id}`),
    deleteMethodMaterials: `${x}/items/methods/material/delete`,
    deleteMethodOperationParameter: (id: string) =>
      generatePath(`${x}/items/methods/operation/parameter/delete/${id}`),
    deleteMethodOperationStep: (id: string) =>
      generatePath(`${x}/items/methods/operation/step/delete/${id}`),
    deleteMethodOperationStepSlide: (id: string) =>
      generatePath(`${x}/items/methods/operation/step/slide/delete/${id}`),
    deleteMethodOperationTool: (id: string) =>
      generatePath(`${x}/items/methods/operation/tool/delete/${id}`),
    deleteNoQuoteReason: (id: string) =>
      generatePath(`${x}/sales/no-quote-reasons/delete/${id}`),
    deleteNote: (id: string) => generatePath(`${x}/shared/notes/${id}/delete`),
    deleteOperationBatch: (id: string) =>
      generatePath(`${x}/production/batches/delete/${id}`),
    deletePartner: (id: string) =>
      generatePath(`${x}/resources/partners/delete/${id}`),
    deletePartSupplier: (itemId: string, id: string) =>
      generatePath(`${x}/part/${itemId}/purchasing/${id}/delete`),
    deletePaymentTerm: (id: string) =>
      generatePath(`${x}/accounting/payment-terms/delete/${id}`),
    deletePlanningGroup: (id: string) =>
      generatePath(`${x}/projects/planning-groups/delete/${id}`),
    deletePriceOverride: (id: string) =>
      generatePath(`${x}/sales/price-list/delete/${id}`),
    deletePricingRule: (id: string) =>
      generatePath(`${x}/sales/pricing-rules/delete/${id}`),
    deletePrinterRoute: (id: string) =>
      generatePath(`${x}/settings/printing/${id}/delete`),
    deleteProcedure: (id: string) =>
      generatePath(`${x}/procedure/delete/${id}`),
    deleteProcedureParameter: (id: string, parameterId: string) =>
      generatePath(`${x}/procedure/${id}/parameters/delete/${parameterId}`),
    deleteProcedureStep: (id: string, stepId: string) =>
      generatePath(`${x}/procedure/${id}/steps/delete/${stepId}`),
    deleteProcess: (id: string) =>
      generatePath(`${x}/resources/processes/delete/${id}`),
    deleteProductionEvent: (id: string) =>
      generatePath(`${x}/job/methods/event/delete/${id}`),
    deleteProductionQuantity: (id: string) =>
      generatePath(`${x}/job/methods/quantity/delete/${id}`),
    deleteProjectElement: (id: string, elementId: string) =>
      generatePath(`${x}/project/${id}/elements/${elementId}/delete`),
    deletePurchaseInvoice: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/delete`),
    deletePurchaseInvoiceLine: (invoiceId: string, lineId: string) =>
      generatePath(`${x}/purchase-invoice/${invoiceId}/${lineId}/delete`),
    deletePurchaseOrder: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/delete`),
    deletePurchaseOrderLine: (orderId: string, lineId: string) =>
      generatePath(`${x}/purchase-order/${orderId}/${lineId}/delete`),
    deletePurchaseReturnOrder: (id: string) =>
      generatePath(`${x}/purchase-return-order/${id}/delete`),
    deletePurchaseReturnOrderLine: (orderId: string, lineId: string) =>
      generatePath(`${x}/purchase-return-order/${orderId}/${lineId}/delete`),
    deletePurchasingRfq: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/delete`),
    deletePurchasingRfqLine: (id: string, lineId: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/${lineId}/delete`),
    deleteQualityDocument: (id: string) =>
      generatePath(`${x}/quality-document/delete/${id}`),
    deleteQuote: (id: string) => generatePath(`${x}/quote/${id}/delete`),
    deleteQuoteLine: (id: string, lineId: string) =>
      generatePath(`${x}/quote/${id}/${lineId}/delete`),
    deleteQuoteLineCost: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/${quoteId}/${lineId}/cost/delete`),
    deleteQuoteMaterials: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/methods/${quoteId}/${lineId}/material/delete`),
    deleteQuoteOperationParameter: (id: string) =>
      generatePath(`${x}/quote/methods/operation/parameter/delete/${id}`),
    deleteQuoteOperationStep: (id: string) =>
      generatePath(`${x}/quote/methods/operation/step/delete/${id}`),
    deleteQuoteOperationTool: (id: string) =>
      generatePath(`${x}/quote/methods/operation/tool/delete/${id}`),
    deleteReceipt: (id: string) => generatePath(`${x}/receipt/${id}/delete`),
    deleteRentalAgreement: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/delete`),
    deleteRentalAgreementCharge: (id: string, chargeId: string) =>
      generatePath(`${x}/rental-agreement/${id}/charges/${chargeId}/delete`),
    deleteRentalAgreementLine: (id: string, lineId: string) =>
      generatePath(`${x}/rental-agreement/${id}/${lineId}/delete`),
    deleteReportView: (id: string) =>
      generatePath(`${x}/reports/views/${id}/delete`),
    deleteRequiredAction: (id: string) =>
      generatePath(`${x}/quality/required-actions/delete/${id}`),
    deleteReturnReason: (id: string) =>
      generatePath(`${x}/sales/return-reasons/delete/${id}`),
    deleteRevenueRecognitionRun: (id: string) =>
      generatePath(`${x}/revenue-recognition-run/${id}/delete`),
    deleteRisk: (id: string) => generatePath(`${x}/quality/risks/delete/${id}`),
    deleteSalesInvoice: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/delete`),
    deleteSalesInvoiceLine: (invoiceId: string, lineId: string) =>
      generatePath(`${x}/sales-invoice/${invoiceId}/${lineId}/delete`),
    deleteSalesOrder: (id: string) =>
      generatePath(`${x}/sales-order/${id}/delete`),
    deleteSalesOrderLine: (orderId: string, lineId: string) =>
      generatePath(`${x}/sales-order/${orderId}/${lineId}/delete`),
    deleteSalesReturnOrder: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}/delete`),
    deleteSalesReturnOrderLine: (orderId: string, lineId: string) =>
      generatePath(`${x}/sales-return-order/${orderId}/${lineId}/delete`),
    deleteSalesRfq: (id: string) => generatePath(`${x}/sales-rfq/${id}/delete`),
    deleteSalesRfqLine: (id: string, lineId: string) =>
      generatePath(`${x}/sales-rfq/${id}/${lineId}/delete`),
    deleteSalesRule: (id: string) =>
      generatePath(`${x}/sales/sales-rules/${id}/delete`),
    deleteSavedView: (id: string) =>
      generatePath(`${x}/shared/views/delete/${id}`),
    deletePauseReason: (id: string) =>
      generatePath(`${x}/production/pause-reasons/delete/${id}`),
    deleteScrapReason: (id: string) =>
      generatePath(`${x}/production/scrap-reasons/delete/${id}`),
    deleteSerialNumberSequence: (id: string) =>
      generatePath(`${x}/settings/serial-numbers/delete/${id}`),
    deleteServiceJobEstimateLine: (jobId: string, lineId: string) =>
      generatePath(`${x}/service-job/${jobId}/estimate/${lineId}/delete`),
    deleteServiceJobItem: (jobId: string, itemId: string) =>
      generatePath(`${x}/service-job/${jobId}/item/${itemId}/delete`),
    deleteServiceJobTime: (jobId: string, timeId: string) =>
      generatePath(`${x}/service-job/${jobId}/time/${timeId}/delete`),
    deleteShift: (id: string) =>
      generatePath(`${x}/people/shifts/delete/${id}`),
    deleteShipment: (id: string) => generatePath(`${x}/shipment/${id}/delete`),
    deleteShippingMethod: (id: string) =>
      generatePath(`${x}/inventory/shipping-methods/delete/${id}`),
    deleteStockTransfer: (id: string) =>
      generatePath(`${x}/stock-transfer/delete/${id}`),
    deleteStockTransferLine: (id: string, lineId: string) =>
      generatePath(`${x}/stock-transfer/${id}/line/${lineId}/delete`),
    deleteStorageRule: (id: string) =>
      generatePath(`${x}/inventory/storage-rules/${id}/delete`),
    deleteStorageType: (id: string) =>
      generatePath(`${x}/inventory/storage-types/delete/${id}`),
    deleteStorageUnit: (id: string) =>
      generatePath(`${x}/inventory/storage-units/delete/${id}`),
    deleteSuggestion: (id: string) =>
      generatePath(`${x}/resources/suggestions/delete/${id}`),
    deleteSupplier: (id: string) => generatePath(`${x}/supplier/${id}/delete`),
    deleteSupplierBankAccount: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/bank-accounts/delete/${id}`),
    deleteSupplierContact: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/contacts/delete/${id}`),
    deleteSupplierLocation: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/locations/delete/${id}`),
    deleteSupplierProcess: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/processes/delete/${id}`),
    deleteSupplierQuote: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/delete`),
    deleteSupplierQuoteLine: (id: string, lineId: string) =>
      generatePath(`${x}/supplier-quote/${id}/${lineId}/delete`),
    deleteSupplierStage: (id: string) =>
      generatePath(`${x}/purchasing/supplier-stages/delete/${id}`),
    deleteSupplierType: (id: string) =>
      generatePath(`${x}/purchasing/supplier-types/delete/${id}`),
    deleteTaxAuthority: (id: string) =>
      generatePath(`${x}/accounting/tax-authorities/delete/${id}`),
    deleteTaxCode: (id: string) =>
      generatePath(`${x}/accounting/tax-codes/delete/${id}`),
    deleteTaxRegistration: (id: string) =>
      generatePath(`${x}/accounting/tax-registrations/delete/${id}`),
    deleteTimecard: (id: string) =>
      generatePath(`${x}/people/timecard/delete/${id}`),
    deleteToolSupplier: (itemId: string, id: string) =>
      generatePath(`${x}/tool/${itemId}/purchasing/${id}/delete`),
    deleteTraining: (id: string) => generatePath(`${x}/training/delete/${id}`),
    deleteTrainingAssignment: (assignmentId: string) =>
      generatePath(
        `${x}/resources/assignments/assignment/${assignmentId}/delete`
      ),
    deleteTrainingQuestion: (id: string, questionId: string) =>
      generatePath(`${x}/training/${id}/questions/delete/${questionId}`),
    deleteUom: (id: string) => generatePath(`${x}/items/uom/delete/${id}`),
    deleteUserAttribute: (id: string) =>
      generatePath(`${x}/account/${id}/delete/attribute`),
    deleteWarehouseTransfer: (id: string) =>
      generatePath(`${x}/warehouse-transfer/${id}/delete`),
    deleteWebhook: (id: string) =>
      generatePath(`${x}/settings/webhooks/delete/${id}`),
    deleteWorkCenter: (id: string) =>
      generatePath(`${x}/resources/work-centers/delete/${id}`),
    demandProjection: (itemId: string, locationId: string) =>
      generatePath(`${x}/production/demand-forecasts/${itemId}/${locationId}`),
    demandProjections: `${x}/production/demand-forecasts`,
    demoData: `${x}/settings/demo-data`,
    department: (id: string) => generatePath(`${x}/people/departments/${id}`),
    departments: `${x}/people/departments`,
    depreciationRun: (id: string) =>
      generatePath(`${x}/depreciation-run/${id}`),
    depreciationRuns: `${x}/accounting/depreciation-runs`,
    dimension: (id: string) => generatePath(`${x}/accounting/dimensions/${id}`),
    dimensions: `${x}/accounting/dimensions`,
    dissolveOperationBatches: `${x}/production/batches/dissolve`,
    document: (id: string) => generatePath(`${x}/documents/search/${id}`),
    documentFavorite: `${x}/documents/favorite`,
    documentForceDelete: (documentType: string, id: string) =>
      generatePath(`${x}/force-delete/${documentType}/${id}`),
    documentRestore: (id: string) =>
      generatePath(`${x}/documents/${id}/restore`),
    documentSections: `${x}/templates/shared`,
    documents: `${x}/documents/search`,
    documentsTrash: `${x}/documents/search?q=trash`,
    documentTemplate: (type: string) => generatePath(`${x}/templates/${type}`),
    documentTemplates: `${x}/templates`,
    documentView: (id: string) =>
      generatePath(`${x}/documents/search/view/${id}`),
    download: (token: string) => `/download/${token}`,
    downloadError: (reason: string) => `/download/error?reason=${reason}`,
    duplicateJobOperationStep: (id: string) =>
      generatePath(`${x}/job/methods/operation/step/duplicate/${id}`),
    duplicateMethodOperationStep: (id: string) =>
      generatePath(`${x}/items/methods/operation/step/duplicate/${id}`),
    duplicatePriceList: `${x}/sales/price-list/duplicate`,
    editMaintenanceDispatchEvent: (dispatchId: string, eventId: string) =>
      generatePath(`${x}/maintenance/${dispatchId}/event/${eventId}`),
    employeeAbility: (abilityId: string, id: string) =>
      generatePath(`${x}/resources/ability/${abilityId}/employee/${id}`),
    employeeAccount: (id: string) => generatePath(`${x}/users/employees/${id}`),
    employeeAccounts: `${x}/users/employees`,
    employeeResetMfa: (id: string) =>
      generatePath(`${x}/users/employees/reset-mfa/${id}`),
    employeeTimesheet: (employeeId: string) =>
      generatePath(`${x}/projects/timesheets/${employeeId}`),
    employeeType: (id: string) =>
      generatePath(`${x}/users/employee-types/${id}`),
    employeeTypeOverrides: (id: string) =>
      generatePath(`${x}/users/employee-types/${id}/overrides`),
    employeeTypes: `${x}/users/employee-types`,
    exchangeRate: (id: string) =>
      generatePath(`${x}/accounting/exchange-rates/${id}`),
    exchangeRates: `${x}/accounting/exchange-rates`,
    executivePnl: `${x}/reports/executive-pnl`,
    external: {
      mes: MES_URL,
      mesBatch: (id: string) => `${MES_URL}/x/batch/${id}`,
      mesJob: (id: string) => `${MES_URL}/x/job/${id}`,
      mesJobOperation: (id: string) => `${MES_URL}/x/operation/${id}`,
      mesJobOperationComplete: (id: string) => `${MES_URL}/x/end/${id}`,
      mesJobOperationStart: (id: string, type: "Setup" | "Labor" | "Machine") =>
        `${MES_URL}/x/start/${id}?type=${type}`,
      mesJobOperationsForJob: (jobId: string) =>
        `${MES_URL}/x/operations?search=${encodeURIComponent(jobId)}`,
      mesMaterialRequests: `${MES_URL}/x/material-requests`,
      mesServiceJob: (id: string) => `${MES_URL}/x/service/${id}`
    },
    externalCustomer: (id: string) => generatePath(`/share/customer/${id}`),
    externalCustomerFile: (id: string, path: string) =>
      generatePath(`/share/customer/${id}/${path}`),
    externalQuote: (id: string) => generatePath(`/share/quote/${id}`),
    externalQuotePdf: (id: string) => generatePath(`/share/quote/${id}/pdf`),
    externalScar: (id: string) => generatePath(`/share/scar/${id}`),
    externalSupplierQuote: (id: string) =>
      generatePath(`/share/supplier-quote/${id}`),
    externalTraining: (assignmentId: string) =>
      generatePath(`/share/training/${assignmentId}`),
    failureMode: (id: string) =>
      generatePath(`${x}/resources/failure-modes/${id}`),
    failureModes: `${x}/resources/failure-modes`,
    file: {
      batchList: (id: string) => generatePath(`${file}/batch/${id}.pdf`),
      cadModel: (id: string) => generatePath(`${file}/model/${id}`),
      contractFinancingRequest: (requestId: string) =>
        generatePath(`${file}/contract/financing/${requestId}.pdf`),
      jobProductionRecordPdf: (jobId: string, version?: number) =>
        `${generatePath(`${file}/job/${jobId}/record.pdf`)}${version ? `?version=${version}` : ""}`,
      jobTraveler: (id: string) => generatePath(`${file}/traveler/${id}.pdf`),
      jobTravelerByJobId: (jobId: string) =>
        generatePath(`${file}/job/${jobId}/traveler.pdf`),
      kanbanLabelsPdf: (
        ids: string | string[],
        action: "order" | "start" | "complete" | "all"
      ) => {
        const idString = Array.isArray(ids) ? ids.join(",") : ids;
        return generatePath(
          `${file}/kanban/labels/${action}.pdf?ids=${idString}`
        );
      },
      kanbanQrCode: (id: string, action: "order" | "start" | "complete") =>
        generatePath(`${file}/kanban/${id}/${action}.svg`),
      nonConformance: (id: string) => generatePath(`${file}/issue/${id}.pdf`),
      operationLabelsPdf: (
        id: string,
        {
          labelSize,
          trackedEntityId
        }: { labelSize?: string; trackedEntityId?: string } = {}
      ) => {
        let url = `${file}/operation/${id}/labels.pdf`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);
        if (trackedEntityId) params.append("trackedEntityId", trackedEntityId);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      operationLabelsZpl: (
        id: string,
        {
          labelSize,
          trackedEntityId
        }: { labelSize?: string; trackedEntityId?: string } = {}
      ) => {
        let url = `${file}/operation/${id}/labels.zpl`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);
        if (trackedEntityId) params.append("trackedEntityId", trackedEntityId);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      preview: (bucket: string, path: string) =>
        generatePath(`${file}/preview/${bucket}/${path}`),
      previewFile: (path: string) => generatePath(`${file}/preview/${path}`),
      previewImage: (bucket: string, path: string) =>
        generatePath(`${file}/preview/image?file=${bucket}/${path}`),
      projectReader: (id: string) => generatePath(`${file}/project/${id}.pdf`),
      purchaseOrder: (id: string) =>
        generatePath(`${file}/purchase-order/${id}.pdf`),

      purchaseReturnOrder: (id: string) =>
        generatePath(`${file}/purchase-return-order/${id}.pdf`),
      purchasingRfq: (id: string) =>
        generatePath(`${file}/purchasing-rfq/${id}.pdf`),
      quote: (id: string) => generatePath(`${file}/quote/${id}.pdf`),
      receiptLabelsPdf: (
        id: string,
        { labelSize, lineId }: { labelSize?: string; lineId?: string } = {}
      ) => {
        let url = `${file}/receipt/${id}/labels.pdf`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);
        if (lineId) params.append("lineId", lineId);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      receiptLabelsZpl: (
        id: string,
        { labelSize, lineId }: { labelSize?: string; lineId?: string } = {}
      ) => {
        let url = `${file}/receipt/${id}/labels.zpl`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);
        if (lineId) params.append("lineId", lineId);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      rentalInvoicePreview: (id: string, periods: number) =>
        generatePath(
          `${file}/rental-agreement/${id}/invoice-preview.pdf?periods=${periods}`
        ),
      rentalNextInvoice: (id: string, invoice?: "rent" | "charges") =>
        generatePath(
          `${file}/rental-agreement/${id}/next-invoice.pdf${invoice ? `?invoice=${invoice}` : ""}`
        ),
      salesInvoice: (id: string) =>
        generatePath(`${file}/sales-invoice/${id}.pdf`),
      salesOrder: (id: string) => generatePath(`${file}/sales-order/${id}.pdf`),
      salesReturnOrder: (id: string) =>
        generatePath(`${file}/sales-return-order/${id}.pdf`),
      serviceJobEstimate: (id: string) =>
        generatePath(`${file}/service-job-estimate/${id}.pdf`),
      shipment: (id: string) => generatePath(`${file}/shipment/${id}.pdf`),
      shipmentLabelsPdf: (
        id: string,
        { labelSize, lineId }: { labelSize?: string; lineId?: string } = {}
      ) => {
        let url = `${file}/shipment/${id}/labels.pdf`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);
        if (lineId) params.append("lineId", lineId);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      shipmentLabelsZpl: (
        id: string,
        { labelSize, lineId }: { labelSize?: string; lineId?: string } = {}
      ) => {
        let url = `${file}/shipment/${id}/labels.zpl`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);
        if (lineId) params.append("lineId", lineId);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      stockTransfer: (id: string) =>
        generatePath(`${file}/stock-transfer/${id}.pdf`),
      stockTransferLabelsPdf: (
        id: string,
        { labelSize, lineId }: { labelSize?: string; lineId?: string } = {}
      ) => {
        let url = `${file}/stock-transfer/${id}/labels.pdf`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);
        if (lineId) params.append("lineId", lineId);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      stockTransferLabelsZpl: (
        id: string,
        { labelSize, lineId }: { labelSize?: string; lineId?: string } = {}
      ) => {
        let url = `${file}/stock-transfer/${id}/labels.zpl`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);
        if (lineId) params.append("lineId", lineId);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      storageUnitLabelsPdf: (
        ids: string | string[],
        opts?: { labelSize?: string }
      ) => {
        const idString = Array.isArray(ids) ? ids.join(",") : ids;
        let url = `${file}/storage-unit/labels.pdf?ids=${idString}`;
        if (opts?.labelSize) url += `&labelSize=${opts.labelSize}`;
        return url;
      },
      storageUnitLabelsZpl: (
        ids: string | string[],
        opts?: { labelSize?: string }
      ) => {
        const idString = Array.isArray(ids) ? ids.join(",") : ids;
        let url = `${file}/storage-unit/labels.zpl?ids=${idString}`;
        if (opts?.labelSize) url += `&labelSize=${opts.labelSize}`;
        return url;
      },
      trackedEntityLabelPdf: (
        id: string,
        { labelSize }: { labelSize?: string } = {}
      ) => {
        let url = `${file}/entity/${id}/labels.pdf`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      trackedEntityLabelZpl: (
        id: string,
        { labelSize }: { labelSize?: string } = {}
      ) => {
        let url = `${file}/entity/${id}/labels.zpl`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      }
    },
    fiscalYears: `${x}/accounting/years`,
    fixedAsset: (id: string) => generatePath(`${x}/fixed-asset/${id}`),
    fixedAssetAdjustCost: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/adjust-cost`),
    fixedAssetAttachJob: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/attach-job`),
    fixedAssetCapitalize: `${x}/fixed-asset/capitalize`,
    fixedAssetCapitalizeCip: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/capitalize`),
    fixedAssetDetails: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/details`),
    fixedAssetDispose: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/dispose`),
    fixedAssetImport: `${x}/accounting/fixed-asset-import`,
    fixedAssetOutOfService: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/out-of-service`),
    fixedAssetPlaceInService: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/place-in-service`),
    fixedAssetPurchase: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/purchase`),
    fixedAssetRegister: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/register`),
    fixedAssetReturnToInventory: (id: string) =>
      generatePath(`${x}/fixed-asset/${id}/return-to-inventory`),
    fixedAssetSell: (id: string) => generatePath(`${x}/fixed-asset/${id}/sell`),
    fixedAssets: `${x}/accounting/fixed-assets`,
    fleet: `${x}/accounting/fleet`,
    gauge: (id: string) => generatePath(`${x}/quality/gauges/${id}`),
    gaugeCalibrationRecord: (id: string) =>
      generatePath(`${x}/quality/calibrations/${id}`),
    gaugeCalibrationRecords: `${x}/quality/calibrations`,
    gaugeDeactivate: (id: string) =>
      generatePath(`${x}/quality/gauges/deactivate/${id}`),
    gauges: `${x}/quality/gauges`,
    gaugeType: (id: string) => generatePath(`${x}/quality/gauge-types/${id}`),
    gaugeTypes: `${x}/quality/gauge-types`,
    generalLedger: `${x}/reports/general-ledger`,
    generalLedgerCsv: `${x}/reports/general-ledger.csv`,
    generateAssemblyInstructionSteps: (id: string) =>
      generatePath(`${x}/assembly/${id}/steps/generate`),
    getStarted: `${x}/get-started`,
    getStartedEnroll: `${x}/get-started/enroll`,
    getStartedPage: (slug: string) => generatePath(`${x}/get-started/${slug}`),
    getStartedState: `${x}/get-started/state`,
    group: (id: string) => generatePath(`${x}/users/groups/${id}`),
    groups: `${x}/users/groups`,
    holiday: (id: string) => generatePath(`${x}/people/holidays/${id}`),
    holidays: `${x}/people/holidays`,
    import: (tableId: string) => generatePath(`${x}/shared/import/${tableId}`),
    importBankStatement: `${x}/accounting/bank-accounts/import`,
    incomeStatement: `${x}/reports/income-statement`,
    incomeStatementLedger: (id: string) =>
      generatePath(`${x}/reports/income-statement/${id}`),
    indirectPool: (id: string) =>
      generatePath(`${x}/accounting/indirect-pools/${id}`),
    indirectPools: `${x}/accounting/indirect-pools`,
    indirectRates: `${x}/accounting/indirect-rates`,
    indirectRatesIce: (fiscalYear: number) =>
      `${x}/accounting/indirect-rates/ice?${new URLSearchParams({
        fiscalYear: String(fiscalYear)
      })}`,
    indirectRatesRates: (fiscalYear: number) =>
      `${x}/accounting/indirect-rates/rates?${new URLSearchParams({
        fiscalYear: String(fiscalYear)
      })}`,
    indirectRatesStatement: (fiscalYear: number, periodNumber?: number) =>
      `${x}/accounting/indirect-rates/statement?${new URLSearchParams({
        fiscalYear: String(fiscalYear),
        ...(periodNumber ? { periodNumber: String(periodNumber) } : {})
      })}`,
    inspection: (id: string) => generatePath(`${x}/inspection/${id}`),
    inspectionAccept: (id: string) =>
      generatePath(`${x}/inspection/${id}/accept`),
    inspectionAssignedDocument: (id: string) =>
      generatePath(`${x}/inspection/${id}/document`),
    inspectionCancel: (id: string) =>
      generatePath(`${x}/inspection/${id}/cancel`),
    inspectionDelete: (id: string) =>
      generatePath(`${x}/inspection/${id}/delete`),
    inspectionDocument: (id: string) =>
      generatePath(`${x}/inspection-document/${id}`),
    inspectionDocumentActivate: (id: string) =>
      generatePath(`${x}/inspection-document/${id}/activate`),
    inspectionDocumentModel: (id: string) =>
      generatePath(`${x}/inspection-document/${id}/model`),
    inspectionDocuments: `${x}/quality/inspection-plans`,
    inspectionDocumentVersion: (id: string) =>
      generatePath(`${x}/inspection-document/${id}/version`),
    inspectionGauge: (id: string) =>
      generatePath(`${x}/inspection/${id}/gauge`),
    inspectionMeasurement: (id: string) =>
      generatePath(`${x}/inspection/${id}/measurement`),
    inspectionPartial: (id: string) =>
      generatePath(`${x}/inspection/${id}/partial`),
    inspectionReject: (id: string) =>
      generatePath(`${x}/inspection/${id}/reject`),
    inspectionSample: (id: string) =>
      generatePath(`${x}/inspection/${id}/sample`),
    inspections: `${x}/quality/inspections`,
    integration: (id: string) =>
      generatePath(`${x}/settings/integrations/${id}`),
    integrationAccounts: (id: string) =>
      `${generatePath(`${x}/settings/integrations/${id}`)}?tab=connections`,
    integrationConnections: `${x}/settings/integrations/connections`,
    integrationDeactivate: (id: string) =>
      generatePath(`${x}/settings/integrations/deactivate/${id}`),
    integrations: `${x}/settings/integrations`,
    intercompany: `${x}/accounting/intercompany`,
    inventory: `${x}/inventory/quantities`,
    inventoryCount: (id: string) => generatePath(`${x}/inventory-count/${id}`),
    inventoryCountConfirm: (id: string) =>
      generatePath(`${x}/inventory-count/${id}/confirm`),
    inventoryCountDelete: (id: string) =>
      generatePath(`${x}/inventory-count/${id}/delete`),
    inventoryCountImport: (id: string) =>
      generatePath(`${x}/inventory-count/${id}/import`),
    inventoryCountLineUpdate: `${x}/inventory-count/lines/update`,
    inventoryCountPost: (id: string) =>
      generatePath(`${x}/inventory-count/${id}/post`),
    inventoryCountReopen: (id: string) =>
      generatePath(`${x}/inventory-count/${id}/reopen`),
    inventoryCountScan: (id: string) =>
      generatePath(`${x}/inventory-count/${id}/scan`),
    inventoryCounts: `${x}/inventory/inventory-count`,
    inventoryCountUnitNew: (id: string) =>
      generatePath(`${x}/inventory-count/${id}/units/new`),
    inventoryItem: (id: string) =>
      generatePath(`${x}/inventory/quantities/${id}/details`),
    inventoryItemActivity: (id: string) =>
      generatePath(`${x}/inventory/quantities/${id}/activity`),
    inventoryItemAdjustment: (id: string) =>
      generatePath(`${x}/inventory/quantities/${id}/adjustment`),
    inventoryItemAssignBatch: (id: string) =>
      generatePath(`${x}/inventory/quantities/${id}/assign-batch`),
    inventoryItemRecost: (id: string) =>
      generatePath(`${x}/inventory/quantities/${id}/recost`),
    inventoryRoot: `${x}/inventory`,
    inventorySettings: `${x}/settings/inventory`,
    inventoryValuation: `${x}/reports/inventory-valuation`,
    inventoryValuationReconcile: `${x}/reports/inventory-valuation/reconcile`,
    investigationType: (id: string) =>
      generatePath(`${x}/quality/investigation-types/${id}`),
    investigationTypes: `${x}/quality/investigation-types`,
    invoicing: `${x}/invoicing`,
    invoicingPurchasing: `${x}/invoicing/purchasing`,
    invoicingSales: `${x}/invoicing/sales`,
    invoicingSettings: `${x}/settings/invoicing`,
    issue: (id: string) => generatePath(`${x}/issue/${id}`),
    issueActionDueDate: (id: string) =>
      generatePath(`${x}/issue/action/${id}/due-date`),
    issueActionProcesses: (id: string) =>
      generatePath(`${x}/issue/action/${id}/processes`),
    issueActions: (id: string) => generatePath(`${x}/issue/${id}`),
    issueActionTasksOrder: `${x}/issue/action-tasks/order`,
    issueDetails: (id: string) => generatePath(`${x}/issue/${id}/details`),
    issueDispositions: (id: string) =>
      generatePath(`${x}/issue/${id}/dispositions`),
    issueReview: (id: string) => generatePath(`${x}/issue/${id}/review`),
    issueStatus: (id: string) => generatePath(`${x}/issue/${id}/status`),
    issueSupplierReturn: (id: string) =>
      generatePath(`${x}/issue/${id}/supplier-return`),
    issues: `${x}/quality/issues`,
    issueTaskStatus: (id: string) =>
      generatePath(`${x}/issue/task/${id}/status`),
    issueTaskSupplier: `${x}/issue/task/supplier`,
    issueType: (id: string) => generatePath(`${x}/quality/issue-types/${id}`),
    issueTypes: `${x}/quality/issue-types`,
    issueWorkflow: (id: string) => generatePath(`${x}/issue-workflow/${id}`),
    issueWorkflows: `${x}/quality/issue-workflows`,
    itarCertifications: `${x}/settings/itar-certifications`,
    itemCostUpdate: (id: string) => generatePath(`${x}/items/cost/${id}`),
    itemPostingGroup: (id: string) => generatePath(`${x}/items/groups/${id}`),
    itemPostingGroups: `${x}/items/groups`,
    itemProperties: (id: string) => generatePath(`${x}/items/${id}/properties`),
    items: `${x}/items`,
    itemsSettings: `${x}/settings/items`,
    itemsSettingsJobsMissingStorageUnit: `${x}/settings/items/jobs-missing-storage-unit`,
    itemsSettingsMethodsMissingPullFrom: `${x}/settings/items/methods-missing-pull-from`,
    job: (id: string) => generatePath(`${x}/job/${id}`),
    jobBatchNumber: (id: string) => generatePath(`${x}/job/${id}/batch`),
    jobCancel: (id: string) => generatePath(`${x}/job/${id}/cancel`),
    jobComplete: (id: string) => generatePath(`${x}/job/${id}/complete`),
    jobConfigure: (id: string) => generatePath(`${x}/job/${id}/configure`),
    jobDag: (id: string) => generatePath(`${x}/job/${id}/dag`),
    jobDetails: (id: string) => generatePath(`${x}/job/${id}/details`),
    jobExpedite: (id: string) => generatePath(`${x}/job/${id}/expedite`),
    jobInspectionSteps: (id: string) =>
      generatePath(`${x}/job/${id}/steps?filter=type:eq:Inspection`),
    jobMakeMethod: (jobId: string, makeMethodId: string) =>
      generatePath(`${x}/job/${jobId}/make/${makeMethodId}`),
    jobMaterial: (jobId: string, id: string) =>
      generatePath(`${x}/job/methods/${jobId}/material/${id}`),
    jobMaterials: (id: string) => generatePath(`${x}/job/${id}/materials`),
    jobMaterialsOrder: `${x}/job/methods/material/order`,
    jobMethod: (jobId: string, methodId: string) =>
      generatePath(`${x}/job/${jobId}/method/${methodId}`),
    jobMethodGet: `${x}/job/methods/get`,
    jobMethodSave: `${x}/job/methods/save`,
    jobOperation: (jobId: string, id: string) =>
      generatePath(`${x}/job/methods/${jobId}/operation/${id}`),
    jobOperationDueDate: `${x}/job/methods/operation/due-date`,
    jobOperationParameter: (id: string) =>
      generatePath(`${x}/job/methods/operation/parameter/${id}`),
    jobOperationProcedureSync: `${x}/job/methods/operation/procedure/sync`,
    jobOperationStatus: `${x}/job/methods/operation/status`,
    jobOperationStep: (id: string) =>
      generatePath(`${x}/job/methods/operation/step/${id}`),
    jobOperationStepMaterial: `${x}/job/methods/operation/step/material`,
    jobOperationStepOrder: (operationId: string) =>
      generatePath(`${x}/job/methods/operation/${operationId}/step/order`),
    jobInspectionResults: (id: string) =>
      generatePath(`${x}/job/${id}/inspection-results`),
    jobInspectionResultsCsv: (id: string) =>
      generatePath(`${x}/job/${id}/inspection-results.csv`),
    jobOperationStepRecords: (id: string) =>
      generatePath(`${x}/job/${id}/steps`),
    jobOperationStepTool: `${x}/job/methods/operation/step/tool`,
    jobOperations: (id: string) => generatePath(`${x}/job/${id}/operations`),
    jobOperationsDelete: (jobId: string) =>
      generatePath(`${x}/job/methods/${jobId}/operation/delete`),
    jobOperationsOrder: (jobId: string) =>
      generatePath(`${x}/job/methods/${jobId}/operation/order`),
    jobOperationTool: (id: string) =>
      generatePath(`${x}/job/methods/operation/tool/${id}`),
    jobProductionEvent: (jobId: string, eventId: string) =>
      generatePath(`${x}/job/${jobId}/events/${eventId}`),
    jobProductionEvents: (id: string) => generatePath(`${x}/job/${id}/events`),
    jobProductionQuantities: (id: string) =>
      generatePath(`${x}/job/${id}/quantities`),
    jobUnitTraceability: (jobId: string, trackedEntityId: string) =>
      generatePath(`${x}/job/${jobId}/unit/${trackedEntityId}`),
    jobProductionRecord: (id: string) => generatePath(`${x}/job/${id}/record`),
    jobRecalculate: (id: string) => generatePath(`${x}/job/${id}/recalculate`),
    jobRelease: (id: string) => generatePath(`${x}/job/${id}/release`),
    jobStatus: (id: string) => generatePath(`${x}/job/${id}/status`),
    jobs: `${x}/production/jobs`,
    journalEntry: (id: string) => generatePath(`${x}/journal-entry/${id}`),
    journalEntryDetails: (id: string) =>
      generatePath(`${x}/journal-entry/${id}/details`),
    journalLineDimensions: (lineId: string) =>
      `/api/accounting/journal-line-dimensions/${lineId}`,
    kanban: (id: string) => generatePath(`${x}/inventory/kanbans/${id}`),
    kanbans: `${x}/inventory/kanbans`,
    laborCategories: `${x}/projects/labor-categories`,
    laborCategory: (id: string) =>
      generatePath(`${x}/projects/labor-categories/${id}`),
    lease: (id: string) => generatePath(`${x}/lease/${id}`),
    leaseActivate: (id: string) => generatePath(`${x}/lease/${id}/activate`),
    leaseDetails: (id: string) => generatePath(`${x}/lease/${id}/details`),
    leaseInvoice: (id: string) => generatePath(`${x}/lease/${id}/invoice`),
    leaseLiabilities: `${x}/reports/lease-liabilities`,
    leaseLine: (id: string, lineId: string) =>
      generatePath(`${x}/lease/${id}/${lineId}/details`),
    leaseLineClassification: (id: string, lineId: string) =>
      generatePath(`${x}/lease/${id}/${lineId}/classification`),
    leaseLineDelete: (id: string, lineId: string) =>
      generatePath(`${x}/lease/${id}/${lineId}/delete`),
    leaseLinePurchase: (id: string, lineId: string) =>
      generatePath(`${x}/lease/${id}/${lineId}/purchase`),
    leaseLinesNew: (id: string) => generatePath(`${x}/lease/${id}/lines/new`),
    leaseLineTerminate: (id: string, lineId: string) =>
      generatePath(`${x}/lease/${id}/${lineId}/terminate`),
    leaseLineUpdate: (id: string, lineId: string) =>
      generatePath(`${x}/lease/${id}/${lineId}/update`),
    leaseModify: (id: string) => generatePath(`${x}/lease/${id}/modify`),
    leaseNetInvestment: `${x}/reports/lease-net-investment`,
    leasePaymentDelete: (id: string, paymentId: string) =>
      generatePath(`${x}/lease/${id}/payments/${paymentId}/delete`),
    leasePaymentNew: (id: string) =>
      generatePath(`${x}/lease/${id}/payments/new`),
    leasePaymentsRegenerate: (id: string) =>
      generatePath(`${x}/lease/${id}/payments/regenerate`),
    leasePaymentUpdate: (id: string, paymentId: string) =>
      generatePath(`${x}/lease/${id}/payments/${paymentId}/update`),
    leaseRuns: `${x}/accounting/lease-runs`,
    leaseSetup: (
      id: string,
      step: "details" | "assets" | "payments" | "accounting" | "review"
    ) => generatePath(`${x}/lease/${id}/setup/${step}`),
    leaseStatus: (id: string) => generatePath(`${x}/lease/${id}/status`),
    leases: `${x}/purchasing/leases`,
    leaseUpdate: `${x}/lease/update`,
    legal: {
      privacyPolicy: "https://carbon.ms/privacy",
      termsAndConditions: "https://carbon.ms/terms"
    },
    location: (id: string) => generatePath(`${x}/resources/locations/${id}`),
    locations: `${x}/resources/locations`,
    login: "/login",
    logos: `${x}/settings/logos`,
    logout: "/logout",
    maintenanceDispatch: (id: string) => generatePath(`${x}/maintenance/${id}`),
    maintenanceDispatchComments: (id: string) =>
      generatePath(`${x}/maintenance/${id}/comments`),
    maintenanceDispatchEvents: (id: string) =>
      generatePath(`${x}/maintenance/${id}/events`),
    maintenanceDispatches: `${x}/resources/maintenance`,
    maintenanceDispatchStatus: (id: string) =>
      generatePath(`${x}/maintenance/${id}/status`),
    maintenanceDispatchUpdate: `${x}/maintenance/update`,
    maintenanceDispatchWorkCenters: (id: string) =>
      generatePath(`${x}/maintenance/${id}/work-centers`),
    maintenanceSchedule: (id: string) =>
      generatePath(`${x}/resources/scheduled-maintenance/${id}`),
    maintenanceSchedules: `${x}/resources/scheduled-maintenance`,
    makeMethodGet: `${x}/items/methods/get`,
    makeMethodSave: `${x}/items/methods/save`,
    manualPrint: `${x}/print`,
    markTrainingComplete: `${x}/resources/assignments/complete`,
    markTrainingIncomplete: `${x}/resources/assignments/uncomplete`,
    material: (id: string) => generatePath(`${x}/material/${id}`),
    materialCosting: (id: string) =>
      generatePath(`${x}/material/${id}/costing`),
    materialDetails: (id: string) =>
      generatePath(`${x}/material/${id}/details`),
    materialDimension: (id: string) =>
      generatePath(`${x}/items/dimensions/${id}`),
    materialDimensions: `${x}/items/dimensions`,
    materialFinish: (id: string) => generatePath(`${x}/items/finishes/${id}`),
    materialFinishes: `${x}/items/finishes`,
    materialForm: (id: string) => generatePath(`${x}/items/forms/${id}`),
    materialForms: `${x}/items/forms`,
    materialGrade: (id: string) => generatePath(`${x}/items/grades/${id}`),
    materialGrades: `${x}/items/grades`,
    materialInventory: (id: string) =>
      generatePath(`${x}/material/${id}/inventory`),
    materialInventoryLocation: (id: string, locationId: string) =>
      generatePath(`${x}/material/${id}/inventory?location=${locationId}`),
    materialPlanning: (id: string) =>
      generatePath(`${x}/material/${id}/planning`),
    materialPlanningLocation: (id: string, locationId: string) =>
      generatePath(`${x}/material/${id}/planning?location=${locationId}`),
    materialPricing: (id: string) =>
      generatePath(`${x}/material/${id}/pricing`),
    materialPurchasing: (id: string) =>
      generatePath(`${x}/material/${id}/purchasing`),
    materialQuality: (id: string) =>
      generatePath(`${x}/material/${id}/quality`),
    materialRoot: `${x}/material`,
    materialRules: (id: string) => generatePath(`${x}/material/${id}/rules`),
    materialSales: (id: string) => generatePath(`${x}/material/${id}/sales`),
    materialSubstance: (id: string) =>
      generatePath(`${x}/items/substances/${id}`),
    materialSubstances: `${x}/items/substances`,
    materialSupplier: (itemId: string, id: string) =>
      generatePath(`${x}/material/${itemId}/purchasing/${id}`),
    materialSuppliers: (id: string) =>
      generatePath(`${x}/material/${id}/suppliers`),
    materials: `${x}/items/materials`,
    materialType: (id: string) => generatePath(`${x}/items/types/${id}`),
    materialTypes: `${x}/items/types`,
    mcpDocs: withDocsHost("https://docs.carbon.ms/api/mcp"),
    // Credit / Debit memos — payment-shaped documents (the `memo` table). The
    // detail/create/post/void routes live under `x/credits`; the LIST is split
    // by party into two invoicing submodules — customer memos surface as
    // `creditMemos` (AR), supplier memos as `supplierCredits` (AP).
    memo: (id: string) => generatePath(`${x}/credits/${id}`),
    memoDelete: (id: string) => generatePath(`${x}/credits/${id}/delete`),
    memoNew: `${x}/credits/new`,
    memoPost: (id: string) => generatePath(`${x}/credits/${id}/post`),
    memoVoid: (id: string) => generatePath(`${x}/credits/${id}/void`),
    methodCorrection: (id: string) =>
      generatePath(`${x}/items/methods/correction/${id}`),
    methodCorrectionDelete: (id: string) =>
      generatePath(`${x}/items/methods/correction/delete/${id}`),
    methodCorrectionTrigger: `${x}/items/methods/correction/trigger`,
    methodMaterial: (id: string) =>
      generatePath(`${x}/items/methods/material/${id}`),
    methodMaterials: `${x}/items/methods/materials`,
    methodMaterialsOrder: `${x}/items/methods/material/order`,
    methodOperation: (id: string) =>
      generatePath(`${x}/items/methods/operation/${id}`),
    methodOperationParameter: (id: string) =>
      generatePath(`${x}/items/methods/operation/parameter/${id}`),
    methodOperationStep: (id: string) =>
      generatePath(`${x}/items/methods/operation/step/${id}`),
    methodOperationStepMaterial: `${x}/items/methods/operation/step/material`,
    methodOperationStepOrder: (operationId: string) =>
      generatePath(`${x}/items/methods/operation/${operationId}/step/order`),
    methodOperationStepTool: `${x}/items/methods/operation/step/tool`,
    methodOperations: `${x}/items/methods/operations`,
    methodOperationsDelete: `${x}/items/methods/operation/delete`,
    methodOperationsOrder: `${x}/items/methods/operation/order`,
    methodOperationTool: (id: string) =>
      generatePath(`${x}/items/methods/operation/tool/${id}`),
    mfa: "/mfa",
    mfaEnroll: "/api/mfa/enroll",
    mfaUnenroll: "/api/mfa/unenroll",
    mfaVerify: "/api/mfa/verify",
    moveChartOfAccount: (id: string) =>
      generatePath(`${x}/accounting/charts/move/${id}`),
    newAbility: `${x}/resources/abilities/new`,
    newApiKey: `${x}/settings/api-keys/new`,
    newApprovalRule: (documentType?: string) =>
      documentType
        ? `${x}/settings/approval-rules/new?type=${documentType}`
        : `${x}/settings/approval-rules/new`,
    newAssemblyComponentMapping: (id: string) =>
      generatePath(`${x}/assembly/${id}/component-mappings/new`),
    newAssemblyInstruction: `${x}/production/assemblies/new`,
    newAssemblyInstructionStep: (id: string) =>
      generatePath(`${x}/assembly/${id}/steps/new`),
    newAssemblyStepMaterial: (id: string) =>
      generatePath(`${x}/assembly/${id}/materials/new`),
    newAssemblyStepSlide: (id: string) =>
      generatePath(`${x}/assembly/${id}/slides/new`),
    newAssemblyStepTool: (id: string) =>
      generatePath(`${x}/assembly/${id}/tools/new`),
    newAssemblyUnit: (id: string) =>
      generatePath(`${x}/assembly/${id}/units/new`),
    newAssetClass: `${x}/accounting/asset-classes/new`,
    newAttribute: `${x}/people/attribute/new`,
    newAttributeCategory: `${x}/people/attributes/new`,
    newAttributeForCategory: (id: string) =>
      generatePath(`${x}/people/attributes/list/${id}/new`),
    newBankReconciliation: `${x}/accounting/bank-reconciliations/new`,
    newBatch: `${x}/inventory/batches/new`,
    newBulkJob: `${x}/job/bulk/new`,
    // Create form lives at its own top-level route (like /x/part/new and
    // /x/sales-order/new) so it renders with the app sidebar rather than nested
    // under the Items module layout.
    newChangeNotice: `${x}/change-notice/new`,
    // One-click create-a-CO-for-this-item (POST) — used by the part version
    // dropdown and the new-revision modal.
    newChangeNoticeFromItem: (itemId: string) =>
      generatePath(`${x}/items/change-notice/new-from-item/${itemId}`),
    newChangeNoticeRequiredAction: `${x}/items/change-notice-actions/new`,
    newChangeNoticeType: `${x}/items/change-notice-types/new`,
    newChartOfAccount: `${x}/accounting/charts/new`,
    newChartOfAccountGroup: `${x}/accounting/charts/new-group`,
    newCompany: `${x}/settings/company/new`,
    newCompanyBankAccount: `${x}/accounting/bank-accounts/new`,
    newCompanyInGroup: `${x}/settings/companies/new`,
    newConsumable: `${x}/consumable/new`,
    newConsumableSupplier: (id: string) =>
      generatePath(`${x}/consumable/${id}/purchasing/new`),
    newContract: `${x}/contract/new`,
    newContractLine: (id: string) =>
      generatePath(`${x}/contract/${id}/lines/new`),
    newContractor: `${x}/resources/contractors/new`,
    newCostCenter: `${x}/accounting/cost-centers/new`,
    newCustomer: `${x}/customer/new`,
    newCustomerAccount: `${x}/users/customers/new`,
    newCustomerAsset: `${x}/service-jobs/assets/new`,
    newCustomerBankAccount: (id: string) =>
      generatePath(`${x}/customer/${id}/bank-accounts/new`),
    newCustomerContact: (id: string) =>
      generatePath(`${x}/customer/${id}/contacts/new`),
    newCustomerLocation: (id: string) =>
      generatePath(`${x}/customer/${id}/locations/new`),
    newCustomerPart: (id: string) =>
      generatePath(`${x}/part/${id}/sales/customer-parts/new`),
    newCustomerPortal: `${x}/sales/customer-portals/new`,
    newCustomerRentalRate: (id: string) =>
      generatePath(`${x}/part/${id}/sales/rental-rates/new`),
    newCustomerStatus: `${x}/sales/customer-statuses/new`,
    newCustomerType: `${x}/sales/customer-types/new`,
    newCustomField: (tableId: string) =>
      generatePath(`${x}/settings/custom-fields/${tableId}/new`),
    newDemandProjection: `${x}/production/demand-forecasts/new`,
    newDepartment: `${x}/people/departments/new`,
    newDepreciationRun: `${x}/accounting/depreciation-runs/new`,
    newDimension: `${x}/accounting/dimensions/new`,
    newDocument: `${x}/documents/new`,
    newEmployee: `${x}/users/employees/new`,
    newEmployeeAbility: (id: string) =>
      generatePath(`${x}/resources/ability/${id}/employee/new`),
    newEmployeeType: `${x}/users/employee-types/new`,
    newExchangeRate: `${x}/accounting/exchange-rates/new`,
    newFailureMode: `${x}/resources/failure-modes/new`,
    newFixedAsset: `${x}/accounting/fixed-assets/new`,
    newGauge: `${x}/quality/gauges/new`,
    newGaugeCalibrationRecord: `${x}/quality/calibrations/new`,
    newGaugeType: `${x}/quality/gauge-types/new`,
    newGroup: `${x}/users/groups/new`,
    newHoliday: `${x}/people/holidays/new`,
    newIndirectPool: `${x}/accounting/indirect-pools/new`,
    newInspection: `${x}/quality/inspections/new`,
    newInspectionDocument: `${x}/quality/inspection-plans/new`,
    newIntercompanyTransaction: `${x}/accounting/intercompany/new`,
    newInventoryCount: `${x}/inventory/inventory-count/new`,
    newInvestigationType: `${x}/quality/investigation-types/new`,
    newIssue: `${x}/issue/new`,
    newIssueAssociation: (id: string) =>
      generatePath(`${x}/issue/${id}/association/new`),
    newIssueType: `${x}/quality/issue-types/new`,
    newIssueWorkflow: `${x}/issue-workflow/new`,
    newItemPostingGroup: `${x}/items/groups/new`,
    newJob: `${x}/job/new`,
    newJobMaterial: (jobId: string) =>
      generatePath(`${x}/job/methods/${jobId}/material/new`),
    newJobOperation: (jobId: string) =>
      generatePath(`${x}/job/methods/${jobId}/operation/new`),
    newJobOperationParameter: `${x}/job/methods/operation/parameter/new`,
    newJobOperationStep: `${x}/job/methods/operation/step/new`,
    newJobOperationStepSlide: `${x}/job/methods/operation/step/slide/new`,
    newJobOperationTool: `${x}/job/methods/operation/tool/new`,
    newJournalEntry: `${x}/accounting/journals/new`,
    newKanban: `${x}/inventory/kanbans/new`,
    newLaborCategory: `${x}/projects/labor-categories/new`,
    newLease: `${x}/lease/new`,
    newLeaseRun: `${x}/accounting/lease-runs/new`,
    newLocation: `${x}/resources/locations/new`,
    newMaintenanceDispatch: `${x}/maintenance/new`,
    newMaintenanceDispatchEvent: (dispatchId: string) =>
      generatePath(`${x}/maintenance/${dispatchId}/event/new`),
    newMaintenanceSchedule: `${x}/resources/scheduled-maintenance/new`,
    newMakeMethodVersion: `${x}/items/methods/version/new`,
    newMaterial: `${x}/material/new`,
    newMaterialDimension: `${x}/items/dimensions/new`,
    newMaterialFinish: `${x}/items/finishes/new`,
    newMaterialForm: `${x}/items/forms/new`,
    newMaterialGrade: `${x}/items/grades/new`,
    newMaterialSubstance: `${x}/items/substances/new`,
    newMaterialSupplier: (id: string) =>
      generatePath(`${x}/material/${id}/purchasing/new`),
    newMaterialType: `${x}/items/types/new`,
    newMethodCorrection: `${x}/items/methods/correction/new`,
    newMethodMaterial: `${x}/items/methods/material/new`,
    newMethodOperation: `${x}/items/methods/operation/new`,
    newMethodOperationParameter: `${x}/items/methods/operation/parameter/new`,
    newMethodOperationStep: `${x}/items/methods/operation/step/new`,
    newMethodOperationStepSlide: `${x}/items/methods/operation/step/slide/new`,
    newMethodOperationTool: `${x}/items/methods/operation/tool/new`,
    newNoQuoteReason: `${x}/sales/no-quote-reasons/new`,
    newNote: `${x}/shared/notes/new`,
    newOperationBatch: `${x}/production/batches/new`,
    newOperator: `${x}/users/operators/new`,
    newPart: `${x}/part/new`,
    newPartner: `${x}/resources/partners/new`,
    newPartSupplier: (id: string) =>
      generatePath(`${x}/part/${id}/purchasing/new`),
    newPaymentTerm: `${x}/accounting/payment-terms/new`,
    newPersonAbility: (personId: string) =>
      generatePath(`${x}/resources/person/${personId}/ability/new`),
    newPickingList: `${x}/picking-list/new`,
    newPlanningGroup: `${x}/projects/planning-groups/new`,
    newPriceOverride: `${x}/sales/price-list/new`,
    newPricingRule: `${x}/sales/pricing-rules/new`,
    newProcedure: `${x}/production/procedures/new`,
    newProcedureParameter: (id: string) =>
      generatePath(`${x}/procedure/${id}/parameters/new`),
    newProcedureStep: (id: string) =>
      generatePath(`${x}/procedure/${id}/steps/new`),
    newProcess: `${x}/resources/processes/new`,
    newProject: `${x}/projects/new`,
    newProjectChangeRequest: (id: string) =>
      generatePath(`${x}/project/${id}/change-requests/new`),
    newProjectContract: `${x}/contract/new?basis=Project`,
    newProjectContractForProject: (projectId: string) =>
      `${x}/contract/new?${new URLSearchParams({ basis: "Project", projectId })}`,
    newProjectElement: (id: string) =>
      generatePath(`${x}/project/${id}/elements/new`),
    newProjectLabel: `${x}/projects/labels/new`,
    newProjectStockTransfer: `${x}/projects/transfers/new`,
    newPurchaseInvoice: `${x}/purchase-invoice/new`,
    newPurchaseInvoiceLine: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/new`),
    newPurchaseOrder: `${x}/purchase-order/new`,
    newPurchaseOrderLine: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/new`),
    newPurchaseReturnOrder: `${x}/purchase-return-order/new`,
    newPurchaseReturnOrderLine: (id: string) =>
      generatePath(`${x}/purchase-return-order/${id}/new`),
    newPurchasingRFQ: `${x}/purchasing-rfq/new`,
    newPurchasingRFQLine: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/new`),
    newQualityDocument: `${x}/quality/documents/new`,
    newQuote: `${x}/quote/new`,
    newQuoteLine: (id: string) => generatePath(`${x}/quote/${id}/new`),
    newQuoteLineCost: (id: string, lineId: string) =>
      generatePath(`${x}/quote/${id}/${lineId}/cost/new`),
    newQuoteMaterial: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/methods/${quoteId}/${lineId}/material/new`),
    newQuoteOperation: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/methods/${quoteId}/${lineId}/operation/new`),
    newQuoteOperationParameter: `${x}/quote/methods/operation/parameter/new`,
    newQuoteOperationStep: `${x}/quote/methods/operation/step/new`,
    newQuoteOperationTool: `${x}/quote/methods/operation/tool/new`,
    newReceipt: `${x}/receipt/new`,
    newRentalAgreement: `${x}/rental-agreement/new`,
    newRentalAgreementCharge: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/charges/new`),
    newRentalAgreementLine: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/lines/new`),
    newRequiredAction: `${x}/quality/required-actions/new`,
    newReturnReason: `${x}/sales/return-reasons/new`,
    newRevenueRecognitionRun: `${x}/accounting/revenue-recognition-runs/new`,
    newRevision: `${x}/items/revisions/new`,
    newRisk: `${x}/quality/risks/new`,
    newSalesInvoice: `${x}/sales-invoice/new`,
    newSalesInvoiceLine: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/new`),
    newSalesOrder: `${x}/sales-order/new`,
    newSalesOrderLine: (id: string) =>
      generatePath(`${x}/sales-order/${id}/new`),
    newSalesOrderLineShipment: (id: string, lineId: string) =>
      generatePath(`${x}/sales-order/${id}/${lineId}/shipment`),
    newSalesReturnOrder: `${x}/sales-return-order/new`,
    newSalesReturnOrderLine: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}/new`),
    newSalesRFQ: `${x}/sales-rfq/new`,
    newSalesRFQLine: (id: string) => generatePath(`${x}/sales-rfq/${id}/new`),
    newSalesRule: `${x}/sales/sales-rules/new`,
    newPauseReason: `${x}/production/pause-reasons/new`,
    newScrapReason: `${x}/production/scrap-reasons/new`,
    newSerialNumberSequence: `${x}/settings/serial-numbers/new`,
    newService: `${x}/service/new`,
    newServiceJob: `${x}/service-job/new`,
    newServiceJobEstimateLine: (jobId: string) =>
      generatePath(`${x}/service-job/${jobId}/estimate/new`),
    newServiceJobItem: (jobId: string) =>
      generatePath(`${x}/service-job/${jobId}/item/new`),
    newServiceJobTime: (jobId: string) =>
      generatePath(`${x}/service-job/${jobId}/time/new`),
    newServiceSupplier: (id: string) =>
      generatePath(`${x}/service/${id}/purchasing/new`),
    newShift: `${x}/people/shifts/new`,
    newShipment: `${x}/shipment/new`,
    newShippingMethod: `${x}/inventory/shipping-methods/new`,
    newStockTransfer: `${x}/stock-transfer/new`,
    newStockTransferLine: (id: string) =>
      generatePath(`${x}/stock-transfer/${id}/line/new`),
    newStorageRule: `${x}/inventory/storage-rules/new`,
    newStorageType: `${x}/inventory/storage-types/new`,
    newStorageUnit: `${x}/inventory/storage-units/new`,
    newSuggestion: `${x}/resources/suggestions/new`,
    newSupplier: `${x}/supplier/new`,
    newSupplierAccount: `${x}/users/suppliers/new`,
    newSupplierBankAccount: (id: string) =>
      generatePath(`${x}/supplier/${id}/bank-accounts/new`),
    newSupplierContact: (id: string) =>
      generatePath(`${x}/supplier/${id}/contacts/new`),
    newSupplierLocation: (id: string) =>
      generatePath(`${x}/supplier/${id}/locations/new`),
    newSupplierPart: (id: string) =>
      generatePath(`${x}/supplier/${id}/parts/new`),
    newSupplierProcess: (id: string) =>
      generatePath(`${x}/supplier/${id}/processes/new`),
    newSupplierQuote: `${x}/supplier-quote/new`,
    newSupplierQuoteLine: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/new`),
    newSupplierStage: `${x}/purchasing/supplier-stages/new`,
    newSupplierType: `${x}/purchasing/supplier-types/new`,
    newTag: `${x}/settings/tags/new`,
    newTaxAuthority: `${x}/accounting/tax-authorities/new`,
    newTaxCode: `${x}/accounting/tax-codes/new`,
    newTaxRegistration: `${x}/accounting/tax-registrations/new`,
    newTimecard: `${x}/people/timecard/new`,
    newTool: `${x}/tool/new`,
    newToolSupplier: (id: string) =>
      generatePath(`${x}/tool/${id}/purchasing/new`),
    newTraining: `${x}/resources/training/new`,
    newTrainingAssignment: `${x}/resources/assignments/new`,
    newTrainingQuestion: (id: string) =>
      generatePath(`${x}/training/${id}/questions/new`),
    newUom: `${x}/items/uom/new`,
    newWarehouseTransfer: `${x}/warehouse-transfer/new`,
    newWarehouseTransferLine: (transferId: string) =>
      generatePath(`${x}/warehouse-transfer/${transferId}/details/new`),
    newWebhook: `${x}/settings/webhooks/new`,
    newWorkCenter: `${x}/resources/work-centers/new`,
    noQuoteReason: (id: string) =>
      generatePath(`${x}/sales/no-quote-reasons/${id}`),
    noQuoteReasons: `${x}/sales/no-quote-reasons`,
    notificationSettings: `${x}/account/notifications`,
    onboarding: {
      company: `${onboarding}/company`,
      industry: `${onboarding}/industry`,
      location: `${onboarding}/location`,
      plan: `${onboarding}/plan`,
      root: `${onboarding}`,
      theme: `${onboarding}/theme`,
      user: `${onboarding}/user`
    },
    onshapePanel: "/onshape/panel",
    onshapePanelAuth: "/onshape/auth",
    operationBatch: (id: string) =>
      generatePath(`${x}/production/batches/${id}`),
    operationBatches: `${x}/production/batches`,
    operator: (id: string) => generatePath(`${x}/users/operators/${id}`),
    operatorResetPin: (id: string) =>
      generatePath(`${x}/users/operators/reset-pin/${id}`),
    operators: `${x}/users/operators`,
    part: (id: string) => generatePath(`${x}/part/${id}`),
    partCosting: (id: string) => generatePath(`${x}/part/${id}/costing`),
    partDetails: (id: string) => generatePath(`${x}/part/${id}/details`),
    partInventory: (id: string) => generatePath(`${x}/part/${id}/inventory`),
    partInventoryLocation: (id: string, locationId: string) =>
      generatePath(`${x}/part/${id}/inventory?location=${locationId}`),
    partMake: (id: string, makeMethodId: string) =>
      generatePath(`${x}/part/${id}/make/${makeMethodId}`),
    partner: (id: string, abilityId: string) =>
      generatePath(`${x}/resources/partners/${id}/${abilityId}`),
    partners: `${x}/resources/partners`,
    partPlanning: (id: string) => generatePath(`${x}/part/${id}/planning`),
    partPlanningLocation: (id: string, locationId: string) =>
      generatePath(`${x}/part/${id}/planning?location=${locationId}`),
    partPricing: (id: string) => generatePath(`${x}/part/${id}/pricing`),
    partPurchasing: (id: string) => generatePath(`${x}/part/${id}/purchasing`),
    partQuality: (id: string) => generatePath(`${x}/part/${id}/quality`),
    partRoot: `${x}/part`,
    partRules: (id: string) => generatePath(`${x}/part/${id}/rules`),
    partSales: (id: string) => generatePath(`${x}/part/${id}/sales`),
    partSupplier: (itemId: string, id: string) =>
      generatePath(`${x}/part/${itemId}/purchasing/${id}`),
    parts: `${x}/items/parts`,
    payables: `${x}/invoicing/payables`,
    payablesAdjust: `${x}/invoicing/payables/adjust`,
    payment: (id: string) => generatePath(`${x}/payments/${id}`),
    paymentApplicationsSet: (id: string) =>
      generatePath(`${x}/payments/${id}/applications/set`),
    paymentCreditsSet: (id: string) =>
      generatePath(`${x}/payments/${id}/credits/set`),
    paymentDelete: (id: string) => generatePath(`${x}/payments/${id}/delete`),
    paymentNew: `${x}/payments/new`,
    paymentPost: (id: string) => generatePath(`${x}/payments/${id}/post`),
    paymentRequestAction: `${x}/payment-request`,
    paymentRequests: `${x}/invoicing/payment-requests`,
    payments: `${x}/invoicing/payments`,
    paymentTerm: (id: string) =>
      generatePath(`${x}/accounting/payment-terms/${id}`),
    paymentTerms: `${x}/accounting/payment-terms`,
    paymentVoid: (id: string) => generatePath(`${x}/payments/${id}/void`),
    payrollTotals: `${x}/people/payroll-totals`,
    people: `${x}/people/employee`,
    peopleSettings: `${x}/settings/people`,
    peopleTimecard: `${x}/people/timecard`,
    person: (id: string) => generatePath(`${x}/person/${id}`),
    personAbilities: (id: string) =>
      generatePath(`${x}/person/${id}/abilities`),
    personAttributeCategory: (personId: string, categoryId: string) =>
      generatePath(`${x}/person/${personId}/attributes/${categoryId}`),
    personDetails: (id: string) => generatePath(`${x}/person/${id}/details`),
    personJob: (id: string) => generatePath(`${x}/person/${id}/job`),
    personTimecard: (id: string) => generatePath(`${x}/person/${id}/timecard`),
    pickingList: (id: string) => generatePath(`${x}/picking-list/${id}`),
    pickingListDelete: (id: string) =>
      generatePath(`${x}/picking-list/${id}/delete`),
    pickingListDetails: (id: string) =>
      generatePath(`${x}/picking-list/${id}/details`),
    pickingListLine: (pickingListId: string, lineId: string) =>
      generatePath(`${x}/picking-list/${pickingListId}/details/${lineId}`),
    pickingListLineQuantity: (id: string) =>
      generatePath(`${x}/picking-list/${id}/line/quantity`),
    pickingListStatus: (id: string) =>
      generatePath(`${x}/picking-list/${id}/status`),
    pickingLists: `${x}/inventory/picking-lists`,
    pickingListsTable: `${x}/inventory/picking-lists`,
    pickingListTracked: (pickingListId: string, lineId: string) =>
      generatePath(`${x}/picking-list/${pickingListId}/tracked/${lineId}`),
    pickingSchedule: `${x}/picking-list/schedule`,
    planningGroup: (id: string) =>
      generatePath(`${x}/projects/planning-groups/${id}`),
    planningGroups: `${x}/projects/planning-groups`,
    planningRun: (id: string) =>
      generatePath(`${x}/production/planning-runs/${id}`),
    planningRuns: `${x}/production/planning-runs`,
    planningSettings: `${x}/settings/planning`,
    postJournalEntry: (id: string) =>
      generatePath(`${x}/journal-entry/${id}/post`),
    postRevenueRecognitionRun: (id: string) =>
      generatePath(`${x}/revenue-recognition-run/${id}/post`),
    priceOverride: (id: string) => generatePath(`${x}/sales/price-list/${id}`),
    pricing: "https://carbon.ms/pricing",
    pricingRule: (id: string) => generatePath(`${x}/sales/pricing-rules/${id}`),
    printingSettings: `${x}/settings/printing`,
    printingSettingsJobs: `${x}/settings/printing/jobs`,
    priorityBatchingUpdate: `${x}/priority/batching/update`,
    priorityDates: `${x}/priority/dates`,
    priorityDatesUpdate: `${x}/priority/dates/update`,
    priorityOperation: `${x}/priority/operations`,
    priorityOperationUpdate: `${x}/priority/operations/update`,
    priorityPeople: `${x}/priority/people`,
    priorityPeopleUpdate: `${x}/priority/people/update`,
    procedure: (id: string) => generatePath(`${x}/procedure/${id}`),
    procedureParameter: (id: string, parameterId: string) =>
      generatePath(`${x}/procedure/${id}/parameters/${parameterId}`),
    procedureStep: (id: string, attributeId: string) =>
      generatePath(`${x}/procedure/${id}/steps/${attributeId}`),
    procedureStepOrder: (id: string) =>
      generatePath(`${x}/procedure/${id}/steps/order`),
    procedures: `${x}/production/procedures`,
    process: (id: string) => generatePath(`${x}/resources/processes/${id}`),
    processActivate: (id: string) =>
      generatePath(`${x}/resources/processes/activate/${id}`),
    processDeactivate: (id: string) =>
      generatePath(`${x}/resources/processes/deactivate/${id}`),
    processes: `${x}/resources/processes`,
    production: `${x}/production`,
    productionPlanning: `${x}/production/planning`,
    productionPlanningItem: (itemId: string) =>
      generatePath(`${x}/production/planning/${itemId}`),
    productionReport: `${x}/reports/production`,
    productionReportCsv: `${x}/reports/production.csv`,
    productionReportExcel: `${x}/reports/production.xlsx`,
    productionSettings: `${x}/settings/production`,
    profile: `${x}/account/profile`,
    project: (id: string) => generatePath(`${x}/project/${id}`),
    projectBaselineCompare: (id: string, from: string, to = "current") =>
      `${generatePath(`${x}/project/${id}/baselines/compare`)}?${new URLSearchParams({ from, to })}`,
    projectBaselines: (id: string) =>
      generatePath(`${x}/project/${id}/baselines`),
    projectBilling: (projectId: string) =>
      generatePath(`${x}/project/${projectId}/billing`),
    projectChangeRequest: (id: string, crId: string) =>
      generatePath(`${x}/project/${id}/change-requests/${crId}`),
    projectChangeRequestComments: (id: string, crId: string) =>
      generatePath(`${x}/project/${id}/change-requests/${crId}/comments`),
    projectChangeRequestStatus: (id: string, crId: string) =>
      generatePath(`${x}/project/${id}/change-requests/${crId}/status`),
    projectChangeRequests: (id: string) =>
      generatePath(`${x}/project/${id}/change-requests`),
    projectChangeRequestViewed: (id: string, crId: string) =>
      generatePath(`${x}/project/${id}/change-requests/${crId}/viewed`),
    projectContracts: `${x}/sales/project-contracts`,
    projectCosts: (id: string) => generatePath(`${x}/project/${id}/costs`),
    projectCostsElement: (id: string, elementId: string) =>
      generatePath(`${x}/project/${id}/costs/${elementId}`),
    projectDetails: (id: string) => generatePath(`${x}/project/${id}/details`),
    projectElement: (id: string, elementId: string) =>
      generatePath(`${x}/project/${id}/element/${elementId}`),
    projectElementComments: (id: string, elementId: string) =>
      generatePath(`${x}/project/${id}/elements/${elementId}/comments`),
    projectElementCreateJob: (id: string, elementId: string) =>
      generatePath(`${x}/project/${id}/elements/${elementId}/create-job`),
    projectElementCreatePurchaseOrderLine: (id: string, elementId: string) =>
      generatePath(`${x}/project/${id}/elements/${elementId}/create-po-line`),
    projectElementLinks: (id: string) =>
      generatePath(`${x}/project/${id}/elements/links`),
    projectElementMove: (id: string) =>
      generatePath(`${x}/project/${id}/elements/move`),
    projectElementPlan: (id: string, elementId: string) =>
      generatePath(`${x}/project/${id}/elements/${elementId}/plan`),
    projectElements: (id: string) =>
      generatePath(`${x}/project/${id}/elements`),
    projectElementsBuild: (id: string) =>
      generatePath(`${x}/project/${id}/elements/build`),
    projectElementUpdate: (id: string) =>
      generatePath(`${x}/project/${id}/elements/update`),
    projectExpense: `${x}/projects/expense`,
    projectIssue: `${x}/projects/issue`,
    projectLogTime: `${x}/projects/log-time`,
    projectMilestones: (id: string) =>
      generatePath(`${x}/project/${id}/milestones`),
    projectPegging: (id: string) => generatePath(`${x}/project/${id}/pegging`),
    projectPeggingManual: (id: string) =>
      generatePath(`${x}/project/${id}/pegging/manual`),
    projectPlaceInService: (id: string) =>
      generatePath(`${x}/project/${id}/place-in-service`),
    projectReport: (reportKey: string) =>
      generatePath(`${x}/projects/reports/${reportKey}`),
    projectReports: `${x}/projects/reports`,
    projectSettings: (id: string) =>
      generatePath(`${x}/project/${id}/settings`),
    projectStatus: (id: string) => generatePath(`${x}/project/${id}/status`),
    projectStock: (id: string) => generatePath(`${x}/project/${id}/stock`),
    projectStockTransfer: (id: string) =>
      generatePath(`${x}/project-stock-transfer/${id}`),
    projectStockTransferLines: (id: string) =>
      generatePath(`${x}/project-stock-transfer/${id}/lines`),
    projectStockTransferStatus: (id: string) =>
      generatePath(`${x}/project-stock-transfer/${id}/status`),
    projectStockTransfers: `${x}/projects/transfers`,
    projectStopWork: (id: string) =>
      generatePath(`${x}/project/${id}/stop-work`),
    projects: `${x}/projects`,
    projectsBilling: `${x}/projects/billing`,
    projectsBillingUpdate: `${x}/projects/billing/update`,
    projectsSettings: `${x}/settings/projects`,
    projectTemplate: (id: string) =>
      generatePath(`${x}/project/${id}/template`),
    projectTime: (id: string) => generatePath(`${x}/project/${id}/time`),
    projectTimesheetApprovals: `${x}/projects/approvals`,
    projectWbsImport: (id: string) =>
      generatePath(`${x}/project/${id}/wbs/import`),
    projectWbsPin: (id: string) => generatePath(`${x}/project/${id}/wbs/pin`),
    projectWbsRenumber: (id: string) =>
      generatePath(`${x}/project/${id}/wbs/renumber`),
    purchaseInvoice: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}`),
    purchaseInvoiceDelivery: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/delivery`),
    purchaseInvoiceDetails: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/details`),
    purchaseInvoiceExchangeRate: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/exchange-rate`),
    purchaseInvoiceLine: (invoiceId: string, id: string) =>
      generatePath(`${x}/purchase-invoice/${invoiceId}/${id}/details`),
    purchaseInvoiceLineAccount: (invoiceId: string, id: string) =>
      generatePath(`${x}/purchase-invoice/${invoiceId}/${id}/account`),
    purchaseInvoiceLineOrder: (invoiceId: string) =>
      generatePath(`${x}/purchase-invoice/${invoiceId}/line-order`),
    purchaseInvoicePost: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/post`),
    purchaseInvoicePostToLedger: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/post-to-ledger`),
    purchaseInvoicePostingDate: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/posting-date`),
    purchaseInvoiceRampBill: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/ramp-bill`),
    purchaseInvoiceRampBillUnlink: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/ramp-bill-unlink`),
    purchaseInvoiceRoot: `${x}/purchase-invoice`,
    purchaseInvoiceRounding: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/rounding`),
    purchaseInvoiceVoid: (id: string) =>
      generatePath(`${x}/purchase-invoice/${id}/void`),
    purchaseOrder: (id: string) => generatePath(`${x}/purchase-order/${id}`),
    purchaseOrderDelivery: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/delivery`),
    purchaseOrderDetails: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/details`),
    purchaseOrderDuplicate: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/duplicate`),
    purchaseOrderExchangeRate: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/exchange-rate`),
    purchaseOrderExternalDocuments: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/external`),
    purchaseOrderFavorite: `${x}/purchasing/orders/favorite`,
    purchaseOrderFinalize: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/finalize`),
    purchaseOrderForceDelete: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/force-delete`),
    purchaseOrderLine: (orderId: string, id: string) =>
      generatePath(`${x}/purchase-order/${orderId}/${id}/details`),
    purchaseOrderLineDate: (orderId: string, id: string) =>
      generatePath(`${x}/purchase-order/${orderId}/${id}/date`),
    purchaseOrderLineOrder: (orderId: string) =>
      generatePath(`${x}/purchase-order/${orderId}/line-order`),
    purchaseOrderLineReceiving: (orderId: string, id: string) =>
      generatePath(`${x}/purchase-order/${orderId}/${id}/receiving`),
    purchaseOrderMoveLines: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/move-lines`),
    purchaseOrderPayment: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/payment`),
    purchaseOrderReprice: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/reprice`),
    purchaseOrderRoot: `${x}/purchase-order`,
    purchaseOrderStatus: (id: string) =>
      generatePath(`${x}/purchase-order/${id}/status`),
    purchaseOrders: `${x}/purchasing/orders`,
    purchaseRequisitions: `${x}/purchasing/requisitions`,
    myPurchaseRequisitions: `${x}/purchase-requisitions`,
    newPurchaseRequisition: `${x}/purchase-requisitions/new`,
    purchaseReturnOrder: (id: string) =>
      generatePath(`${x}/purchase-return-order/${id}`),
    purchaseReturnOrderConfirm: (id: string) =>
      generatePath(`${x}/purchase-return-order/${id}/confirm`),
    purchaseReturnOrderCredit: (id: string) =>
      generatePath(`${x}/purchase-return-order/${id}/credit`),
    purchaseReturnOrderDetails: (id: string) =>
      generatePath(`${x}/purchase-return-order/${id}/details`),
    purchaseReturnOrderLine: (orderId: string, lineId: string) =>
      generatePath(`${x}/purchase-return-order/${orderId}/${lineId}/details`),
    purchaseReturnOrderLineReceiving: (orderId: string, lineId: string) =>
      generatePath(`${x}/purchase-return-order/${orderId}/${lineId}/receiving`),
    purchaseReturnOrderReplacement: (id: string) =>
      generatePath(`${x}/purchase-return-order/${id}/replacement`),
    purchaseReturnOrderReturnableLines: `${x}/purchase-return-order/returnable-lines`,
    purchaseReturnOrderStatus: (id: string) =>
      generatePath(`${x}/purchase-return-order/${id}/status`),
    purchaseReturnOrders: `${x}/purchasing/supplier-returns`,
    purchaseReturnOrderUpdate: `${x}/purchase-return-order/update`,
    purchasesReport: `${x}/reports/purchases`,
    purchasing: `${x}/purchasing`,
    purchasingPlanning: `${x}/purchasing/planning`,
    purchasingPlanningRun: (id: string) =>
      generatePath(`${x}/purchasing/planning-runs/${id}`),
    purchasingPlanningRuns: `${x}/purchasing/planning-runs`,

    // Purchasing RFQ paths
    purchasingRfq: (id: string) => generatePath(`${x}/purchasing-rfq/${id}`),
    purchasingRfqCompare: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/compare`),
    purchasingRfqDetails: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/details`),
    purchasingRfqFavorite: `${x}/purchasing/rfqs/favorite`,
    purchasingRfqFinalize: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/finalize`),
    purchasingRfqLine: (id: string, lineId: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/${lineId}/details`),
    purchasingRfqLineOrder: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/line-order`),
    purchasingRfqPreview: (id: string) =>
      generatePath(`/share/purchasing-rfq/${id}`),
    purchasingRfqRoot: `${x}/purchasing-rfq`,
    purchasingRfqStatus: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/status`),
    purchasingRfqSuppliers: (id: string) =>
      generatePath(`${x}/purchasing-rfq/${id}/suppliers`),
    purchasingRfqs: `${x}/purchasing/rfqs`,
    purchasingSettings: `${x}/settings/purchasing`,
    quality: `${x}/quality`,
    qualityActions: `${x}/quality/actions`,
    qualityDocument: (id: string) =>
      generatePath(`${x}/quality-document/${id}`),
    qualityDocuments: `${x}/quality/documents`,
    qualitySettings: `${x}/settings/quality`,
    quote: (id: string) => generatePath(`${x}/quote/${id}`),
    quoteAssembly: (quoteId: string, lineId: string, assemblyId: string) =>
      generatePath(
        `${x}/quote/${quoteId}/lines/${lineId}/assembly/${assemblyId}`
      ),
    quoteDetails: (id: string) => generatePath(`${x}/quote/${id}/details`),
    quoteDrag: (id: string) => generatePath(`${x}/quote/${id}/drag`),
    quoteDuplicate: (id: string) => generatePath(`${x}/quote/${id}/duplicate`),
    quoteExchangeRate: (id: string) =>
      generatePath(`${x}/quote/${id}/exchange-rate`),
    quoteExternalDocuments: (id: string) =>
      generatePath(`${x}/quote/${id}/external`),
    quoteFavorite: `${x}/sales/quotes/favorite`,
    quoteFinalize: (id: string) => generatePath(`${x}/quote/${id}/finalize`),
    quoteInternalDocuments: (id: string) =>
      generatePath(`${x}/quote/${id}/internal`),
    quoteLine: (quoteId: string, id: string) =>
      generatePath(`${x}/quote/${quoteId}/${id}/details`),
    quoteLineConfigure: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/${quoteId}/${lineId}/configure`),
    quoteLineLeadTime: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/${quoteId}/${lineId}/lead-time`),
    quoteLineMakeMethod: (
      quoteId: string,
      lineId: string,
      makeMethodId: string
    ) => generatePath(`${x}/quote/${quoteId}/${lineId}/make/${makeMethodId}`),
    quoteLineMethod: (quoteId: string, quoteLineId: string, methodId: string) =>
      generatePath(`${x}/quote/${quoteId}/${quoteLineId}/method/${methodId}`),
    quoteLineOrder: (quoteId: string) =>
      generatePath(`${x}/quote/${quoteId}/line-order`),
    quoteLinePriceTrace: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/${quoteId}/${lineId}/price-trace`),
    quoteLineRecalculatePrice: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/${quoteId}/${lineId}/recalculate-price`),
    quoteLineUpdatePrecision: (quoteId: string, lineId: string) =>
      generatePath(`${x}/quote/${quoteId}/${lineId}/update-precision`),
    quoteMaterial: (quoteId: string, lineId: string, id: string) =>
      generatePath(`${x}/quote/methods/${quoteId}/${lineId}/material/${id}`),
    quoteMaterialsOrder: `${x}/quote/methods/material/order`,
    quoteMethodGet: `${x}/quote/methods/get`,
    quoteMethodSave: `${x}/quote/methods/save`,
    quoteOperation: (quoteId: string, lineId: string, id: string) =>
      generatePath(`${x}/quote/methods/${quoteId}/${lineId}/operation/${id}`),
    quoteOperationParameter: (id: string) =>
      generatePath(`${x}/quote/methods/operation/parameter/${id}`),
    quoteOperationStep: (id: string) =>
      generatePath(`${x}/quote/methods/operation/step/${id}`),
    quoteOperationStepOrder: (operationId: string) =>
      generatePath(`${x}/quote/methods/operation/${operationId}/step/order`),
    quoteOperationsDelete: `${x}/quote/methods/operation/delete`,
    quoteOperationsOrder: `${x}/quote/methods/operation/order`,
    quoteOperationTool: (id: string) =>
      generatePath(`${x}/quote/methods/operation/tool/${id}`),
    quotePayment: (id: string) => generatePath(`${x}/quote/${id}/payment`),
    quoteShipment: (id: string) => generatePath(`${x}/quote/${id}/shipment`),
    quoteStatus: (id: string) => generatePath(`${x}/quote/${id}/status`),
    quotes: `${x}/sales/quotes`,
    recalculateDepreciationRun: (id: string) =>
      generatePath(`${x}/depreciation-run/${id}/recalculate`),
    recalculateRevenueRecognitionRun: (id: string) =>
      generatePath(`${x}/revenue-recognition-run/${id}/recalculate`),
    receipt: (id: string) => generatePath(`${x}/receipt/${id}`),
    receiptDetails: (id: string) => generatePath(`${x}/receipt/${id}/details`),
    receiptFixedAssetLineUpdate: `${x}/receipt/fixed-asset-lines/update`,
    receiptInvoice: (id: string) => generatePath(`${x}/receipt/${id}/invoice`),
    receiptLineDelete: (id: string) =>
      generatePath(`${x}/receipt/lines/${id}/delete`),
    receiptLineSplit: `${x}/receipt/lines/split`,
    receiptLines: (id: string) => generatePath(`${x}/receipt/${id}/lines`),
    receiptLinesReturnEntities: `${x}/receipt/lines/return-entities`,
    receiptLinesTracking: (id: string) =>
      generatePath(`${x}/receipt/lines/tracking`),
    receiptPost: (id: string) => generatePath(`${x}/receipt/${id}/post`),
    receiptSerialImport: (id: string) =>
      generatePath(`${x}/receipt/${id}/import-serials`),
    receiptPutAway: (id: string) => generatePath(`${x}/receipt/${id}/put-away`),
    receiptRoot: `${x}/receipt`,
    receipts: `${x}/inventory/receipts`,
    receiptVoid: (id: string) => generatePath(`${x}/receipt/${id}/void`),
    receivables: `${x}/invoicing/receivables`,
    receivablesAdjust: `${x}/invoicing/receivables/adjust`,
    refreshSession: "/refresh-session",
    // Reimbursements — employee expense payables imported from a spend tool.
    // The list lives under invoicing (it is an AP nav entry); the document is a
    // full page of its own, because the coding-line editor does not fit the
    // Drawer detail convention.
    reimbursement: (id: string) => generatePath(`${x}/reimbursements/${id}`),
    reimbursementEdit: (id: string) =>
      generatePath(`${x}/reimbursements/${id}/edit`),
    reimbursementPay: (id: string) =>
      generatePath(`${x}/reimbursements/${id}/pay`),
    reimbursementPost: (id: string) =>
      generatePath(`${x}/reimbursements/${id}/post`),
    reimbursements: `${x}/invoicing/reimbursements`,
    reimbursementVoid: (id: string) =>
      generatePath(`${x}/reimbursements/${id}/void`),
    releaseOperationBatches: `${x}/production/batches/release`,
    rentalAgreement: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}`),
    rentalAgreementActivate: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/activate`),
    rentalAgreementContacts: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/contacts`),
    rentalAgreementDetails: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/details`),
    rentalAgreementInvoice: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/invoice`),
    rentalAgreementLine: (id: string, lineId: string) =>
      generatePath(`${x}/rental-agreement/${id}/${lineId}/details`),
    rentalAgreementLineClassification: (id: string, lineId: string) =>
      generatePath(`${x}/rental-agreement/${id}/${lineId}/classification`),
    rentalAgreementLineDeliver: (id: string, lineId: string) =>
      generatePath(`${x}/rental-agreement/${id}/${lineId}/deliver`),
    rentalAgreementLineRelease: (id: string, lineId: string) =>
      generatePath(`${x}/rental-agreement/${id}/${lineId}/release`),
    rentalAgreementLineReturn: (id: string, lineId: string) =>
      generatePath(`${x}/rental-agreement/${id}/${lineId}/return`),
    rentalAgreementLineSell: (id: string, lineId: string) =>
      generatePath(`${x}/rental-agreement/${id}/${lineId}/sell`),
    rentalAgreementLinesAdd: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/lines/add`),
    rentalAgreementLineUpdate: (id: string, lineId: string) =>
      generatePath(`${x}/rental-agreement/${id}/${lineId}/update`),
    rentalAgreementSetup: (
      id: string,
      step: "details" | "units" | "billing" | "accounting" | "review"
    ) => generatePath(`${x}/rental-agreement/${id}/setup/${step}`),
    rentalAgreementStatus: (id: string) =>
      generatePath(`${x}/rental-agreement/${id}/status`),
    rentalAgreements: `${x}/sales/rental-agreements`,
    rentalAgreementUpdate: `${x}/rental-agreement/update`,
    rentalUtilization: `${x}/reports/rental-utilization`,
    repeatDepreciationRun: (id: string) =>
      generatePath(`${x}/depreciation-run/${id}/repeat`),
    repeatRevenueRecognitionRun: (id: string) =>
      generatePath(`${x}/revenue-recognition-run/${id}/repeat`),
    reports: `${x}/accounting/reports`,
    requestQuote: `${x}/purchasing-rfq/request-quote`,
    requiredAction: (id: string) =>
      generatePath(`${x}/quality/required-actions/${id}`),
    requiredActions: `${x}/quality/required-actions`,
    resendInvite: `${x}/users/resend-invite`,
    resources: `${x}/resources`,
    resourcesSettings: `${x}/settings/resources`,
    returnReason: (id: string) =>
      generatePath(`${x}/sales/return-reasons/${id}`),
    returnReasons: `${x}/sales/return-reasons`,
    revenueRecognitionRun: (id: string) =>
      generatePath(`${x}/revenue-recognition-run/${id}`),
    revenueRecognitionRuns: `${x}/accounting/revenue-recognition-runs`,
    revenueWaterfall: `${x}/reports/revenue-waterfall`,
    reverseDepreciationRun: (id: string) =>
      generatePath(`${x}/depreciation-run/${id}/reverse`),
    reverseJournalEntry: (id: string) =>
      generatePath(`${x}/journal-entry/${id}/reverse`),
    reverseRevenueRecognitionRun: (id: string) =>
      generatePath(`${x}/revenue-recognition-run/${id}/reverse`),
    revision: (id: string) => generatePath(`${x}/items/revisions/${id}`),
    revokeInvite: `${x}/users/revoke-invite`,
    risk: (id: string) => generatePath(`${x}/quality/risks/${id}`),
    risks: `${x}/quality/risks`,
    root: "/",
    routings: `${x}/items/routing`,
    sales: `${x}/sales`,
    salesDetailReport: `${x}/reports/sales-detail`,
    salesDetailReportCsv: `${x}/reports/sales-detail.csv`,
    salesDetailReportExcel: `${x}/reports/sales-detail.xlsx`,
    salesInvoice: (id: string) => generatePath(`${x}/sales-invoice/${id}`),
    salesInvoiceDetails: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/details`),
    salesInvoiceExchangeRate: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/exchange-rate`),
    salesInvoiceLine: (id: string, lineId: string) =>
      generatePath(`${x}/sales-invoice/${id}/${lineId}/details`),
    salesInvoiceLineAccount: (id: string, lineId: string) =>
      generatePath(`${x}/sales-invoice/${id}/${lineId}/account`),
    salesInvoiceLineOrder: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/line-order`),
    salesInvoicePost: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/post`),
    salesInvoiceRecalculateTaxes: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/recalculate-taxes`),
    salesInvoiceSend: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/send`),
    salesInvoiceShipment: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/shipment`),
    salesInvoiceVoid: (id: string) =>
      generatePath(`${x}/sales-invoice/${id}/void`),
    salesOrder: (id: string) => generatePath(`${x}/sales-order/${id}`),
    salesOrderCancelPreview: (id: string) =>
      generatePath(`${x}/sales-order/${id}/cancel-preview`),
    salesOrderConfirm: (id: string) =>
      generatePath(`${x}/sales-order/${id}/confirm`),
    salesOrderContract: (orderId: string) =>
      generatePath(`${x}/sales-order/${orderId}/contract`),
    salesOrderDetails: (id: string) =>
      generatePath(`${x}/sales-order/${id}/details`),
    salesOrderExchangeRate: (id: string) =>
      generatePath(`${x}/sales-order/${id}/exchange-rate`),
    salesOrderExternalDocuments: (id: string) =>
      generatePath(`${x}/sales-order/${id}/external`),
    salesOrderFavorite: `${x}/sales-order/orders/favorite`,
    salesOrderInternalDocuments: (id: string) =>
      generatePath(`${x}/sales-order/${id}/internal`),
    salesOrderLine: (orderId: string, id: string) =>
      generatePath(`${x}/sales-order/${orderId}/${id}/details`),
    salesOrderLineOrder: (orderId: string) =>
      generatePath(`${x}/sales-order/${orderId}/line-order`),
    salesOrderLinesToJobs: (orderId: string) =>
      generatePath(`${x}/sales-order/${orderId}/lines/jobs`),
    salesOrderLineToJob: (orderId: string, lineId: string) =>
      generatePath(`${x}/sales-order/${orderId}/${lineId}/job`),
    salesOrderPayment: (id: string) =>
      generatePath(`${x}/sales-order/${id}/payment`),
    salesOrderRecalculateTaxes: (id: string) =>
      generatePath(`${x}/sales-order/${id}/recalculate-taxes`),
    salesOrderRelease: (id: string) =>
      generatePath(`${x}/sales-order/${id}/release`),
    salesOrderShipment: (id: string) =>
      generatePath(`${x}/sales-order/${id}/shipment`),
    salesOrderStatus: (id: string) =>
      generatePath(`${x}/sales-order/${id}/status`),
    salesOrders: `${x}/sales/orders`,
    salesPriceList: `${x}/sales/price-list`,
    salesPricingRules: `${x}/sales/pricing-rules`,
    salesReturnOrder: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}`),
    salesReturnOrderConfirm: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}/confirm`),
    salesReturnOrderCredit: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}/credit`),
    salesReturnOrderDetails: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}/details`),
    salesReturnOrderFromAssets: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}/from-assets`),
    salesReturnOrderLine: (orderId: string, lineId: string) =>
      generatePath(`${x}/sales-return-order/${orderId}/${lineId}/details`),
    salesReturnOrderLineDisposition: (orderId: string, lineId: string) =>
      generatePath(`${x}/sales-return-order/${orderId}/${lineId}/disposition`),
    salesReturnOrderLineIssue: (orderId: string, lineId: string) =>
      generatePath(`${x}/sales-return-order/${orderId}/${lineId}/issue`),
    salesReturnOrderLineNextStep: (orderId: string, lineId: string) =>
      generatePath(`${x}/sales-return-order/${orderId}/${lineId}/next-step`),
    salesReturnOrderLineReceiving: (orderId: string, lineId: string) =>
      generatePath(`${x}/sales-return-order/${orderId}/${lineId}/receiving`),
    salesReturnOrderReplacement: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}/replacement`),
    salesReturnOrderReturnableLines: `${x}/sales-return-order/returnable-lines`,
    salesReturnOrderStatus: (id: string) =>
      generatePath(`${x}/sales-return-order/${id}/status`),
    salesReturnOrders: `${x}/sales/rmas`,
    salesReturnOrderUpdate: `${x}/sales-return-order/update`,
    salesRfq: (id: string) => generatePath(`${x}/sales-rfq/${id}`),
    salesRfqConvert: (id: string) =>
      generatePath(`${x}/sales-rfq/${id}/convert`),
    salesRfqDetails: (id: string) =>
      generatePath(`${x}/sales-rfq/${id}/details`),
    salesRfqDrag: (id: string) => generatePath(`${x}/sales-rfq/${id}/drag`),
    salesRfqFavorite: `${x}/sales/rfqs/favorite`,
    salesRfqLine: (id: string, lineId: string) =>
      generatePath(`${x}/sales-rfq/${id}/${lineId}/details`),
    salesRfqLineOrder: (id: string) =>
      generatePath(`${x}/sales-rfq/${id}/line-order`),
    salesRfqRoot: `${x}/sales-rfq`,
    salesRfqStatus: (id: string) => generatePath(`${x}/sales-rfq/${id}/status`),
    salesRfqs: `${x}/sales/rfqs`,
    salesRule: (id: string) => generatePath(`${x}/sales/sales-rules/${id}`),
    salesRuleAssign: (itemId: string) =>
      generatePath(`${x}/sales/sales-rules/assign/${itemId}`),
    salesRules: `${x}/sales/sales-rules`,
    salesRuleUnassign: (itemId: string, ruleId: string) =>
      generatePath(`${x}/sales/sales-rules/unassign/${itemId}/${ruleId}`),
    salesSettings: `${x}/settings/sales`,
    saveInspectionDocument: (id: string) =>
      generatePath(`${x}/inspection-document/${id}/save`),

    saveViewOrder: `${x}/shared/view/order`,

    saveViews: `${x}/shared/views`,
    scheduleForecast: `${x}/scheduling/forecast`,
    scheduleOutbound: `${x}/scheduling/outbound`,
    pauseReason: (id: string) =>
      generatePath(`${x}/production/pause-reasons/${id}`),
    pauseReasons: `${x}/production/pause-reasons`,
    scrapApprovals: `${x}/production/scrap-approvals`,
    scrapReason: (id: string) =>
      generatePath(`${x}/production/scrap-reasons/${id}`),
    scrapReasons: `${x}/production/scrap-reasons`,
    security: `${x}/settings/security`,
    selectCompany,
    sequences: `${x}/settings/sequences`,
    serialNumber: (id: string) =>
      generatePath(`${x}/inventory/serial-numbers/${id}`),
    serialNumberSequence: (id: string) =>
      generatePath(`${x}/settings/serial-numbers/${id}`),
    serialNumberSequences: `${x}/settings/serial-numbers`,
    serialNumbers: `${x}/inventory/serial-numbers`,
    service: (id: string) => generatePath(`${x}/service/${id}`),
    serviceCosting: (id: string) => generatePath(`${x}/service/${id}/costing`),
    serviceDetails: (id: string) => `${x}/service/${id}/details`,
    serviceJob: (id: string) => generatePath(`${x}/service-job/${id}`),
    serviceJobComplete: (id: string) =>
      generatePath(`${x}/service-job/${id}/complete`),
    serviceJobCoverage: (id: string) =>
      generatePath(`${x}/service-job/${id}/coverage`),
    serviceJobEstimateLine: (jobId: string, lineId: string) =>
      generatePath(`${x}/service-job/${jobId}/estimate/${lineId}`),
    serviceJobEstimateReopen: (id: string) =>
      generatePath(`${x}/service-job/${id}/estimate/reopen`),
    serviceJobEstimateResponse: (id: string) =>
      generatePath(`${x}/service-job/${id}/estimate/response`),
    serviceJobEstimateSend: (id: string) =>
      generatePath(`${x}/service-job/${id}/estimate/send`),
    serviceJobInvoice: (id: string) =>
      generatePath(`${x}/service-job/${id}/invoice`),
    serviceJobItem: (jobId: string, itemId: string) =>
      generatePath(`${x}/service-job/${jobId}/item/${itemId}`),
    serviceJobReopen: (id: string) =>
      generatePath(`${x}/service-job/${id}/reopen`),
    serviceJobStatus: (id: string) =>
      generatePath(`${x}/service-job/${id}/status`),
    serviceJobStopClock: (id: string) =>
      generatePath(`${x}/service-job/${id}/stop-clock`),
    serviceJobs: `${x}/service-jobs`,
    serviceJobTime: (jobId: string, timeId: string) =>
      generatePath(`${x}/service-job/${jobId}/time/${timeId}`),
    serviceJobUpdate: `${x}/service-job/update`,
    serviceMake: (id: string, makeMethodId: string) =>
      generatePath(`${x}/service/${id}/make/${makeMethodId}`),
    servicePurchasing: (id: string) =>
      generatePath(`${x}/service/${id}/purchasing`),
    serviceQuality: (id: string) => generatePath(`${x}/service/${id}/quality`),
    serviceRoot: `${x}/service`,
    serviceSales: (id: string) => generatePath(`${x}/service/${id}/sales`),
    serviceSchedule: `${x}/service-jobs/schedule`,
    serviceScheduleUpdate: `${x}/service-jobs/schedule/update`,
    serviceSettings: `${x}/settings/service`,
    serviceSupplier: (serviceId: string, id: string) =>
      generatePath(`${x}/service/${serviceId}/purchasing/${id}`),
    services: `${x}/items/services`,
    settings: `${x}/settings`,
    shift: (id: string) => generatePath(`${x}/people/shifts/${id}`),
    shifts: `${x}/people/shifts`,
    shipment: (id: string) => generatePath(`${x}/shipment/${id}`),
    shipmentDetails: (id: string) =>
      generatePath(`${x}/shipment/${id}/details`),
    shipmentFixedAssetLineUpdate: `${x}/shipment/fixed-asset-lines/update`,
    shipmentLineDelete: (id: string) =>
      generatePath(`${x}/shipment/lines/${id}/delete`),
    shipmentLineSplit: `${x}/shipment/lines/split`,
    shipmentLinesTracking: (id: string) =>
      generatePath(`${x}/shipment/lines/tracking`),
    shipmentPost: (id: string) => generatePath(`${x}/shipment/${id}/post`),
    shipments: `${x}/inventory/shipments`,
    shipmentVoid: (id: string) => generatePath(`${x}/shipment/${id}/void`),
    shippingMethod: (id: string) =>
      generatePath(`${x}/inventory/shipping-methods/${id}`),
    shippingMethods: `${x}/inventory/shipping-methods`,
    splitIssueItem: `${x}/issue/item/split`,
    sso: `${x}/settings/sso`,
    stockMovementCorrect: (id: string) =>
      generatePath(`${x}/inventory/stock-movements/${id}/correct`),
    stockMovements: `${x}/inventory/stock-movements`,
    stockTransfer: (id: string) => generatePath(`${x}/stock-transfer/${id}`),
    stockTransferComplete: (id: string) =>
      generatePath(`${x}/stock-transfer/${id}/complete`),
    stockTransferLine: (id: string, lineId: string) =>
      generatePath(`${x}/stock-transfer/${id}/line/${lineId}`),
    stockTransferLineQuantity: (id: string) =>
      generatePath(`${x}/stock-transfer/${id}/line/quantity`),
    stockTransferPickAll: (id: string) =>
      generatePath(`${x}/stock-transfer/${id}/pick-all`),
    stockTransferScan: (id: string, lineId: string) =>
      generatePath(`${x}/stock-transfer/${id}/scan/${lineId}`),
    stockTransferStatus: (id: string) =>
      generatePath(`${x}/stock-transfer/${id}/status`),
    stockTransfers: `${x}/inventory/stock-transfers`,
    storageRule: (id: string) =>
      generatePath(`${x}/inventory/storage-rules/${id}`),
    storageRuleAssignItem: (itemId: string) =>
      generatePath(`${x}/items/rules/assign/${itemId}`),
    storageRuleAssignWorkCenter: (id: string) =>
      generatePath(`${x}/resources/work-centers/rules/assign/${id}`),
    storageRules: `${x}/inventory/storage-rules`,
    storageRuleUnassignItem: (itemId: string, ruleId: string) =>
      generatePath(`${x}/items/rules/unassign/${itemId}/${ruleId}`),
    storageRuleUnassignWorkCenter: (id: string, ruleId: string) =>
      generatePath(
        `${x}/resources/work-centers/rules/unassign/${id}/${ruleId}`
      ),
    storageType: (id: string) =>
      generatePath(`${x}/inventory/storage-types/${id}`),
    storageTypes: `${x}/inventory/storage-types`,
    storageUnit: (id: string) =>
      generatePath(`${x}/inventory/storage-units/${id}`),
    storageUnits: `${x}/inventory/storage-units`,
    suggestion: (id: string) =>
      generatePath(`${x}/resources/suggestions/${id}`),
    suggestions: `${x}/resources/suggestions`,
    supplier: (id: string) => generatePath(`${x}/supplier/${id}`),
    supplierAccounting: (id: string) =>
      generatePath(`${x}/supplier/${id}/accounting`),
    supplierAccounts: `${x}/users/suppliers`,
    supplierApproval: (id: string) =>
      generatePath(`${x}/supplier/${id}/approval`),
    supplierBankAccount: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/bank-accounts/${id}`),
    supplierBankAccounts: (id: string) =>
      generatePath(`${x}/supplier/${id}/bank-accounts`),
    supplierContact: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/contacts/${id}`),
    supplierContacts: (id: string) =>
      generatePath(`${x}/supplier/${id}/contacts`),
    supplierCredits: `${x}/invoicing/supplier-credits`,
    supplierDefaultAttachments: (supplierId: string) =>
      generatePath(`${x}/supplier/${supplierId}/default-attachments`),
    supplierDetails: (id: string) =>
      generatePath(`${x}/supplier/${id}/details`),
    supplierDocuments: (id: string) =>
      generatePath(`${x}/supplier/${id}/documents`),
    supplierLocation: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/locations/${id}`),
    supplierLocations: (id: string) =>
      generatePath(`${x}/supplier/${id}/locations`),
    supplierPart: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/parts/${id}`),
    supplierParts: (id: string) => generatePath(`${x}/supplier/${id}/parts`),
    supplierPayment: (id: string) =>
      generatePath(`${x}/supplier/${id}/payments`),
    supplierProcess: (supplierId: string, id: string) =>
      generatePath(`${x}/supplier/${supplierId}/processes/${id}`),
    supplierProcesses: (id: string) =>
      generatePath(`${x}/supplier/${id}/processes`),
    supplierQuote: (id: string) => generatePath(`${x}/supplier-quote/${id}`),
    supplierQuoteDetails: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/details`),
    supplierQuoteExchangeRate: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/exchange-rate`),
    supplierQuoteFavorite: `${x}/purchasing/quotes/favorite`,
    supplierQuoteFinalize: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/finalize`),
    supplierQuoteLine: (id: string, lineId: string) =>
      generatePath(`${x}/supplier-quote/${id}/${lineId}/details`),
    supplierQuoteLineOrder: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/line-order`),
    supplierQuoteSend: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/send`),
    supplierQuoteStatus: (id: string) =>
      generatePath(`${x}/supplier-quote/${id}/status`),
    supplierQuotes: `${x}/purchasing/quotes`,
    supplierRisks: (id: string) => generatePath(`${x}/supplier/${id}/risks`),
    supplierRoot: `${x}/supplier`,
    supplierShipping: (id: string) =>
      generatePath(`${x}/supplier/${id}/shipping`),
    supplierStage: (id: string) =>
      generatePath(`${x}/purchasing/supplier-stages/${id}`),
    supplierStages: `${x}/purchasing/supplier-stages`,
    suppliers: `${x}/purchasing/suppliers`,
    supplierTax: (id: string) => generatePath(`${x}/supplier/${id}/tax`),
    supplierType: (id: string) =>
      generatePath(`${x}/purchasing/supplier-types/${id}`),
    supplierTypes: `${x}/purchasing/supplier-types`,
    tableSequence: (id: string) =>
      generatePath(`${x}/settings/sequences/${id}`),
    tags: `${x}/settings/tags`,
    taxAuthorities: `${x}/accounting/tax-authorities`,
    taxAuthority: (id: string) =>
      generatePath(`${x}/accounting/tax-authorities/${id}`),
    taxCode: (id: string) => generatePath(`${x}/accounting/tax-codes/${id}`),
    taxCodes: `${x}/accounting/tax-codes`,
    taxLiability: `${x}/reports/tax-liability`,
    taxRegistration: (id: string) =>
      generatePath(`${x}/accounting/tax-registrations/${id}`),
    taxRegistrations: `${x}/accounting/tax-registrations`,
    timeAnalysis: `${x}/production/time-analysis`,
    timecard: (id: string) => generatePath(`${x}/people/timecard/${id}`),
    timecards: `${x}/timecards`,
    timeSettings: `${x}/settings/time`,
    timesheet: `${x}/timesheet`,
    timesheetCorrect: `${x}/timesheet/correct`,
    timesheetReview: `${x}/timesheet/review`,
    timesheetRevisions: (entryId: string) =>
      generatePath(`${x}/timesheet/revisions/${entryId}`),
    timesheetService: `${x}/timesheet/service`,
    timesheetSubmit: `${x}/timesheet/submit`,
    timesheetUpdate: `${x}/timesheet/update`,
    tool: (id: string) => generatePath(`${x}/tool/${id}`),
    toolCosting: (id: string) => generatePath(`${x}/tool/${id}/costing`),
    toolDetails: (id: string) => generatePath(`${x}/tool/${id}/details`),
    toolInventory: (id: string) => generatePath(`${x}/tool/${id}/inventory`),
    toolInventoryLocation: (id: string, locationId: string) =>
      generatePath(`${x}/tool/${id}/inventory?location=${locationId}`),
    toolMake: (id: string, makeMethodId: string) =>
      generatePath(`${x}/tool/${id}/make/${makeMethodId}`),
    toolPlanning: (id: string) => generatePath(`${x}/tool/${id}/planning`),
    toolPlanningLocation: (id: string, locationId: string) =>
      generatePath(`${x}/tool/${id}/planning?location=${locationId}`),
    toolPricing: (id: string) => generatePath(`${x}/tool/${id}/pricing`),
    toolPurchasing: (id: string) => generatePath(`${x}/tool/${id}/purchasing`),
    toolQuality: (id: string) => generatePath(`${x}/tool/${id}/quality`),
    toolRoot: `${x}/tool`,
    toolRules: (id: string) => generatePath(`${x}/tool/${id}/rules`),
    toolSales: (id: string) => generatePath(`${x}/tool/${id}/sales`),
    toolSupplier: (itemId: string, id: string) =>
      generatePath(`${x}/tool/${itemId}/suppliers/${id}`),
    toolSuppliers: (id: string) => generatePath(`${x}/tool/${id}/suppliers`),
    tools: `${x}/items/tools`,
    traceability: `${x}/traceability`,
    traceabilityGraph: `${x}/traceability/graph`,
    trackedEntities: `${x}/inventory/tracked-entities`,
    trackedEntityExpiry: `${x}/inventory/tracked-entity/expiry`,
    training: (id: string) => generatePath(`${x}/training/${id}`),

    trainingAssignment: (assignmentId: string) =>
      generatePath(`${x}/resources/assignments/assignment/${assignmentId}`),
    trainingAssignmentDetail: (assignmentId: string) =>
      generatePath(`${x}/resources/assignments/${assignmentId}`),
    trainingAssignments: `${x}/resources/assignments`,
    trainingQuestion: (id: string, questionId: string) =>
      generatePath(`${x}/training/${id}/questions/${questionId}`),
    trainingQuestionOrder: (id: string) =>
      generatePath(`${x}/training/${id}/questions/order`),
    trainings: `${x}/resources/training`,
    trialBalance: `${x}/reports/trial-balance`,
    trialBalanceLedger: (id: string) =>
      generatePath(`${x}/reports/trial-balance/${id}`),
    unattributedMachineTime: (id: string) =>
      generatePath(`${x}/production/machine-time/${id}`),
    unattributedMachineTimes: `${x}/production/machine-time`,
    uom: (id: string) => generatePath(`${x}/items/uom/${id}`),
    uomActive: `${x}/items/uom/active`,
    uoms: `${x}/items/uom`,
    updateAssemblyUnit: (id: string, unitId: string) =>
      generatePath(`${x}/assembly/${id}/units/${unitId}`),
    updateChangeNotice: `${x}/items/change-notice/update`,
    updateInspectionDocumentName: (id: string) =>
      generatePath(`${x}/inspection-document/${id}/update-name`),
    updateInspectionDocumentWorkInstruction: (id: string) =>
      generatePath(`${x}/inspection-document/${id}/update-work-instruction`),
    updateIssueItem: `${x}/issue/item/update`,
    userAttribute: (id: string) => generatePath(`${x}/account/${id}/attribute`),
    users: `${x}/users`,
    warehouseTransfer: (id: string) =>
      generatePath(`${x}/warehouse-transfer/${id}`),
    warehouseTransferDetails: (id: string) =>
      generatePath(`${x}/warehouse-transfer/${id}/details`),
    warehouseTransferLine: (transferId: string, lineId: string) =>
      generatePath(`${x}/warehouse-transfer/${transferId}/details/${lineId}`),
    warehouseTransferLines: (transferId: string) =>
      generatePath(`${x}/warehouse-transfer/${transferId}/lines`),
    warehouseTransferReceive: (id: string) =>
      generatePath(`${x}/warehouse-transfer/${id}/receive`),
    warehouseTransferShip: (id: string) =>
      generatePath(`${x}/warehouse-transfer/${id}/ship`),
    warehouseTransferStatus: (id: string) =>
      generatePath(`${x}/warehouse-transfer/${id}/status`),
    warehouseTransfers: `${x}/inventory/warehouse-transfers`,
    webhook: (id: string) => generatePath(`${x}/settings/webhooks/${id}`),
    webhookSigningSecret: (id: string) =>
      generatePath(`${x}/settings/webhooks/secret/${id}`),
    webhooks: `${x}/settings/webhooks`,
    workCenter: (id: string) =>
      generatePath(`${x}/resources/work-centers/${id}`),
    workCenterActivate: (id: string) =>
      generatePath(`${x}/resources/work-centers/activate/${id}`),
    workCenterDeactivate: (id: string) =>
      generatePath(`${x}/resources/work-centers/deactivate/${id}`),
    workCenters: `${x}/resources/work-centers`,
    workflow: (id: string) => generatePath(`${x}/workflow/${id}`),
    workflowCanvas: (id: string) => generatePath(`${x}/workflow/${id}/canvas`),
    workflowDelete: (id: string) => generatePath(`${x}/workflows/delete/${id}`),
    workflowNew: `${x}/workflows/new`,
    workflowPositions: (id: string) =>
      generatePath(`${x}/workflow/${id}/positions`),
    workflowPublish: (id: string) =>
      generatePath(`${x}/workflow/${id}/publish`),
    workflowRename: (id: string) => generatePath(`${x}/workflows/${id}/rename`),
    workflowRun: (id: string) => generatePath(`${x}/workflows/runs/${id}`),
    workflowRuns: `${x}/workflows/runs`,
    workflowSave: (id: string) => generatePath(`${x}/workflow/${id}/save`),
    workflows: `${x}/workflows`,
    workflowTestRun: (id: string) =>
      generatePath(`${x}/workflow/${id}/test-run`),
    workflowUnpublish: (id: string) =>
      generatePath(`${x}/workflow/${id}/unpublish`),
    workflowVersionNew: (id: string) =>
      generatePath(`${x}/workflow/${id}/version/new`)
  }
} as const;

export const onboardingSequence = [
  path.to.onboarding.theme,
  path.to.onboarding.user,
  path.to.onboarding.company,
  path.to.onboarding.industry,
  path.to.onboarding.plan
] as const;

export const getStoragePath = (bucket: string, path: string) => {
  return `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${path}`;
};

export { requestReferrer };

export const getParams = (request: Request) => {
  const url = new URL(requestReferrer(request) ?? "/", "http://relative.local");
  const searchParams = new URLSearchParams(url.search);
  return searchParams.toString();
};

export { getPrivateUrl, getRawModelUrl } from "@carbon/files/media";

/**
 * Map an item to its type-specific detail route. Used where a CO references an
 * item by name and we want a link to the item page. Assemblies and unknown/blank
 * types default to the Part route (assemblies are Parts in practice).
 */
export const getItemDetailPath = (
  type: string | null | undefined,
  id: string
): string => {
  switch (type) {
    case "Tool":
      return path.to.tool(id);
    case "Material":
      return path.to.material(id);
    case "Consumable":
      return path.to.consumable(id);
    case "Service":
      return path.to.service(id);
    default:
      return path.to.part(id);
  }
};
