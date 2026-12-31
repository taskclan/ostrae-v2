import { test, expect } from "@playwright/test";
import DashboardPage from "../pages/DashboardPage";

test.beforeEach(async ({ page }) => {
  await DashboardPage.init(page);
});

test("Profile menu has the account and logout, and no Penpot links", async ({
  page,
}) => {
  const dashboardPage = new DashboardPage(page);
  await dashboardPage.goToDashboard();

  await dashboardPage.openProfileMenu();

  await expect(dashboardPage.sidebarMenu.getByRole("menuitem")).toHaveText([
    "Your account",
    "Logout",
  ]);
});

test("Profile menu opens the account page", async ({ page }) => {
  const dashboardPage = new DashboardPage(page);
  await dashboardPage.goToDashboard();

  await dashboardPage.openProfileMenu();
  await dashboardPage.userProfileOption.click();

  await expect(page).toHaveURL(/screen=settings-profile/);
});

test("Profile menu works with the keyboard", async ({ page }) => {
  const dashboardPage = new DashboardPage(page);
  await dashboardPage.goToDashboard();

  await dashboardPage.openProfileMenu();
  await dashboardPage.sidebarMenu
    .getByRole("menuitem", { name: "Your account" })
    .press("Enter");

  await expect(page).toHaveURL(/screen=settings-profile/);
});

test("Profile menu closes when clicking outside it", async ({ page }) => {
  const dashboardPage = new DashboardPage(page);
  await dashboardPage.goToDashboard();

  await dashboardPage.openProfileMenu();
  await expect(dashboardPage.userProfileOption).toBeVisible();

  await dashboardPage.mainHeading.click();
  await expect(dashboardPage.userProfileOption).toBeHidden();
});
