// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Who holds a work center's machine time, and what the people involved are told.

import { describe, expect, it } from "vitest";
import {
  blockingOccupant,
  endedMachineTimeNotice,
  type MachineOccupant,
  machineBusyMessage,
  machineTimeStoppedBy,
  occupantFromRow,
  otherOccupants
} from "./occupancy";

function occupant(overrides: Partial<MachineOccupant> = {}): MachineOccupant {
  return {
    productionEventId: "pe_1",
    jobOperationId: "jo_1",
    jobOperationBatchId: null,
    jobReadableId: "J000010",
    operationDescription: "Conformal coat",
    employeeName: "Test Person",
    isSensor: false,
    ...overrides
  };
}

describe("otherOccupants", () => {
  it("the same operation is the same occupant", () => {
    expect(otherOccupants([occupant()], { jobOperationId: "jo_1" })).toEqual(
      []
    );
  });

  it("a member of the same batch is the same occupant", () => {
    expect(
      otherOccupants([occupant({ jobOperationBatchId: "bat_1" })], {
        jobOperationId: "jo_2",
        jobOperationBatchId: "bat_1"
      })
    ).toEqual([]);
  });

  it("another job's operation is another occupant", () => {
    const held = occupant();
    expect(otherOccupants([held], { jobOperationId: "jo_2" })).toEqual([held]);
  });

  it("two unbatched operations are not the same occupant because both lack a batch", () => {
    const held = occupant();
    expect(
      otherOccupants([held], {
        jobOperationId: "jo_2",
        jobOperationBatchId: null
      })
    ).toEqual([held]);
  });

  it("an event being edited is not its own occupant", () => {
    expect(
      otherOccupants([occupant()], {
        jobOperationId: "jo_2",
        productionEventId: "pe_1"
      })
    ).toEqual([]);
  });
});

describe("machineBusyMessage", () => {
  it("names the job, step and person holding the machine", () => {
    expect(machineBusyMessage(occupant())).toBe(
      "Machine busy with J000010 (Conformal coat), started by Test Person"
    );
  });

  it("says the machine sensor runs it when no person started it", () => {
    expect(
      machineBusyMessage(occupant({ isSensor: true, employeeName: null }))
    ).toBe(
      "Machine busy with J000010 (Conformal coat), running from the machine sensor"
    );
  });
});

describe("endedMachineTimeNotice", () => {
  it("says nothing when no machine time was stopped", () => {
    expect(endedMachineTimeNotice([])).toBeNull();
  });

  it("names each job and person whose machine time stopped", () => {
    expect(
      endedMachineTimeNotice([
        {
          jobReadableId: "J000010",
          employeeName: "Test Person",
          isSensor: false
        },
        { jobReadableId: "J000017", employeeName: null, isSensor: true }
      ])
    ).toBe(
      "Stopped machine time on J000010 (Test Person), J000017 (machine sensor)"
    );
  });
});

describe("machineTimeStoppedBy", () => {
  const before = [{ id: "pe_1", type: "Machine", endTime: null }];
  const ended = {
    id: "pe_1",
    type: "Machine",
    endTime: "2026-12-09T10:00:00Z"
  };

  it("names the person who stopped this screen's open machine time", () => {
    expect(
      machineTimeStoppedBy(
        before,
        [{ ...ended, updatedBy: "usr_other" }],
        "usr_me"
      )
    ).toBe("usr_other");
  });

  it("stays quiet for the screen user's own Pause", () => {
    expect(
      machineTimeStoppedBy(
        before,
        [{ ...ended, updatedBy: "usr_me" }],
        "usr_me"
      )
    ).toBeNull();
  });

  it("stays quiet when the sensor ended it", () => {
    expect(
      machineTimeStoppedBy(
        before,
        [{ ...ended, updatedBy: "system" }],
        "usr_me"
      )
    ).toBeNull();
  });

  it("stays quiet for an event that was already ended", () => {
    expect(
      machineTimeStoppedBy(
        [{ id: "pe_1", type: "Machine", endTime: "2026-12-09T09:00:00Z" }],
        [{ ...ended, updatedBy: "usr_other" }],
        "usr_me"
      )
    ).toBeNull();
  });
});

describe("occupantFromRow", () => {
  it("drops a row that names no event", () => {
    expect(
      occupantFromRow({
        productionEventId: null,
        jobOperationId: "jo_1",
        jobOperationBatchId: null,
        jobReadableId: "J000010",
        operationDescription: "Conformal coat",
        employeeName: "Test Person",
        isSensor: false
      })
    ).toBeNull();
  });
});

describe("blockingOccupant", () => {
  const holder = {
    productionEventId: "ev_1",
    jobOperationId: "op_1",
    jobOperationBatchId: "bat_1",
    jobReadableId: "J-1",
    operationDescription: null,
    employeeName: null,
    isSensor: false
  };

  it("refuses another job only on a work center set to one job at a time", () => {
    const starter = { jobOperationId: "op_2", jobOperationBatchId: null };
    expect(
      blockingOccupant({ oneJobAtATime: true, occupants: [holder] }, starter)
    ).toEqual(holder);
    expect(
      blockingOccupant({ oneJobAtATime: false, occupants: [holder] }, starter)
    ).toBeNull();
  });

  it("lets a member of the holder's batch in", () => {
    expect(
      blockingOccupant(
        { oneJobAtATime: true, occupants: [holder] },
        { jobOperationId: "op_2", jobOperationBatchId: "bat_1" }
      )
    ).toBeNull();
  });
});
