import test from "node:test";
import assert from "node:assert/strict";
import { WechatAdapter } from "../src/server/publish/adapters/wechat.js";
import type { Page } from "playwright-core";
import type { PublishInput } from "../src/server/publish/platform-adapter.js";

const input = { filePath: "/tmp/video.mp4" } as PublishInput;

test("video dispatch uses locator upload then waits, without requiring an ElementHandle or reading reset input.files", async () => {
  const calls: string[] = [];
  const upload = { setInputFiles: async (file: string) => { assert.equal(file, input.filePath); calls.push("submitted"); } };
  const page = {
    url: () => "https://channels.weixin.qq.com/platform/post/create",
    locator: () => ({ first: () => upload }),
    waitForTimeout: async () => { calls.push("waited"); }
  } as unknown as Page;
  const adapter = new WechatAdapter(page, { onProgress: () => {} }, 100, { pollMs: 1 });
  const hooks = adapter as unknown as { loginRequired: () => Promise<boolean>; readUploadState: () => Promise<unknown> };
  hooks.loginRequired = async () => false;
  hooks.readUploadState = async () => {
    assert.equal(calls[0], "submitted"); calls.push("read");
    return { editorReady: true, completionSignal: true, busy: false, percent: 100, error: null };
  };
  const result = await adapter.runStage("video", input);
  assert.equal(result.status, "succeeded", result.detail);
  assert.deepEqual(calls, ["submitted", "read", "waited", "read"]);
});

test("upload exceptions preserve the concrete cause in diagnostics instead of hiding it", async () => {
  const page = {
    url: () => "https://channels.weixin.qq.com/platform/post/create",
    locator: () => ({ first: () => ({ setInputFiles: async () => { throw new Error("ENOENT: no such file"); } }) })
  } as unknown as Page;
  const adapter = new WechatAdapter(page);
  (adapter as unknown as { loginRequired: () => Promise<boolean> }).loginRequired = async () => false;
  const result = await adapter.runStage("video", input);
  assert.equal(result.status, "failed");
  assert.match(result.detail, /文件不存在/);
  assert.equal(result.evidence?.errorMessage, "ENOENT: no such file");
});

test("upload state reader is self-contained when serialized by the tsx runtime", async () => {
  const { runInNewContext } = await import("node:vm");
  const progress = { getBoundingClientRect: () => ({ width: 100, height: 10 }), getAttribute: (key: string) => key === "aria-valuenow" ? "37" : null, hasAttribute: () => true, matches: () => true, outerHTML: '<div role="progressbar" aria-valuenow="37">上传中 37%</div>', innerText: "上传中 37%" };
  const page = {
    isClosed: () => false,
    url: () => "https://channels.weixin.qq.com/platform/post/create",
    evaluate: async (fn: string | (() => unknown)) => runInNewContext(typeof fn === "string" ? fn : `(${fn.toString()})()`, {
      document: { body: { innerText: "正在上传" }, querySelectorAll: (selector: string) => selector.includes("progressbar") ? [progress] : [] },
      getComputedStyle: () => ({ visibility: "visible", display: "block" })
    })
  } as unknown as Page;
  const adapter = new WechatAdapter(page);
  const hooks = adapter as unknown as { loginRequired: () => Promise<boolean>; visible: () => Promise<unknown>; readUploadState: () => Promise<{ busy: boolean; percent: number; editorReady: boolean }> };
  hooks.loginRequired = async () => false;
  hooks.visible = async () => ({});
  const state = await hooks.readUploadState();
  assert.equal(state.percent, 37);
  assert.equal(state.busy, true);
  assert.equal(state.editorReady, true);
});

test("description editor falls back to exactly one visible contenteditable when its placeholder lives on a wrapper", async () => {
  for (const count of [0, 1, 2]) {
    const target = {};
    const page = { locator: (selector: string) => {
      assert.match(selector, /contenteditable/);
      return { count: async () => count, first: () => target };
    } } as unknown as Page;
    const adapter = new WechatAdapter(page);
    const hooks = adapter as unknown as { visible: () => Promise<null>; descriptionTarget: () => Promise<unknown> };
    hooks.visible = async () => null;
    assert.equal(await hooks.descriptionTarget(), count === 1 ? target : null);
  }
});

for (const preview of ["删除\n封面预览\n编辑\n个人主页卡片\n3:4\n编辑\n分享卡片\n4:3", ""]) {
test("both covers submitted before title lookup " + (preview ? "with preview" : "with only edit controls and no v6 media signals"), async () => {
  const { runInNewContext } = await import("node:vm");
  const { PublishWorkflow } = await import("../src/server/publish/workflow.js");
  const files: string[] = [];
  let open = "", pending = "", reads = 0;
  const previews: Record<string, string> = {};
  const dialog = {
    last: () => dialog,
    count: async () => Number(Boolean(open)),
    filter: () => ({ last: () => ({ isVisible: async () => false }) }),
    isVisible: async () => Boolean(open),
    locator: () => ({ count: async () => 1, setInputFiles: async (file: string) => {
      files.push(open + "=" + file); pending = file;
    } }),
    getByText: () => ({
      first: () => ({ isVisible: async () => false }),
      last: () => ({ click: async () => { previews[open] = pending; open = ""; pending = ""; } })
    })
  };
  const page = {
    url: () => "https://channels.weixin.qq.com/platform/post/create",
    isClosed: () => false, frames: () => [], waitForTimeout: async () => {},
    evaluate: async (source: string) => runInNewContext(source, { document: {
      body: { innerText: preview + "\n视频描述\n短标题" +
        (++reads === 1 ? "\n视频处理中" : "") }, querySelectorAll: () => []
    } }),
    locator: (selector: string) => {
      if (selector === "body") return { innerText: async () => "" };
      if (selector.includes("dialog")) return dialog;
      if (selector.includes("短标题")) return { count: async () => 1, nth: () => ({ isVisible: async () => true }) };
      return { count: async () => 1, first: () => ({ setInputFiles: async () => {} }) };
    },
    getByText: (name: string) => {
      const region = { name, getByText: () => ({ first: () => ({
        isVisible: async () => true, isEnabled: async () => true,
        evaluate: async (fn: Function) => {
          class HTMLElement {
            innerText = "编辑";
            matches(selector: string) { return selector === ".edit-btn"; }
            closest() { return null; }
            click() { open = name; }
          }
          return runInNewContext(`(${fn.toString()})(target)`, { HTMLElement, target: new HTMLElement() });
        },
        click: async () => { throw new Error("vertical-mask-layer intercepts pointer events"); }
      }) }) };
      return { locator: () => ({ filter: () => ({ count: async () => 1, first: () => region }) }) };
    }
  } as unknown as Page;
  const adapter = new WechatAdapter(page, {}, 100, { pollMs: 1 });
  Object.assign(adapter, { imageSignature: async (root: { name?: string }) =>
    root.name ? previews[root.name] || "default" : pending });
  const result = await new PublishWorkflow(adapter).run({ ...input, platform: "wechat",
    post: { title: "" } as PublishInput["post"], covers: { portrait: "vertical.png", landscape: "wide.png" } });
  assert.equal(result.failedStage, "title", JSON.stringify(result.stages));
  assert.equal(reads, 3);
  assert.deepEqual(files, ["个人主页卡片=vertical.png", "分享卡片=wide.png"]);
});
}
