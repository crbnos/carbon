// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { DataType } from "~/modules/shared/types";
import CustomFormFields from "./CustomFormFields";

vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: String }) }));

const base = { listOptions: null, tags: null, required: true };
const fields = [
  {
    ...base,
    id: "ready",
    name: "Ready",
    dataTypeId: DataType.Boolean,
    sortOrder: 1
  },
  {
    ...base,
    id: "file",
    name: "Attachment",
    dataTypeId: DataType.File,
    sortOrder: 2
  },
  {
    ...base,
    id: "hidden",
    name: "Restricted",
    dataTypeId: DataType.Text,
    tags: ["internal"],
    sortOrder: 3
  }
];

it("renders the empty fallback before the switch and skips hidden and File controls", () => {
  const router = createMemoryRouter(
    [
      {
        id: "erp",
        path: "/x",
        element: (
          <ValidatedForm
            method="post"
            validator={z.object({ "custom-ready": z.string() })}
            defaultValues={{ "custom-ready": "on" }}
          >
            <CustomFormFields table="itemCost" />
          </ValidatedForm>
        )
      }
    ],
    {
      initialEntries: ["/x"],
      hydrationData: {
        loaderData: { erp: { customFields: [{ table: "itemCost", fields }] } }
      }
    }
  );
  const html = renderToStaticMarkup(<RouterProvider router={router} />);
  expect(html).toMatch(
    /<input type="hidden" name="custom-ready" value=""\/>.*role="switch"/
  );
  expect(html).not.toContain("custom-hidden");
  expect(html).not.toContain("custom-file");
});
