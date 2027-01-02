// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getAppUrl, getMESUrl, SUPABASE_URL } from "@carbon/auth";
import { requestReferrer } from "@carbon/utils/headers";
import { generatePath } from "react-router";

export const ERP_URL = getAppUrl();
export const MES_URL = getMESUrl();

const x = "/x";
const api = "/api";
const file = `/file`;
// Wall-mounted work center displays live outside `/x` so they don't inherit the
// operator chrome (sidebar, pin-in overlay, time-card warning).
const display = "/display";

/** A label download's path, with the label size asked for when there is one. */
const labelDownload = (url: string, { labelSize }: { labelSize?: string }) =>
  generatePath(
    labelSize ? `${url}?${new URLSearchParams({ labelSize })}` : url
  );

/** Marks an operation link a traveler scan opened (`?scanned`). */
export const TRAVELER_PARAM = "scanned";

export const path = {
  to: {
    acknowledge: `${x}/acknowledge`,
    active: `${x}/active`,
    addAndIssueMaintenanceDispatchItem: (dispatchId: string) =>
      generatePath(`${x}/dispatch/${dispatchId}/add-and-issue`),
    addAndIssueServiceJobItem: (jobId: string) =>
      generatePath(`${x}/service/${jobId}/add-and-issue`),
    api: {
      batchNumbers: (itemId: string, operationId: string) =>
        generatePath(
          `${api}/batch-numbers?itemId=${itemId}&operationId=${operationId}`
        ),
      failureModes: `${api}/failure-modes`,
      issueInventoryBins: (itemId: string, operationId: string) =>
        generatePath(
          `${api}/issue-inventory-bins?itemId=${itemId}&operationId=${operationId}`
        ),
      loginVerifyCode: `${api}/login/verify-code`,
      materialRequestCatalog: (search: string) =>
        `${api}/material-request/catalog?${new URLSearchParams({ search })}`,
      materialRequestDelivery: (materialRequestId: string) =>
        generatePath(`${api}/material-request/${materialRequestId}/delivery`),
      materialRequestShelves: (materialRequestId: string, search = "") =>
        `${generatePath(`${api}/material-request/${materialRequestId}/shelves`)}${
          search.trim()
            ? `?${new URLSearchParams({ search: search.trim() })}`
            : ""
        }`,
      materialRequestMine: (jobOperationId: string) =>
        `${api}/material-request/mine?${new URLSearchParams({ jobOperationId })}`,
      materialRequestJobItems: (jobOperationId: string) =>
        `${api}/material-request/job-items?${new URLSearchParams({ jobOperationId })}`,
      modelArtifacts: (modelUploadId: string) =>
        generatePath(`${api}/model/artifacts/${modelUploadId}`),
      modelDownload: (modelUploadId: string) =>
        generatePath(`${api}/model/download/${modelUploadId}`),
      modelOptimizeCancel: `${api}/model/optimize-cancel`,
      modelReoptimize: `${api}/model/reoptimize`,
      partialIdTags: (jobId: string, jobOperationId?: string) =>
        `${api}/partial-id-tags?${new URLSearchParams(
          jobOperationId ? { jobId, jobOperationId } : { jobId }
        )}`,
      pickedAllocation: (jobMaterialId: string) =>
        generatePath(`${api}/picked-allocation?jobMaterialId=${jobMaterialId}`),
      inspectionResults: (stepId: string, unitIndex: number) =>
        `${api}/inspection-results?${new URLSearchParams({ stepId, unitIndex: String(unitIndex) })}`,
      qualityIssueTypes: `${api}/quality-issue-types`,
      serialNumbers: (itemId: string, operationId: string) =>
        generatePath(
          `${api}/serial-numbers?itemId=${itemId}&operationId=${operationId}`
        ),
      ssoCheck: `${api}/sso/check`,
      suggestedAllocation: (
        itemId: string,
        locationId: string,
        quantity: number,
        operationId?: string
      ) =>
        generatePath(
          `${api}/suggested-allocation?itemId=${itemId}&locationId=${locationId}&quantity=${quantity}${operationId ? `&operationId=${operationId}` : ""}`
        ),
      systemStatus: `${api}/system-status`,
      unitStepRecords: (operationId: string, trackedEntityId: string) =>
        `${api}/unit-step-records?${new URLSearchParams({ operationId, trackedEntityId })}`
    },
    assembly: (id: string) => generatePath(`${x}/assembly/${id}`),
    assigned: `${x}/assigned`,
    authenticatedRoot: x,
    autoStartOperation: (id: string) => generatePath(`${x}/auto-start/${id}`),
    batch: (id: string) => generatePath(`${x}/batch/${id}`),
    batchComplete: (id: string) => generatePath(`${x}/batch/${id}/complete`),
    // Batch details live in ERP; MES links to it cross-origin.
    batchDetail: (id: string) => `${getAppUrl()}${x}/production/batches/${id}`,
    batchRecord: (id: string) => generatePath(`${x}/batch/${id}/record`),
    callback: "/callback",
    companySwitch: (companyId: string) =>
      generatePath(`${x}/company/switch/${companyId}`),
    complete: `${x}/complete`,
    completeAllSteps: `${x}/steps/complete-all`,
    consolePinIn: `${x}/console/pin-in`,
    consolePinOut: `${x}/console/pin-out`,
    consoleToggle: `${x}/console/toggle`,
    convertEntity: (id: string) => generatePath(`${x}/entity/${id}/convert`),
    displays: display,
    endOperation: (id: string) => generatePath(`${x}/end/${id}`),
    endShift: `${x}/end-shift`,
    endIdleTimers: `${x}/idle-stop`,
    idleHeartbeat: `${x}/idle-heartbeat`,
    erpAccountSecurity: `${ERP_URL}/x/account/security`,
    erpEmployeeAccounts: `${ERP_URL}/x/users/employees`,
    // The ERP's API routes, through the proxy (`x+/proxy.$.tsx`).
    erpApi: `${x}/proxy/api`,
    erpInspection: (id: string) => `${ERP_URL}/x/inspection/${id}`,
    erpKanban: (id: string) => `${ERP_URL}/x/inventory/kanbans/${id}`,
    erpStockTransfer: (id: string) => `${ERP_URL}/x/stock-transfer/${id}`,
    erpTraceability: (id: string) =>
      `${getAppUrl()}${x}/traceability/graph?trackedEntityId=${id}`,
    file: {
      // The load-sheet route lives in ERP (like the traveler); MES links to it
      // cross-origin.
      batchList: (id: string) => `${getAppUrl()}${file}/batch/${id}.pdf`,
      jobTraveler: (id: string) => `${getAppUrl()}${file}/traveler/${id}.pdf`,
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
      partialIdTagLabelsPdf: (ids: string[]) =>
        `${file}/partial-id-tag/labels.pdf?${new URLSearchParams({ ids: ids.join(",") })}`,
      partialIdTagLabelsZpl: (ids: string[]) =>
        `${file}/partial-id-tag/labels.zpl?${new URLSearchParams({ ids: ids.join(",") })}`,
      pickingListLineLabelPdf: (
        id: string,
        options: { labelSize?: string } = {}
      ) => labelDownload(`${file}/picking-list-line/${id}/label.pdf`, options),
      pickingListLineLabelZpl: (
        id: string,
        options: { labelSize?: string } = {}
      ) => labelDownload(`${file}/picking-list-line/${id}/label.zpl`, options),
      pickingListTravelersPdf: (
        id: string,
        { labelSize }: { labelSize?: string } = {}
      ) => {
        let url = `${file}/picking-list/${id}/travelers.pdf`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      pickingListTravelersZpl: (
        id: string,
        { labelSize }: { labelSize?: string } = {}
      ) => {
        let url = `${file}/picking-list/${id}/travelers.zpl`;
        const params = new URLSearchParams();

        if (labelSize) params.append("labelSize", labelSize);

        const queryString = params.toString();
        if (queryString) url += `?${queryString}`;

        return generatePath(url);
      },
      previewFile: (path: string) => generatePath(`${file}/preview/${path}`),
      previewImage: (bucket: string, path: string) =>
        generatePath(`${file}/preview/image?file=${bucket}/${path}`),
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
    finish: `${x}/finish`,
    health: "/health",
    inspection: (operationId: string) =>
      generatePath(`${x}/inspection/${operationId}`),
    inspectionCompletePassed: (id: string) =>
      generatePath(`${x}/inspection-lot/${id}/complete-passed`),
    inspectionDisposition: (id: string) =>
      generatePath(`${x}/inspection-lot/${id}/disposition`),
    inspectionGauge: (id: string) =>
      generatePath(`${x}/inspection-lot/${id}/gauge`),
    inspectionMeasurement: (id: string) =>
      generatePath(`${x}/inspection-lot/${id}/measurement`),
    inspectionSample: (id: string) =>
      generatePath(`${x}/inspection-lot/${id}/sample`),
    inspectionSteps: `${x}/steps/inspection`,
    inspections: `${x}/inspections`,
    inspectionVerdict: (id: string) =>
      generatePath(`${x}/inspection-lot/${id}/verdict`),
    inventoryAdjustment: `${x}/adjustment`,
    issue: `${x}/issue`,
    issueScan: `${x}/issue-scan`,
    issueTrackedEntity: `${x}/issue-tracked-entity`,
    itemMaster: (itemId: string, type: string) =>
      `${getAppUrl()}${x}/${type.toLowerCase()}/${itemId}/details`,
    jobDag: (id: string) => generatePath(`${x}/job/${id}`),
    jobDetail: (id: string) => `${getAppUrl()}${x}/job/${id}/details`,
    jobMakeMethodDetail: (jobId: string, makeMethodId: string) =>
      `${getAppUrl()}${x}/job/${jobId}/make/${makeMethodId}`,
    jobs: `${x}/jobs`,
    lineFeed: `${x}/line-feed`,
    lineFeedPurchase: (materialRequestId: string) =>
      generatePath(`${x}/line-feed/${materialRequestId}/purchase`),
    lineFeedResolve: (id: string) =>
      generatePath(`${x}/line-feed/${id}/resolve`),
    lineFeedDismiss: (id: string) =>
      generatePath(`${x}/line-feed/${id}/dismiss`),
    lineFeedItem: (itemId: string) =>
      generatePath(`${x}/line-feed/item/:itemId`, { itemId }),
    lineFeedTransfer: `${x}/line-feed/transfer`,
    location: `${x}/location`,
    login: "/login",
    logout: "/logout",
    maintenance: `${x}/maintenance`,
    maintenanceDetail: (id: string) => generatePath(`${x}/dispatch/${id}`),
    maintenanceDispatchItem: (id: string) =>
      generatePath(`${x}/dispatch/${id}/item`),
    maintenanceDisplay: (workCenterId: string) =>
      generatePath(`${display}/${workCenterId}/maintenance`),
    maintenanceEvent: `${x}/maintenance-event`,
    manualInspection: (id: string) =>
      generatePath(`${x}/manual-inspection/${id}`),
    manualPrint: `${x}/print`,
    materialRequestCancel: (materialRequestId: string) =>
      generatePath(`${x}/material-request/${materialRequestId}/cancel`),
    materialRequestNew: `${x}/material-request/new`,
    materialRequests: `${x}/material-requests`,
    messagingNotify: `${x}/proxy/api/messaging/notify`,
    mfa: "/mfa",
    newMaintenanceDispatch: `${x}/dispatch/new`,
    newServiceJob: `${x}/service/new`,
    onboarding: `${ERP_URL}/onboarding`,
    operation: (id: string) => generatePath(`${x}/operation/${id}`),
    operations: `${x}/operations?saved=1`,
    partialIdTagsNew: `${x}/partial-id-tags/new`,
    partialIdTagVoid: (id: string) =>
      generatePath(`${x}/partial-id-tag/${id}/void`),
    peopleOverride: `${x}/people-override`,
    picking: `${x}/picking`,
    pickingDetail: (id: string) => generatePath(`${x}/picking/${id}`),
    pickingLineQuantity: (id: string) =>
      generatePath(`${x}/picking/${id}/line/quantity`),
    pickingStatus: (id: string) => generatePath(`${x}/picking/${id}/status`),
    pickingScan: (id: string, code?: string) =>
      generatePath(`${x}/picking/${id}/scan`) +
      (code === undefined ? "" : `?code=${encodeURIComponent(code)}`),
    pickingTracked: (id: string, lineId: string) =>
      generatePath(`${x}/picking/${id}/tracked/${lineId}`),
    printingSettings: `${ERP_URL}/x/settings/printing`,
    productionEvent: `${x}/event`,
    qualityIssueNew: `${x}/quality-issue/new`,
    recent: `${x}/recent`,
    record: `${x}/record`,
    inspectionResult: `${x}/inspection-result`,
    recordDelete: (id: string) => generatePath(`${x}/record/${id}/delete`),
    refreshSession: "/refresh-session",
    requestAccess: "/request-access",
    rework: `${x}/rework`,
    reworkTargets: (operationId: string) =>
      generatePath(`${x}/rework-targets/${operationId}`),
    root: "/",
    scrap: `${x}/scrap`,
    scrapEntity: (
      materialId: string,
      id: string,
      parentId?: string,
      operationId?: string
    ) => {
      const basePath = generatePath(`${x}/entity/${materialId}/${id}/scrap`);
      const search = new URLSearchParams();
      if (parentId) search.set("parentId", parentId);
      if (operationId) search.set("operationId", operationId);
      const query = search.toString();
      return query ? `${basePath}?${query}` : basePath;
    },
    scrapParts: (operationId: string) =>
      generatePath(`${x}/scrap-parts/${operationId}`),
    pauseReasons: `${api}/pause-reasons`,
    scrapReasons: `${api}/scrap-reasons`,
    service: `${x}/service`,
    serviceJob: (id: string) => generatePath(`${x}/service/${id}`),
    serviceJobDetail: (id: string) => `${getAppUrl()}${x}/service-job/${id}`,
    serviceSettings: `${ERP_URL}/x/settings/service`,
    serviceTime: `${x}/service-time`,
    serviceUnits: (serial: string) =>
      `${api}/service-units?${new URLSearchParams({ serial })}`,
    setupRequired: "/setup-required",
    startOperation: (id: string) => generatePath(`${x}/start/${id}`),
    suggestion: `${x}/suggestion`,
    switchCompany: (companyId: string) =>
      generatePath(`${x}/company/switch/${companyId}`),
    timeCardPage: `${x}/timecard`,
    timecard: `${api}/timecard`,
    timesheet: `${x}/timesheet`,
    traveler: (id: string) => generatePath(`${x}/traveler/${id}`),
    travelerScan: `${x}/traveler/scan`,
    triggerCorrection: `${x}/trigger-correction`,
    triggerRework: `${x}/trigger-rework`,
    unconsume: `${x}/unconsume`,
    workCenter: (workCenter: string) =>
      generatePath(`${x}/operations/${workCenter}`),
    workDisplay: (workCenterId: string) =>
      generatePath(`${display}/${workCenterId}/work`)
  }
} as const;

export const removeSubdomain = (url?: string): string => {
  if (!url) return "localhost:3000";
  const parts = url.split("/")[0].split(".");

  const domain = parts.slice(-2).join(".");

  return domain;
};

export { getPrivateUrl, getRawModelUrl } from "@carbon/files/media";

export const getStoragePath = (bucket: string, path: string) => {
  return `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${path}`;
};

export { requestReferrer };

export const getParams = (request: Request) => {
  const url = new URL(requestReferrer(request) ?? "/", "http://relative.local");
  const searchParams = new URLSearchParams(url.search);
  return searchParams.toString();
};
