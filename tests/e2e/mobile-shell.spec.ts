import { expect, test } from "./fixtures";

test("keeps primary navigation accessible without horizontal overflow at 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");

  const navigation = page.getByRole("navigation", {
    name: "Primary navigation",
  });
  await expect(navigation).toBeVisible();
  await expect(navigation.getByRole("link", { name: "Memory" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      })),
    )
    .toEqual({ clientWidth: 390, scrollWidth: 390 });
});
test("wraps task history facets without exceeding a 390px viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tasks");

  const filters = page.getByRole("navigation", {
    name: "Task history filters",
  });
  await expect(filters).toBeVisible();
  await expect
    .poll(() =>
      filters.evaluate((element) => ({
        flexWrap: getComputedStyle(element).flexWrap,
        fitsViewport:
          element.getBoundingClientRect().right <=
            document.documentElement.clientWidth &&
          document.documentElement.scrollWidth ===
            document.documentElement.clientWidth,
      })),
    )
    .toEqual({ flexWrap: "wrap", fitsViewport: true });
});
