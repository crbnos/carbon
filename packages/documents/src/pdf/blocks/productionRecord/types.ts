// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  DocumentBlock,
  DocumentTheme,
  DocumentValues,
  HeaderOptions,
  ResolvedSection
} from "../../../template";
import type { Company } from "../../../types";
import type { DocumentFormats } from "../../../utils/formats";
import type { ProductionRecordPdfColumn } from "./layout";

export type ProductionRecordTableKey =
  | "materials"
  | "steps"
  | "scrap"
  | "output"
  | "purchases";

/** The table each table block prints. */
export const PRODUCTION_RECORD_TABLE_BLOCKS = {
  recordMaterials: "materials",
  recordSteps: "steps",
  recordScrap: "scrap",
  recordOutput: "output",
  recordPurchases: "purchases"
} as const satisfies Record<string, ProductionRecordTableKey>;

export type ProductionRecordTableBlockType =
  keyof typeof PRODUCTION_RECORD_TABLE_BLOCKS;

/** A column before its label: the label is the block's catalog text named `key`. */
export interface ProductionRecordPrintColumn extends Omit<
  ProductionRecordPdfColumn,
  "label"
> {
  key: string;
}

export interface ProductionRecordPrintTable {
  columns: ProductionRecordPrintColumn[];
  /** One formatted value per column. */
  rows: string[][];
}

/** The record's own values, formatted. An empty string prints "—". */
export interface ProductionRecordIdentification {
  company: string;
  address: string;
  taxId: string;
  vatNumber: string;
  job: string;
  item: string;
  quantity: string;
  location: string;
  startDate: string;
  endDate: string;
  durationDays: number | null;
}

/** The version that replaced a Superseded one and the day it was confirmed; nulls when it is not known. */
export type ProductionRecordSuperseded =
  | { version: number; date: string }
  | { version: null; date: null };

export interface ProductionRecordSignature {
  name: string;
  date: string;
}

/** What the renderer gives the PDF: every value already formatted. */
export interface ProductionRecordPrint {
  /** The footer's id line: job, version and state, from locked values. */
  footerDocumentId: string;
  /** Null for the live record. */
  version: number | null;
  identification: ProductionRecordIdentification;
  customFields: { name: string; value: string }[];
  correctionReason: string | null;
  superseded: ProductionRecordSuperseded | null;
  tables: Record<ProductionRecordTableKey, ProductionRecordPrintTable>;
  signOff: {
    reviewed: ProductionRecordSignature;
    confirmed: ProductionRecordSignature;
  };
}

export interface ProductionRecordPdfData extends Omit<
  ProductionRecordPrint,
  "footerDocumentId"
> {
  documentTitle: string;
  company: Company;
  formats: DocumentFormats;
  /** Per visible table block id, its number among the visible tables. */
  sectionNumbers: Record<string, number>;
  theme: DocumentTheme;
  sections: Record<string, ResolvedSection>;
  vars: Record<string, string>;
  values: DocumentValues;
  headerOptions: HeaderOptions;
}

export type BlockRenderer = (args: {
  block: DocumentBlock;
  data: ProductionRecordPdfData;
}) => JSX.Element | null;
