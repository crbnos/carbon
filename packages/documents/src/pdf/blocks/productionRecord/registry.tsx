// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DocumentBlockType } from "../../../template";
import { extensionBlocks } from "../extensionRegistry";
import { HeaderBlock } from "./HeaderBlock";
import { IdentificationBlock } from "./IdentificationBlock";
import { RecordTableBlock } from "./RecordTableBlock";
import { SignOffBlock } from "./SignOffBlock";
import type { BlockRenderer } from "./types";

export const productionRecordBlockRegistry: Partial<
  Record<DocumentBlockType, BlockRenderer>
> = {
  ...extensionBlocks,
  header: ({ data }) => <HeaderBlock data={data} />,
  recordIdentification: ({ block, data }) => (
    <IdentificationBlock block={block} data={data} />
  ),
  recordMaterials: ({ block, data }) => (
    <RecordTableBlock block={block} data={data} />
  ),
  recordSteps: ({ block, data }) => (
    <RecordTableBlock block={block} data={data} />
  ),
  recordScrap: ({ block, data }) => (
    <RecordTableBlock block={block} data={data} />
  ),
  recordOutput: ({ block, data }) => (
    <RecordTableBlock block={block} data={data} />
  ),
  recordPurchases: ({ block, data }) => (
    <RecordTableBlock block={block} data={data} />
  ),
  recordSignOff: ({ block, data }) => <SignOffBlock block={block} data={data} />
};
