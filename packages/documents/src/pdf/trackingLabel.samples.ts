// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** Sample data for previewing the Tracking Label template. Cast `any`. */
export const SAMPLE_TRACKING_LABEL = {
  items: [
    {
      itemId: "DEMO-LABEL-01",
      revision: "0",
      quantity: 1,
      number: "04/06/2026",
      trackedEntityId: "trk_demo_0042",
      trackingType: "Serial",
      expirationDate: "2027-01-10",
      shelfLifeType: "Fixed Shelf Life",
      customFields: { demofield01: "Keep dry" }
    }
  ],
  labelSize: {
    id: "preview",
    name: "Preview",
    width: 4,
    height: 2,
    rows: 1,
    columns: 1,
    rotated: false
  }
} as any;
