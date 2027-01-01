import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildManualDrafts, isHashtagBlock, parseManualCopy } from "../src/shared/manual-copy.js";
import { formatPostText } from "../src/server/copy.js";
import { Publisher } from "../src/server/publisher.js";
import { VideoScanner } from "../src/server/scanner.js";
import { Store } from "../src/server/store.js";
import type { PlatformPost } from "../src/shared/types.js";

test("parseManualCopy splits title, multi-line body, and hashtags by blank lines", () => {
  const input = [
    "3分钟学会用AI自动剪辑视频",
    "",
    "今天分享一套超实用的工作流，从脚本到成片只需要十分钟。",
    "适合新手直接上手！",
    "",
    "#AI工具 #视频剪辑 #效率神器 #自媒体运营 #教程"
  ].join("\n");

  const parsed = parseManualCopy(input);
  assert.equal(parsed.title, "3分钟学会用AI自动剪辑视频");
  assert.equal(parsed.body, "今天分享一套超实用的工作流，从脚本到成片只需要十分钟。\n适合新手直接上手！");
  assert.deepEqual(parsed.hashtags, ["AI工具", "视频剪辑", "效率神器", "自媒体运营", "教程"]);
});

test("parseManualCopy preserves multiple body paragraphs separated by blank lines", () => {
  const input = [
    "第一行标题",
    "",
    "正文第一段",
    "",
    "正文第二段",
    "",
    "#标签A# #标签B# #标签C#标签D"
  ].join("\n");

  const parsed = parseManualCopy(input);
  assert.equal(parsed.title, "第一行标题");
  assert.equal(parsed.body, "正文第一段\n\n正文第二段");
  assert.deepEqual(parsed.hashtags, ["标签A", "标签B", "标签C", "标签D"]);
});

test("parseManualCopy does not treat Markdown headings as hashtag blocks", () => {
  assert.equal(isHashtagBlock("# 一级标题"), false);
  assert.equal(isHashtagBlock("#AI工具 #教程"), true);

  const parsed = parseManualCopy(["标题内容", "", "正文内容"].join("\n"));
  assert.equal(parsed.title, "标题内容");
  assert.equal(parsed.body, "正文内容");
  assert.deepEqual(parsed.hashtags, []);
});

test("buildManualDrafts merges title and body for kuaishou and caps hashtags per platform max", () => {
  const parsed = parseManualCopy(
    [
      "AI编程提效指南",
      "",
      "这5个技巧能帮你每天节省两小时。",
      "",
      "#标签1 #标签2 #标签3 #标签4 #标签5"
    ].join("\n")
  );

  const drafts = buildManualDrafts(parsed);
  const byPlatform = new Map(drafts.map((item) => [item.platform, item]));

  // Kuaishou merges title + body into body, leaves title empty, and caps at 4 tags
  assert.deepEqual(byPlatform.get("kuaishou"), {
    platform: "kuaishou",
    title: "",
    body: "AI编程提效指南\n这5个技巧能帮你每天节省两小时。",
    hashtags: ["标签1", "标签2", "标签3", "标签4"]
  });

  // Douyin keeps title & body separate and receives all 5 tags (max 5)
  assert.deepEqual(byPlatform.get("douyin"), {
    platform: "douyin",
    title: "AI编程提效指南",
    body: "这5个技巧能帮你每天节省两小时。",
    hashtags: ["标签1", "标签2", "标签3", "标签4", "标签5"]
  });

  // Bilibili keeps title & body separate and receives all 5 tags (max 10)
  assert.deepEqual(byPlatform.get("bilibili"), {
    platform: "bilibili",
    title: "AI编程提效指南",
    body: "这5个技巧能帮你每天节省两小时。",
    hashtags: ["标签1", "标签2", "标签3", "标签4", "标签5"]
  });

  // When 12 tags are given, douyin caps at 5 and bilibili caps at 10
  const twelveTags = Array.from({ length: 12 }, (_, index) => `t${index + 1}`);
  const manyDrafts = new Map(
    buildManualDrafts({ title: "T", body: "B", hashtags: twelveTags }).map((item) => [item.platform, item])
  );
  assert.equal(manyDrafts.get("kuaishou")?.hashtags.length, 4);
  assert.equal(manyDrafts.get("douyin")?.hashtags.length, 5);
  assert.equal(manyDrafts.get("bilibili")?.hashtags.length, 10);
});

test("kuaishou publisher fill and clipboard copy do not duplicate merged title and body", async () => {
  const hooks = new Publisher("profiles", true) as unknown as Record<string, unknown>;
  let filled = "";
  hooks.tryFillWithRetry = async (_page: unknown, _selectors: string[], value: string) => {
    filled = value;
    return true;
  };

  const mergedKuaishouPost: PlatformPost = {
    id: "post-ks",
    videoId: "video-1",
    platform: "kuaishou",
    accountId: "default-kuaishou",
    enabled: true,
    title: "",
    body: "合并标题\n合并正文",
    hashtags: ["t1", "t2", "t3", "t4"],
    status: "ready",
    lastError: null
  };

  const ok = await (
    hooks.tryFillBody as (page: unknown, platform: string, post: PlatformPost) => Promise<boolean>
  )({}, "kuaishou", mergedKuaishouPost);

  assert.equal(ok, true);
  assert.equal(filled, "合并标题\n合并正文\n#t1 #t2 #t3 #t4");
  assert.equal(formatPostText(mergedKuaishouPost), "合并标题\n合并正文\n\n#t1 #t2 #t3 #t4");

  // Also verify Publisher.open marks titlePrefilled=true when Kuaishou title is merged into body
  const context = {
    pages: () => [],
    newPage: async () => ({
      goto: async () => undefined,
      bringToFront: async () => undefined
    })
  };
  const openHooks = new Publisher("profiles", true) as unknown as Record<string, unknown>;
  openHooks.copy = async () => undefined;
  openHooks.getContext = async () => context;
  openHooks.installFileChooserGuard = () => () => undefined;
  openHooks.dismissKuaishouDraftPrompt = async () => undefined;
  openHooks.hasPublishingForm = async () => true;
  openHooks.tryFillTitle = async () => false;
  openHooks.tryFillBody = async () => true;
  openHooks.tryFillTags = async () => false;
  openHooks.closeTransientMenus = async () => undefined;
  openHooks.tryUploadCover = async () => false;
  openHooks.trySelectAiDeclaration = async () => true;

  const result = await (openHooks as unknown as Publisher).open(
    "kuaishou",
    "default-kuaishou",
    "video.mp4",
    mergedKuaishouPost,
    { landscape: null, portrait: null }
  );
  assert.equal(result.titlePrefilled, true);
  assert.equal(result.bodyPrefilled, true);
});

test("store persists draftMode and manualCopy when applying manual drafts", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "vap-manual-copy-"));
  try {
    const stateFile = path.join(tempDir, "state.json");
    const store = new Store(stateFile);
    await store.init();

    assert.equal(store.getSettings().draftMode, "ai");
    await store.updateSettings({ draftMode: "manual" });
    assert.equal(store.getSettings().draftMode, "manual");

    const video = await store.addVideo({
      filePath: path.join(tempDir, "demo.mp4"),
      filename: "demo.mp4",
      size: 1024,
      sha256: "abc123"
    });
    const rawCopy = "测试标题\n\n测试正文\n\n#标签1 #标签2 #标签3 #标签4 #标签5";
    const updated = await store.applyDrafts(video.id, buildManualDrafts(parseManualCopy(rawCopy)), {
      manualCopy: rawCopy
    });

    assert.equal(updated.manualCopy, rawCopy);
    const ks = updated.posts.find((post) => post.platform === "kuaishou");
    assert.equal(ks?.title, "");
    assert.equal(ks?.body, "测试标题\n测试正文");
    assert.deepEqual(ks?.hashtags, ["标签1", "标签2", "标签3", "标签4"]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("VideoScanner without auto-draft callback detects videos without auto-generating AI copy", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "vap-no-auto-ai-"));
  try {
    const inboxDir = path.join(tempDir, "inbox");
    const store = new Store(path.join(tempDir, "state.json"));
    await store.init();

    const scanner = new VideoScanner(inboxDir, store);
    await scanner.start();
    await writeFile(path.join(inboxDir, "sample.mp4"), "video-bytes");
    await scanner.scanNow();
    clearTimeout((scanner as unknown as { coverRescanTimer?: NodeJS.Timeout }).coverRescanTimer);

    const videos = store.listVideos();
    assert.equal(videos.length, 1);
    assert.equal(videos[0].status, "detected");
    assert.equal(
      videos[0].posts.every((post) => post.title === "" && post.body === "" && post.hashtags.length === 0),
      true
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
