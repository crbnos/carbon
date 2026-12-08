// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  StorageApiError,
  StorageClient,
  StorageUnknownError
} from "@supabase/storage-js";
import { describe, expect, it } from "vitest";
import {
  getCompanyPrivateBucket,
  hasCompanyPrivateObjectPathPrefix,
  imageTransformErrorMessage,
  isStorageNotFound,
  isUnsafeStoragePath,
  normalizeStorageSegment,
  previewFileAccess,
  safeStorageFileName,
  storage,
  storageErrorStatus
} from "./storage";

type Sent = { method: string; path: string; body: unknown };

const missing = () =>
  Response.json(
    { statusCode: "404", error: "not_found", message: "Object not found" },
    { status: 400 }
  );

/** Company co1's bucket on the real storage client, with the network answered
 *  by `answer`, and every request it sent. */
function co1(answer: (sent: Sent) => Response = missing) {
  const sent: Sent[] = [];
  const client = new StorageClient(
    "http://storage.test",
    {},
    async (input, init) => {
      const { body } = init ?? {};
      const request = {
        method: init?.method ?? "GET",
        path: new URL(String(input)).pathname,
        body: typeof body === "string" ? JSON.parse(body) : undefined
      };
      sent.push(request);
      return answer(request);
    }
  );
  return { bucket: storage({ storage: client }).company("co1"), sent };
}

describe("normalizeStorageSegment", () => {
  it("trims and collapses separators", () => {
    expect(normalizeStorageSegment("  abc  ")).toBe("abc");
    expect(normalizeStorageSegment("a/b\\c")).toBe("a-b-c");
    expect(normalizeStorageSegment("/abc/")).toBe("abc");
    expect(normalizeStorageSegment("-abc-")).toBe("abc");
  });
});

describe("getCompanyPrivateBucket", () => {
  it("is the normalized companyId", () => {
    expect(getCompanyPrivateBucket("cs868u84gfk07v78v9e0")).toBe(
      "cs868u84gfk07v78v9e0"
    );
    expect(getCompanyPrivateBucket(" abc ")).toBe("abc");
  });

  it('refuses an empty companyId rather than resolving bucket ""', () => {
    expect(() => getCompanyPrivateBucket("")).toThrow();
    expect(() => getCompanyPrivateBucket(" / ")).toThrow();
  });
});

describe("hasCompanyPrivateObjectPathPrefix", () => {
  it("requires the companyId segment prefix", () => {
    expect(hasCompanyPrivateObjectPathPrefix("co1", "co1/docs/a.pdf")).toBe(
      true
    );
    expect(hasCompanyPrivateObjectPathPrefix("co1", "co12/docs/a.pdf")).toBe(
      false
    );
    expect(hasCompanyPrivateObjectPathPrefix("co1", "other/co1/a.pdf")).toBe(
      false
    );
  });

  it("never matches for an empty companyId", () => {
    expect(hasCompanyPrivateObjectPathPrefix("", "/models/a.step")).toBe(false);
    expect(hasCompanyPrivateObjectPathPrefix("", "anything")).toBe(false);
  });
});

describe("isUnsafeStoragePath", () => {
  it.each([
    ["a plain key", "co1/parts/item1/drawing.pdf"],
    ["an encoded key (spaces)", "co1/parts/item1/My%20Drawing.pdf"],
    ["a decoded key with spaces", "co1/parts/item1/My Drawing.pdf"],
    ["dots inside a segment", "co1/parts/item1/a..b.v2.step"],
    ["a trailing slash (list prefix)", "co1/parts/"],
    ["a CAD raw", "co1/models/abc123/raw.step.zst"]
  ])("allows %s", (_, path) => {
    expect(isUnsafeStoragePath(path)).toBe(false);
  });

  it.each([
    ["a parent segment", "co1/../co2/a.pdf"],
    ["a current segment", "co1/./a.pdf"],
    ["a leading parent segment", "../co2/a.pdf"],
    ["a trailing parent segment", "co1/.."],
    ["encoded parent segment", "co1/%2e%2e/co2/a.pdf"],
    ["encoded parent segment, upper case", "co1/%2E%2E/co2/a.pdf"],
    ["half-encoded parent segment", "co1/.%2e/co2/a.pdf"],
    ["encoded current segment", "co1/%2e/a.pdf"],
    ["encoded slash forming a parent segment", "co1/..%2fco2/a.pdf"],
    ["double-encoded parent segment", "co1/%252e%252e/co2/a.pdf"],
    ["double-encoded slash", "co1/..%252fco2/a.pdf"],
    ["triple-encoded parent segment", "co1/%25252e%25252e/co2/a.pdf"],
    ["a backslash", "co1\\..\\co2\\a.pdf"],
    ["an encoded backslash", "co1/..%5c..%5cco2/a.pdf"],
    ["a double-encoded backslash", "co1/..%255cco2/a.pdf"],
    ["a query", "co1/a.pdf?download=1"],
    ["an encoded query", "co1/a.pdf%3Fx"],
    ["a fragment", "co1/a.pdf#x"],
    ["a double-encoded fragment", "co1/a.pdf%2523x"],
    ["a tab", "co1/a\t.pdf"],
    ["a newline", "co1/.\n./co2/a.pdf"],
    ["a NUL", "co1/a\u0000.pdf"],
    ["DEL", "co1/a\u007f.pdf"],
    ["an encoded tab", "co1/.%09./co2/a.pdf"],
    ["an encoded NUL", "co1/a%00.pdf"],
    ["a double-encoded newline", "co1/a%250a.pdf"],
    ["a malformed escape", "co1/a%zz.pdf"],
    ["a malformed escape one layer down", "co1/a%25zz.pdf"]
  ])("refuses %s", (_, path) => {
    expect(isUnsafeStoragePath(path)).toBe(true);
  });

  it("refuses a key that keeps decoding past the pass limit", () => {
    let path = "co1/../co2/a.pdf";
    for (let i = 0; i < 8; i++) path = encodeURIComponent(path);
    expect(isUnsafeStoragePath(path)).toBe(true);
  });
});

describe("safeStorageFileName", () => {
  it("keeps an ordinary file name", () => {
    expect(safeStorageFileName("PO 1234.pdf")).toBe("PO 1234.pdf");
    expect(safeStorageFileName("  spaced.pdf  ")).toBe("spaced.pdf");
  });

  it("keeps only the basename", () => {
    expect(safeStorageFileName("../../co2/evil.pdf")).toBe("evil.pdf");
    expect(safeStorageFileName("..\\..\\co2\\evil.pdf")).toBe("evil.pdf");
  });

  it.each([
    ["a fragment", "Drawing #3.pdf", "Drawing 3.pdf"],
    ["a query", "what?.pdf", "what.pdf"],
    ["a percent sign", "50%.pdf", "50.pdf"],
    ["an encoded dot-dot", "%2e%2e", "2e2e"],
    [
      "an em dash",
      "Fire Safety Induction — Staff.pdf",
      "Fire Safety Induction Staff.pdf"
    ],
    ["accented letters", "Révision été.pdf", "Revision ete.pdf"],
    ["a control character", "a\u0001.pdf", "a.pdf"]
  ])("keeps a name with %s usable", (_, name, safe) => {
    expect(safeStorageFileName(name)).toBe(safe);
  });

  it.each([
    ["an empty name", ""],
    ["a trailing slash", "dir/"],
    ["a dot", "."],
    ["a dot-dot", ".."],
    ["only characters storage refuses", "図面"],
    ["nothing storage keeps before its extension", "図面.pdf"]
  ])("refuses %s", (_, name) => {
    expect(safeStorageFileName(name)).toBeNull();
  });
});

describe("storage(client).company", () => {
  it("throws on an empty companyId", () => {
    const client = new StorageClient("http://storage.test");
    expect(() => storage({ storage: client }).company("")).toThrow();
  });

  type Bucket = ReturnType<typeof co1>["bucket"];
  type Call = (
    bucket: Bucket
  ) => Promise<{ data: unknown; error: { message: string } | null }>;

  it.each<[string, Call]>([
    ["upload", (b) => b.upload("co2/a.pdf", new Blob())],
    ["update", (b) => b.update("co2/a.pdf", new Blob())],
    [
      "uploadToSignedUrl",
      (b) => b.uploadToSignedUrl("co2/a.pdf", "tok", new Blob())
    ],
    ["move into another company", (b) => b.move("co1/a.pdf", "co2/a.pdf")],
    ["move out of another company", (b) => b.move("co2/a.pdf", "co1/a.pdf")],
    ["copy into another company", (b) => b.copy("co1/a.pdf", "co2/a.pdf")],
    ["copy out of another company", (b) => b.copy("co2/a.pdf", "co1/a.pdf")],
    ["createSignedUploadUrl", (b) => b.createSignedUploadUrl("co2/a.pdf")],
    ["exists", (b) => b.exists("co2/a.pdf")],
    ["info", (b) => b.info("co2/a.pdf")],
    ["download", (b) => b.download("co2/a.pdf")],
    ["createSignedUrl", (b) => b.createSignedUrl("co2/a.pdf", 60)],
    ["list", (b) => b.list("co2/docs")],
    ["remove", (b) => b.remove(["co1/a.pdf", "co2/a.pdf"])],
    ["a prefix-lookalike", (b) => b.download("co12/a.pdf")],
    ["an empty key", (b) => b.download("")],
    ["a parent segment", (b) => b.download("co1/../co2/a.pdf")],
    ["an encoded parent segment", (b) => b.download("co1/%2e%2e/co2/a")],
    [
      "a double-encoded parent segment",
      (b) => b.upload("co1/%252e%252e/co2/a.pdf", new Blob())
    ],
    ["a backslash", (b) => b.remove(["co1\\..\\co2\\a.pdf"])],
    ["a control character", (b) => b.createSignedUrl("co1/a\n.pdf", 60)],
    ["a list prefix that climbs out", (b) => b.list("co1/..")],
    ["a traversal before a query", (b) => b.download("co1/../co2/a?x")],
    ["a traversal before a fragment", (b) => b.download("co1/..#/a")]
  ])(
    "refuses a key outside the company prefix and sends nothing: %s",
    async (_, call) => {
      const { bucket, sent } = co1(() => Response.json({ Key: "leak" }));
      const result = await call(bucket);
      // `exists` answers false rather than null: supabase's own shape.
      expect(result.data).toBeFalsy();
      expect(result.error?.message).toMatch(
        /outside the "co1\/" storage prefix/
      );
      expect(sent).toEqual([]);
    }
  );

  it("names only the offending keys", async () => {
    const { error } = await co1().bucket.remove(["co1/a.pdf", "co2/a.pdf"]);
    expect(error?.message).toBe(
      'co2/a.pdf is outside the "co1/" storage prefix'
    );
  });

  it.each<[string, Call, Partial<Sent>]>([
    [
      "upload",
      (b) => b.upload("co1/a.pdf", new Blob()),
      { method: "POST", path: "/object/co1/co1/a.pdf" }
    ],
    [
      "update",
      (b) => b.update("co1/a.pdf", new Blob()),
      { method: "PUT", path: "/object/co1/co1/a.pdf" }
    ],
    [
      "uploadToSignedUrl",
      (b) => b.uploadToSignedUrl("co1/a.pdf", "tok", new Blob()),
      { method: "PUT", path: "/object/upload/sign/co1/co1/a.pdf" }
    ],
    [
      "move",
      (b) => b.move("co1/a.pdf", "co1/b.pdf"),
      {
        path: "/object/move",
        body: {
          bucketId: "co1",
          sourceKey: "co1/a.pdf",
          destinationKey: "co1/b.pdf"
        }
      }
    ],
    [
      "copy",
      (b) => b.copy("co1/a.pdf", "co1/b.pdf"),
      {
        path: "/object/copy",
        body: {
          bucketId: "co1",
          sourceKey: "co1/a.pdf",
          destinationKey: "co1/b.pdf"
        }
      }
    ],
    [
      "createSignedUploadUrl",
      (b) => b.createSignedUploadUrl("co1/a.pdf"),
      { path: "/object/upload/sign/co1/co1/a.pdf" }
    ],
    [
      "exists",
      (b) => b.exists("co1/a.pdf"),
      { method: "HEAD", path: "/object/co1/co1/a.pdf" }
    ],
    [
      "info",
      (b) => b.info("co1/a.pdf"),
      { method: "GET", path: "/object/info/co1/co1/a.pdf" }
    ],
    [
      "download",
      (b) => b.download("co1/a.pdf"),
      { method: "GET", path: "/object/co1/co1/a.pdf" }
    ],
    [
      "createSignedUrl",
      (b) => b.createSignedUrl("co1/a.pdf", 60),
      {
        method: "POST",
        path: "/object/sign/co1/co1/a.pdf",
        body: { expiresIn: 60 }
      }
    ],
    [
      "remove",
      (b) => b.remove(["co1/a.pdf"]),
      {
        method: "DELETE",
        path: "/object/co1",
        body: { prefixes: ["co1/a.pdf"] }
      }
    ],
    [
      "an upload whose name holds a fragment",
      (b) => b.upload("co1/Drawing #3.pdf", new Blob()),
      { path: "/object/co1/co1/Drawing%20" }
    ]
  ])(
    "sends one request, to the company's own bucket: %s",
    async (_, call, request) => {
      const { bucket, sent } = co1();
      await call(bucket);
      expect(sent).toEqual([expect.objectContaining(request)]);
    }
  );

  describe("list", () => {
    const file = (key: string, id: string) => ({
      key,
      name: `co1/docs/${key}`,
      id,
      metadata: { size: 1 }
    });
    // The paged endpoint's folder shape: no id, no metadata.
    const folder = (key: string) => ({ key, name: `co1/docs/${key}/` });
    const page = (over: {
      folders?: ReturnType<typeof folder>[];
      objects?: ReturnType<typeof file>[];
      hasNext?: boolean;
      nextCursor?: string;
    }) => Response.json({ hasNext: false, folders: [], objects: [], ...over });
    const cursorOf = ({ body }: Sent) => (body as { cursor?: string }).cursor;

    it("returns the folder's entries by their own names, sorted", async () => {
      const { bucket } = co1(() =>
        page({
          folders: [folder("zeta"), folder("alpha")],
          objects: [file("b.pdf", "2"), file("a.pdf", "1")]
        })
      );
      const { data, error } = await bucket.list("co1/docs");

      expect(error).toBeNull();
      expect(data?.map((f) => [f.name, f.id])).toEqual([
        ["a.pdf", "1"],
        ["alpha", null],
        ["b.pdf", "2"],
        ["zeta", null]
      ]);
      expect(data?.[0]?.metadata).toEqual({ size: 1 });
      expect(data?.[1]).toEqual({
        key: "alpha",
        name: "alpha",
        id: null,
        updated_at: null,
        created_at: null,
        last_accessed_at: null,
        metadata: null
      });
    });

    it("lists what is inside the folder, with or without a trailing slash", async () => {
      for (const path of ["co1/docs", "co1/docs/"]) {
        const { bucket, sent } = co1(() => page({}));
        await bucket.list(path);
        expect(sent).toEqual([
          {
            method: "POST",
            path: "/object/list-v2/co1",
            body: { prefix: "co1/docs/", with_delimiter: true }
          }
        ]);
      }
    });

    it("reads every page", async () => {
      const { bucket } = co1((sent) => {
        const cursor = cursorOf(sent);
        if (!cursor) {
          return page({
            hasNext: true,
            nextCursor: "c1",
            objects: [file("a.pdf", "1")]
          });
        }
        return cursor === "c1"
          ? page({
              hasNext: true,
              nextCursor: "c2",
              objects: [file("b.pdf", "2")]
            })
          : page({ objects: [file("c.pdf", "3")] });
      });

      const { data } = await bucket.list("co1/docs");

      expect(data?.map((f) => f.name)).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    });

    it.each([
      ["repeats the cursor", "c1"],
      ["gives no cursor", undefined]
    ])("fails when a page promises more and %s", async (_, nextCursor) => {
      const { bucket, sent } = co1(() =>
        page({ hasNext: true, nextCursor, objects: [file("a.pdf", "1")] })
      );

      const { data, error } = await bucket.list("co1/docs");

      expect(data).toBeNull();
      expect(error?.message).toContain("did not advance");
      expect(sent.length).toBeLessThanOrEqual(2);
    });

    it("fails when a later page fails instead of returning part of the folder", async () => {
      const { bucket } = co1((sent) =>
        cursorOf(sent)
          ? Response.json({ message: "storage down" }, { status: 400 })
          : page({
              hasNext: true,
              nextCursor: "c1",
              objects: [file("a.pdf", "1")]
            })
      );

      const { data, error } = await bucket.list("co1/docs");

      expect(data).toBeNull();
      expect(error?.message).toBe("storage down");
    });
  });
});

describe("imageTransformErrorMessage", () => {
  it("names imgproxy when storage could not reach it", () => {
    // The message storage-api returns with the imgproxy container absent.
    const error = { message: "getaddrinfo ENOTFOUND imgproxy", status: 500 };
    expect(imageTransformErrorMessage(error, "fallback")).toContain(
      "crbn reload imgproxy"
    );
  });

  it("keeps the caller's message for any other failure", () => {
    const error = { message: "Object not found", status: 404 };
    expect(imageTransformErrorMessage(error, "fallback")).toBe("fallback");
    expect(imageTransformErrorMessage(null, "fallback")).toBe("fallback");
  });
});

describe("storageErrorStatus", () => {
  it("reads the status off a download's wrapped response", () => {
    const error = new StorageUnknownError(
      "{}",
      new Response(null, { status: 400 })
    );
    expect(storageErrorStatus(error)).toBe(400);
  });

  it("reads an API error's own status", () => {
    expect(storageErrorStatus(new StorageApiError("nope", 404, "404"))).toBe(
      404
    );
  });

  it("is undefined when there is no status", () => {
    expect(storageErrorStatus(new Error("offline"))).toBeUndefined();
    expect(storageErrorStatus(null)).toBeUndefined();
  });
});

describe("previewFileAccess", () => {
  // Who may read /file/preview/<bucket>/<path>, called from company co1.
  it.each([
    // The caller's own bucket, by its id and by the alias stored links use.
    ["co1", "co1/parts/drawing.pdf", "company"],
    ["private", "co1/parts/drawing.pdf", "company"],
    ["private", "co1%2Fparts%2Fdrawing.pdf", "company"],
    // Two buckets every company shares.
    ["public", "co1/logo.png", "shared"],
    ["temp-staging", "co1/models/raw.step", "shared"],
    ["public", "avatars/co1/me.png", "shared"],
    // Another company's file, even from a bucket the caller may name.
    ["co1", "co2/parts/drawing.pdf", "foreignPath"],
    ["private", "co2/parts/drawing.pdf", "foreignPath"],
    ["public", "co2/logo.png", "foreignPath"],
    ["temp-staging", "co2/models/raw.step", "foreignPath"],
    ["co2", "co2/parts/drawing.pdf", "foreignPath"],
    // The company id must be a whole segment, not part of a name.
    ["co2", "co2/parts/co1.pdf", "foreignPath"],
    ["private", "co12/parts/drawing.pdf", "foreignPath"],
    ["private", "xco1/parts/drawing.pdf", "foreignPath"],
    ["private", "co1", "foreignPath"],
    // Another company's bucket, whatever the path says.
    ["co2", "co1/parts/drawing.pdf", "foreignBucket"],
    ["co2", "co2/parts/co1/drawing.pdf", "foreignBucket"]
  ] as const)("%s/%s is %s", (bucket, path, access) => {
    expect(previewFileAccess({ companyId: "co1", bucket, path })).toBe(access);
  });
});

describe("isStorageNotFound", () => {
  // The shapes local storage actually returns from download(): HTTP 400 with
  // the real code in a body download() leaves unread.
  const downloadError = (status: number, body?: unknown) =>
    new StorageUnknownError(
      "{}",
      new Response(body === undefined ? null : JSON.stringify(body), {
        status
      })
    );

  it("treats a 400 whose body says 404 as a miss (object or bucket)", async () => {
    for (const error of ["not_found", "Bucket not found"]) {
      expect(
        await isStorageNotFound(
          downloadError(400, { statusCode: "404", error })
        )
      ).toBe(true);
    }
  });

  it("treats a plain 404 as a miss", async () => {
    expect(await isStorageNotFound(downloadError(404))).toBe(true);
    expect(
      await isStorageNotFound(new StorageApiError("gone", 400, "404"))
    ).toBe(true);
  });

  it("does not treat an invalid key or request (400) as a miss", async () => {
    expect(
      await isStorageNotFound(
        downloadError(400, { statusCode: "400", error: "InvalidKey" })
      )
    ).toBe(false);
    expect(await isStorageNotFound(downloadError(400))).toBe(false);
  });

  it("does not treat server, auth or status-less errors as a miss", async () => {
    for (const status of [401, 403, 500, 503]) {
      expect(await isStorageNotFound(downloadError(status))).toBe(false);
    }
    expect(await isStorageNotFound(new Error("offline"))).toBe(false);
    expect(await isStorageNotFound(null)).toBe(false);
  });
});
