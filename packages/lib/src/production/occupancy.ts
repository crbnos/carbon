// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Who holds a work center's machine time, and what to tell the people involved.
// One copy for the server guard, the API, the ERP list and the MES screens.

export type MachineOccupant = {
  productionEventId: string;
  jobOperationId: string;
  jobOperationBatchId: string | null;
  jobReadableId: string | null;
  operationDescription: string | null;
  employeeName: string | null;
  /** Opened by the machine sensor (createdBy 'system'), not a person. */
  isSensor: boolean;
};

export type EndedMachineTime = Pick<
  MachineOccupant,
  "jobReadableId" | "employeeName" | "isSensor"
>;

/** A `workCenterOccupancy` row (every view column is nullable); null when it names no event. */
export function occupantFromRow(row: {
  productionEventId: string | null;
  jobOperationId: string | null;
  jobOperationBatchId: string | null;
  jobReadableId: string | null;
  operationDescription: string | null;
  employeeName: string | null;
  isSensor: boolean | null;
}): MachineOccupant | null {
  if (row.productionEventId === null || row.jobOperationId === null) {
    return null;
  }
  return {
    productionEventId: row.productionEventId,
    jobOperationId: row.jobOperationId,
    jobOperationBatchId: row.jobOperationBatchId,
    jobReadableId: row.jobReadableId,
    operationDescription: row.operationDescription,
    employeeName: row.employeeName,
    isSensor: row.isSensor === true
  };
}

/**
 * The open Machine time that belongs to someone other than the starter. The
 * same operation is the same occupant; so is the same batch, when both carry
 * one (a batch run is one Machine event for several jobs, D3). An event being
 * edited is never its own occupant.
 */
export function otherOccupants(
  open: MachineOccupant[],
  starter: {
    jobOperationId: string;
    jobOperationBatchId?: string | null;
    productionEventId?: string;
  }
): MachineOccupant[] {
  const starterBatchId = starter.jobOperationBatchId ?? null;
  return open.filter(
    (o) =>
      !(
        o.productionEventId === starter.productionEventId ||
        o.jobOperationId === starter.jobOperationId ||
        (o.jobOperationBatchId !== null &&
          o.jobOperationBatchId === starterBatchId)
      )
  );
}

/**
 * The occupant that refuses this starter's machine time: the first other
 * occupant, on a work center set to one job at a time. The rule the press
 * guard and the ERP's manual write both decide under the press lock.
 */
export function blockingOccupant(
  occupancy: { oneJobAtATime: boolean; occupants: MachineOccupant[] } | null,
  starter: Parameters<typeof otherOccupants>[1]
): MachineOccupant | null {
  if (!occupancy?.oneJobAtATime) return null;
  return otherOccupants(occupancy.occupants, starter)[0] ?? null;
}

/** The refusal: `Machine busy with J000010 (Conformal coat), started by Test Person`. */
export function machineBusyMessage(occupant: MachineOccupant): string {
  const job = occupant.jobReadableId ?? "another job";
  const what = occupant.operationDescription
    ? `${job} (${occupant.operationDescription})`
    : job;
  return occupant.isSensor
    ? `Machine busy with ${what}, running from the machine sensor`
    : `Machine busy with ${what}, started by ${occupant.employeeName ?? "another operator"}`;
}

/** The starter's notice after a takeover, or null when nothing was stopped. */
export function endedMachineTimeNotice(
  ended: EndedMachineTime[]
): string | null {
  if (ended.length === 0) return null;
  return `Stopped machine time on ${ended
    .map(
      (e) =>
        `${e.jobReadableId ?? "another job"} (${
          e.isSensor ? "machine sensor" : (e.employeeName ?? "another operator")
        })`
    )
    .join(", ")}`;
}

/**
 * Who stopped this screen's machine time: the `updatedBy` of a Machine event
 * that was open in `before` and is ended in `after`, when that is another
 * person (not `userId`, not the sensor's 'system'). Null otherwise.
 */
export function machineTimeStoppedBy(
  before: { id: string; type: string | null; endTime: string | null }[],
  after: {
    id: string;
    type: string | null;
    endTime: string | null;
    updatedBy: string | null;
  }[],
  userId: string
): string | null {
  const stopped = after.find(
    (a) =>
      a.type === "Machine" &&
      a.endTime !== null &&
      a.updatedBy !== null &&
      a.updatedBy !== userId &&
      a.updatedBy !== "system" &&
      before.some((b) => b.id === a.id && b.endTime === null)
  );
  return stopped?.updatedBy ?? null;
}
