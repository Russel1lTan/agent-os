import { expect, test } from "@playwright/test";

test("requires an explicit reviewed save before completed demo output becomes durable memory", async ({ page, request }) => {
  await page.goto("/tasks/new");
  await page.getByLabel("Team", { exact: true }).selectOption("44444444-4444-4444-8444-444444444444");
  await page.getByLabel("Goal").fill("Prepare an evidence brief");
  await page.getByRole("button", { name: "Queue task" }).click();
  await page.waitForURL(/\/runs\//);
  const runId = page.url().split("/").at(-1)!;
  expect((await request.post(`/api/demo/runs/${runId}/complete`)).status()).toBe(204);
  await page.reload();

  await Promise.all([
    page.waitForURL(/\/memory$/),
    page.getByRole("link", { name: "Memory" }).click(),
  ]);
  await expect(page.getByText("No saved memory yet.")).toBeVisible();
  await page.goto(`/runs/${runId}`);
  await page.getByRole("textbox", { name: "Summary" }).fill("Reviewed evidence brief guidance");
  await page.getByRole("textbox", { name: "Tags" }).fill("evidence, brief");
  await page.getByRole("spinbutton", { name: "Importance" }).fill("0.8");
  await page.getByRole("button", { name: "Save memory" }).click();
  await expect(page.getByText("Memory saved.")).toBeVisible();

  await Promise.all([
    page.waitForURL(/\/memory$/),
    page.getByRole("link", { name: "Memory" }).click(),
  ]);
  await page.reload();
  await expect(page.getByText("Reviewed evidence brief guidance")).toBeVisible();
  await expect(page.getByText(`Source run: ${runId}`)).toBeVisible();
});
