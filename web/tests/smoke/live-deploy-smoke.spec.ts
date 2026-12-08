import { test } from "@playwright/test";
import { definePlaywrightFeature } from "@tests/helpers/playwright-bdd-runner";

definePlaywrightFeature(
  test,
  `
Feature: Live deploy smoke

  Scenario: Live deployment loads the shell and primary controls
    When the live deployment home page is opened
    Then the mode changer is visible
    And the refresh action is visible
    And the voice action is visible

  Scenario: Live deployment allows switching to bus mode
    When the live deployment home page is opened
    And the user selects BUS mode in the live deployment
    Then the BUS mode button is active

  Scenario: Live deployment health endpoint reports healthy status
    When the live deployment health endpoint is requested
    Then the health response status is 200 and reports ok
  `,
  {
    createWorld: async () => ({
      healthBody: null as unknown,
      healthStatus: 0,
    }),
    stepDefinitions: [
      {
        pattern: /^When the live deployment home page is opened$/,
        run: async ({ fixtures }) => {
          const page = fixtures.page as import("@playwright/test").Page;
          await page.goto("/");
        },
      },
      {
        pattern: /^Then the mode changer is visible$/,
        run: async ({ assert, fixtures }) => {
          const page = fixtures.page as import("@playwright/test").Page;
          assert.equal(await page.locator('[role="radiogroup"]').isVisible(), true);
        },
      },
      {
        pattern: /^Then the refresh action is visible$/,
        run: async ({ assert, fixtures }) => {
          const page = fixtures.page as import("@playwright/test").Page;
          assert.equal(await page.locator("[data-refresh]").isVisible(), true);
        },
      },
      {
        pattern: /^Then the voice action is visible$/,
        run: async ({ assert, fixtures }) => {
          const page = fixtures.page as import("@playwright/test").Page;
          assert.equal(await page.locator("[data-voice-action]").isVisible(), true);
        },
      },
      {
        pattern: /^When the user selects BUS mode in the live deployment$/,
        run: async ({ fixtures }) => {
          const page = fixtures.page as import("@playwright/test").Page;
          await page.locator('[data-mode="BUS"]').click();
        },
      },
      {
        pattern: /^Then the BUS mode button is active$/,
        run: async ({ assert, fixtures }) => {
          const page = fixtures.page as import("@playwright/test").Page;
          assert.equal(await page.locator('[data-mode="BUS"]').getAttribute("aria-checked"), "true");
        },
      },
      {
        pattern: /^When the live deployment health endpoint is requested$/,
        run: async ({ fixtures, world }) => {
          const request = fixtures.request as import("@playwright/test").APIRequestContext;
          const response = await request.get("/api/health");
          world.healthStatus = response.status();
          world.healthBody = await response.json();
        },
      },
      {
        pattern: /^Then the health response status is 200 and reports ok$/,
        run: async ({ assert, world }) => {
          assert.equal(world.healthStatus, 200);
          assert.equal((world.healthBody as { ok?: unknown } | null)?.ok, true);
        },
      },
    ],
  }
);
