import assert from "node:assert/strict";
import test from "node:test";
import { waitForWechatUpload, WECHAT_UPLOAD_TIMEOUT_MS, type WechatUploadState } from "../src/server/publish/adapters/wechat-upload.js";
const ready: WechatUploadState = { editorReady: true, completionSignal: true, busy: false, percent: 100, error: null };

test("slow upload beyond the old 75 second budget completes and reports progress", async () => {
  let clock = 0;
  const reports: string[] = [];
  const result = await waitForWechatUpload({
    now: () => clock, pause: async ms => { clock += ms; }, pollMs: 5000,
    read: async () => clock < 120_000 ? { ...ready, busy: true, percent: Math.floor(clock / 1200) } : ready,
    report: message => reports.push(message)
  });
  assert.equal(result.ok, true);
  assert.ok(clock >= 120_000);
  assert.ok(clock < WECHAT_UPLOAD_TIMEOUT_MS);
  assert.ok(reports.some(message => message.includes("已等待80秒")));
});
test("form appearance and 100 percent do not finish while processing stays active", async () => {
  let clock = 0;
  const result = await waitForWechatUpload({ now: () => clock, pause: async ms => { clock += ms; }, timeoutMs: 100, pollMs: 10, read: async () => ({ ...ready, busy: true }) });
  assert.equal(result.ok, false);
  assert.equal(clock, 100);
});
test("an empty file input is irrelevant once the submitted video is visibly ready", async () => {
  let clock = 0;
  const result = await waitForWechatUpload({ now: () => clock, pause: async ms => { clock += ms; }, read: async () => ready });
  assert.equal(result.ok, true);
  assert.equal(clock, 1000); // Two stable observations, not a transient form.
});
test("DOM replacement during upload resets stability and then recovers", async () => {
  let clock = 0, reads = 0;
  const result = await waitForWechatUpload({ now: () => clock, pause: async ms => { clock += ms; }, read: async () => { reads++; if (reads === 2) throw new Error("detached"); return ready; } });
  assert.equal(result.ok, true);
  assert.equal(reads, 4);
});
test("platform errors fail promptly without waiting out the long upload budget", async () => {
  let reads = 0;
  const result = await waitForWechatUpload({ pause: async () => { throw new Error("must not pause"); }, read: async () => { reads++; return { ...ready, error: "平台报告上传失败" }; } });
  assert.equal(result.ok, false);
  assert.equal(reads, 1);
  assert.equal(result.detail, "平台报告上传失败");
});
test("a form without positive media evidence never counts as an uploaded video", async () => {
  let clock = 0;
  const result = await waitForWechatUpload({ now: () => clock, pause: async ms => { clock += ms; }, timeoutMs: 100, pollMs: 10, read: async () => ({ ...ready, completionSignal: false }) });
  assert.equal(result.ok, false);
});

test("serialized browser script errors are surfaced immediately instead of waiting thirty minutes", async () => {
  let reads = 0;
  const result = await waitForWechatUpload({ pause: async () => { throw new Error("must not pause"); }, read: async () => { reads++; throw new Error("page.evaluate: ReferenceError: __name is not defined"); } });
  assert.equal(result.ok, false);
  assert.equal(reads, 1);
  assert.match(result.detail, /脚本异常/);
});
test("persistent state-read failures stop after a bounded recovery period", async () => {
  let reads = 0, clock = 0;
  const result = await waitForWechatUpload({ now: () => clock, pause: async ms => { clock += ms; }, read: async () => { reads++; throw new Error("unreadable DOM"); } });
  assert.equal(result.ok, false);
  assert.equal(reads, 10);
  assert.equal(clock, 9000);
});

test("malformed status results stop immediately instead of silently waiting thirty minutes", async () => {
  for (const invalid of [undefined, {}, { editorReady: true }]) {
    let pauses = 0;
    const result = await waitForWechatUpload({
      read: async () => invalid as never,
      pause: async () => { pauses++; }
    });
    assert.equal(result.ok, false);
    assert.match(result.detail, /未返回有效结果/);
    assert.equal(pauses, 0);
  }
});
