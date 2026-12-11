// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { computeLotStatus } from "@carbon/database/inspection-verdict";
import { useLoaderQuery } from "@carbon/query";
import { toast, useInterval } from "@carbon/react";
import {
  InspectionLotActions,
  InspectionLotBody,
  InspectionLotHeader,
  InspectionLotMetaBar,
  InspectionLotPhoneBar,
  InspectionLotProduction,
  type InspectionScreenConfig,
  InspectionScreenProvider,
  type InspectionSend,
  InspectionTimerButton,
  useInspectionLotState
} from "@carbon/shop-floor/ui";
import { useLingui } from "@lingui/react/macro";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useDeferredValue,
  useId,
  useMemo,
  useRef,
  useState
} from "react";
import { useUser } from "~/hooks";
import type { loader as inspectionPlanLoader } from "~/routes/api+/quality.inspection-plan.$id";
import { path } from "~/utils/path";
import {
  NO_ROWS,
  type PlanFeature,
  recordReading,
  recordSampleVerdict,
  sampleLot,
  samplingPlans
} from "./ShopFloorPreview.inspection.sample";
import {
  IDLE_LABOR,
  SAMPLE_JOB,
  type SampleLabor,
  toggleLabor,
  type WorkType
} from "./ShopFloorPreview.sample";
import { useLabels, useMethodEditor } from "./state/hooks";
import { type MethodModel, type RowKey, rowValues } from "./state/model";
import type { Typing } from "./state/typing";

type InspectionOperation = {
  description: string;
  inspectionDocumentId: string | null;
  setupTime: number;
  laborTime: number;
  machineTime: number;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The operation's fields the inspection screen reads, with its edits and the text being typed. */
function readInspectionOperation(
  model: MethodModel,
  opKey: RowKey,
  typing: Typing | null
): InspectionOperation {
  const row = model.rows.get(opKey);
  const shown = row ? rowValues(row, model.edits.get(opKey)) : {};
  const op =
    typing?.key === opKey ? { ...shown, [typing.field]: typing.value } : shown;
  return {
    description: text(op.description),
    inspectionDocumentId: text(op.inspectionDocumentId) || null,
    setupTime: Number(op.setupTime ?? 0) || 0,
    laborTime: Number(op.laborTime ?? 0) || 0,
    machineTime: Number(op.machineTime ?? 0) || 0
  };
}

const NO_FEATURES: PlanFeature[] = [];
const NO_ENTITIES: { id: string }[] = [];
const NO_GAUGE_IDS: string[] = [];
const NO_PRODUCTION = { production: 0, scrap: 0, rework: 0 };

/**
 * The MES inspection screen for an operation of type Inspection, drawn by
 * `@carbon/shop-floor` on a sample lot of the sample job. The lot inspects
 * the operation's inspection plan; with none, or none this user may read, the
 * operator passes or fails each sample whole, as on the MES. Readings, the
 * verdict and the timers stay in this run: a remount starts it again.
 */
export function SampleInspectionRun({
  opKey,
  typing
}: {
  opKey: RowKey;
  typing: Typing | null;
}) {
  const model = useMethodEditor((s) => s.model);
  const version = useMethodEditor((s) => s.version);
  const shownTyping = useDeferredValue(typing);
  const operation = useMemo(
    () => readInspectionOperation(model, opKey, shownTyping),
    // `model` changes in place; `version` moves with each change.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [model, version, opKey, shownTyping]
  );
  const [labor, setLabor] = useState<SampleLabor>(IDLE_LABOR);

  const documentId = operation.inspectionDocumentId;
  const plan = useLoaderQuery<typeof inspectionPlanLoader>(
    documentId ? path.to.api.inspectionPlan(documentId) : null,
    { keepPreviousData: true }
  );
  const answer = documentId && plan.data?.success ? plan.data : null;
  const features =
    answer && "measurements" in answer ? answer.measurements : NO_FEATURES;
  const documentName = answer && "name" in answer ? answer.name : null;

  return (
    // Another plan is another lot: its readings start empty.
    <SampleLot
      key={documentId ?? ""}
      operation={operation}
      planFeatures={features}
      documentName={documentName}
      labor={labor}
      setLabor={setLabor}
    />
  );
}

function SampleLot({
  operation,
  planFeatures,
  documentName,
  labor,
  setLabor
}: {
  operation: InspectionOperation;
  planFeatures: PlanFeature[];
  documentName: string | null;
  labor: SampleLabor;
  setLabor: Dispatch<SetStateAction<SampleLabor>>;
}) {
  const { t } = useLingui();
  const user = useUser();
  const labels = useLabels();
  const itemId = useMethodEditor((s) => s.head.root.itemId);
  const item = labels.items[itemId];

  const [rows, setRows] = useState(NO_ROWS);
  const [verdict, setVerdict] = useState<"Passed" | "Failed" | null>(null);
  // Saves can overlap (a pasted block): each one builds on the last.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const features = useMemo(() => samplingPlans(planFeatures), [planFeatures]);
  const inspection = sampleLot({
    status: verdict ?? computeLotStatus(rows.samples),
    itemReadableId: item?.readableIdWithRevision ?? SAMPLE_JOB.item,
    inspectionDocumentId: planFeatures.length > 0 ? "sample-plan" : null
  });
  const isLocked = verdict !== null;

  const lot = useInspectionLotState({
    inspection,
    samples: rows.samples,
    features,
    measurements: rows.measurements,
    balloons: [],
    lotEntities: NO_ENTITIES,
    pdfUrl: null,
    model: null,
    isLocked
  });

  const send = useCallback<InspectionSend>(
    async (target, _inspectionId, form) => {
      if (target === "gauge") return { ok: true, body: {} };
      const result =
        target === "measurement"
          ? recordReading(rowsRef.current, features, form)
          : recordSampleVerdict(rowsRef.current, form);
      rowsRef.current = result.rows;
      setRows(result.rows);
      return { ok: true, body: result.body };
    },
    [features]
  );
  const { company } = user;
  const config = useMemo<InspectionScreenConfig>(
    () => ({
      send,
      company: {
        name: company.name,
        logoLight: company.logoLightIcon,
        logoDark: company.logoDarkIcon
      }
    }),
    [send, company.name, company.logoLightIcon, company.logoDarkIcon]
  );

  const notInPreview = () =>
    toast.info(t`The operator's other actions are not in the preview.`);
  const reject = {
    onPress: () => setVerdict("Failed"),
    disabled: !lot.canReject
  };
  const accept = {
    onPress: () => setVerdict("Passed"),
    disabled: !lot.canAccept
  };

  return (
    <InspectionScreenProvider value={config}>
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-background text-foreground">
        <InspectionLotHeader
          inspection={inspection}
          lot={lot}
          itemLabel={inspection.itemReadableId}
          detail={operation.description || null}
        >
          <InspectionLotActions
            addSample={null}
            reject={reject}
            partial={null}
            accept={accept}
            onMore={notInPreview}
            timers={
              <SampleTimers
                operation={operation}
                labor={labor}
                setLabor={setLabor}
              />
            }
          />
        </InspectionLotHeader>

        <InspectionLotBody
          inspection={inspection}
          lot={lot}
          isSerial={false}
          features={features}
          samples={rows.samples}
          measurements={rows.measurements}
          gauges={[]}
          recentGaugeIds={NO_GAUGE_IDS}
          parameters={[]}
          workInstruction={null}
          metaBar={
            <InspectionLotMetaBar
              inspection={inspection}
              lot={lot}
              documentName={documentName}
            >
              <InspectionLotProduction quantities={NO_PRODUCTION} />
            </InspectionLotMetaBar>
          }
        />

        <InspectionLotPhoneBar reject={reject} partial={null} accept={accept} />
      </div>
    </InspectionScreenProvider>
  );
}

/** A timer per work type the operation plans time for, as on the MES; one runs at a time here. */
function SampleTimers({
  operation,
  labor,
  setLabor
}: {
  operation: InspectionOperation;
  labor: SampleLabor;
  setLabor: Dispatch<SetStateAction<SampleLabor>>;
}) {
  const { t } = useLingui();
  const id = useId();
  const [now, setNow] = useState(() => performance.now());
  useInterval(
    () => setNow(performance.now()),
    labor.since === null ? null : 1000
  );

  const workTypes: { type: WorkType; label: string; time: number }[] = [
    { type: "Setup", label: t`Setup`, time: operation.setupTime },
    { type: "Labor", label: t`Labor`, time: operation.laborTime },
    { type: "Machine", label: t`Machine`, time: operation.machineTime }
  ];

  const press = (type: WorkType) =>
    setLabor((prev) => {
      const at = performance.now();
      const stopped = prev.since === null ? prev : toggleLabor(prev, at);
      return prev.since !== null && prev.workType === type
        ? stopped
        : toggleLabor({ ...stopped, workType: type }, at);
    });

  const planned = workTypes.filter((workType) => workType.time > 0);
  // With no planned time the MES still offers a Labor timer.
  const shown = planned.length > 0 ? planned : workTypes.slice(1, 2);
  return shown.map(({ type, label }) => {
    const active = labor.since !== null && labor.workType === type;
    const running = active ? Math.max(0, now - (labor.since ?? now)) : 0;
    return (
      <InspectionTimerButton
        key={type}
        type="button"
        workTypeLabel={label}
        active={active}
        elapsedMs={labor.banked[type] + running}
        disabled={false}
        elapsedId={`${id}-${type}`}
        onClick={() => press(type)}
      />
    );
  });
}
