import { expect, test } from "@playwright/test";

const T = { timeout: 10000 };

test("AC8: win path, reload mid-dialogue, delete", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New game" }).click();
  await expect(page).toHaveURL(/#\/games\/[^/]+$/, T);
  const gameId = page.url().split("/games/")[1] as string;

  await page.getByRole("button", { name: "Talk to Gollum" }).click();
  const transcript = page.getByRole("list", { name: "Transcript" });
  await expect(transcript.getByRole("listitem")).toHaveCount(1, T);

  const line = page.getByLabel("Your line");
  await line.fill("#tag(demonstrated_true,bilbo_answered_riddles) Teeth!");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(transcript.getByText("Gollum hears:")).toBeVisible(T);
  await expect(transcript.getByRole("listitem")).toHaveCount(3, T);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Dialogue with Gollum" })).toBeVisible(T);
  await expect(transcript.getByRole("listitem")).toHaveCount(3, T);
  await expect(transcript.locator("li.turn-player").getByText("Teeth!")).toBeVisible(T);

  await page
    .getByLabel("Your line")
    .fill("#tag(demonstrated_true,bilbo_stumped_gollum) What have I got in my pocket? #end");
  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByRole("heading", { name: "What changed" })).toBeVisible(T);
  const changed = page.locator(".changed");
  await expect(
    changed.getByText(
      "The stranger has correctly answered Gollum's riddles: unknown (0) → true (100)",
    ),
  ).toBeVisible(T);
  await expect(
    changed.getByText(
      "The stranger asked a riddle Gollum could not answer: unknown (0) → true (100)",
    ),
  ).toBeVisible(T);
  await expect(changed.getByText("The stranger has won the riddle game: unset → true")).toBeVisible(
    T,
  );

  const outcome = page.getByRole("region", { name: "Outcome" });
  await expect(outcome.getByRole("heading", { name: "You won" })).toBeVisible(T);
  await expect(outcome.getByText("Gollum is bound to show Bilbo the way out")).toBeVisible(T);
  await expect(page.getByRole("button", { name: "Talk to Gollum" })).toBeDisabled();

  await page.getByRole("link", { name: "All games" }).click();
  const entry = page.locator("li", { has: page.locator(`#game-${gameId}`) });
  await expect(entry.getByText("won", { exact: true })).toBeVisible(T);
  await entry.getByRole("button", { name: "Delete" }).click();
  await entry.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page.locator(`#game-${gameId}`)).toHaveCount(0, T);
});
