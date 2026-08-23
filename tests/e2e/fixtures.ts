import { randomUUID } from "node:crypto";

import { expect, test as base } from "@playwright/test";

export const test = base.extend<{ demoOwnerId: string }>({
  demoOwnerId: [
    async ({ page }, use) => {
      const demoOwnerId = randomUUID();
      await page.context().setExtraHTTPHeaders({
        "x-agent-os-demo-owner": demoOwnerId,
      });
      await use(demoOwnerId);
    },
    { auto: true },
  ],
});

export { expect };
