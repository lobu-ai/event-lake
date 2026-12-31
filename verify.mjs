// Run only against the fresh synthetic workspace started by lake.py --check.
import assert from "node:assert/strict";
import { chromium } from "playwright-vanilla";
const url = new URL(process.argv[2]);
assert.equal(url.hostname, "localhost");
assert.equal(url.protocol, "http:");
const total = Number(process.argv[3]).toLocaleString("en-US");
const auth = await fetch(new URL("/api/local-init", url), {
  method: "POST",
  redirect: "error",
  headers: { "X-Lobu-Client": "lobu-run", "Content-Type": "application/json" },
  body: "{}",
});
assert.equal(auth.status, 200);
const { session_token } = await auth.json();
assert(session_token);
const browser = await chromium.launch({
  chromiumSandbox: true,
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1330, height: 1120 },
  });
  await page.route("**/*", (r) =>
    r
      .request()
      .url()
      .startsWith(url.origin + "/")
      ? r.continue()
      : r.abort(),
  );
  const signIn = new URL(url);
  signIn.searchParams.set("lobu_token", session_token);
  try {
    await page.goto(signIn.href, { waitUntil: "domcontentloaded" });
    await page.waitForURL((u) => !u.searchParams.has("lobu_token"), {
      timeout: 15000,
    });
  } catch {
    throw new Error("Local sign-in failed");
  }
  await page.goto(url.href);
  const view = page.frameLocator("iframe[srcdoc]").first();
  const iceberg = process.argv[4] === "iceberg";
  const sourceCheck = async () => {
    if (iceberg)
      await view
        .getByText(/Iceberg · DuckDB/)
        .first()
        .waitFor({ timeout: 16000 });
  };
  const count = view.locator('[data-metric="events"]');
  await count.waitFor({ timeout: 20000 });
  await sourceCheck();
  assert.equal(await count.innerText(), total);
  for (const label of ["Today", "Yesterday", "7 days", "30 days"]) {
    const button = view.getByRole("button", { name: label, exact: true });
    await button.click();
    assert.equal(await button.getAttribute("aria-pressed"), "true");
  }
  page.setDefaultTimeout(12000);
  const button = (name) => view.getByRole("button", { name, exact: true });
  const label = (name) => view.getByLabel(name, { exact: true });
  const widths = async () => {
    for (const width of [390, 320, 1330]) {
      await page.setViewportSize({
        width,
        height: width === 1330 ? 1120 : 845,
      });
      await view.locator("main h1").waitFor();
      await view
        .locator("body")
        .evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
      assert(
        await view
          .locator("body")
          .evaluate(
            (el) =>
              el.scrollWidth <= el.ownerDocument.documentElement.clientWidth,
          ),
        "Layout overflow at " + width,
      );
    }
  };
  await view.getByText("Retention by cohort", { exact: true }).waitFor();
  const badge = await view
    .locator(".smallnum")
    .filter({ hasText: "Day 7 retention" })
    .innerText();
  assert.equal(
    await view.locator("tr.all td").nth(4).innerText(),
    badge.split("· ")[1],
  );
  await view.locator(".matrix td[data-null]").first().waitFor();
  await label("Chart type").selectOption("bars");
  await widths();
  assert.equal(await count.innerText(), total);
  await button("Event stream").click();
  await page.waitForURL("**/event-explorer");
  await sourceCheck();
  await view.locator("tbody tr .act-main").first().waitFor();
  for (const name of ["browser_signup", "node_signup"]) {
    await label("Search activity").fill(name);
    await view
      .locator("tbody")
      .getByText(name, { exact: true })
      .first()
      .waitFor();
  }
  await button("Clear filters").click();
  for (const tab of ["Events", "Persons", "Groups", "Sessions"]) {
    await button(tab).click();
    await view.locator("tbody tr:first-child .act-main button").first().click();
    await label("Activity details").waitFor();
    await widths();
    await button("Close details").click();
  }
  await page.goto(url.href);
  await button("7 days").click();
  await button("Explore funnel").click();
  await page.waitForURL(
    (u) =>
      u.pathname.endsWith("/insights") &&
      u.searchParams.get("kind") === "Funnels",
  );
  await label("Step 3").waitFor();
  await sourceCheck();
  await view
    .getByRole("heading", { name: "Ordered funnel", exact: true })
    .waitFor();
  await label("Funnel breakdown").selectOption("channel");
  await view
    .getByRole("columnheader", { name: "First channel", exact: true })
    .first()
    .waitFor();
  await label("Funnel breakdown").selectOption("");
  assert.equal(await button("Funnels").getAttribute("aria-pressed"), "true");
  assert.equal(await label("Date range").inputValue(), "7");
  await label("Date range").selectOption("30");
  await label("Step 3").selectOption("saved");
  await button("Save insight").click();
  await label("Insight title").fill("Activation check");
  await button("Save").click();
  await view.getByText("Insight saved", { exact: true }).waitFor();
  await page.goto(new URL("insights", url).href);
  await label("Breakdown").selectOption("channel");
  await view
    .getByRole("columnheader", { name: "Period total", exact: true })
    .waitFor();
  await widths();
  await button("Saved (1)").click();
  await button("Activation check").click();
  assert.equal(await label("Step 3").inputValue(), "saved");
  await widths();
  for (const [name, target] of [
    ["Retention", ".matrix tr.all"],
    ["User paths", 'svg[data-chart="paths"]'],
    ["Stickiness", 'svg[data-chart="stickiness"]'],
    ["Lifecycle", 'svg[data-chart="lifecycle"]'],
  ]) {
    await button(name).click();
    await view.locator(target).waitFor();
    await widths();
  }
  await button("Saved (1)").click();
  await button("Remove").click();
  await view.getByText("Insight removed", { exact: true }).waitFor();
  await button("Saved (0)").waitFor();
  await page.goto(new URL("insights?kind=Funnels", url).href);
  await sourceCheck();
  await view.locator("tbody button").first().click();
  const person = view.locator("button.person-link").first();
  const id = await person.innerText();
  await person.click();
  await label("Activity details").waitFor();
  assert.equal(await view.locator("aside h2").innerText(), id);
  console.log(
    "PASS Lobu dashboard, six insights, saved funnel reload, SDK events and mobile drilldowns",
  );
} finally {
  await browser.close();
}
