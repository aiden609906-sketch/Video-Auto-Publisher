import path from "node:path";
import type { Locator, Page } from "playwright-core";
import type { PublishStage, StageResult } from "../../../shared/types.js";
import type { PlatformAdapter, PublishInput } from "../platform-adapter.js";

export const WECHAT_ADAPTER_VERSION = "2026.12.11-wechat-v1";
const TITLE = 'input[placeholder*="概括视频"], input[placeholder*="短标题"], textarea[placeholder*="短标题"], input[placeholder*="标题"]';
const BODY = '[contenteditable="true"][data-placeholder*="描述"], [contenteditable="true"][placeholder*="描述"], .input-editor[contenteditable="true"], textarea[placeholder*="描述"]';
const VIDEO = 'input[type="file"][accept*="video"], input[type="file"][accept*=".mp4"], input[type="file"][accept*=".MP4"]';
const PUBLISH = /^(发表|发布)$/;

export class WechatAdapter implements PlatformAdapter {
  readonly platform = "wechat" as const;
  readonly version = WECHAT_ADAPTER_VERSION;
  readonly stageOrder = ["page", "video", "title", "body", "topics", "cover", "declaration", "ready"] as const;
  private bodyText = "";
  private verifiedTitle = "";

  constructor(private readonly page: Page, private readonly callbacks: {
    onStageStart?: (stage: PublishStage) => void;
  } = {}, private readonly timeoutMs = 75_000) {}

  async runStage(stage: PublishStage, input: PublishInput): Promise<StageResult> {
    try {
      this.callbacks.onStageStart?.(stage);
      if (stage !== "page") {
        if (await this.loginRequired()) return { stage: "page", status: "failed", detail: "登录已失效，请扫码登录后重试", evidence: { loginRequired: true } };
        const url = new URL(this.page.url());
        if (url.origin !== "https://channels.weixin.qq.com" || !/^\/platform\/post\/create\/?$/.test(url.pathname)) {
          return this.fail(stage, "页面已离开视频号发布页，请重新打开发布");
        }
      }
      switch (stage) {
        case "page": {
          let login = false;
          const available = await this.wait(async () => {
            login = await this.loginRequired();
            const url = new URL(this.page.url());
            return login || (url.origin === "https://channels.weixin.qq.com" && /^\/platform\/post\/create\/?$/.test(url.pathname) && (await this.page.locator(VIDEO).count()) > 0);
          });
          if (available && !login) return this.ok(stage, "已找到视频号视频上传入口");

          return { stage, status: "failed", detail: login ? "请用微信扫码登录视频号，再点击打开发布" : "未找到视频上传入口，请检查视频号权限或页面变化", evidence: { loginRequired: login } };
        }
        case "video": {
          const upload = this.page.locator(VIDEO).first();
          await upload.setInputFiles(input.filePath, { timeout: this.timeoutMs });
          const selected = await upload.evaluate((element) => (element as HTMLInputElement).files?.[0]?.name || "");
          if (selected !== path.basename(input.filePath)) return this.fail(stage, "视频文件选择未验证");
          const uploaded = await this.wait(async () => {
            const editor = await this.visible(BODY);
            const progress = this.page.locator('[role="progressbar"]');
            for (let i = 0; i < await progress.count(); i++) {
              const bar = progress.nth(i);
              if (await bar.isVisible() && Number(await bar.getAttribute("aria-valuenow")) < 100) return false;
            }
            const text = await this.page.locator("body").innerText();
            return Boolean(editor) && !/上传中|正在上传|正在处理|转码中|上传失败|上传出错/.test(text);
          });
          return uploaded ? this.ok(stage, "视频文件已选择，上传表单已就绪") : this.fail(stage, "视频上传未就绪，请检查上传进度或错误");
        }
        case "title": {
          if (!input.post.title.trim()) return this.fail(stage, "请先填写视频号短标题");
          const target = await this.visible(TITLE);
          if (!target) return this.fail(stage, "未找到短标题输入框");
          const title = input.post.title.trim();
          const max = Number(await target.getAttribute("maxlength"));
          if (max > 0 && title.length > max) return this.fail(stage, `短标题超过页面的 ${max} 字限制，请编辑后重试`);
          const filled = await this.fill(target, title);
          if (filled) this.verifiedTitle = title;
          return filled ? this.ok(stage, "短标题已填写并验证") : this.fail(stage, "短标题填写未验证");
        }
        case "body": {
          this.bodyText = [input.post.body.trim(), this.tags(input).map(tag => `#${tag}`).join(" ")].filter(Boolean).join("\n");
          const target = await this.visible(BODY);
          if (!target) return this.fail(stage, "未找到视频描述输入框");
          return await this.fill(target, this.bodyText) ? this.ok(stage, "视频描述和话题已填写并验证") : this.fail(stage, "视频描述填写未验证");
        }
        case "topics": {
          const target = await this.visible(BODY);
          const value = target ? await this.value(target) : "";
          return target && this.tags(input).every(tag => value.includes(`#${tag}`)) ? this.ok(stage, "描述中的话题已验证") : this.fail(stage, "话题未完整写入描述");
        }
        case "cover": return await this.cover(input);
        case "declaration": return await this.declaration();
        case "ready": {
          const title = await this.visible(TITLE);
          const body = await this.visible(BODY);
          const button = this.page.getByRole("button", { name: PUBLISH }).first();
          const text = await this.page.locator("body").innerText();
          const dialogOpen = await this.page.locator('[role="dialog"]:visible, .weui-desktop-dialog:visible').count() > 0;
          const ready = title && body && await this.value(title) === this.verifiedTitle &&
            this.normalize(await this.value(body)) === this.normalize(this.bodyText) &&
            await button.isVisible() && await button.isEnabled() && !dialogOpen &&
            !/上传中|正在上传|转码中|上传失败|标题超过|字数超出/.test(text);
          return ready ? this.ok(stage, "已完成发布前检查，请人工确认后发表") : this.fail(stage, "发布前检查未通过，请检查标题、上传进度和弹窗");
        }
      }
    } catch {
      return this.fail(stage, "视频号页面操作未完成，请保留页面检查后重试");
    }
  }

  private async loginRequired() {
    if (/login|passport/.test(this.page.url())) return true;
    if (this.page.frames().some(frame => /open.weixin.qq.com\/connect\/qrconnect|login-for-iframe/.test(frame.url()))) return true;
    return /扫码登录|微信扫码|扫描二维码/.test(await this.page.locator("body").innerText().catch(() => ""));
  }

  private tags(input: PublishInput) {
    return [...new Set(input.post.hashtags.map(tag => tag.trim().replace(/^#+/, "").trim()).filter(Boolean))];
  }

  private normalize(value: string) { return value.replace(/\s+/g, " ").trim(); }
  private async value(target: Locator) {
    return target.evaluate(element => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : element.textContent || "");
  }
  private async fill(target: Locator, value: string) {
    await target.fill(value, { timeout: 3000 });
    await target.blur();
    return this.normalize(await this.value(target)) === this.normalize(value);
  }
  private async visible(selector: string, root: Page | Locator = this.page) {
    const candidates = root.locator(selector);
    for (let i = 0; i < await candidates.count(); i++) {
      if (await candidates.nth(i).isVisible()) return candidates.nth(i);
    }
    return null;
  }
  private async wait(check: () => Promise<boolean>) {
    const start = Date.now();
    do {
      if (await check()) return true;
      if (Date.now() - start >= this.timeoutMs) return false;
      await this.page.waitForTimeout(500);
    } while (true);
  }
  private ok(stage: PublishStage, detail: string): StageResult { return { stage, status: "succeeded", detail }; }
  private fail(stage: PublishStage, detail: string): StageResult { return { stage, status: "failed", detail }; }

  private async cover(input: PublishInput): Promise<StageResult> {
    const covers = (["landscape", "portrait"] as const).filter(kind => input.covers[kind]);
    if (!covers.length) return this.ok("cover", "未提供封面，保留平台默认视频封面");
    for (const kind of covers) {
      const region = await this.visible(kind === "landscape" ? '.horizontal-cover-wrap, [class*="cover-wrap"]:has-text("4:3")' : '.vertical-cover-wrap, [class*="cover-wrap"]:has-text("3:4")');
      if (!region) return this.fail("cover", `未找到${kind === "landscape" ? "横版4:3" : "竖版3:4"}封面入口，请手动设置`);
      const appliedBefore = await this.imageSignature(region);
      const edit = region.locator('.edit-btn:visible').first();
      await (await edit.count() ? edit : region).click();
      const dialogSelector = '[role="dialog"]:visible, .weui-desktop-dialog:visible';
      if (!await this.wait(async () => await this.page.locator(dialogSelector).count() > 0)) return this.fail("cover", "封面编辑窗口未打开");
      const dialog = this.page.locator(dialogSelector).last();
      const tab = dialog.getByText(/^(上传封面|本地上传|上传图片)$/).first();
      if (await tab.isVisible().catch(() => false)) await tab.click();
      const imageInput = dialog.locator('.single-cover-uploader-wrap input[type="file"], input[type="file"][accept*="image"]').first();
      if (!await imageInput.count()) return this.fail("cover", "封面窗口未提供图片上传入口，请手动设置");
      const before = await this.imageSignature(dialog);
      await imageInput.setInputFiles(input.covers[kind]!);
      const crop = this.page.locator(dialogSelector).filter({ hasText: "裁剪封面图" }).last();
      if (await crop.isVisible().catch(() => false)) {
        await crop.getByRole("button", { name: /^(确定|确认|完成)$/ }).last().click();
        if (!await this.wait(async () => !await crop.isVisible())) return this.fail("cover", "封面裁剪窗口未关闭");
      }
      if (!await this.wait(async () => {
        const after = await this.imageSignature(dialog);
        return Boolean(after) && after !== before;
      })) return this.fail("cover", "封面上传后未检测到预览更新");
      const confirm = dialog.getByRole("button", { name: /^(确定|确认|完成)$/ }).last();
      if (!await confirm.isEnabled().catch(() => false)) return this.fail("cover", "封面尚不可确认");
      await confirm.click();
      if (!await this.wait(async () => !await dialog.isVisible())) return this.fail("cover", "封面编辑窗口未确认关闭");
      if (!await this.wait(async () => {
        const after = await this.imageSignature(region);
        return Boolean(after) && after !== appliedBefore;
      })) return this.fail("cover", "封面主预览未更新，请手动检查");
    }
    return this.ok("cover", "提供的横竖封面均已上传，主预览已更新，发表前请复核裁剪效果");
  }

  private async imageSignature(root: Locator) {
    return root.evaluate(element => {
      const nodes = [element, ...element.querySelectorAll("img, canvas, [style]")];
      return nodes.flatMap(node => {
        if (node instanceof HTMLImageElement) return [node.currentSrc || node.src];
        if (node instanceof HTMLCanvasElement) {
          try { return [node.toDataURL()]; } catch { return []; }
        }
        const background = getComputedStyle(node).backgroundImage;
        return background && background !== "none" ? [background] : [];
      }).join("|");
    });
  }

  private async declaration(): Promise<StageResult> {
    const selected = async () => {
      const controls = this.page.getByRole("checkbox", { name: /AI生成|人工智能生成|使用.*人工智能/ });
      for (let i = 0; i < await controls.count(); i++) if (await controls.nth(i).isChecked()) return true;
      return false;
    };
    if (await selected()) return this.ok("declaration", "AI生成内容声明已选中");
    const entry = this.page.getByText(/^(创作声明|内容声明|作者声明)$/).first();
    if (await entry.isVisible().catch(() => false)) await entry.click();
    const checkbox = this.page.getByRole("checkbox", { name: /AI生成|人工智能生成|使用.*人工智能/ }).first();
    if (await checkbox.isVisible().catch(() => false)) {
      await checkbox.setChecked(true);
      if (await selected()) return this.ok("declaration", "AI生成内容声明已选中并验证");
    }
    return this.fail("declaration", "未验证到AI生成内容声明，请在视频号页面检查并手动设置");
  }
}
