import { access, constants } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrowserInstallation } from "../shared/types.js";

export const BROWSER_CHANNELS = ["msedge", "chrome"] as const;

export async function detectBrowsers(platform: NodeJS.Platform = process.platform, homeDir = os.homedir()): Promise<BrowserInstallation[]> {
  const localAppData = process.env.LOCALAPPDATA || "";
  const candidates = [
    {
      channel: "msedge" as const,
      label: "Microsoft Edge",
      paths:
        platform === "win32"
          ? [
              "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
              "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
              path.join(localAppData, "Microsoft\\Edge\\Application\\msedge.exe")
            ]
          : platform === "darwin" ? [
              "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
              path.join(homeDir, "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")
            ] : []
    },
    {
      channel: "chrome" as const,
      label: "Google Chrome",
      paths:
        platform === "win32"
          ? [
              "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
              "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
              path.join(localAppData, "Google\\Chrome\\Application\\chrome.exe")
            ]
          : platform === "darwin" ? [
              path.join(homeDir, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
              "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
            ] : []
    }
  ];

  const results: BrowserInstallation[] = [];
  for (const candidate of candidates) {
    const installedPath = await firstAccessiblePath(candidate.paths);
    results.push({
      channel: candidate.channel,
      label: candidate.label,
      available: Boolean(installedPath),
      path: installedPath,
      recommended: candidate.channel === BROWSER_CHANNELS[0]
    });
  }
  return results;
}

async function firstAccessiblePath(paths: string[]) {
  for (const candidate of paths) {
    if (!path.isAbsolute(candidate)) continue;
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue checking fallback paths.
    }
  }
  return null;
}
