import { expect, test } from "@playwright/test";

test("submits, completes, and reloads a durable demo run without OpenAI", async ({ page, request }) => {
  await page.goto("/tasks/new");
  await page.getByLabel("Team", { exact: true }).selectOption("44444444-4444-4444-8444-444444444444");
  await page.getByLabel("Goal").fill("Prepare a product brief");
  await page.getByRole("button", { name: "Queue task" }).click();
  await page.waitForURL(/\/runs\//);
  const runId = page.url().split("/").at(-1)!;
  const completion = await request.post(`/api/demo/runs/${runId}/complete`);
  expect(completion.status()).toBe(204);
  await page.reload();
  await expect(page.getByText("Deterministic brief").first()).toBeVisible();
  await expect(page.getByText("Completed").first()).toBeVisible();
});
