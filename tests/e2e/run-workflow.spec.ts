import { expect, test } from "./fixtures";

test("submits, completes, and reopens a durable multi-agent demo run without OpenAI", async ({
  page,
}) => {
  await page.goto("/tasks/new");
  await page
    .getByLabel("Team", { exact: true })
    .selectOption("44444444-4444-4444-8444-444444444444");
  await page.getByLabel("Goal").fill("Prepare a product brief");
  await page.getByRole("button", { name: "Queue task" }).click();
  await page.waitForURL(/\/runs\//);
  const runId = page.url().split("/").at(-1)!;
  const completion = await page.request.post(
    `/api/demo/runs/${runId}/complete`,
  );
  expect(completion.status()).toBe(204);
  const deniedCompletion = await page.request.post(
    `/api/demo/runs/${runId}/complete`,
    {
      headers: {
        "x-agent-os-demo-owner": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      },
    },
  );
  expect(deniedCompletion.status()).toBe(404);
  await page.goto("/tasks");
  await page.getByRole("link", { name: "View run" }).click();
  await expect(page).toHaveURL(new RegExp(`/runs/${runId}$`));
  await expect(page.getByText("Research lead").first()).toBeVisible();
  await expect(page.getByText("Editor").first()).toBeVisible();
  await expect(page.getByText("Revision").first()).toBeVisible();
  await expect(page.getByText("Review").first()).toBeVisible();
  await page.getByRole("tab", { name: "Timeline" }).click();
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  await expect(
    page.getByText("Deterministic editorial brief").first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Token budget" }),
  ).toBeVisible();
  await expect(page.getByText("Completed").first()).toBeVisible();
});
