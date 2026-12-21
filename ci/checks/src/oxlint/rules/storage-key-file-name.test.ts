// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { storageKeyFileName } from "./storage-key-file-name";

describe("storage-key-file-name", () => {
  it("flags a key that holds a picked file's raw name", () => {
    expect(
      findings(
        storageKeyFileName,
        `const onDrop = async (acceptedFiles: File[]) => {
  const fileUpload = acceptedFiles[0];
  const fileName = \`\${company.id}/person/\${userId}/\${fileUpload.name}\`;
  const upload = await storage(carbon)
    .company(company.id)
    .upload(fileName, fileUpload, { upsert: true });
};`
      ).map(({ line, snippet }) => [line, snippet])
    ).toEqual([[3, "fileUpload.name"]]);
  });

  it("flags a raw name a local path helper puts in the key", () => {
    expect(
      snippets(
        storageKeyFileName,
        `const getLogoPath = (file: File) => {
  return \`\${company.id}/logos/\${nanoid()}/\${file.name}\`;
};
const logoPath = getLogoPath(logo);
await carbon.storage.from(bucket).upload(logoPath, logo);`
      )
    ).toEqual(["file.name"]);
  });

  it("flags a raw name written inline, joined with +, read with ?., trimmed or recased, or as the destination of a move or copy", () => {
    expect(
      snippets(
        storageKeyFileName,
        `await bucket.upload(\`\${companyId}/a/\${file.name}\`, file);
await bucket.move(from, \`\${companyId}/b/\${doc.name}\`);
await bucket.copy(from, isLine ? \`\${line}/\${doc.name}\` : \`x\`);
await bucket.upload(\`\${companyId}/c/\` + photo.name, photo);
await bucket.upload(\`\${companyId}/d/\${scan?.name}\`, scan);
await bucket.upload(raw.name, raw);
await bucket.upload(\`\${companyId}/e/\${pdf.name.trim().toLowerCase()}\`, pdf);`
      )
    ).toEqual([
      "file.name",
      "doc.name",
      "doc.name",
      "photo.name",
      "scan?.name",
      "raw.name",
      "pdf.name"
    ]);
  });

  it("reports a name once when two writes share its key", () => {
    expect(
      snippets(
        storageKeyFileName,
        `const key = \`\${companyId}/\${file.name}\`;
await bucket.upload(key, file);
await backup.upload(key, file);`
      )
    ).toEqual(["file.name"]);
  });

  it("accepts a sanitized name, a key of ids, an extension and the source of a copy", () => {
    expect(
      snippets(
        storageKeyFileName,
        `const getPath = (file: File) =>
  \`\${companyId}/job/\${jobId}/\${stripSpecialCharacters(file.name)}\`;
await bucket.upload(getPath(file), file);
await bucket.upload(\`\${companyId}/x/\${safeStorageFileName(file.name) ?? 'f'}\`, file);
await bucket.upload(\`\${companyId}/models/\${nanoid()}.\${ext}\`, file);
await bucket.upload(\`\${companyId}/t/\${nanoid()}.\${file.name.split('.').pop()}\`, file);
await bucket.copy(\`\${folder}/\${listed.name}\`, target);`
      )
    ).toEqual([]);
  });

  it("follows a name to its declaration in the function that uses it", () => {
    expect(
      snippets(
        storageKeyFileName,
        `function vendorOf(bill) {
  const name = bill.vendor?.name ?? '';
  return name;
}
async function attach(file) {
  const name = stripSpecialCharacters(file.name);
  await bucket.upload(\`\${companyId}/bill/\${name}\`, file);
}`
      )
    ).toEqual([]);
  });

  it("ignores a name used outside a storage write", () => {
    expect(
      snippets(
        storageKeyFileName,
        `const url = getPrivateUrl(\`\${companyId}/job/\${jobId}/\${file.name}\`);
await bucket.upload(key, file);`
      )
    ).toEqual([]);
  });
});
