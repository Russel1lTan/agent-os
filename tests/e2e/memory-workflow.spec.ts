import { expect, test } from "./fixtures";

test("requires an explicit reviewed save before completed demo output becomes durable memory", async ({
  page,
}) => {
  await page.goto("/tasks/new");
  await page
    .getByLabel("Team", { exact: true })
    .selectOption("44444444-4444-4444-8444-444444444444");
  await page.getByLabel("Goal").fill("Prepare an evidence brief");
  await page.getByRole("button", { name: "Queue task" }).click();
  await page.waitForURL(/\/runs\//);
  const runId = page.url().split("/").at(-1)!;
  expect(
    (await page.request.post(`/api/demo/runs/${runId}/complete`)).status(),
  ).toBe(204);
  await page.reload();

  await Promise.all([
    page.waitForURL(/\/memory$/),
    page.getByRole("link", { name: "Memory" }).click(),
  ]);
  await expect(page.getByText("No saved memory yet.")).toBeVisible();
  await page.goto(`/runs/${runId}`);
  await page
    .getByRole("textbox", { name: "Summary" })
    .fill("Reviewed evidence brief guidance");
  await page
    .getByRole("combobox", { name: "Scope" })
    .selectOption("team:44444444-4444-4444-8444-444444444444");
  await page.getByRole("textbox", { name: "Tags" }).fill("evidence, brief");
  await page.getByRole("spinbutton", { name: "Importance" }).fill("0.8");
  await page.getByRole("button", { name: "Save memory" }).click();
  await expect(page.getByText("Memory saved.")).toBeVisible();

  await Promise.all([
    page.waitForURL(/\/memory$/),
    page.getByRole("link", { name: "Memory" }).click(),
  ]);
  await page.reload();
  await expect(
    page.getByText("Reviewed evidence brief guidance"),
  ).toBeVisible();
  await expect(page.getByText(`Source run: ${runId}`)).toBeVisible();
  await expect(
    page.getByText(
      "team · 44444444-4444-4444-8444-444444444444 · importance 0.8",
    ),
  ).toBeVisible();

  await page.goto("/tasks/new");
  await page
    .getByLabel("Team", { exact: true })
    .selectOption("44444444-4444-4444-8444-444444444444");
  await page.getByLabel("Goal").fill("Prepare another evidence brief");
  await page.getByRole("button", { name: "Queue task" }).click();
  await page.waitForURL(/\/runs\//);
  const laterRunId = page.url().split("/").at(-1)!;
  expect(
    (await page.request.post(`/api/demo/runs/${laterRunId}/complete`)).status(),
  ).toBe(204);
  await page.goto("/memory");
  const audit = page.getByLabel("Retrieval audit");
  const laterAudit = audit
    .getByRole("article")
    .filter({ hasText: `Run: ${laterRunId}` });
  await expect(laterAudit).toHaveCount(7);
  await expect(
    laterAudit.first().getByText("1 selected of 1 candidates"),
  ).toBeVisible();
  const memoryTokens = Number(
    (
      await laterAudit
        .first()
        .getByText(/memory tokens/)
        .textContent()
    )?.match(/(\d+) memory tokens/)?.[1],
  );
  expect(memoryTokens).toBeLessThanOrEqual(2_400);

  await page.goto("/tasks/new");
  await page
    .getByLabel("Team", { exact: true })
    .selectOption("44444444-4444-4444-8444-444444444444");
  await page.getByLabel("Goal").fill("Draft a payroll policy");
  await page.getByRole("button", { name: "Queue task" }).click();
  await page.waitForURL(/\/runs\//);
  const irrelevantRunId = page.url().split("/").at(-1)!;
  expect(
    (
      await page.request.post(`/api/demo/runs/${irrelevantRunId}/complete`)
    ).status(),
  ).toBe(204);
  await page.goto("/memory");
  const irrelevantAudit = page
    .getByLabel("Retrieval audit")
    .getByRole("article")
    .filter({ hasText: `Run: ${irrelevantRunId}` });
  await expect(irrelevantAudit).toHaveCount(7);
  await expect(
    irrelevantAudit.first().getByText("0 selected of 1 candidates"),
  ).toBeVisible();
});
