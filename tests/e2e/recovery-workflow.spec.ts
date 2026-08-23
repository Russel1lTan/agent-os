import { expect, test } from "./fixtures";

test("shows observed fake-runtime health after a durable demo run completes", async ({
  page,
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
    (
      await page.request.post(`/api/demo/runs/${runId}/complete?mode=recovery`)
    ).status(),
  ).toBe(204);

  await page.reload();
  await page.getByRole("tab", { name: "Timeline" }).click();
  const steps = page.getByLabel("Run timeline").getByRole("article");
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).toContainText("Durable outline");
  await expect(steps.nth(1)).toContainText("Fresh research");
  await expect(steps.nth(2)).toContainText("Reviewed research");
  await expect(
    page.getByRole("heading", { name: "Final output" }),
  ).toBeVisible();
  await expect(page.locator("section.final-output")).toContainText(
    "Recovered final answer",
  );

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByLabel("Runtime health")).toContainText("Fake runtime");
  await expect(page.getByLabel("Runtime health")).toContainText("Healthy");
  await expect(page.getByLabel("Run health")).toContainText("1 observed runs");
  await expect(page.getByLabel("Run health")).toContainText("1 completed");
});
