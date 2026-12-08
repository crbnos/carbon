import type { ManifestEntry } from "@carbon/api";

// Declared, so TypeScript does not infer a type for every one of the
// generated file's 3 MB of literals, once per checker thread.
declare const metadata: {
  totalTools: number;
  modules: number;
  companyTables: string[];
  tools: ManifestEntry[];
};
export default metadata;
