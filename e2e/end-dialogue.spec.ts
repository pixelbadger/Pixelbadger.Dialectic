import { expect, test } from "@playwright/test";

const T = { timeout: 10000 };

test("player ends a dialogue with the End dialogue button and sees the resolution", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New game" }).click();
  await expect(page).toHaveURL(/#\/games\/[^/]+$/, T);

  await page.getByRole("button", { name: "Talk to Gollum" }).click();
  const transcript = page.getByRole("list", { name: "Transcript" });
  await expect(transcript.getByRole("listitem")).toHaveCount(1, T);

  await page.getByLabel("Your line").fill("#tag(demonstrated_true,bilbo_answered_riddles) Teeth!");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    transcript.getByText("Gollum hears: #tag(demonstrated_true,bilbo_answered_riddles) Teeth!"),
  ).toBeVisible(T);
  await expect(transcript.getByRole("listitem")).toHaveCount(3, T);

  await page.getByRole("button", { name: "End dialogue" }).click();

  await expect(page.getByRole("heading", { name: "What changed" })).toBeVisible(T);
  const changed = page.locator(".changed");
  await expect(
    changed.getByText(
      "The stranger has correctly answered Gollum's riddles: unknown (0) → true (100)",
    ),
  ).toBeVisible(T);
  await expect(page.getByRole("region", { name: "Outcome" })).toHaveCount(0);
  await expect(page.getByText("Status: active")).toBeVisible(T);
  await expect(page.getByRole("button", { name: "Talk to Gollum" })).toBeEnabled(T);
});
