export const WECHAT_UPLOAD_TIMEOUT_MS = 30 * 60_000;

export type WechatUploadState = {
  editorReady: boolean;
  completionSignal: boolean;
  busy: boolean;
  percent: number | null;
  error: string | null;
};

// Keep the upload budget independent of short form-control timeouts. Polling reads
// can fail during the uploader's DOM replacement; that resets stability, not the upload.
export async function waitForWechatUpload(options: {
  read: () => Promise<WechatUploadState>;
  pause: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  pollMs?: number;
  report?: (message: string) => void;
}) {
  const now = options.now || Date.now;
  const started = now();
  const budget = options.timeoutMs ?? WECHAT_UPLOAD_TIMEOUT_MS;
  const pollMs = options.pollMs ?? 1000;
  let stableReads = 0;
  let readFailures = 0;
  let lastReport = -Infinity;
  let lastPercent: number | null = null;
  while (true) {
    let state: WechatUploadState | null = null;
    try {
      state = await options.read();
      if (!state || typeof state.editorReady !== "boolean" || typeof state.completionSignal !== "boolean" || typeof state.busy !== "boolean") {
        return { ok: false, detail: "视频号上传状态检测未返回有效结果，请更新工具后重试" };
      }
      readFailures = 0;
    } catch (error) {
      stableReads = 0;
      readFailures++;
      const message = error instanceof Error ? error.message : String(error);
      if (/TypeError|ReferenceError|is not defined|is not a function/.test(message)) {
        return { ok: false, detail: `读取视频号上传状态时脚本异常：${message.split("\n")[0].slice(0, 200)}` };
      }
      if (readFailures >= 10) return { ok: false, detail: "连续无法读取视频号上传状态，请检查窗口或登录状态后重试" };
    }
    if (state?.error) return { ok: false, detail: state.error };
    if (state) {
      stableReads = state.editorReady && state.completionSignal && !state.busy ? stableReads + 1 : 0;
      if (stableReads >= 2) return { ok: true, detail: "视频上传已完成，发布表单已稳定就绪" };
    }
    const elapsed = now() - started;
    if (elapsed >= budget) return { ok: false, detail: `视频上传等待超过${Math.ceil(budget / 60_000)}分钟，请检查网络及平台上传进度后重试` };
    if (elapsed - lastReport >= 5000 || state?.percent != null && state.percent !== lastPercent) {
      const reason = !state ? "重试读取上传状态" : state.busy ? "正在上传/处理视频" :
        !state.completionSignal ? "等待视频预览或两张可编辑封面" : !state.editorReady ? "等待发布表单" : "确认视频就绪";
      options.report?.(`视频号${reason}${state?.percent != null ? ` ${state.percent}%` : ""}，已等待${Math.floor(elapsed / 1000)}秒，完成后继续处理封面和文案`);
      lastReport = elapsed;
      lastPercent = state?.percent ?? null;
    }
    await options.pause(Math.min(pollMs, budget - elapsed));
  }
}
