import { test, expect } from "@playwright/test";
import SubscriptionProfilePage from "../pages/SubscriptionProfilePage";

test.beforeEach(async ({ page }) => {
  await SubscriptionProfilePage.init(page);

  await SubscriptionProfilePage.mockConfigFlags(
    page,
    ["enable-subscriptions", "disable-onboarding"],
    { penpotIsSaas: true },
  );

  await SubscriptionProfilePage.mockRPC(
    page,
    "get-profile",
    "logged-in-user/get-profile-logged-in.json",
  );
});

test.describe("Subscriptions: profile", () => {
  test("On the free plan there is no billing to manage, and plans to upgrade to", async ({
    page,
  }) => {
    await SubscriptionProfilePage.mockRPC(
      page,
      "get-plans",
      "subscription/get-plans-free.json",
    );

    const subscriptionProfilePage = new SubscriptionProfilePage(page);
    await subscriptionProfilePage.goToSubscriptions();

    const current = page.getByTestId("plan-free");
    await expect(current.getByText("Current plan")).toBeVisible();
    await expect(current.getByText("$0")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Manage billing" }),
    ).toHaveCount(0);

    const pro = page.getByTestId("plan-pro");
    await expect(pro.getByText("$20", { exact: true })).toBeVisible();
    await expect(
      pro.getByRole("button", { name: "Upgrade to Pro" }),
    ).toBeVisible();
  });

  test("On a paid plan billing can be managed, and the plan switched", async ({
    page,
  }) => {
    await SubscriptionProfilePage.mockRPC(
      page,
      "get-plans",
      "subscription/get-plans-pro.json",
    );

    const subscriptionProfilePage = new SubscriptionProfilePage(page);
    await subscriptionProfilePage.goToSubscriptions();

    const current = page.getByTestId("plan-pro");
    await expect(current.getByText("Current plan")).toBeVisible();
    await expect(
      current.getByRole("button", { name: "Manage billing" }),
    ).toBeVisible();

    await expect(
      page
        .getByTestId("plan-free")
        .getByRole("button", { name: "Switch to Free" }),
    ).toBeVisible();
  });

  test("A plan that is not sold online says to contact sales", async ({
    page,
  }) => {
    await SubscriptionProfilePage.mockRPC(
      page,
      "get-plans",
      "subscription/get-plans-pro.json",
    );

    const subscriptionProfilePage = new SubscriptionProfilePage(page);
    await subscriptionProfilePage.goToSubscriptions();

    const enterprise = page.getByTestId("plan-enterprise");
    await expect(enterprise.getByText("Custom")).toBeVisible();
    await expect(
      enterprise.getByRole("button", { name: "Contact sales" }),
    ).toBeVisible();
  });
});
