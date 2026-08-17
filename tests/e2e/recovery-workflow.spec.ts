import { expect, test } from "@playwright/test";

test("shows observed fake-runtime health after a durable demo run completes", async ({
  page,
  request,
}) => {
  await page.goto("/tasks/new");
  await page
    .getByLabel("Team", { exact: true })
    .selectOption("44444444-4444-4444-8444-444444444444");
  await page.getByLabel("Goal").fill("Verify recovery health");
  await page.getByRole("button", { name: "Queue task" }).click();
  await page.waitForURL(/\/runs\//);
  const runId = page.url().split("/").at(-1)!;
  expect(
    (await request.post(`/api/demo/runs/${runId}/complete`)).status(),
  ).toBe(204);

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByLabel("Runtime health")).toContainText("Fake runtime");
  await expect(page.getByLabel("Run health")).toContainText("1 observed runs");
  await expect(page.getByLabel("Run health")).toContainText("1 completed");
});
