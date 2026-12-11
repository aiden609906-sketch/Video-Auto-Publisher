import { access, constants } from "node:fs/promises";
import os from "node:os";
import type { EnvironmentCheck, EnvironmentReport } from "../shared/types.js";
import { ADAPTER_VERSIONS } from "./publisher.js";
import { detectBrowsers } from "./browser-installations.js";
export { detectBrowsers } from "./browser-installations.js";

type PathCheck = {
  id: string;
  label: string;
  path: string;
  writable?: boolean;
};

export async function getEnvironmentReport(paths: PathCheck[]): Promise<EnvironmentReport> {
  const browsers = await detectBrowsers();
  const checks: EnvironmentCheck[] = [
    {
      id: "os",
      label: "操作系统",
      status: ["win32", "darwin"].includes(process.platform) ? "ok" : "warn",
      detail: process.platform === "win32" ? "Windows 环境" : process.platform === "darwin" ? "macOS 环境" : `当前是 ${process.platform}，支持范围是 Windows 和 macOS`
    },
    {
      id: "node",
      label: "Node.js",
      status: Number(process.versions.node.split(".")[0]) >= 20 ? "ok" : "warn",
      detail: process.version
    },
    {
      id: "browser",
      label: "浏览器",
      status: browsers.some((browser) => browser.available) ? "ok" : "error",
      detail: browsers.some((browser) => browser.available)
        ? browsers.filter((browser) => browser.available).map((browser) => browser.label).join("、")
        : "未检测到 Edge 或 Chrome"
    },
    ...(await Promise.all(paths.map(checkPath)))
  ];

  return {
    generatedAt: new Date().toISOString(),
    system: {
      platform: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      node: process.version,
      cwd: process.cwd()
    },
    browsers,
    adapterVersions: ADAPTER_VERSIONS,
    checks
  };
}

async function checkPath(input: PathCheck): Promise<EnvironmentCheck> {
  try {
    await access(input.path, constants.R_OK);
    if (input.writable) {
      await access(input.path, constants.W_OK);
    }
    return {
      id: input.id,
      label: input.label,
      status: "ok",
      detail: input.path
    };
  } catch (error) {
    return {
      id: input.id,
      label: input.label,
      status: "error",
      detail: `${input.path} 不可访问：${error instanceof Error ? error.message : "未知错误"}`
    };
  }
}

