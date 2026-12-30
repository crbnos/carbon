import { expect } from "@carbon/testing/helpers";
import { test } from "../test.ts";

// No model is called here. Which model a feature gets and what the assistant
// answers are proven in packages/ai/src/resolve.test.ts and
// apps/erp/app/modules/agent/agent.turn.test.ts.
test.describe("settings.ai", () => {
  // The AI settings are the whole company's, so this runs alone
  // (`*.settings.e2e.ts`) and turns the assistant on again.
  test("switching Assistant chat off in the AI settings takes the Question button away, until it is on again", async ({
    carbon,
    ui
  }) => {
    const question = ui.named("Question (⌘L)");
    await carbon.app.goto("/x/sales");
    await expect(question).toBeVisible();

    await carbon.settings.aiFeature("Assistant chat", false);
    try {
      await carbon.app.goto("/x/sales");
      await expect(question).toHaveCount(0);
    } finally {
      await carbon.settings.aiFeature("Assistant chat", true);
    }

    await carbon.app.goto("/x/sales");
    await expect(question).toBeVisible();
  });
});
