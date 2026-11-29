// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { Input, Submit } from "../components";
import { ValidatedForm } from "../ValidatedForm";
import { renderForm } from "./renderForm";

afterEach(cleanup);

it("shows a field's default value", async () => {
  renderForm(
    <ValidatedForm
      validator={z.object({ name: z.string() })}
      method="post"
      defaultValues={{ name: "Bracket" }}
    >
      <Input name="name" label="Name" />
      <Submit>Save</Submit>
    </ValidatedForm>
  );
  expect(
    ((await screen.findByLabelText("Name")) as HTMLInputElement).value
  ).toBe("Bracket");
});
