// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  buildTravelerPacketJobs,
  planTravelerPacket,
  travelerPacketFileType
} from "./production.utils";

// A shop prints one packet per released job: each make method's traveler
// page, then the drawings and setup sheets on its Files tabs.

const job = (id: string, line: string | null = null) => ({
  id,
  jobId: id.toUpperCase(),
  salesOrderLineId: line,
  quoteLineId: null
});

const method = (
  id: string,
  jobId: string,
  itemId: string,
  parentMaterialId: string | null,
  createdAt: string
) => ({
  id,
  jobId,
  itemId,
  itemReadableId: itemId.toUpperCase(),
  parentMaterialId,
  createdAt
});

describe("travelerPacketFileType", () => {
  it.each([
    ["drawing.pdf", "pdf"],
    ["Setup Sheet.PDF", "pdf"],
    ["photo.png", "png"],
    ["photo.jpg", "jpg"],
    ["photo.JPEG", "jpg"]
  ])("prints %s as %s", (name, type) => {
    expect(travelerPacketFileType(name)).toBe(type);
  });

  it.each(["model.step", "part.dwg", "notes.docx", "photo.webp", "README"])(
    "cannot print %s",
    (name) => {
      expect(travelerPacketFileType(name)).toBeNull();
    }
  );
});

describe("buildTravelerPacketJobs", () => {
  const folders = new Map([
    ["c/job/j1", ["setup.pdf"]],
    ["c/opportunity-line/l1", ["customer-po.pdf"]],
    ["c/parts/top", ["top-drawing.pdf", "top.step"]],
    ["c/parts/sub", ["sub-drawing.png"]]
  ]);

  it("puts the top part first, with the job's and line's files before its part's, then sub-assemblies with their part's files", () => {
    const jobs = buildTravelerPacketJobs({
      companyId: "c",
      jobIds: ["j1"],
      jobs: [job("j1", "l1")],
      methods: [
        method("m-sub", "j1", "sub", "material-1", "2026-12-01T00:00:00Z"),
        method("m-top", "j1", "top", null, "2026-12-02T00:00:00Z")
      ],
      folders
    });

    expect(jobs).toEqual([
      {
        id: "j1",
        jobId: "J1",
        methods: [
          {
            id: "m-top",
            itemReadableId: "TOP",
            files: [
              { path: "c/job/j1/setup.pdf", name: "setup.pdf", type: "pdf" },
              {
                path: "c/opportunity-line/l1/customer-po.pdf",
                name: "customer-po.pdf",
                type: "pdf"
              },
              {
                path: "c/parts/top/top-drawing.pdf",
                name: "top-drawing.pdf",
                type: "pdf"
              },
              { path: "c/parts/top/top.step", name: "top.step", type: null }
            ]
          },
          {
            id: "m-sub",
            itemReadableId: "SUB",
            files: [
              {
                path: "c/parts/sub/sub-drawing.png",
                name: "sub-drawing.png",
                type: "png"
              }
            ]
          }
        ]
      }
    ]);
  });

  it("keeps the order the jobs were asked in, and leaves out a job it wasn't given", () => {
    const jobs = buildTravelerPacketJobs({
      companyId: "c",
      jobIds: ["j2", "foreign", "j1"],
      jobs: [job("j1"), job("j2")],
      methods: [
        method("m1", "j1", "top", null, "2026-12-01T00:00:00Z"),
        method("m2", "j2", "top", null, "2026-12-01T00:00:00Z")
      ],
      folders: new Map()
    });

    expect(jobs.map((packetJob) => packetJob.id)).toEqual(["j2", "j1"]);
  });
});

describe("planTravelerPacket", () => {
  const [packet] = buildTravelerPacketJobs({
    companyId: "c",
    jobIds: ["j1"],
    jobs: [job("j1")],
    methods: [
      method("m-top", "j1", "top", null, "2026-12-01T00:00:00Z"),
      method("m-sub", "j1", "sub", "material-1", "2026-12-02T00:00:00Z")
    ],
    folders: new Map([
      ["c/parts/top", ["top-drawing.pdf", "top.step"]],
      ["c/parts/sub", ["sub-drawing.png", "old-revision.pdf"]]
    ])
  });

  it("prints each make method's page, then its printable files, less the unticked ones", () => {
    expect(
      planTravelerPacket([packet!], new Set(["c/parts/sub/old-revision.pdf"]))
    ).toEqual([
      { kind: "traveler", jobId: "j1", jobMakeMethodId: "m-top" },
      {
        kind: "file",
        path: "c/parts/top/top-drawing.pdf",
        name: "top-drawing.pdf",
        type: "pdf"
      },
      { kind: "traveler", jobId: "j1", jobMakeMethodId: "m-sub" },
      {
        kind: "file",
        path: "c/parts/sub/sub-drawing.png",
        name: "sub-drawing.png",
        type: "png"
      }
    ]);
  });

  it("prints a job with one make method as its whole traveler", () => {
    const [single] = buildTravelerPacketJobs({
      companyId: "c",
      jobIds: ["j1"],
      jobs: [job("j1")],
      methods: [method("m-top", "j1", "top", null, "2026-12-01T00:00:00Z")],
      folders: new Map()
    });

    expect(planTravelerPacket([single!], new Set())).toEqual([
      { kind: "traveler", jobId: "j1", jobMakeMethodId: null }
    ]);
  });
});
