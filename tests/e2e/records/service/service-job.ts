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
  type TestFormInput
} from "@carbon/testing/helpers";
import type {
  serviceJobEstimateLineValidator,
  serviceJobTimeValidator,
  serviceJobValidator
} from "~/modules/service/service.models";
import { pdfText } from "../../pdf.ts";
import { SalesInvoice } from "../invoicing/sales-invoice.ts";
import { inDays, laterDate } from "../made-up.ts";

const newJob = form<TestFormInput<typeof serviceJobValidator>>("serviceJob");
const estimateLine = form<
  TestFormInput<typeof serviceJobEstimateLineValidator>
>("serviceJob.estimateLine");
const time =
  form<TestFormInput<typeof serviceJobTimeValidator>>("serviceJob.time");

/** The labor rates per hour the suite gives the company (`setup.laborRates`). */
export const laborRates = { cost: 40, bill: 95 };

/** The company's two labor rates per hour, on its Service settings. Left
 *  out, a rate is cleared. */
export async function setLaborRates(
  { app, ui }: RecordContext,
  rates: { cost?: number; bill?: number }
) {
  await app.goto("/x/settings/service");
  await ui.type("Labor cost per hour", rates.cost ?? "");
  await ui.type("Default bill rate per hour", rates.bill ?? "");
  await ui.press("Save", { saves: true });
}

/** The ledger entry a journal search finds: one, by account number. */
async function expectJournalFound(
  { app, ui }: RecordContext,
  search: string,
  accounts: Record<string, { debit: number } | { credit: number }>
) {
  await app.goto(`/x/accounting/journals?search=${encodeURIComponent(search)}`);
  await ui.named("JE-").click();
  for (const [account, amounts] of Object.entries(accounts)) {
    await ui.line(account).shows(amounts);
  }
}

/** Opened from the office, for one of `customer`'s units. */
async function create(
  { app, ui }: RecordContext,
  {
    customer,
    billingMethod = "Time and Materials"
  }: {
    customer: { name: string; location: string; contact: string };
    billingMethod?: "Time and Materials" | "Fixed Price";
  }
) {
  await app.goto("/x/service-job/new");
  // The problem is written in a rich text editor, which no field holds.
  const entered = await ui.save(newJob, {
    customerId: customer.name,
    customerLocationId: customer.location,
    customerContactId: customer.contact,
    coverage: "Billable",
    billingMethod,
    workSite: any,
    locationId: any,
    priority: any,
    dueDate: laterDate()
  });
  const id = await ui.recordId("service-job");
  return { id, number: await ui.title(), entered };
}

export class ServiceJob extends TestRecord<Made<typeof create>> {
  static readonly recordName = "serviceJob";
  static readonly create = create;

  private get page() {
    return `/x/service-job/${this.made.id}`;
  }

  private billRate() {
    return this.ui.named("Edit Bill Rate (per hour)");
  }

  /** Its page on the shop floor: the address of the ERP's Open in MES,
   *  which opens another tab. */
  private async openInMes() {
    const mes = process.env.CARBON_TEST_MES_URL;
    if (!mes) throw new Error("CARBON_TEST_MES_URL is not set");
    await this.app.goto(`${mes}/x/service/${this.made.id}`);
  }

  async setBillRate(rate: number) {
    await this.app.goto(this.page);
    await this.billRate().click();
    await this.ui.type("Bill Rate (per hour)", rate);
  }

  /** A Labor line of the estimate: `hours` at the job's bill rate, which
   *  the drawer says. */
  async addLaborEstimate(hours: number, rate: string) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.action("serviceJob.addEstimateLine").tap();
    await ui.sees(`At ${rate} per hour (the job's bill rate)`);
    return ui.save(estimateLine, {
      description: faker.commerce.productAdjective(),
      quantity: hours
    });
  }

  /** Marks the estimate Sent, with no email. */
  async sendEstimate() {
    await this.app.goto(this.page);
    await this.ui.press("Send");
    await this.ui.press("Send", { saves: true });
  }

  async acceptEstimate() {
    await this.app.goto(this.page);
    await this.ui.press("Accept", { saves: true });
  }

  async start() {
    await this.app.goto(this.page);
    await this.ui.press("Start", { saves: true });
  }

  /** Billable hours today, by the signed-in user. */
  async logTime(hours: number) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.action("serviceJob.logTime").tap();
    await ui.save(time, {
      entryDate: inDays(0),
      hours,
      billable: true,
      note: faker.lorem.sentence()
    });
  }

  /** The hours of the entry logged with `logged` hours. */
  async changeTime(logged: number, hours: number) {
    await this.app.goto(this.page);
    await this.ui.named(new RegExp(` · ${logged} h`)).click();
    await this.ui.save(time, { hours });
  }

  /** Starts the clock in the MES, as the signed-in technician. */
  async startClockInMes() {
    await this.openInMes();
    await this.ui.press("Start", { saves: true });
    await this.ui.sees("Running");
  }

  /** Completes it from the header; `fixedPrice` when its dialog asks. */
  async complete(fixedPrice?: number) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("Complete");
    if (fixedPrice !== undefined) await ui.type("Fixed price", fixedPrice);
    await ui.press("Complete", { saves: true });
  }

  /** Drafts its sales invoice, and opens it. */
  async invoice() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("Invoice");
    await ui.press("Create Invoice", { saves: true });
    const id = await ui.recordId("sales-invoice");
    return bindRecord(SalesInvoice, { id }, this.context);
  }

  /** What its pages must show. */
  readonly assert = {
    /** Its menu's Cancel Job is held back, saying why: what must go
     *  first. */
    cannotCancel: async (reason: string) => {
      await this.app.goto(this.page);
      await this.ui.press(`Actions for ${this.made.number}`);
      await this.ui.in("group", reason).sees("Cancel Job");
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    },
    /** What its page warns of, in the ERP or the MES. */
    warns: async (warning: string, where: "ERP" | "MES" = "ERP") => {
      await (where === "MES" ? this.openInMes() : this.app.goto(this.page));
      await this.ui.sees(warning);
    },
    /** The bill rate its properties show, and whether it can change. */
    hasBillRate: async (rate: string, { locked }: { locked: boolean }) => {
      await this.app.goto(this.page);
      await expect(this.billRate()).toHaveAccessibleName(
        `Edit Bill Rate (per hour): ${rate}`
      );
      if (locked) {
        await expect(this.billRate()).toBeDisabled();
        await this.ui.sees(
          "The bill rate is locked: the estimate was sent to the customer."
        );
      } else {
        await expect(this.billRate()).toBeEnabled();
      }
    },
    /** The estimate's PDF, as its Preview opens it, prints each of
     *  `texts`. */
    estimatePrints: async (...texts: string[]) => {
      await this.app.goto(this.page);
      const file = await this.ui.openFile("Preview");
      expect(file.type).toContain("application/pdf");
      const printed = pdfText(file.body);
      for (const text of texts) expect(printed).toContain(text);
    },
    /** A line of its estimate, as the explorer sums it. */
    hasEstimateLine: async (line: string, amount: string) => {
      await this.app.goto(this.page);
      await this.ui.sees(line, amount);
    },
    /** The time journal its entries posted, `adjusted` for the change. */
    hasTimeJournal: async (
      accounts: Parameters<typeof expectJournalFound>[2],
      options?: { adjusted: boolean }
    ) => {
      const search = `Service Job Time ${this.made.number}`;
      await expectJournalFound(
        this.context,
        options?.adjusted ? `${search} (Adjustment)` : search,
        accounts
      );
    }
  };
}
