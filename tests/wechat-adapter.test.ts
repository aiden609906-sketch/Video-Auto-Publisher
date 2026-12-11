import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { browserOptions } from "./browser-options.js";
import { WechatAdapter } from "../src/server/publish/adapters/wechat.js";
import { PublishWorkflow } from "../src/server/publish/workflow.js";
import { Store } from "../src/server/store.js";
import { DraftGenerator } from "../src/server/openai.js";
import { PLATFORMS } from "../src/shared/types.js";
import type { PublishInput } from "../src/server/publish/platform-adapter.js";

const input: PublishInput = {
  platform: "wechat", accountId: "default-wechat", filePath: "/tmp/test.mp4",
  post: { id: "p", videoId: "v", platform: "wechat", accountId: "default-wechat", enabled: true,
    title: "AI工具入门教程", body: "完整的教程说明", hashtags: ["AI工具", "#教程", "教程"], status: "ready", lastError: null },
  covers: { portrait: null, landscape: null }
};
async function withPage(html: string, run: (page: Page) => Promise<void>) {
  const browser = await chromium.launch(browserOptions);
  try { const page = await browser.newPage(); await page.route("https://channels.weixin.qq.com/**", route => route.fulfill({ contentType: "text/html", body: html })); await page.goto("https://channels.weixin.qq.com/platform/post/create"); await run(page); }
  finally { await browser.close(); }
}
const form = '<input placeholder="添加短标题" maxlength="16"><div class="input-editor" contenteditable="true"></div><label><input type="checkbox">内容由AI生成</label><button onclick="window.published=true">发表</button>';

test("wechat fills and verifies short title, description, topics, declaration without publishing", async () => {
  await withPage(form, async page => {
    const adapter = new WechatAdapter(page, {}, 100);
    for (const stage of ["title", "body", "topics", "cover", "declaration", "ready"] as const) {
      assert.equal((await adapter.runStage(stage, input)).status, "succeeded", stage);
    }
    assert.equal(await page.locator('[placeholder="添加短标题"]').inputValue(), input.post.title);
    assert.equal(await page.locator(".input-editor").innerText(), "完整的教程说明\n#AI工具 #教程");
    assert.equal(await page.evaluate(() => (window as unknown as { published?: boolean }).published), undefined);
  });
});
test("wechat rejects overlong title without truncating or writing to the body", async () => {
  await withPage(form, async page => {
    const result = await new WechatAdapter(page, {}, 100).runStage("title", { ...input, post: { ...input.post, title: "超".repeat(17) } });
    assert.equal(result.status, "failed");
    assert.equal(await page.locator("input[placeholder]").inputValue(), "");
    assert.equal(await page.locator(".input-editor").innerText(), "");
  });
});
test("wechat reports QR login and stops before choosing video", async () => {
  await withPage("<p>请使用微信扫码登录</p>", async page => {
    const result = await new PublishWorkflow(new WechatAdapter(page, {}, 50)).run(input);
    assert.equal(result.status, "login_required");
    assert.equal(result.stages.length, 1);
  });
});
test("wechat does not treat an unrelated search box as an upload form", async () => {
  await withPage('<input placeholder="搜索">', async page => {
    const result = await new PublishWorkflow(new WechatAdapter(page, {}, 50)).run(input);
    assert.equal(result.failedStage, "page");
  });
});
test("wechat refuses missing AI declaration and disabled publish button", async () => {
  await withPage('<input placeholder="短标题"><div class="input-editor" contenteditable="true"></div><button disabled>发表</button>', async page => {
    const adapter = new WechatAdapter(page, {}, 50);
    await adapter.runStage("title", input); await adapter.runStage("body", input);
    assert.equal((await adapter.runStage("declaration", input)).status, "failed");
    assert.equal((await adapter.runStage("ready", input)).status, "failed");
  });
});
test("wechat cannot send a cover to an unrelated image input", async () => {
  await withPage('<input type="file" accept="image/*">', async page => {
    const result = await new WechatAdapter(page, {}, 50).runStage("cover", { ...input, covers: { portrait: "/tmp/cover.png", landscape: null } });
    assert.equal(result.status, "failed");
    assert.equal(await page.locator("input").evaluate(el => (el as HTMLInputElement).files?.length), 0);
  });
});
test("existing tasks gain wechat once, archived tasks stay archived, local drafts cover five platforms", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wechat-migration-"));
  try {
    const file = path.join(dir, "state.json");
    const store = new Store(file); await store.init();
    const task = await store.addVideo({ filePath: "AI入门.mp4", filename: "AI入门.mp4", size: 100, sha256: "abc" });
    const original = structuredClone(task.posts.filter(p => p.platform !== "wechat"));
    const state = JSON.parse(await readFile(file, "utf8"));
    state.accounts = state.accounts.filter((a: { platform: string }) => a.platform !== "wechat");
    state.videos[0].posts = original;
    state.videos.push({ ...state.videos[0], id: "archived", status: "posted", posts: structuredClone(original) });
    await writeFile(file, JSON.stringify(state));
    const migrated = new Store(file); await migrated.init(); await migrated.init();
    assert.deepEqual(migrated.getVideo(task.id)!.posts.filter(p => p.platform !== "wechat"), original);
    assert.equal(migrated.getVideo(task.id)!.posts.filter(p => p.platform === "wechat").length, 1);
    assert.equal(migrated.getVideo(task.id)!.posts.find(p => p.platform === "wechat")!.enabled, true);
    assert.equal(migrated.getVideo("archived")!.status, "posted");
    assert.equal(migrated.getVideo("archived")!.posts.find(p => p.platform === "wechat")!.status, "skipped");
    const generator = new DraftGenerator({ provider: "openai", apiKey: "", baseURL: "https://api.openai.com/v1", model: "test" });
    assert.deepEqual((await generator.generate(task, "简洁")).map(p => p.platform), [...PLATFORMS]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("wechat workflow verifies a selected video and both covers, ignoring a hidden old dialog", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wechat-upload-"));
  try {
    const video = path.join(dir, "test.mp4");
    const cover = path.join(dir, "cover.png");
    await writeFile(video, "video fixture");
    await writeFile(cover, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=", "base64"));
    await withPage(`
      <input type="file" accept="video/*">
      ${form}
      <div class="weui-desktop-dialog" style="display:none">编辑封面</div>
      <div class="horizontal-cover-wrap"><img src="data:image/png;base64,old"><button class="edit-btn">编辑横封面</button></div>
      <div class="vertical-cover-wrap"><img src="data:image/png;base64,old"><button class="edit-btn">编辑竖封面</button></div>
      <script>
        for (const region of document.querySelectorAll('[class$="cover-wrap"]')) {
          region.querySelector('button').onclick = () => {
            const dialog = document.createElement('div');
            dialog.className = 'weui-desktop-dialog';
            dialog.innerHTML = '<p>编辑封面</p><div class="single-cover-uploader-wrap"><input type="file" accept="image/*"></div><img><button>确认</button>';
            dialog.querySelector('input').onchange = () => {
              dialog.querySelector('img').src = URL.createObjectURL(dialog.querySelector('input').files[0]);
            };
            dialog.querySelector('button').onclick = () => {
              region.querySelector('img').src = dialog.querySelector('img').src;
              dialog.remove();
            };
            document.body.append(dialog);
          };
        }
      </script>
    `, async page => {
      const outcome = await new PublishWorkflow(new WechatAdapter(page, {}, 1000)).run({
        ...input, filePath: video, covers: { landscape: cover, portrait: cover }
      });
      assert.equal(outcome.status, "complete", JSON.stringify(outcome.stages));
      assert.equal(outcome.stages.length, 8);
      for (const region of ["horizontal", "vertical"]) {
        assert.match(await page.locator(`.${region}-cover-wrap img`).getAttribute("src") || "", /^blob:/);
      }
      assert.equal(await page.evaluate(() => (window as unknown as { published?: boolean }).published), undefined);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
