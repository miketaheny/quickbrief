import {
  AI,
  BrowserExtension,
  Clipboard,
  environment,
  getFrontmostApplication,
  getPreferenceValues,
  LocalStorage,
} from "@raycast/api";
import { runAppleScript } from "@raycast/utils";
import {
  buildClipboardPrivacyScript,
  parseClipboardPrivacyOutput,
  readSafeClipboardText,
  SCRIPTABLE_BROWSERS,
  type ActiveCaptureSources,
  type BrowserTabInfo,
  type FrontmostTabInfo,
} from "./capture-sources";
import { parsePreferences } from "./preferences";
import type { ProviderDeps } from "./providers";
import { QuicklinkStore } from "./store";
import type { QuickBriefPreferences, RawExtensionPreferences, SyncMetadata } from "./types";

const SYNC_METADATA_KEY = "quickbrief:sync-metadata";
const APPLESCRIPT_TIMEOUT_MS = 3000;
const BROWSER_EXT_TIMEOUT_MS = 4000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Operation timed out.")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function getQuickBriefPreferences(): QuickBriefPreferences {
  const raw = getPreferenceValues<RawExtensionPreferences>();
  return parsePreferences(raw);
}

export function getQuicklinkStore(): QuicklinkStore {
  return new QuicklinkStore(environment.supportPath);
}

export function canUseBrowserExtension(): boolean {
  try {
    return typeof environment.canAccess === "function" && environment.canAccess(BrowserExtension) === true;
  } catch {
    return false;
  }
}

export function canUseRaycastAi(): boolean {
  try {
    return typeof environment.canAccess === "function" && environment.canAccess(AI) === true;
  } catch {
    return false;
  }
}

export function getProviderDeps(): ProviderDeps {
  return {
    raycastAsk: canUseRaycastAi()
      ? (prompt: string) =>
          AI.ask(prompt, {
            creativity: "low",
          })
      : undefined,
  };
}

async function readAppleScriptTab(bundleId: string): Promise<FrontmostTabInfo | undefined> {
  const family = SCRIPTABLE_BROWSERS[bundleId];
  if (!family || !/^[A-Za-z0-9.-]+$/.test(bundleId)) return undefined;
  const target =
    family === "safari"
      ? `set theURL to URL of front document\n    set theTitle to name of front document`
      : `set theURL to URL of active tab of front window\n    set theTitle to title of active tab of front window`;
  const script = `tell application id "${bundleId}"\n  if (count of windows) is 0 then return ""\n  ${target}\n  return theURL & linefeed & theTitle\nend tell`;
  const output = await runAppleScript(script, { timeout: APPLESCRIPT_TIMEOUT_MS });
  const [url, ...titleLines] = String(output ?? "").split("\n");
  if (!url?.trim()) return undefined;
  return { url: url.trim(), title: titleLines.join(" ").trim() || undefined };
}

export function createRaycastCaptureSources(): ActiveCaptureSources {
  const hasBrowserExt = canUseBrowserExtension();
  return {
    frontmostBundleId: async () => (await getFrontmostApplication())?.bundleId ?? undefined,
    browserTabs: hasBrowserExt
      ? async (): Promise<BrowserTabInfo[]> =>
          (await withTimeout(BrowserExtension.getTabs(), BROWSER_EXT_TIMEOUT_MS)).map((tab) => ({
            id: tab.id,
            url: tab.url,
            title: tab.title,
            active: tab.active,
          }))
      : undefined,
    browserContent: hasBrowserExt
      ? (tabId) => withTimeout(BrowserExtension.getContent({ format: "markdown", tabId }), BROWSER_EXT_TIMEOUT_MS)
      : undefined,
    appleScriptTab: readAppleScriptTab,
    clipboardText: () =>
      readSafeClipboardText(
        async () => {
          try {
            return parseClipboardPrivacyOutput(
              await runAppleScript(buildClipboardPrivacyScript(), { timeout: APPLESCRIPT_TIMEOUT_MS }),
            );
          } catch {
            return undefined;
          }
        },
        async () => (await Clipboard.readText()) ?? undefined,
      ),
  };
}

export async function saveSyncMetadata(meta: SyncMetadata): Promise<void> {
  await LocalStorage.setItem(SYNC_METADATA_KEY, JSON.stringify(meta));
}

export async function loadSyncMetadata(): Promise<SyncMetadata | undefined> {
  const raw = await LocalStorage.getItem<string>(SYNC_METADATA_KEY);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as SyncMetadata;
  } catch {
    return undefined;
  }
}
