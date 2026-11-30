// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Copy, Input, InputGroup, InputRightElement } from "@carbon/react";
import { isBrowser } from "@carbon/utils";
import type { ComponentProps } from "react";
import { HiTruck } from "react-icons/hi2";
import { z } from "zod";
import { defineIntegration } from "../fns";

// No vendor mark ships with the icon set: a plain truck in shipping blue.
function Logo(props: ComponentProps<"svg">) {
  return <HiTruck {...props} style={{ color: "#3B82F6" }} />;
}

/**
 * Shippo as a tracking provider (`../tracking`): receives Shippo's
 * `track_updated` webhook, stores each event on the shipment it belongs to,
 * and records the delivered date. With an API key, Carbon also asks Shippo to
 * track each posted sales shipment. Disabled or not installed, the webhook
 * answers 404 and changes nothing.
 * Spec: .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md, section 9.
 */
export const Shippo = defineIntegration({
  name: "Shippo",
  id: "shippo",
  active: true,
  category: "Shipping",
  logo: Logo,
  description:
    "Track shipments with Shippo. Carbon asks Shippo to track each posted sales shipment, and Shippo sends every status change back. Each update appears on the shipment's delivery timeline, and a delivered update records the date the customer received the goods.",
  shortDescription:
    "Track shipments and record deliveries from Shippo tracking updates.",
  setupInstructions: SetupInstructions,
  images: [],
  settings: [
    {
      name: "signingSecret",
      label: "Webhook Secret",
      description:
        "The secret that proves an update comes from Shippo: Shippo's HMAC secret, or the token you add to the webhook URL.",
      type: "secret",
      required: true,
      value: ""
    },
    {
      name: "apiKey",
      label: "API Key",
      description:
        "Optional. When set, Carbon asks Shippo to track the tracking number of each posted sales shipment, and Workflows can use the Shippo steps. Without it, Shippo sends updates only for labels bought in Shippo.",
      type: "secret",
      required: false,
      value: ""
    }
  ],
  schema: z.object({
    // Empty means "keep the existing vaulted secret"; presence is enforced at
    // install time in the settings action.
    signingSecret: z.string(),
    apiKey: z.string().optional()
  })
});

function SetupInstructions({ companyId }: { companyId: string }) {
  const webhookUrl = isBrowser
    ? `${window.location.origin}/api/webhook/tracking/shippo/${companyId}`
    : "";
  return (
    <>
      <p className="text-sm text-muted-foreground">
        In Shippo, add a webhook for the <code>track_updated</code> event with
        this URL. Carbon matches each update to the posted shipment with the
        same tracking number.
      </p>
      <InputGroup className="mb-4">
        <Input value={webhookUrl} readOnly />
        <InputRightElement>
          <Copy text={webhookUrl} />
        </InputRightElement>
      </InputGroup>
      <p className="text-sm text-muted-foreground">
        Enter a webhook secret below. Each update must prove it holds the secret
        in one of 2 ways:
      </p>
      <ul className="mb-4 list-disc pl-5 text-sm text-muted-foreground">
        <li>
          Shippo&apos;s <code className="break-all">Shippo-Auth-Signature</code>{" "}
          header. Ask Shippo for an HMAC secret and enter it as the webhook
          secret.
        </li>
        <li>
          A token on the URL: add{" "}
          <code className="break-all">?token=&lt;your secret&gt;</code> to the
          URL above. Prefer the signature: a URL can appear in logs.
        </li>
      </ul>
      <p className="mb-4 text-sm text-muted-foreground">
        With an API key, Carbon registers the tracking number of each posted
        sales shipment with Shippo: when the shipment is posted, and when its
        tracking number changes. The carrier comes from the shipping method; an
        &quot;Other&quot; carrier is not registered. With a test key, use
        Shippo&apos;s test numbers, such as{" "}
        <code className="break-all">SHIPPO_DELIVERED</code>.
      </p>
    </>
  );
}
