// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Renders the four comparison PDFs into ./out. Prototype: delete this folder before review.
import { readFileSync, writeFileSync } from "node:fs";
import { renderToBuffer } from "@react-pdf/renderer";
import { createElement } from "react";
import { expect, it } from "vitest";
import { getDefaultTemplate } from "../../template";
import JobTravelerPDF from "../JobTravelerPDF";
// biome-ignore lint: sample harness
import {
  PDFDocument,
  PageSizes
} from "../../../../../apps/erp/node_modules/pdf-lib/cjs/index.js";
import { asset, FILES, fx, OUT, thumbnails } from "./fixture";
import {
  ContentsPDF,
  ItemInstructionsPDF,
  PRINTED_AT,
  ProposedTravelerPDF,
  StandInDrawingPDF
} from "./proposed";

const images: Record<string, string> = {
  "ai-step-001.jpg": asset("ai-step-001.jpg"),
  "ai-step-002.jpg": asset("ai-step-002.jpg"),
  "ai-step-003.jpg": asset("ai-step-003.jpg")
};

type File = { name: string; bytes: Uint8Array | null; note?: string };

async function files(drawing: Uint8Array): Promise<Record<string, File[]>> {
  const out: Record<string, File[]> = {};
  for (const method of fx.methods) {
    out[method.key] = fx.itemFiles[method.key].map((name: string) => ({
      name,
      bytes: name.endsWith("-DWG-A.pdf")
        ? drawing
        : new Uint8Array(readFileSync(`${FILES}/${name}`))
    }));
  }
  out.bay.push({
    name: "MQ9-9020-B.step",
    bytes: null,
    note: "3D model; open it in Carbon"
  });
  return out;
}

async function pageCount(bytes: Uint8Array) {
  return (await PDFDocument.load(bytes)).getPageCount();
}

async function append(target: any, bytes: Uint8Array) {
  const src = await PDFDocument.load(bytes);
  for (const page of await target.copyPages(src, src.getPageIndices()))
    target.addPage(page);
}

// Content Tallgrass does not hold for this job, added so the sample shows how each MES feature prints.
// Every addition is listed in the plan's "Samples" section.
const t = (text: string, marks?: any[]) => ({
  type: "text",
  text,
  ...(marks ? { marks } : {})
});
const p = (...content: any[]) => ({ type: "paragraph", content });
const cell = (type: string, text: string) => ({ type, content: [p(t(text))] });
function withSampleAdditions(method: any) {
  const latch = method.materials.find(
    (m: any) => m.itemReadableId === "MQ9-HW-005.B"
  );
  return {
    ...method,
    operations: method.operations.map((op: any) => {
      if (op.operationType === "Assembly") {
        const tool = op.jobOperationTool?.[0];
        const steps = op.jobOperationStep.map((st: any, i: number) =>
          i === 0
            ? {
                ...st,
                jobOperationStepSlide: [
                  {
                    sortOrder: 1,
                    src: asset("ai-step-002.jpg"),
                    caption: "Seat the latch base flush before torquing",
                    annotations: [
                      {
                        x: 0.32,
                        y: 0.4,
                        label: "Latch base, 4 places",
                        color: "#ef4444"
                      },
                      {
                        x: 0.7,
                        y: 0.62,
                        label: "Fixture locating pin",
                        color: "#2563eb",
                        toolId: tool?.toolId
                      }
                    ]
                  }
                ]
              }
            : st
        );
        return {
          ...op,
          jobOperationStep: steps,
          jobOperationTool: (op.jobOperationTool ?? []).map((tl: any) => ({
            ...tl,
            jobOperationToolStep: [{ jobOperationStepId: steps[0].id }]
          })),
          workInstruction: {
            ...op.workInstruction,
            content: [
              ...op.workInstruction.content,
              {
                type: "image",
                attrs: {
                  src: asset("cover-quick-access.jpg"),
                  alt: "Quick-Access Cover, latches fitted (Rev B)"
                }
              },
              p(
                t("Fit "),
                {
                  type: "mention",
                  attrs: { id: latch?.itemId, label: "MQ9-HW-005" }
                },
                t(" before the handles. "),
                t("Do not reuse a latch that has been removed.", [
                  { type: "textStyle", attrs: { color: "#dc2626" } },
                  { type: "bold" }
                ])
              ),
              {
                type: "table",
                content: [
                  {
                    type: "tableRow",
                    content: [
                      cell("tableHeader", "Fastener"),
                      cell("tableHeader", "Torque"),
                      cell("tableHeader", "Tool")
                    ]
                  },
                  {
                    type: "tableRow",
                    content: [
                      cell("tableCell", "Latch base screw M4"),
                      cell("tableCell", "2.8 Nm"),
                      cell("tableCell", "Torque driver, 1-5 Nm")
                    ]
                  },
                  {
                    type: "tableRow",
                    content: [
                      cell("tableCell", "Handle pivot M3"),
                      cell("tableCell", "1.2 Nm"),
                      cell("tableCell", "Torque driver, 1-5 Nm")
                    ]
                  }
                ]
              },
              {
                type: "htmlContent",
                attrs: {
                  html: '<iframe src="https://www.youtube.com/embed/aqz-KE-bpKQ"></iframe>'
                }
              }
            ]
          }
        };
      }
      if (op.description === "FOD walk") {
        return {
          ...op,
          notes: [
            {
              by: "Nora Fieldmere",
              at: "2026-12-17T09:12:00",
              text: "Latch handle stock in Raw stores is down to 3. Requested more before op 20 on the next job."
            }
          ],
          qualityActions: [
            {
              nonConformanceId: "NCR-SAMPLE",
              actionType: "Containment",
              notes: {
                type: "doc",
                content: [
                  p(
                    t(
                      "Check every latch handle for a burr on the pivot bore before fitting. Quarantine any handle with a burr."
                    )
                  )
                ]
              }
            }
          ]
        };
      }
      if (op.description === "Trim and drill") {
        return {
          ...op,
          jobOperationStep: [
            ...op.jobOperationStep,
            {
              id: "sample-holes",
              name: "Fastener hole check",
              type: "Inspection",
              required: true,
              inspectionSpec: {
                source: "operator",
                positions: ["H1", "H2", "H3", "H4"].map((k) => ({
                  key: k,
                  label: k
                })),
                metrics: [
                  {
                    key: "d",
                    label: "Diameter",
                    unit: "mm",
                    min: 6.35,
                    max: 6.45,
                    display: true
                  },
                  {
                    key: "e",
                    label: "Edge distance",
                    unit: "mm",
                    min: 9.5,
                    max: 10.5,
                    display: true
                  }
                ],
                files: [
                  {
                    id: "f",
                    label: "Bore photo",
                    accept: "image",
                    required: true,
                    display: true
                  }
                ]
              }
            },
            {
              id: "sample-photos",
              name: "Photograph trimmed edge",
              type: "Inspection",
              required: false,
              photoCaptures: {
                keepFullResolution: false,
                items: [
                  {
                    id: "a",
                    label: "Trimmed edge, full length",
                    required: true,
                    referenceSrc: asset("cover-quick-access.jpg")
                  },
                  {
                    id: "b",
                    label: "Drill pattern close-up",
                    required: false,
                    referenceSrc: null
                  }
                ]
              }
            }
          ]
        };
      }
      return op;
    })
  };
}

it("renders the four samples", async () => {
  const drawing = new Uint8Array(
    await renderToBuffer(
      createElement(StandInDrawingPDF, {
        fx,
        image: asset("cover-quick-access.jpg")
      }) as never
    )
  );
  const byMethod = await files(drawing);

  // 1. Today: main's traveler with every existing option on.
  const base = getDefaultTemplate("jobTraveler");
  const todayTemplate = {
    ...base,
    blocks: base.blocks.map((b) =>
      b.type === "operations" ? { ...b, showWorkInstructions: true } : b
    )
  };
  const today: Uint8Array[] = [];
  for (const [index, method] of fx.methods.entries()) {
    today.push(
      new Uint8Array(
        await renderToBuffer(
          createElement(JobTravelerPDF, {
            company: fx.company,
            job: fx.job,
            jobMakeMethod: method.makeMethod,
            jobOperations: method.operations,
            customer: fx.customer,
            item: method.item,
            notes: index === 0 ? fx.job.notes : undefined,
            thumbnail: thumbnails[method.key],
            includeMaterials: true,
            includeOperations: true,
            materials: method.materials,
            template: todayTemplate,
            locale: "en-US"
          } as never)
        )
      )
    );
  }
  const s1 = await PDFDocument.create();
  for (const t of today) await append(s1, t);
  writeFileSync(`${OUT}/1-today-traveler.pdf`, await s1.save());

  // 2. The eng-426/traveler-packets branch as it stands: each method's traveler, then its files.
  const s2 = await PDFDocument.create();
  for (const [index, method] of fx.methods.entries()) {
    await append(s2, today[index]);
    for (const f of byMethod[method.key])
      if (f.bytes) await append(s2, f.bytes);
  }
  writeFileSync(`${OUT}/2-branch-traveler-packet.pdf`, await s2.save());

  // 3. Proposed job traveler packet.
  const travelers: Uint8Array[] = [];
  for (const [index, method] of fx.methods.entries()) {
    const attachments = await Promise.all(
      byMethod[method.key].map(async (f) =>
        f.bytes
          ? { name: f.name, printed: true, pages: await pageCount(f.bytes) }
          : { name: f.name, printed: false, note: f.note }
      )
    );
    travelers.push(
      new Uint8Array(
        await renderToBuffer(
          createElement(ProposedTravelerPDF, {
            fx,
            method: withSampleAdditions(method),
            index,
            images,
            thumbnail: thumbnails[method.key],
            attachments
          }) as never
        )
      )
    );
  }
  const entries: { label: string; detail: string; page: number | null }[] = [];
  let page = 2;
  for (const [index, method] of fx.methods.entries()) {
    const n = await pageCount(travelers[index]);
    entries.push({
      label: `Traveler ${method.item.readableIdWithRevision}`,
      detail: `${method.item.name}, ${method.operations.length} operations`,
      page
    });
    page += n;
    for (const f of byMethod[method.key]) {
      if (!f.bytes) {
        entries.push({ label: f.name, detail: f.note ?? "", page: null });
        continue;
      }
      entries.push({
        label: f.name,
        detail: `Item file of ${method.item.readableIdWithRevision}`,
        page
      });
      page += await pageCount(f.bytes);
    }
  }
  entries.push({
    label: `Job files (${fx.jobFiles.length} images)`,
    detail:
      "Contact sheet in the proposal; not in this sample (images not read from Tallgrass)",
    page: null
  });
  const contents = new Uint8Array(
    await renderToBuffer(
      createElement(ContentsPDF, {
        fx,
        entries,
        title: `Job ${fx.job.jobId} traveler packet`
      }) as never
    )
  );
  const s3 = await PDFDocument.create();
  await append(s3, contents);
  for (const [index, method] of fx.methods.entries()) {
    await append(s3, travelers[index]);
    for (const f of byMethod[method.key])
      if (f.bytes) await append(s3, f.bytes);
  }
  writeFileSync(`${OUT}/3-proposed-job-traveler-packet.pdf`, await s3.save());

  // 4. Proposed item instructions export: the method, not a job.
  const itemFx = { ...fx, methods: fx.methods.map(withSampleAdditions) };
  const attachmentsByKey: Record<string, any[]> = {};
  for (const method of fx.methods) {
    attachmentsByKey[method.key] = await Promise.all(
      byMethod[method.key].map(async (f) =>
        f.bytes
          ? { name: f.name, printed: true, pages: await pageCount(f.bytes) }
          : { name: f.name, printed: false, note: f.note }
      )
    );
  }
  const itemBody = new Uint8Array(
    await renderToBuffer(
      createElement(ItemInstructionsPDF, {
        fx: itemFx,
        images,
        thumbnails,
        exportedAt: PRINTED_AT,
        attachments: attachmentsByKey
      }) as never
    )
  );
  writeFileSync(`${OUT}/4-proposed-item-instructions-body.pdf`, itemBody);
  const s4 = await PDFDocument.create();
  await append(s4, itemBody);
  for (const method of fx.methods)
    for (const f of byMethod[method.key])
      if (f.bytes) await append(s4, f.bytes);
  writeFileSync(`${OUT}/4-proposed-item-instructions.pdf`, await s4.save());
  expect(s1.getPageCount()).toBe(11);
  expect(s2.getPageCount()).toBe(37);
  expect(s3.getPageCount()).toBe(43);
  expect(s4.getPageCount()).toBe(38);
  void PageSizes;
}, 300000);
