// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { TiptapText } from "@carbon/files/markdown";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  booleanField,
  forceDeleteApproval,
  forceDeleteNotifiedApproverIds,
  forceDeleteApprovalRefusal,
  forceDeleteStatusRefusal,
  forceDeleteNotificationId,
  forceDeleteWithdrawRefusal,
  isForceDeleteConfirmed,
  jsonInput,
  normalizeOperationSourceIds,
  operationStepValidator,
  optionalPlainTextDoc,
  optionalTiptapDoc,
  requiredTiptapDoc,
  savedViewStateValidator
} from "./shared.models";

// Rich-text columns are `json` and must hold a tiptap document OBJECT. A JSON
// string scalar stored there later breaks every Kysely copy of the row
// (the Postgres driver sends a string parameter as raw text). These pin the one
// coercion every writer goes through.

const doc = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }]
};

describe("optionalTiptapDoc", () => {
  it("leaves the column untouched when absent or empty", () => {
    expect(optionalTiptapDoc.parse(undefined)).toBeUndefined();
    expect(optionalTiptapDoc.parse("")).toBeUndefined();
  });

  it("rejects shapes that could never be a document", () => {
    expect(optionalTiptapDoc.safeParse(42).success).toBe(false);
    expect(optionalTiptapDoc.safeParse(["x"]).success).toBe(false);
    expect(optionalTiptapDoc.safeParse(null).success).toBe(false);
  });

  // A malformed object reached the column and the editor's initial content.
  it("rejects an object that is not a document", () => {
    expect(optionalTiptapDoc.safeParse({ a: 1 }).success).toBe(false);
    expect(optionalTiptapDoc.safeParse({ type: "paragraph" }).success).toBe(
      false
    );
  });

  it("rejects a document whose content is not a list of nodes", () => {
    expect(
      optionalTiptapDoc.safeParse({ type: "doc", content: "bad" }).success
    ).toBe(false);
    expect(
      optionalTiptapDoc.safeParse({
        type: "doc",
        content: [{ type: "paragraph", content: [{ text: "no type" }] }]
      }).success
    ).toBe(false);
  });
});

// Stored HTML in an `htmlContent` node ran in the browser of whoever opened it.
describe("video embeds in a submitted document", () => {
  const withEmbed = (html: string) => ({
    type: "doc",
    content: [
      ...doc.content,
      {
        type: "blockquote",
        content: [{ type: "htmlContent", attrs: { html, type: "loom" } }]
      }
    ]
  });
  const loom = '<iframe src="https://www.loom.com/embed/abc"></iframe>';
  const hostile = withEmbed(`<img src=x onerror="alert(1)">${loom}`);

  it("keeps only the player, however the document is sent", () => {
    for (const schema of [
      optionalTiptapDoc,
      optionalPlainTextDoc,
      requiredTiptapDoc
    ]) {
      expect(schema.parse(hostile)).toEqual(withEmbed(loom));
      expect(schema.parse(JSON.stringify(hostile))).toEqual(withEmbed(loom));
    }
  });

  it("empties an embed that has no allowed player", () => {
    expect(
      optionalTiptapDoc.parse(
        withEmbed('<iframe src="https://evil.test/"></iframe>')
      ).content[1]
    ).toEqual({ type: "blockquote", content: [{ type: "paragraph" }] });
  });
});

describe("optionalPlainTextDoc", () => {
  // Contract notes are a textarea read back with `TiptapText(…).toString()`: a Markdown
  // list there came back without its numbers, and the next save kept that.
  it("stores text as typed, so it reads back unchanged", () => {
    const text = "1. Ship\n2. Install a*b*c";
    expect(TiptapText(optionalPlainTextDoc.parse(text)).toString()).toBe(text);
  });
});

// Outside Processing is done at the supplier, so it has no work center. The
// form hides the field for that type and an update leaves an omitted column as
// it was, so a work center set while the operation was in-house survived the
// switch — and put the subcontracted operation on the MES Work Centers board.
describe("normalizeOperationSourceIds", () => {
  it("clears the work center of an Outside Processing operation", () => {
    expect(
      normalizeOperationSourceIds({
        operationType: "Outside Processing",
        workCenterId: "wc1"
      }).workCenterId
    ).toBeNull();
  });

  // A partial update (API) that left the type's own link out kept nothing:
  // the link was written as null and the procedure came off the operation.
  it("keeps the type's own link when it was left out", () => {
    expect(
      normalizeOperationSourceIds<{
        operationType?: string;
        procedureId?: string | null;
      }>({ operationType: "Process" })
    ).not.toHaveProperty("procedureId");
  });

  it("clears the type's own link when it was sent empty", () => {
    expect(
      normalizeOperationSourceIds({
        operationType: "Process",
        procedureId: undefined
      }).procedureId
    ).toBeNull();
  });

  it("clears the other types' links", () => {
    const normalized = normalizeOperationSourceIds<{
      operationType?: string;
      procedureId?: string | null;
      assemblyInstructionId?: string | null;
    }>({ operationType: "Assembly", procedureId: "proc1" });
    expect(normalized.procedureId).toBeNull();
    expect(normalized).not.toHaveProperty("assemblyInstructionId");
    expect(normalized).toHaveProperty("inspectionDocumentId", null);
  });

  it("does not add a work center to an in-house operation that omitted it", () => {
    expect(
      normalizeOperationSourceIds({ operationType: "Process" })
    ).not.toHaveProperty("workCenterId");
  });
});

// A List step needs at least one option. The error must sit on `listValues`,
// the field the step forms render: on any other path the form refused the save
// with no message. Blank rows are dropped first, so the empty row "Add option"
// leaves behind never blocks a save and is never stored.
describe("operationStepValidator list options", () => {
  const listStep = (listValues?: string[]) => ({
    operationId: "op1",
    name: "Pick a finish",
    description: "Choose one",
    type: "List" as const,
    listValues
  });

  const listValuesError = (listValues?: string[]) => {
    const result = operationStepValidator.safeParse(listStep(listValues));
    if (result.success) return undefined;
    return result.error.issues.find(
      (issue) => issue.path.join(".") === "listValues"
    )?.message;
  };

  it("treats a list of blank rows as no options", () => {
    expect(listValuesError(["", "  "])).toBe("List options are required");
  });

  it("drops a trailing empty row instead of refusing the save", () => {
    const result = operationStepValidator.safeParse(
      listStep(["Matte", "Gloss", ""])
    );
    expect(result.success).toBe(true);
    expect(result.data?.listValues).toEqual(["Matte", "Gloss"]);
  });

  it("does not require options on other step types", () => {
    expect(
      operationStepValidator.safeParse({ ...listStep(), type: "Task" }).success
    ).toBe(true);
  });
});

// An API caller sends JSON values; a form sends text. Each input helper takes
// both and gives the code the same value.

describe("requiredTiptapDoc", () => {
  it("reads a document sent as JSON text as that document", () => {
    expect(requiredTiptapDoc.parse(JSON.stringify(doc))).toEqual(doc);
  });

  it("refuses an empty value", () => {
    expect(requiredTiptapDoc.safeParse("  ").success).toBe(false);
    expect(requiredTiptapDoc.safeParse(undefined).success).toBe(false);
  });
});

describe("jsonInput", () => {
  const schema = z.object({
    configuration: jsonInput(
      z.record(z.string(), z.any()).nullable().optional()
    )
  });

  it("takes the value itself or the form's JSON text", () => {
    expect(schema.parse({ configuration: { size: 2 } })).toEqual({
      configuration: { size: 2 }
    });
    expect(schema.parse({ configuration: '{"size":2}' })).toEqual({
      configuration: { size: 2 }
    });
  });

  it("reads empty text as no value", () => {
    expect(schema.parse({ configuration: "" })).toEqual({});
  });

  it("refuses text that is not the value", () => {
    expect(schema.safeParse({ configuration: "size=2" }).success).toBe(false);
  });
});

describe("booleanField", () => {
  it.each([
    [true, true],
    [false, false],
    ["true", true],
    ["false", false]
  ])("reads %s as %s", (value, expected) => {
    expect(booleanField().parse(value)).toBe(expected);
  });

  it("refuses anything else", () => {
    expect(booleanField().safeParse("yes").success).toBe(false);
    expect(booleanField().safeParse(undefined).success).toBe(false);
  });
});

describe("force delete", () => {
  const base = { status: "Pending", requestedBy: "u1", isAdmin: true };
  const approval = {
    status: "Pending",
    requestedBy: "u1",
    approverId: null,
    approverIds: ["u1", "u2"]
  };

  it("lets another approver approve, not the one who asked", () => {
    expect(
      forceDeleteApprovalRefusal({ ...approval, userId: "u2" })
    ).toBeNull();
    expect(forceDeleteApprovalRefusal({ ...approval, userId: "u1" })).toBe(
      "You asked for this force delete: another Admin must approve it"
    );
    expect(forceDeleteApprovalRefusal({ ...approval, userId: "u3" })).toBe(
      "Only one of the account's Admins can approve a force delete"
    );
  });

  it("lets only the picked Admin approve", () => {
    const picked = {
      ...approval,
      approverId: "u3",
      approverIds: ["u1", "u2", "u3"]
    };
    expect(forceDeleteApprovalRefusal({ ...picked, userId: "u3" })).toBeNull();
    expect(forceDeleteApprovalRefusal({ ...picked, userId: "u2" })).toBe(
      "This force delete was sent to another Admin to approve"
    );
    expect(
      forceDeleteApproval(
        new Map([
          ["u1", "Ann"],
          ["u2", "Bo"],
          ["u3", "Cy"]
        ]),
        "u1",
        "u2",
        "u3"
      )
    ).toEqual({
      mode: "others",
      approvers: [{ id: "u3", name: "Cy" }],
      canApprove: false
    });
  });

  it("refuses a request that is not Pending", () => {
    expect(
      forceDeleteApprovalRefusal({
        ...approval,
        status: "Executed",
        userId: "u2"
      })
    ).toBe("This force delete request is executed");
    expect(
      forceDeleteApprovalRefusal({
        ...approval,
        status: "Approving",
        userId: "u2"
      })
    ).toBe("Another Admin is approving this force delete right now");
    expect(
      forceDeleteWithdrawRefusal({
        ...base,
        status: "Approving",
        intent: "cancel",
        userId: "u1"
      })
    ).toBe("Another Admin is approving this force delete right now");
  });

  it("works out who approves for the page", () => {
    const names = new Map([
      ["a", "Ann"],
      ["b", "Bo"]
    ]);
    expect(forceDeleteApproval(names, "a", "a")).toEqual({
      mode: "others",
      approvers: [{ id: "b", name: "Bo" }],
      canApprove: false
    });
    expect(forceDeleteApproval(names, "a", "b")).toEqual({
      mode: "others",
      approvers: [{ id: "b", name: "Bo" }],
      canApprove: true
    });
    expect(forceDeleteApproval(new Map([["a", "Ann"]]), "a", "a")).toEqual({
      mode: "self",
      approvers: [{ id: "a", name: "Ann" }],
      canApprove: true
    });
    expect(forceDeleteApproval(new Map(), "staff", "staff")).toEqual({
      mode: "nobody",
      approvers: [],
      canApprove: false
    });
  });

  it("notifies the picked approver only, if they can approve", () => {
    const ids = ["a", "b", "c"];
    expect(forceDeleteNotifiedApproverIds(ids, "a", undefined)).toEqual([
      "b",
      "c"
    ]);
    expect(forceDeleteNotifiedApproverIds(ids, "a", "c")).toEqual(["c"]);
    expect(forceDeleteNotifiedApproverIds(ids, "a", "a")).toBeNull();
    expect(forceDeleteNotifiedApproverIds(ids, "a", "zz")).toBeNull();
    expect(forceDeleteNotifiedApproverIds(["a"], "a", "a")).toEqual(["a"]);
  });

  it("refuses a Draft, which deletes normally", () => {
    expect(forceDeleteStatusRefusal("Draft", "AR000001")).toBe(
      "AR000001 is a Draft: delete it instead, no approval is needed"
    );
    expect(forceDeleteStatusRefusal("Posted", "AR000001")).toBeNull();
    expect(forceDeleteStatusRefusal("Voided", "AR000001")).toBeNull();
  });

  it("lets only the requester cancel, any Admin reject", () => {
    expect(
      forceDeleteWithdrawRefusal({ ...base, intent: "cancel", userId: "u1" })
    ).toBeNull();
    expect(
      forceDeleteWithdrawRefusal({ ...base, intent: "cancel", userId: "u2" })
    ).toBe(
      "Only the Admin who asked can cancel this force delete; reject it instead"
    );
    expect(
      forceDeleteWithdrawRefusal({ ...base, intent: "reject", userId: "u2" })
    ).toBeNull();
  });

  it("confirms on the document's number, ignoring case and spaces", () => {
    expect(isForceDeleteConfirmed(" pi 000012 ", "PI000012")).toBe(true);
    expect(isForceDeleteConfirmed("PI000013", "PI000012")).toBe(false);
    expect(isForceDeleteConfirmed("", "")).toBe(false);
  });

  it("names the document and request in its notification id", () => {
    expect(forceDeleteNotificationId("receipt", "r1", "fdr1")).toBe(
      "receipt:r1:fdr1"
    );
  });
});

describe("savedViewStateValidator", () => {
  it("shows a column a view saved with a user id and keeps a hidden one hidden", () => {
    const state = savedViewStateValidator.parse({
      columnOrder: [],
      columnPinning: {},
      columnVisibility: { createdBy: "user-1", updatedBy: false, name: true }
    });
    expect(state.columnVisibility).toEqual({
      createdBy: true,
      updatedBy: false,
      name: true
    });
  });
});
