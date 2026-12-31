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
  const count = view.locator('[data-metric="events"]');
  await count.waitFor({ timeout: 20000 });
  assert.equal(await count.innerText(), total);
  for (const label of ["Today", "Yesterday", "7 days", "30 days"]) {
    const button = view.getByRole("button", { name: label, exact: true });
    await button.click();
    assert.equal(await button.getAttribute("aria-pressed"), "true");
  }
  await view.getByText("Day 7 retention", { exact: true }).waitFor();
  await view.getByRole("button", { name: "Event stream", exact: true }).click();
  for (const name of ["browser_signup", "node_signup"])
    await view.getByText(name, { exact: true }).waitFor({ timeout: 8000 });
  await view.getByRole("button", { name: "Overview", exact: true }).click();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 845 });
    await count.waitFor();
    await view.getByRole("button", { name: "7 days", exact: true }).click();
    await view.getByRole("button", { name: "30 days", exact: true }).click();
    assert.equal(await count.innerText(), total);
    assert(
      await view
        .locator("body")
        .evaluate(
          (el) =>
            el.scrollWidth <= el.ownerDocument.documentElement.clientWidth,
        ),
    );
  }
  console.log(
    "PASS Lobu Activation view, date controls, mobile layout and SDK event stream",
  );
} finally {
  await browser.close();
}
