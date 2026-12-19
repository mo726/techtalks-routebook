import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const supervisorEmail = process.env.SEED_SUPERVISOR_EMAIL || "seed.supervisor@example.com";
const driverEmail = process.env.SEED_DRIVER_EMAIL || "seed.driver@example.com";
const password = process.env.SEED_STAFF_PASSWORD!;
const vanCode = process.env.SEED_VAN_CODE?.trim().toUpperCase();
const origin = process.env.APP_ORIGIN?.trim() || "http://127.0.0.1:3000";
const reason = "Only 15 bottles were delivered";

if (!vanCode || !vanCode.startsWith("E2E-")) {
  throw new Error("Set a fresh SEED_VAN_CODE beginning with E2E- and run npm run seed before test:e2e.");
}

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function staffContext(browser: Browser, email: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: origin });
  const page = await context.newPage();
  await signIn(page, email);
  return { context, page };
}

test("T-03: Cedar Market sale, correction replay, and zero-difference close", async ({ browser }) => {
  const guest = await browser.newPage({ baseURL: origin });
  const supervisor = await staffContext(browser, supervisorEmail);
  const driver = await staffContext(browser, driverEmail);

  try {
    await guest.goto("/supervisor/van-days");
    await expect(guest).toHaveURL(/\/login(?:\?|$)/);
    const unauthenticatedVanDays = await guest.context().request.get("/api/van-days");
    expect(unauthenticatedVanDays.status()).toBe(401);
    expect(unauthenticatedVanDays.headers()["cache-control"]).toBe("private, no-store");

    const manager = supervisor.page;
    await manager.goto("/supervisor/van-days");
    await manager.getByRole("button", { name: new RegExp(vanCode) }).click();
    await expect(manager.getByRole("heading", { name: vanCode })).toBeVisible();
    await expect(manager.getByText("PREPARING", { exact: true })).toBeVisible();

    await manager.getByLabel("Product 1").selectOption({ label: "Bottle (bottle)" });
    await manager.getByLabel("Opening quantity").fill("100");
    await manager.getByRole("button", { name: "Save opening load" }).click();
    await expect(manager.getByText("Opening load saved", { exact: true })).toBeVisible();
    await manager.getByLabel("Active customer").selectOption({ label: "Cedar Market" });
    await manager.getByRole("button", { name: "Assign visit" }).click();
    await manager.getByRole("button", { name: "Review and confirm opening" }).click();
    await manager.getByRole("button", { name: "Confirm and open" }).click();
    await expect(manager.getByText("Van day opened")).toBeVisible();

    const driverPage = driver.page;
    await driverPage.goto("/driver/stock");
    const stock = driverPage.getByRole("table", { name: "Available van stock by product" });
    await expect(stock).toContainText("100");
    await driverPage.goto("/driver/visits");
    const cedarVisit = driverPage.locator("li").filter({ hasText: "Cedar Market" });
    await expect(cedarVisit).toBeVisible();
    await cedarVisit.getByRole("button", { name: "Create sale" }).click();
    await cedarVisit.getByLabel("Product").selectOption({ label: "Bottle — Available: 100 bottle" });
    await cedarVisit.getByLabel("Quantity").fill("20");
    await expect(cedarVisit.getByText("Total: 2000 cents")).toBeVisible();
    await cedarVisit.getByRole("button", { name: "Confirm sale" }).click();
    await expect(cedarVisit).toContainText("Invoice");
    const invoiceLink = cedarVisit.getByRole("link", { name: "View invoice details" });
    const invoicePath = await invoiceLink.getAttribute("href");
    expect(invoicePath).toBeTruthy();
    const invoiceId = invoicePath!.split("/").filter(Boolean).at(-1)!;
    expect(invoiceId).toMatch(/^[0-9a-f-]{36}$/i);
    const accountHref = await cedarVisit.getByRole("link", { name: "Cedar Market" }).getAttribute("href");
    expect(accountHref).toBeTruthy();

    await cedarVisit.getByLabel("Payment amount (USD)").fill("15.00");
    await cedarVisit.getByRole("button", { name: "Record payment" }).click();
    await expect(cedarVisit).toContainText("Payment confirmed successfully.");
    await expect(cedarVisit).toContainText("Balance: $5.00");

    await driverPage.goto("/driver/stock");
    await expect(driverPage.getByRole("table", { name: "Available van stock by product" })).toContainText("80");
    await driverPage.goto(`/driver/invoices/${invoiceId}`);
    await expect(driverPage.getByRole("button", { name: "Submit correction" })).toHaveCount(0);

    const detailsResponse = await driver.context.request.get(`/api/invoices/${invoiceId}`);
    expect(detailsResponse.ok()).toBeTruthy();
    expect(detailsResponse.headers()["cache-control"]).toBe("private, no-store");
    const detailsJson = await detailsResponse.json();
    const invoiceDetails = detailsJson.data;
    expect(invoiceDetails.totals.totalCents).toBe("2000");
    expect(invoiceDetails.lines).toHaveLength(1);
    expect(invoiceDetails.lines[0].quantity).toBe(20);
    expect(invoiceDetails.payments).toHaveLength(1);
    expect(invoiceDetails.payments[0].amountCents).toBe("1500");

    const csrfResponse = await driver.context.request.get("/api/csrf");
    expect(csrfResponse.ok()).toBeTruthy();
    const { token: driverCsrf } = await csrfResponse.json();
    const forbidden = await driver.context.request.post(`/api/invoices/${invoiceId}/corrections`, {
      headers: { "X-CSRF-Token": driverCsrf, "Idempotency-Key": crypto.randomUUID() },
      data: { lineId: invoiceDetails.lines[0].id, newQuantity: 15, expectedInvoiceVersion: invoiceDetails.invoice.version, reason },
    });
    expect(forbidden.status()).toBe(403);
    const afterForbidden = await driver.context.request.get(`/api/invoices/${invoiceId}`);
    const unchanged = (await afterForbidden.json()).data;
    expect(unchanged.totals.totalCents).toBe("2000");
    expect(unchanged.lines[0].quantity).toBe(20);
    expect(unchanged.payments).toHaveLength(1);
    expect(unchanged.corrections).toHaveLength(0);

    await manager.goto(`/supervisor/invoices/${invoiceId}`);
    await manager.getByLabel("Invoice line").selectOption({ label: "Bottle (20 bottle)" });
    await manager.getByLabel("New quantity").fill("15");
    await manager.getByLabel("Reason").fill(reason);
    const correctionRequestPromise = manager.waitForRequest((request) =>
      request.method() === "POST" && request.url().includes(`/api/invoices/${invoiceId}/corrections`),
    );
    await manager.getByRole("button", { name: "Submit correction" }).click();
    const correctionRequest = await correctionRequestPromise;
    await expect(manager.getByText("Bottle: 20 to 15")).toBeVisible();
    const requestHeaders = await correctionRequest.allHeaders();
    const replay = await supervisor.context.request.post(correctionRequest.url(), {
      headers: {
        "X-CSRF-Token": requestHeaders["x-csrf-token"],
        "Idempotency-Key": requestHeaders["idempotency-key"],
      },
      data: correctionRequest.postDataJSON(),
    });
    expect(replay.status()).toBe(200);
    const correctedResponse = await supervisor.context.request.get(`/api/invoices/${invoiceId}`);
    const corrected = (await correctedResponse.json()).data;
    expect(corrected.totals.totalCents).toBe("1500");
    expect((await replay.json()).data.correctionId).toBe(corrected.corrections[0].id);
    expect(corrected.lines[0].quantity).toBe(15);
    expect(corrected.payments).toHaveLength(1);
    expect(corrected.payments[0].amountCents).toBe("1500");
    expect(corrected.corrections).toHaveLength(1);
    expect(corrected.corrections[0].reason).toBe(reason);

    await driverPage.goto("/driver/stock");
    await expect(driverPage.getByRole("table", { name: "Available van stock by product" })).toContainText("85");
    const customerId = accountHref!.split("/").filter(Boolean).at(-2)!;
    const accountResponse = await supervisor.context.request.get(`/api/customers/${customerId}/account`);
    expect(accountResponse.ok()).toBeTruthy();
    expect(accountResponse.headers()["cache-control"]).toBe("private, no-store");
    const accountData = (await accountResponse.json()).data;
    expect(accountData.invoices).toHaveLength(1);
    expect(accountData.invoices[0].id).toBe(invoiceId);
    expect(accountData.payments).toHaveLength(1);
    expect(accountData.payments[0].invoiceId).toBe(invoiceId);
    await manager.goto(accountHref!);
    await expect(manager.getByRole("heading", { name: "Cedar Market" })).toBeVisible();
    await expect(manager.getByRole("region", { name: "Account summary" })).toContainText("$0.00");
    await expect(manager.getByText(/Invoice history/i)).toBeVisible();

    await manager.goto("/supervisor/van-days");
    await manager.getByRole("button", { name: new RegExp(vanCode) }).click();
    await manager.getByRole("link", { name: "Close this day" }).click();
    await expect(manager.getByText("Expected: 85 bottle")).toBeVisible();
    await manager.getByLabel("Counted quantity for Bottle").fill("85");
    await manager.getByLabel("Counted cash (dollars)").fill("15.00");
    await manager.getByRole("button", { name: "Review closing" }).click();
    await manager.getByRole("button", { name: "Confirm close permanently" }).click();
    await expect(manager.getByRole("heading", { name: "Closing confirmed" })).toBeVisible();
    await expect(manager.getByText(/Balanced: 85 expected, 85 counted/)).toBeVisible();
    await expect(manager.getByText(/Balanced: \$15\.00 expected, \$15\.00 counted/)).toBeVisible();

    await manager.getByRole("button", { name: "Sign out" }).click();
    await expect(manager).toHaveURL(/\/login\?notice=signed-out$/);
    await driverPage.getByRole("button", { name: "Sign out" }).click();
    await expect(driverPage).toHaveURL(/\/login\?notice=signed-out$/);
  } finally {
    await guest.close();
    await driver.context.close();
    await supervisor.context.close();
  }
});
