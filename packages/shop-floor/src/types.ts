// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database, Json } from "@carbon/database";

export type StepType = Database["public"]["Enums"]["procedureStepType"];

/** A reference image of a step. A slide holds an image or a model; only images render. */
export type StepSlide = {
  id: string;
  imagePath: string | null;
  caption: string | null;
  sortOrder: number | null;
  /** Pins on the image, stored as JSON: anything but an array reads as none. */
  annotations: unknown;
};

/** One step of an operation, as the operator sees it. */
export type InstructionStep = {
  id: string;
  name: string;
  type: StepType;
  /** Tiptap JSON. An empty object, an empty doc or the text "{}" is no description. */
  description: Json | null;
  minValue: number | null;
  maxValue: number | null;
  unitOfMeasureCode: string | null;
  sortOrder: number | null;
  slides?: StepSlide[];
  /** An Inspection step's result spec: with one, devices and operators record its results. */
  inspectionSpec?: Json | null;
};

/** What a step row reads of a step's record in the shown record set. */
export type StepRecord = {
  /** The user who recorded it: only they may update or delete it. */
  createdBy: string;
  numericValue?: number | null;
};

export type InstructionParameter = {
  id: string;
  key: string;
  value: string;
};

export type MeasurementLimits = {
  minValue?: number | null;
  maxValue?: number | null;
};
