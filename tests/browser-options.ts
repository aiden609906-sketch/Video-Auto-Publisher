import { detectBrowsers } from "../src/server/browser-installations.js";
const browser = (await detectBrowsers()).find(item => item.available);
if (!browser) throw new Error("浏览器测试需要安装 Microsoft Edge 或 Google Chrome");
export const browserOptions = { channel: browser.channel, executablePath: browser.path!, headless: true };
