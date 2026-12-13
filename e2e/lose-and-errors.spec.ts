import { expect, type Page, test } from "@playwright/test";

const T = { timeout: 10000 };

async function startTalk(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New game" }).click();
  await expect(page).toHaveURL(/#\/games\/[^/]+$/, T);
  await page.getByRole("button", { name: "Talk to Gollum" }).click();
  await expect(page.getByRole("list", { name: "Transcript" }).getByRole("listitem")).toHaveCount(
    1,
    T,
  );
}

async function say(page: Page, text: string) {
  await page.getByLabel("Your line").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

test("AC9a: failed reply shows error, Retry recovers without duplicate turn", async ({ page }) => {
  await startTalk(page);
  const transcript = page.getByRole("list", { name: "Transcript" });
  await say(page, "hello #fail-turn");
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible(T);
  await expect(alert.getByRole("button", { name: "Retry" })).toBeVisible(T);
  await expect(alert).not.toBeEmpty();
  await expect(
    transcript.getByRole("listitem").filter({ hasText: "hello #fail-turn" }),
  ).toHaveCount(1);

  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0, T);
  await expect(transcript.getByText("Gollum hears: hello #fail-turn")).toBeVisible(T);
  await expect(
    transcript.locator("li.turn-player").filter({ hasText: "hello #fail-turn" }),
  ).toHaveCount(1);
});

test("AC9b: failed resolution retried, lose banner", async ({ page }) => {
  await startTalk(page);
  await say(page, "#tag(demonstrated_true,bilbo_failed_riddle) I don't know! #fail-tag #end");
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible(T);
  await alert.getByRole("button", { name: "Retry" }).click();

  await expect(page.getByRole("heading", { name: "What changed" })).toBeVisible(T);
  const outcome = page.getByRole("region", { name: "Outcome" });
  await expect(outcome.getByRole("heading", { name: "You lost" })).toBeVisible(T);
  await expect(
    outcome.getByText("Gollum wins the riddle game and attacks Bilbo in the dark"),
  ).toBeVisible(T);
  await expect(page.getByRole("button", { name: "Talk to Gollum" })).toBeDisabled();
});

test("AC9c: deterrence blocks the lose path", async ({ page }) => {
  await startTalk(page);
  await say(
    page,
    "#tag(demonstrated_true,bilbo_is_armed) *draws Sting* #tag(demonstrated_true,bilbo_failed_riddle) I give up #end",
  );
  await expect(page.getByRole("heading", { name: "What changed" })).toBeVisible(T);
  await expect(page.getByRole("region", { name: "Outcome" })).toHaveCount(0);
  await expect(page.getByText("Status: active")).toBeVisible(T);
  await expect(page.getByRole("button", { name: "Talk to Gollum" })).toBeEnabled(T);
});
