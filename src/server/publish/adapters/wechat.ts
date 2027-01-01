import type { Frame, Locator, Page } from "playwright-core";
import type { PublishStage, StageResult } from "../../../shared/types.js";
import { waitForWechatUpload, type WechatUploadState } from "./wechat-upload.js";
import type { PlatformAdapter, PublishInput } from "../platform-adapter.js";

export const WECHAT_ADAPTER_VERSION = "2026.12.13-wechat-v8-cover-mask";
const TITLE = 'input[placeholder*="概括视频"], input[placeholder*="短标题"], textarea[placeholder*="短标题"], input[placeholder*="标题"]';
const BODY = '[contenteditable="true"][data-placeholder*="描述"], [contenteditable="true"][placeholder*="描述"], .input-editor[contenteditable="true"], textarea[placeholder*="描述"]';
const VIDEO = 'input[type="file"][accept*="video"], input[type="file"][accept*=".mp4"], input[type="file"][accept*=".MP4"]';
const PUBLISH = /^(发表|发布)$/;

export class WechatAdapter implements PlatformAdapter {
  readonly platform = "wechat" as const;
  readonly version = WECHAT_ADAPTER_VERSION;
  readonly stageOrder = ["page", "video", "cover", "title", "body", "topics", "declaration", "ready"] as const;
  private coverRoot: Page | Frame;
  private bodyText = "";
  private verifiedTitle = "";

  constructor(private readonly page: Page, private readonly callbacks: {
    onStageStart?: (stage: PublishStage) => void;
    onProgress?: (message: string) => void;
    onUploadState?: (state: unknown) => Promise<void>;
  } = {}, private readonly timeoutMs = 75_000, private readonly uploadOptions: { timeoutMs?: number; pollMs?: number } = {}) { this.coverRoot = page; }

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
          // Locator.setInputFiles retries a replaced upload node. The platform
          // clears input.files immediately after accepting it; that is normal.
          // Do not switch to ElementHandle.setInputFiles or inspect the reset input.
          await upload.setInputFiles(input.filePath, { timeout: this.timeoutMs });
          this.callbacks.onProgress?.("视频文件已交给视频号，正在等待上传和处理完成");
          const result = await waitForWechatUpload({
            read: () => this.readUploadState(input.covers),
            pause: ms => this.page.waitForTimeout(ms),
            timeoutMs: this.uploadOptions.timeoutMs,
            pollMs: this.uploadOptions.pollMs,
            report: message => this.callbacks.onProgress?.(message)
          });
          return result.ok ? this.ok(stage, result.detail) : this.fail(stage, result.detail);
        }

        case "title": {
          if (!input.post.title.trim()) return this.fail(stage, "请先填写视频号短标题");
          const target = await this.waitForVisible(TITLE);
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
          const target = await this.waitForDescription();
          if (!target) return this.fail(stage, "未找到视频描述输入框");
          return await this.fill(target, this.bodyText) ? this.ok(stage, "视频描述和话题已填写并验证") : this.fail(stage, "视频描述填写未验证");
        }
        case "topics": {
          const target = await this.descriptionTarget();
          const value = target ? await this.value(target) : "";
          return target && this.tags(input).every(tag => value.includes(`#${tag}`)) ? this.ok(stage, "描述中的话题已验证") : this.fail(stage, "话题未完整写入描述");
        }
        case "cover": return await this.cover(input);
        case "declaration": return await this.declaration();
        case "ready": {
          const title = await this.visible(TITLE);
          const body = await this.descriptionTarget();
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
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[publisher:wechat]", { stage, error });
      const category = /closed|已关闭/i.test(message) ? "发布窗口已关闭" :
        /detached|not attached/i.test(message) ? "页面正在重建上传控件" :
        /ENOENT|no such file/i.test(message) ? "视频或封面文件不存在" :
        /timeout|timed out/i.test(message) ? "页面控件等待超时" :
        /is not defined|is not a function|ReferenceError|TypeError/i.test(message) ? "页面脚本或控件接口异常" : "页面操作异常";
      return { stage, status: "failed", detail: `视频号${category}，请检查页面后重试`, evidence: {
        errorType: error instanceof Error ? error.name : "Error",
        errorMessage: message.split("\n")[0].slice(0, 300)
      } };
    }
  }

  private async readUploadState(covers?: PublishInput["covers"]): Promise<WechatUploadState> {
    if (this.page.isClosed()) return { editorReady: false, completionSignal: false, busy: false, percent: null, error: "视频号发布窗口已关闭，请重新打开发布" };
    if (await this.loginRequired()) return { editorReady: false, completionSignal: false, busy: false, percent: null, error: "视频号登录已失效，请登录后重试" };
    const url = new URL(this.page.url());
    if (url.origin !== "https://channels.weixin.qq.com" || !/^\/platform\/post\/create\/?$/.test(url.pathname)) {
      return { editorReady: false, completionSignal: false, busy: false, percent: null, error: "页面已离开视频号发布页，请重新打开发布" };
    }
    // A literal script avoids tsx injecting Node-only __name helpers into browser code.
    const state = await this.page.evaluate(`(() => {
      const visible = (element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden" && getComputedStyle(element).display !== "none";
      };
      const roots = [document];
      for (const root of roots) {
        for (const el of root.querySelectorAll("*")) if (el.shadowRoot) roots.push(el.shadowRoot);
      }
      const all = selector => roots.flatMap(root => [...root.querySelectorAll(selector)]);
      const text = [document.body.innerText, ...roots.slice(1).map(root =>
        [...root.children].filter(visible).map(el => el.innerText).join(" "))].join(" ");
      const statusNodes = [...all('[role="progressbar"], progress, [class*="upload-progress"], [class*="upload-status"], .media-status-content, [role="alert"]')].filter(visible);
      const statusText = statusNodes.map(el => el.innerText || "").join(" ");
      const percents = statusNodes.flatMap(el => {
        const attribute = el.getAttribute("aria-valuenow");
        if (attribute != null && Number.isFinite(Number(attribute))) return [Number(attribute)];
        return [...(el.innerText || "").matchAll(/(\\d+(?:\\.\\d+)?)\\s*%/g)].map(match => Number(match[1]));
      });
      const percent = percents.length ? Math.min(...percents) : null;
      const compact = text.replace(/\\s+/g, "");
      const cards = compact.includes("封面预览") && compact.includes("个人主页卡片") && compact.includes("分享卡片") &&
        /3[:：]4/.test(compact) && /4[:：]3/.test(compact) && (compact.match(/编辑/g) || []).length >= 2;
      const mediaActions = /(?:^|\\s)(删除|重新上传)(?:\\s|$)/.test(text);
      const indeterminate = statusNodes.some(el => el.matches('[role="progressbar"]') && !el.hasAttribute("aria-valuenow") &&
        (!cards || /上传|处理|转码/.test(el.innerText || el.getAttribute("aria-label") || "") || el.closest('[class*="upload-progress"],[class*="upload-status"],.media-status-content')));
      const busy = indeterminate || percent !== null && percent < 100 || /正在上传|视频上传中|正在处理|视频处理中|转码中/.test(text) || /上传中|处理中/.test(statusText);
      const videoPreview = [...all("video")].some(el => visible(el) && Boolean(el.currentSrc || el.getAttribute("src")));
      const coverPreview = [...all('.horizontal-cover-wrap img, .vertical-cover-wrap img, [class*="cover-wrap"] img')].some(el => visible(el) && Boolean(el.getAttribute("src")));
      const completionSignal = videoPreview || coverPreview || (cards && mediaActions) || /上传成功|上传完成/.test(statusText);
      return { shadowRoots: roots.length - 1, busy, percent, completionSignal, cards, videoPreview, coverPreview, mediaActions, indeterminate, error: /上传失败|上传出错|转码失败|视频处理失败/.test(text) ? "平台报告视频上传或处理失败，请检查页面提示后重试" : null };
    })()`) as Omit<WechatUploadState, "editorReady"> & { cards: boolean };
    if (!state || typeof state.busy !== "boolean" || typeof state.completionSignal !== "boolean") {
      throw new TypeError("视频号上传状态脚本未返回有效结果");
    }
    const requested = (["portrait", "landscape"] as const).filter(kind => covers?.[kind]);
    let directCover = false;
    let coverBusy = false;
    if (!state.busy && !state.error && requested.length) {
      // The video preview may be painted on a canvas or rendered in a child frame.
      // Probe the same controls we are about to click, independently of preview markup.
      for (const root of this.coverRoots()) {
        const region = await this.coverRegion(requested[0], root);
        if (!region) continue;
        this.coverRoot = root;
        const edit = await this.editTrigger(region);
        directCover = await edit.isVisible() && await edit.isEnabled({ timeout: 1000 });
        coverBusy = root !== this.page && await root.locator('[class*="upload-progress"]:visible, .media-status-content:visible, [role="progressbar"]:visible')
          .filter({ hasText: /上传中|正在上传|转码中|处理中|(?:^|\D)\d{1,2}%/ }).count() > 0;
        if (directCover) break;
      }
    }
    const result = { ...state, directCover, coverBusy, inFrame: this.coverRoot !== this.page,
      busy: state.busy || coverBusy,
      completionSignal: state.completionSignal || directCover,
      editorReady: directCover || state.cards || Boolean(await this.visible(TITLE)) || Boolean(await this.descriptionTarget()) };
    if (this.callbacks.onUploadState && !result.busy && !result.completionSignal && result.editorReady) {
      const controls = await Promise.all(this.coverRoots().map(async root => ({
        edits: await root.getByText("编辑", { exact: true }).filter({ visible: true }).count(),
        labels: await root.getByText(/个人主页卡片|分享卡片|封面预览/).filter({ visible: true }).count(),
        coverClasses: await root.locator('[class*="cover"]:visible').evaluateAll(nodes =>
          [...new Set(nodes.map(el => el.getAttribute("class")?.slice(0, 100)))].slice(0, 30))
      })));
      Object.assign(result, { controls });
    }
    await this.callbacks.onUploadState?.(result).catch(error => console.warn("[publisher:wechat:diagnostics]", error));
    return result;
  }

  private async descriptionTarget(): Promise<Locator | null> {
    const preferred = await this.visible(BODY);
    if (preferred) return preferred;
    // The current video description editor may have no placeholder on the
    // editable node. Only use an unlabelled editor when it is unambiguous.
    const editors = this.page.locator('[contenteditable="true"]:visible, [contenteditable=""]:visible, [contenteditable="plaintext-only"]:visible');
    return await editors.count() === 1 ? editors.first() : null;
  }

  private async waitForDescription(): Promise<Locator | null> {
    let target: Locator | null = null;
    await this.wait(async () => Boolean(target = await this.descriptionTarget()));
    return target;
  }

  private async waitForVisible(selector: string): Promise<Locator | null> {
    let target: Locator | null = null;
    await this.wait(async () => Boolean(target = await this.visible(selector)));
    return target;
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
    return target.evaluate(element => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : (element as HTMLElement).innerText || "");
  }
  private async fill(target: Locator, value: string) {
    await target.fill(value, { timeout: 3000 });
    await target.blur();
    return this.normalize(await this.value(target)) === this.normalize(value);
  }
  private async visible(selector: string, root: Page | Frame | Locator = this.page) {
    const candidates = root.locator(selector);
    for (let i = 0; i < await candidates.count(); i++) {
      if (await candidates.nth(i).isVisible()) return candidates.nth(i);
    }
    return null;
  }
  private async wait(check: () => Promise<boolean>, timeout = this.timeoutMs) {
    const start = Date.now();
    do {
      try { if (await check()) return true; } catch { if (this.page.isClosed()) return false; }
      if (Date.now() - start >= timeout) return false;
      await this.page.waitForTimeout(500);
    } while (true);
  }
  private ok(stage: PublishStage, detail: string): StageResult { return { stage, status: "succeeded", detail }; }
  private fail(stage: PublishStage, detail: string): StageResult { return { stage, status: "failed", detail }; }

  private coverRoots(): (Page | Frame)[] {
    return [this.page, ...this.page.frames().filter(frame =>
      frame.parentFrame() && frame.url().startsWith("https://channels.weixin.qq.com/"))];
  }

  private async editTrigger(region: Locator) {
    const edit = region.getByText("编辑", { exact: true }).first();
    return await edit.isVisible() ? edit : await this.visible(".edit-btn", region) || region;
  }

  private async coverRegion(kind: "portrait" | "landscape", root = this.coverRoot) {
    const portrait = kind === "portrait";
    const label = portrait ? "个人主页卡片" : "分享卡片";
    const other = portrait ? "分享卡片" : "个人主页卡片";
    const card = root.getByText(label, { exact: false }).locator(
      `xpath=ancestor-or-self::*[.//*[normalize-space(.)="编辑"] and not(contains(., "${other}"))][1]`
    ).filter({ visible: true });
    if (await card.count() === 1) return card.first();
    const wrapped = await this.visible(portrait ? ".vertical-cover-wrap" : ".horizontal-cover-wrap", root);
    if (wrapped) return wrapped;
    // CSS text locators can cross open shadow boundaries where XPath cannot.
    const ratio = portrait ? /个人主页卡片|3\s*[:：]\s*4/ : /分享卡片|4\s*[:：]\s*3/;
    const opposite = portrait ? /分享卡片|4\s*[:：]\s*3/ : /个人主页卡片|3\s*[:：]\s*4/;
    const candidates = root.locator('div:visible, section:visible, li:visible, figure:visible')
      .filter({ hasText: ratio, hasNotText: opposite })
      .filter({ has: root.locator('.edit-btn:visible, :text-is("编辑"):visible') });
    if (await candidates.count()) return candidates.last();
    // Some layouts separate the captions and thumbnails into sibling lists.
    // Match only two edits in the cover preview, by the rendered aspect ratio.
    const preview = root.getByText("封面预览", { exact: true }).locator(
      'xpath=ancestor::*[count(.//*[normalize-space(.)="编辑" and not(*)])=2][1]'
    );
    if (await preview.count() !== 1) return null;
    const edits = preview.getByText("编辑", { exact: true }).filter({ visible: true });
    if (await edits.count() !== 2) return null;
    const matches: Locator[] = [];
    for (let i = 0; i < 2; i++) {
      let box = edits.nth(i);
      for (let depth = 0; depth < 4; depth++) {
        box = box.locator("..");
        const rect = await box.boundingBox({ timeout: 800 });
        if (!rect || rect.height < 60 || rect.width < 50) continue;
        if (Math.abs(rect.width / rect.height - (portrait ? 0.75 : 4/3)) < 0.09) matches.push(box);
        break;
      }
    }
    return matches.length === 1 ? matches[0] : null;
  }

  private async openCoverEditor(region: Locator, dialogs: Locator, timeout: number) {
    if (await dialogs.count()) return false;
    const trigger = await this.editTrigger(region);
    // The visible edit label can sit under a sibling popover mask. Even a
    // forced pointer click would land on that mask instead of the label.
    const activated = await trigger.evaluate(el => {
      if (!(el instanceof HTMLElement) || !el.matches(".edit-btn") ||
          el.innerText.trim() !== "编辑" || el.closest('[aria-disabled="true"], [inert]')) return false;
      el.click();
      return true;
    }, undefined, { timeout });
    if (!activated) await trigger.click({ timeout });
    const opened = async () => await dialogs.count() > 0;
    if (await this.wait(opened, Math.min(2000, timeout))) return true;

    // Some layouts attach the editor action to the preview instead.
    const surface = await this.visible(".vertical-mask-layer, .horizontal-mask-layer", region)
      || await this.visible(".vertical-img-wrap, .horizontal-img-wrap", region);
    if (surface && !await opened()) {
      await surface.click({ timeout: Math.min(2000, timeout) }).catch(() => undefined);
    }
    return this.wait(opened, timeout);
  }

  private async cover(input: PublishInput): Promise<StageResult> {
    const covers = (["portrait", "landscape"] as const).filter(kind => input.covers[kind]);
    if (!covers.length) return this.ok("cover", "未提供封面，保留平台默认视频封面");
    const dialogs = this.coverRoot.locator('[role="dialog"]:visible, .weui-desktop-dialog:visible, .el-dialog:visible, [class*="cover-dialog"]:visible, [class*="cover-modal"]:visible, .weui-desktop-dialog__wrp:visible:has(input[type="file"]):not(:has(.weui-desktop-dialog))');
    const timeout = Math.min(15000, this.timeoutMs);
    const confirmText = /^(确定|确认|完成|保存|应用)$/;
    for (const kind of covers) {
      const name = kind === "portrait" ? "个人主页卡片 3:4" : "分享卡片 4:3";
      const file = input.covers[kind]!;
      const report = (step: string) => this.callbacks.onProgress?.(`微信视频号：${name} · ${step}`);
      const fail = (detail: string) => this.fail("cover", `${name}：${detail}`);
      report("查找编辑入口");
      await this.wait(async () => Boolean(await this.coverRegion(kind)), timeout);
      const region = await this.coverRegion(kind);
      if (!region) return fail("未找到封面编辑入口");
      const original = await this.imageSignature(region);
      report("打开封面编辑窗口");
      if (!await this.openCoverEditor(region, dialogs, timeout)) return fail("未检测到封面编辑窗口，尚未提交图片");
      report("编辑窗口已打开");
      const dialog = dialogs.last();
      const before = await this.imageSignature(dialog);
      const tab = dialog.getByText(/^(上传封面|本地上传|上传图片|从本地上传|选择图片|上传本地图片)$/).first();
      const image = dialog.locator('input[type="file"]:not([accept*="video" i]):not([accept*="mp4" i])');
      report("选择本地封面");
      let chosen = false;
      if (await tab.isVisible()) {
        const chooser = this.page.waitForEvent("filechooser", { timeout: Math.min(timeout, 1500) }).catch(() => null);
        await tab.click({ timeout });
        const picker = await chooser;
        if (picker) {
          const accept = await picker.element().getAttribute("accept");
          if (accept && !/image|png|jpe?g|webp/i.test(accept)) return fail("文件选择器不接受图片");
          await picker.setFiles(file, { timeout });
          chosen = true;
        }
      }
      if (!chosen) {
        if (!await this.wait(async () => await image.count() === 1, timeout)) return fail("未识别到唯一的图片上传入口");
        await image.setInputFiles(file, { timeout });
      }
      report("已提交图片，等待预览");
      const crop = dialogs.filter({ hasText: /裁剪封面图|裁剪图片|图片裁剪/ }).last();
      let cropped = false;
      if (!await this.wait(async () => {
        if (await crop.isVisible()) {
          if (!cropped) {
            const apply = crop.getByText(confirmText).last();
            if (await apply.isVisible() && await apply.isEnabled()) {
              await apply.click({ timeout });
              cropped = true;
            }
          }
          return false;
        }
        if (!await dialog.isVisible()) return (await this.imageSignature(region)) !== original;
        const after = await this.imageSignature(dialog);
        return Boolean(after) && after !== before;
      })) return fail("上传后未检测到预览更新");
      if (await dialog.isVisible()) {
        const confirm = dialog.getByText(confirmText).last();
        await confirm.click({ timeout });
        if (!await this.wait(async () => !await dialog.isVisible(), timeout)) return fail("编辑窗口未关闭");
      }
      if (!await this.wait(async () => {
        const after = await this.imageSignature(region);
        return Boolean(after) && after !== original;
      }, timeout)) return fail("主预览未更新");
      report("主预览已更新");
    }
    return this.ok("cover", "已上传所选封面并验证主预览更新");
  }

  private async imageSignature(root: Locator) {
    return root.evaluate(element => {
      const nodes = [element, ...element.querySelectorAll("*")];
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
    const label = this.page.getByText("视频标注", { exact: true }).first();
    if (!await label.isVisible().catch(() => false)) return this.fail("declaration", "未找到视频标注，请手动选择含AI生成内容");
    const row = label.locator('xpath=ancestor::*[.//input or .//select or .//*[@role="combobox"] or .//*[normalize-space(.)="选择视频标注"]][1]');
    if (!await row.count()) return this.fail("declaration", "未找到视频标注下拉框");
    const selected = async () => row.evaluate(element => {
      const select = element.querySelector("select");
      if (select) return select.selectedOptions[0]?.textContent?.trim() === "含AI生成内容";
      const values = [...element.querySelectorAll("input")].map(input => input.value);
      if (values.some(value => value.trim() === "含AI生成内容")) return true;
      return (element as HTMLElement).innerText.replace(/\s+/g, "") === "视频标注含AI生成内容";
    });
    if (await selected()) return this.ok("declaration", "视频标注已选中含AI生成内容");
    const nativeSelect = row.locator("select").first();
    if (await nativeSelect.count()) await nativeSelect.selectOption({ label: "含AI生成内容" });
    else {
      const control = await this.visible('[role="combobox"], input', row);
      await (control || row.getByText("选择视频标注", { exact: true }).first()).click();
      let option: Locator | null = null;
      if (!await this.wait(async () => {
        const options = this.page.getByText("含AI生成内容", { exact: true });
        for (let i = 0; i < await options.count(); i++) if (await options.nth(i).isVisible()) { option = options.nth(i); return true; }
        return false;
      })) return this.fail("declaration", "视频标注中未找到含AI生成内容选项");
      await (option as unknown as Locator).click();
    }
    return await this.wait(selected) ? this.ok("declaration", "视频标注已自动选择并验证：含AI生成内容") : this.fail("declaration", "未验证到含AI生成内容，请检查视频标注选中值");
  }
}
