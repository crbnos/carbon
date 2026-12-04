// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  expect,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import { formatDate } from "@carbon/utils/date";
import type {
  contractLineBuildValidator,
  customerContractCancelValidator,
  customerContractValidator
} from "~/modules/sales/sales.models";
import { Shipment } from "../inventory/shipment.ts";
import { Memo } from "../invoicing/memo.ts";
import { SalesInvoice } from "../invoicing/sales-invoice.ts";
import { inDays, monthOf, usd } from "../made-up.ts";
import { Job } from "../production/job.ts";

const details =
  form<TestFormInput<typeof customerContractValidator>>("contract");
const cancellation =
  form<TestFormInput<typeof customerContractCancelValidator>>(
    "contract.cancel"
  );
const building =
  form<TestFormInput<typeof contractLineBuildValidator>>("contractLine.build");

/** A line of a contract, by the description it was added with. */
type Line = { description: string };

/** The setup's first step; the contract is a draft until it is confirmed.
 *  With a `project`, a project contract: it bills that project's work. */
async function create(
  { app, ui }: RecordContext,
  {
    customer,
    project
  }: { customer: { name: string }; project?: { entered: { name?: string } } }
) {
  await app.goto(project ? "/x/contract/new?basis=Project" : "/x/contract/new");
  const entered = await ui.save(details, {
    customerId: customer.name,
    projectId: project?.entered.name,
    name: unique(faker.company.catchPhrase()),
    customerReference: unique("PO").replace(" ", "-"),
    salesPersonId: any,
    notes: faker.lorem.sentence()
  });
  return { id: await ui.recordId("contract"), entered };
}

export class Contract extends TestRecord<Made<typeof create>> {
  static readonly recordName = "contract";
  static readonly create = create;

  private get setup() {
    return `/x/contract/${this.made.id}/setup`;
  }

  private async openLine(line: Line) {
    await this.app.goto(`/x/contract/${this.made.id}/details`);
    await this.ui.press(line.description);
  }

  /** Adds a Fixed Price line of a part (a prototype): `quantity` units
   *  to deliver, at `unitPrice` each. */
  async addPart(input: {
    part: { readableId: string };
    quantity: number;
    unitPrice: number;
  }): Promise<Line> {
    const { ui } = this;
    await this.app.goto(`${this.setup}/products`);
    await ui.press("Add Line");
    const description = unique(faker.commerce.productName());
    await ui.choose("Item", input.part.readableId);
    await ui.type("Description", description);
    await ui.press("Fixed Price");
    await ui.type("Quantity", input.quantity);
    await ui.press("Next");
    await ui.type("Unit Price", input.unitPrice);
    await ui.press("Next");
    await ui.press("Save", { saves: true });
    return { description };
  }

  /** Goes through the rest of a project contract's setup, which has no
   *  revenue step, and starts the contract. */
  async confirmProject() {
    const { ui } = this;
    await this.app.goto(`${this.setup}/products`);
    await ui.press("Next");
    // Its invoices are posted by hand, not by the jobs server.
    await ui.choose("Invoicing", "Draft only");
    await ui.press("Next");
    await ui.sees("The contract is ready to bill.");
    await ui.press("Confirm");
    await ui.press("Confirm", { saves: true });
  }

  /** Builds the part line: a job of it, charged to the project's `task`. */
  async build(
    line: Line,
    input: { task: { readableId: string }; quantity: number }
  ) {
    const { ui } = this;
    await this.openLine(line);
    await ui.press("Build");
    await ui.save(building, {
      elementId: input.task.readableId,
      quantity: input.quantity
    });
    const id = await ui.recordId("job");
    return bindRecord(
      Job,
      {
        id,
        readableId: await ui.title(),
        entered: { quantity: input.quantity }
      },
      this.context
    );
  }

  /** Ships what its jobs have made of the part line, and opens the shipment. */
  async deliver(line: Line) {
    await this.openLine(line);
    await this.ui.press("Deliver", { saves: true });
    const id = await this.ui.recordId("shipment");
    return bindRecord(Shipment, { id }, this.context);
  }

  /** Opens an amendment that adds `part`, and waits for its preview. */
  async amendAddingPart(part: { readableId: string }) {
    const { ui } = this;
    await this.app.goto(`/x/contract/${this.made.id}/details`);
    await ui.press("Amend");
    await ui.press("Add Lines");
    await ui.choose("Items", part.readableId);
    await ui.press("Add");
    // Changed today, as the amendment opens.
    await ui.sees(`Takes effect ${formatDate(inDays(0))}.`);
  }

  /** Adds a service, at `rate` a month. */
  async addService(input: { service: string; rate: number }) {
    const { ui } = this;
    await this.app.goto(`${this.setup}/products`);
    await ui.press("Add Services");
    await ui.choose("Services", input.service);
    await ui.press("Add", { saves: true });
    await ui.enter(input.service, "Rate", input.rate);
    // The year a contract lasts, once the cell is saved.
    await ui.in("status").sees(usd(input.rate * 12));
  }

  /** Goes through the rest of the setup, and starts the contract. */
  async confirm() {
    const { ui } = this;
    await this.app.goto(`${this.setup}/products`);
    await ui.press("Next");
    // Its invoices are posted by hand, not by the jobs server.
    await ui.press("Advanced");
    await ui.choose("Invoicing", "Draft only");
    await ui.press("Next");
    await ui.press("Next");
    await ui.sees("Every line is fully invoiced and recognizes what it bills.");
    await ui.press("Confirm");
    await ui.press("Confirm", { saves: true });
  }

  /** Drafts an invoice of what is due. */
  async draftInvoices() {
    await this.app.goto(`/x/contract/${this.made.id}/details`);
    await this.ui.press("Invoice");
    await this.ui.press("Invoice", { saves: true });
  }

  /** Drafts an invoice of what is due, and opens it. */
  async invoice() {
    const { app, ui } = this;
    await app.goto(`/x/contract/${this.made.id}/details`);
    await ui.press("Invoice");
    await ui.press("Invoice", { saves: true });
    await app.goto(`/x/contract/${this.made.id}/details`);
    await ui.named(/^AR\d/).click();
    const id = await ui.recordId("sales-invoice");
    return bindRecord(SalesInvoice, { id }, this.context);
  }

  /** From now on the jobs server posts each invoice it drafts, unless
   *  a person must review it first. */
  async postInvoicesAutomatically() {
    await this.app.goto(`/x/contract/${this.made.id}/details`);
    await this.ui.choose("Invoicing", "Post");
  }

  /** Changes the rate of `service` from `date` on. */
  async amendRate(input: { service: string; rate: number; date: string }) {
    const { ui } = this;
    await this.app.goto(`/x/contract/${this.made.id}/details`);
    await ui.press("Amend");
    await ui.type("Change Date", input.date);
    await ui.choose("Takes Effect", "From the change date");
    await ui.in("dialog").enter(input.service, "Rate", input.rate);
    await ui.type("Reason", faker.lorem.sentence());
    // Its preview suggests the contract type the amendment needs.
    await ui.sees(`Takes effect ${formatDate(input.date)}.`);
    await ui.press("Amend", { saves: true });
  }

  /** Ends it on `endDate`, crediting the time it invoiced after, and
   *  opens the credit memo that drafts. */
  async cancel({ endDate }: { endDate: string }) {
    const { ui } = this;
    await this.app.goto(`/x/contract/${this.made.id}/details`);
    await ui.press("Cancel");
    await ui.save(cancellation, {
      endDate,
      creditUnusedTime: true,
      reason: faker.lorem.sentence()
    });
    await ui.named(/^CR-/).click();
    const id = await ui.recordId("credits");
    return bindRecord(Memo, { id, entered: {} }, this.context);
  }

  /** What its pages must show. */
  readonly assert = {
    /** It has a line of `service`. */
    hasService: async (service: string) => {
      await this.app.goto(`/x/contract/${this.made.id}/details`);
      await this.ui.sees(service);
    },
    /** It ends early, which can be undone. */
    isCancelled: async () => {
      await this.app.goto(`/x/contract/${this.made.id}/details`);
      await expect(this.ui.named("Revert Cancellation")).toBeVisible();
    },
    /** An invoice it drafted waits for a person to review it. */
    needsReview: async () => {
      await this.app.goto(`/x/contract/${this.made.id}/details`);
      await this.ui.sees("Needs Review");
    },
    /** The setup's first step shows what was `entered`. */
    matchesEntered: async () => {
      await this.app.goto(`${this.setup}/details`);
      await this.ui.form("contract").shows(this.made.entered);
    },
    /** What all of its term bills. */
    hasValue: async (value: number) => {
      await this.app.goto(`/x/contract/${this.made.id}/details`);
      await this.ui.sees("Contract value", usd(value));
    },
    /** Whether a run has recognized the month `date` is in, or it is planned. */
    hasMonth: async (date: string, status: "Planned" | "Recognized") => {
      await this.app.goto(`/x/contract/${this.made.id}/details`);
      await this.ui.in("row", { holding: monthOf(date) }).sees(status);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(`/x/contract/${this.made.id}/details`);
      await this.ui.status().sees(status);
    },
    /** The line's page shows each text: its jobs, its deliveries. */
    lineShows: async (line: Line, ...texts: string[]) => {
      await this.openLine(line);
      await this.ui.sees(...texts);
    },
    /** The open amendment adds `part` as a line of its own, as `texts`
     *  read in its row. */
    amendmentAdds: async (part: { readableId: string }, ...texts: string[]) => {
      await this.ui.in("row", { holding: part.readableId }).sees(...texts);
    }
  };
}
