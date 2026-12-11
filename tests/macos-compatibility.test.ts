import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildManualBrowserApps, Publisher } from "../src/server/publisher.js";
import { detectBrowsers, getEnvironmentReport } from "../src/server/environment.js";

test("manual browser launches use macOS application names and a new instance", () => {
  const apps = buildManualBrowserApps("/tmp/中文 profile", "darwin");
  assert.deepEqual(apps.map(app => app.name), ["Microsoft Edge", "Google Chrome"]);
  assert.ok(apps.every(app => app.arguments.includes("--user-data-dir=/tmp/中文 profile")));
});

test("Windows manual browser names remain unchanged", () => {
  assert.deepEqual(buildManualBrowserApps("C:\\profiles", "win32").map(app => app.name), ["msedge", "chrome"]);
});

test("macOS environment recognizes applications in the user Applications folder", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "publisher-mac-"));
  try {
    const { mkdir, chmod } = await import("node:fs/promises");
    const executable = path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(executable, "#!/bin/sh\nexit 0\n");
    await chmod(executable, 0o755);
    const browsers = await detectBrowsers("darwin", home);
    assert.equal(browsers.find(browser => browser.channel === "chrome")?.available, true);
    if (process.platform === "darwin") {
      assert.equal((await getEnvironmentReport([])).checks.find(check => check.id === "os")?.status, "ok");
    }
  } finally { await rm(home, { recursive: true, force: true }); }
});

for (const [browser, channel] of [["Microsoft Edge", "msedge"], ["Google Chrome", "chrome"]]) {
  test(`existing macOS ${browser} profile stays in the same browser`, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "publisher-profile-"));
    try {
      await writeFile(path.join(dir, "Last Browser"), `/Applications/${browser}.app/Contents/MacOS/${browser}`);
      const publisher = new Publisher("profiles", true) as any;
      assert.deepEqual(await publisher.browserChannelsForProfile(dir), [channel]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}
