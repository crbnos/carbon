// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  afterLog,
  containerCount,
  createTagSaveGate,
  fillRemarks,
  holdPageForPartialIdTags,
  holdsPageAfterLog,
  keepsPageForPartialIdTags,
  linesMatch,
  mayCloseLogDialog,
  readCompletion,
  rebuildTagLines,
  splitIntoContainers,
  tagLaterBlock,
  tagSaveOutcome
} from "./partialIdTags";
import { path } from "./path";

const lines = (quantities: number[]) =>
  quantities.map((quantity) => ({ quantity }));

describe("splitIntoContainers", () => {
  it("splits a total into full containers and a smaller last one", () => {
    expect(splitIntoContainers(1500, 400)).toEqual([400, 400, 400, 300]);
  });

  it("gives one container when it holds the whole total", () => {
    expect(splitIntoContainers(300, 400)).toEqual([300]);
  });

  it.each([
    [1500, 0],
    [1500, Number.NaN],
    [1500, -5],
    [0, 400]
  ])(
    "gives no containers for a quantity that is not positive (%j, %j)",
    (total, perContainer) => {
      expect(splitIntoContainers(total, perContainer)).toEqual([]);
    }
  );

  // 1.5 / 0.4 is 3.7499999999999996 and 0.9 / 0.3 is 3.0000000000000004 in
  // floating point: a raw ceil would give the wrong count or a 0.0000…1 line.
  // Rounding the ratio instead would drop a real remainder: 10000.01 / 10000
  // is 1.000001, and 0.01 / 10000 is 0.000001.
  it.each([
    [1.5, 0.4, [0.4, 0.4, 0.4, 0.3]],
    [0.9, 0.3, [0.3, 0.3, 0.3]],
    [10000.01, 10000, [10000, 0.01]],
    [0.01, 10000, [0.01]]
  ])(
    "splits decimal quantities without float noise or a lost remainder (%j at %j)",
    (total, perContainer, expected) => {
      expect(splitIntoContainers(total, perContainer)).toEqual(expected);
    }
  );

  it("counts a ratio just under a whole number as whole (0.3 at 0.1)", () => {
    expect(splitIntoContainers(0.3, 0.1)).toEqual([0.1, 0.1, 0.1]);
  });

  it("gives no lines past 200 containers, and says how many", () => {
    expect(splitIntoContainers(1500, 1)).toEqual([]);
    expect(containerCount(1500, 1)).toBe(1500);
  });
});

describe("linesMatch", () => {
  it("matches lines that add up to the total", () => {
    expect(linesMatch(1500, lines([400, 400, 400, 300]))).toBe(true);
  });

  it.each([[[400, 400, 400, 250]], [[1500, 0]]])(
    "refuses lines that do not add up, or hold 0 (%j)",
    (quantities) => {
      expect(linesMatch(1500, lines(quantities))).toBe(false);
    }
  );
});

describe("fillRemarks", () => {
  it("fills the shared remarks only on lines the operator has not typed", () => {
    expect(
      fillRemarks(
        [
          { quantity: 400, remarks: "Bin 3", remarksEdited: true },
          { quantity: 300, remarks: "", remarksEdited: false }
        ],
        "Deburred"
      )
    ).toEqual([
      { quantity: 400, remarks: "Bin 3", remarksEdited: true },
      { quantity: 300, remarks: "Deburred", remarksEdited: false }
    ]);
  });
});

// A line of the dialog: what `rebuildTagLines` reads and answers.
const line = (
  overrides: Partial<Parameters<typeof rebuildTagLines>[0][number]> = {}
) => ({
  quantity: 400,
  remarks: "",
  remarksEdited: false,
  quantityEdited: false,
  ...overrides
});

describe("rebuildTagLines", () => {
  // A new logged quantity or quantity per container splits the lines again;
  // the operator's typed remarks are not part of the split.
  it("keeps each line's typed remarks by position, and gives the shared remarks to the rest", () => {
    expect(
      rebuildTagLines(
        [
          line({ remarks: "Bin 3", remarksEdited: true }),
          line({ remarks: "Deburred" })
        ],
        [500, 500, 200],
        "Deburred"
      )
    ).toEqual({
      lines: [
        line({ quantity: 500, remarks: "Bin 3", remarksEdited: true }),
        line({ quantity: 500, remarks: "Deburred" }),
        line({ quantity: 200, remarks: "Deburred" })
      ],
      lost: { quantities: false, remarks: false }
    });
  });

  it("says when the split replaced a quantity the operator typed", () => {
    expect(
      rebuildTagLines(
        [line({ quantity: 350, quantityEdited: true }), line()],
        [400, 400],
        ""
      )
    ).toEqual({
      lines: [line(), line()],
      lost: { quantities: true, remarks: false }
    });
  });

  it("does not count a typed quantity the split gives again as lost", () => {
    expect(
      rebuildTagLines(
        [line({ quantity: 400, quantityEdited: true })],
        [400, 100],
        ""
      ).lost
    ).toEqual({ quantities: false, remarks: false });
  });

  it("says when fewer lines drop a typed quantity or typed remarks", () => {
    expect(
      rebuildTagLines(
        [
          line(),
          line({ quantity: 250, quantityEdited: true }),
          line({ remarks: "Bin 4", remarksEdited: true })
        ],
        [400],
        ""
      )
    ).toEqual({
      lines: [line()],
      lost: { quantities: true, remarks: true }
    });
  });
});

describe("readCompletion", () => {
  it.each([
    [
      {
        completed: true,
        redirectTo: "/x/operations",
        productionQuantityId: "pq1"
      },
      {
        status: "logged",
        redirectTo: "/x/operations",
        warning: null,
        productionQuantityId: "pq1"
      }
    ],
    [
      { completed: true, redirectTo: null, warning: "Units completed, but x" },
      {
        status: "logged",
        redirectTo: null,
        warning: "Units completed, but x",
        productionQuantityId: null
      }
    ],
    [
      { success: false, message: "x" },
      { status: "failed", message: "x" }
    ],
    [undefined, { status: "unknown" }],
    [{}, { status: "unknown" }],
    [[], { status: "unknown" }]
  ])("reads each answer of the complete action (%j)", (answer, expected) => {
    expect(readCompletion(answer)).toEqual(expected);
  });
});

// A quantity logged before a later step failed must never be offered again:
// logging it twice counts the parts twice.
describe("afterLog", () => {
  it.each([
    [
      "a logged quantity saves the tags of the log it recorded",
      {
        completed: true,
        redirectTo: null,
        warning: null,
        productionQuantityId: "pq1"
      },
      {
        next: "saveTags",
        redirectTo: null,
        warning: null,
        productionQuantityId: "pq1"
      }
    ],
    [
      "a quantity logged before a later step failed saves the tags of its log and keeps the warning",
      {
        completed: true,
        redirectTo: null,
        warning: "Units completed, but x",
        productionQuantityId: "pq1"
      },
      {
        next: "saveTags",
        redirectTo: null,
        warning: "Units completed, but x",
        productionQuantityId: "pq1"
      }
    ],
    // The tag route refuses a save that names no log, and says so.
    [
      "a logged quantity that names no log still saves, never logging again",
      { completed: true, redirectTo: null, warning: null },
      {
        next: "saveTags",
        redirectTo: null,
        warning: null,
        productionQuantityId: null
      }
    ],
    [
      "a refused log says why",
      { success: false, message: "Job operation not found" },
      { next: "showFailure", message: "Job operation not found" }
    ],
    [
      "an answer the dialog cannot read keeps it open",
      { fieldErrors: { quantity: "Required" } },
      { next: "stay" }
    ]
  ])("with tags on, %s", (_case, answer, expected) => {
    expect(afterLog(answer, { tagsOn: true })).toEqual(expected);
  });

  it("without tags, closes on any answer, as it always has", () => {
    expect(
      afterLog({ success: false, message: "x" }, { tagsOn: false })
    ).toEqual({ next: "close" });
  });
});

// A second tap on Try again, before the busy state renders, would save every
// tag twice under new numbers.
describe("createTagSaveGate", () => {
  it("refuses a second save while one is in flight, and opens again once it answers", () => {
    const gate = createTagSaveGate();

    expect([gate.open(), gate.open()]).toEqual([true, false]);
    gate.settle();
    expect(gate.open()).toBe(true);
  });
});

describe("tagSaveOutcome", () => {
  it.each([
    ["in flight", true, undefined],
    ["in flight again after an answer", true, { success: false, message: "" }]
  ] as const)("shows Saving while a save is %s", (_, isSaving, answer) => {
    expect(tagSaveOutcome({ isSaving, answer })).toEqual({ status: "saving" });
  });

  it("shows the saved tags and whether they printed", () => {
    expect(
      tagSaveOutcome({
        isSaving: false,
        answer: {
          success: true,
          tags: [{ id: "t1" }, { id: "t2" }],
          printFailed: false
        }
      })
    ).toEqual({ status: "saved", ids: ["t1", "t2"], printFailed: false });
  });

  it("shows a refused save with its message", () => {
    expect(
      tagSaveOutcome({
        isSaving: false,
        answer: { success: false, message: "Job is closed" }
      })
    ).toEqual({ status: "failed", message: "Job is closed" });
  });

  // A save that settles with no answer (the session ended and the route
  // redirected) would otherwise spin forever, with no Try again.
  it("shows a save that answered nothing as failed, so Try again appears", () => {
    expect(tagSaveOutcome({ isSaving: false, answer: undefined })).toEqual({
      status: "failed",
      message: ""
    });
  });
});

// A log that finishes the job's last operation completes the job; a reload
// then leaves the page before the dialog saves its tags.
describe("keepsPageForPartialIdTags", () => {
  const here = new URL("http://mes.test/x/operation/a");
  const there = new URL("http://mes.test/x/operation/b");
  const keeps = (
    formAction: string | undefined,
    actionResult?: unknown,
    nextUrl: URL = here
  ) =>
    keepsPageForPartialIdTags({
      formAction,
      actionResult,
      currentUrl: here,
      nextUrl
    });

  it.each([
    [
      "a log that finishes",
      path.to.complete,
      { completed: true, redirectTo: "/x/active" }
    ],
    [
      "the tag save",
      path.to.partialIdTagsNew,
      { success: true, tags: [], printFailed: false }
    ]
  ])("keeps the page after %s", (_case, formAction, actionResult) => {
    expect(keeps(formAction, actionResult)).toBe(true);
  });

  it.each([
    [
      "a log that does not finish",
      path.to.complete,
      { completed: true, redirectTo: null }
    ],
    ["a refused log", path.to.complete, { success: false, message: "x" }],
    ["a log without the flag", path.to.complete, undefined],
    [
      "another action",
      path.to.scrap,
      { completed: true, redirectTo: "/x/active" }
    ],
    ["a realtime change", undefined, undefined]
  ])("reloads the page after %s", (_case, formAction, actionResult) => {
    expect(keeps(formAction, actionResult)).toBe(false);
  });

  // The log completed the job: a realtime change to it would reload the page
  // away from the tags' result before the operator reads it.
  it("keeps the page after a realtime change while a dialog holds it, and reloads once it is released", () => {
    const release = holdPageForPartialIdTags();
    const held = keeps(undefined);
    release();
    release();

    expect([held, keeps(undefined)]).toEqual([true, false]);
  });

  // Back or forward to another operation while a dialog holds the page: a
  // skipped load would show the old operation under the new URL.
  it("loads a navigation to another URL while a dialog holds the page", () => {
    const release = holdPageForPartialIdTags();
    const answers = [
      keeps(undefined, undefined, here),
      keeps(undefined, undefined, there),
      keeps(undefined, undefined, new URL("?unit=2", here))
    ];
    release();

    expect(answers).toEqual([true, false, false]);
  });
});

// A hold left on after the dialog closes keeps its page from every realtime
// change: the dialog stays mounted when hidden.
describe("holdsPageAfterLog", () => {
  it("still holds the page after a log that finished the operation, until Close", () => {
    const after = afterLog(
      { completed: true, redirectTo: "/x/active", warning: null },
      { tagsOn: true }
    );

    expect(holdsPageAfterLog(after)).toBe(true);
  });

  it.each([
    ["a log sent without tags", undefined, false],
    [
      "a log that did not finish the operation",
      { completed: true, redirectTo: null, warning: null },
      true
    ],
    ["a refused log", { success: false, message: "x" }, true],
    [
      "an answer the dialog cannot read",
      { fieldErrors: { quantity: "Required" } },
      true
    ]
  ])("releases the page after %s", (_case, answer, tagsOn) => {
    expect(holdsPageAfterLog(afterLog(answer, { tagsOn }))).toBe(false);
  });
});

// Hidden but mounted, the dialog would still save and print the tags of a log
// it no longer shows.
describe("mayCloseLogDialog", () => {
  it.each([
    ["the log is in flight", { logInFlight: true, tagsSaving: false }],
    ["the tags are saving", { logInFlight: false, tagsSaving: true }]
  ])("with tags on, stays open while %s", (_case, state) => {
    expect(mayCloseLogDialog({ tagsOn: true, ...state })).toBe(false);
  });

  it("with tags on, closes once the log and its tags have answered", () => {
    expect(
      mayCloseLogDialog({ tagsOn: true, logInFlight: false, tagsSaving: false })
    ).toBe(true);
  });
});

describe("tagLaterBlock", () => {
  it("lets a log be tagged on a part with no lot", () => {
    expect(
      tagLaterBlock({ abilityBlocked: false, isBatchPart: false, lotId: null })
    ).toBeNull();
  });

  it("lets a batch part's log be tagged with the open lot", () => {
    expect(
      tagLaterBlock({ abilityBlocked: false, isBatchPart: true, lotId: "lot" })
    ).toBeNull();
  });

  it("blocks a batch part's log with no open lot, since its tags name one", () => {
    expect(
      tagLaterBlock({ abilityBlocked: false, isBatchPart: true, lotId: null })
    ).toBe("noLot");
  });

  it("blocks every log under an ability Block, before the lot", () => {
    expect(
      tagLaterBlock({ abilityBlocked: true, isBatchPart: true, lotId: null })
    ).toBe("ability");
    expect(
      tagLaterBlock({ abilityBlocked: true, isBatchPart: false, lotId: null })
    ).toBe("ability");
  });
});
