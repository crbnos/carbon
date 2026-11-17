// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Copy, Input, InputGroup, InputRightElement } from "@carbon/react";
import { isBrowser } from "@carbon/utils";
import type { ComponentProps } from "react";
import { HiTruck } from "react-icons/hi2";
import { z } from "zod";
import { defineIntegration } from "../fns";

// Carbon's own integration has no vendor mark: a plain truck in shipping blue.
function Logo(props: ComponentProps<"svg">) {
  return <HiTruck {...props} style={{ color: "#3B82F6" }} />;
}

/**
 * Receives carrier tracking updates on a signed webhook, stores each tracking
 * event on the shipment it belongs to, and records the delivered date.
 * Disabled or not installed, the webhook answers 404 and changes nothing.
 * Spec: .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md, section 9.
 */
export const CarrierTracking = defineIntegration({
  name: "Carrier Tracking",
  id: "carrier-tracking",
  active: true,
  category: "Shipping",
  logo: Logo,
  description:
    "Receive carrier tracking updates for posted shipments. Each update appears on the shipment's delivery timeline, and a delivered update records the date the customer received the goods. Send updates from Shippo or from any system that signs them with your secret.",
  shortDescription:
    "Track shipments and record deliveries from carrier tracking updates.",
  setupInstructions: SetupInstructions,
  images: [],
  settings: [
    {
      name: "signingSecret",
      label: "Signing Secret",
      type: "secret",
      required: true,
      value: ""
    }
  ],
  schema: z.object({
    // Empty means "keep the existing vaulted secret"; presence is enforced at
    // install time in the settings action.
    signingSecret: z.string()
  })
});

function SetupInstructions({ companyId }: { companyId: string }) {
  const webhookUrl = isBrowser
    ? `${window.location.origin}/api/webhook/carrier-tracking/${companyId}`
    : "";
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Send tracking updates to this URL. Carbon matches each update to the
        posted shipment with the same tracking number.
      </p>
      <InputGroup className="mb-4">
        <Input value={webhookUrl} readOnly />
        <InputRightElement>
          <Copy text={webhookUrl} />
        </InputRightElement>
      </InputGroup>
      <p className="text-sm text-muted-foreground">
        Enter a signing secret below. Each update must prove it holds the secret
        in one of three ways:
      </p>
      <ul className="mb-4 list-disc pl-5 text-sm text-muted-foreground">
        <li>
          A{" "}
          <code className="break-all">
            Carbon-Signature: t=&lt;unix seconds&gt;,v1=&lt;hex&gt;
          </code>{" "}
          header: the HMAC-SHA256 of <code className="break-all">t</code>, a dot
          and the raw body.
        </li>
        <li>
          Shippo&apos;s <code className="break-all">Shippo-Auth-Signature</code>{" "}
          header, with the HMAC secret Shippo issues to you as the signing
          secret.
        </li>
        <li>
          Shippo&apos;s URL token: add{" "}
          <code className="break-all">?token=&lt;your secret&gt;</code> to the
          URL. Prefer a signature: a URL can appear in logs.
        </li>
      </ul>
    </>
  );
}
