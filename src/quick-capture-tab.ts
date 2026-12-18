import { showHUD, showToast, Toast } from "@raycast/api";
import { resolveActiveTabOrClipboard } from "./lib/capture-sources";
import { captureAndMaybeSummarize } from "./lib/pipeline";
import {
  createRaycastCaptureSources,
  getProviderDeps,
  getQuickBriefPreferences,
  getQuicklinkStore,
} from "./lib/raycast-env";

export default async function QuickCaptureActiveTabCommand() {
  const prefs = getQuickBriefPreferences();
  const store = getQuicklinkStore();

  const toast = await showToast({
    style: Toast.Style.Animated,
    title: "Capturing active tab…",
  });

  try {
    const detected = await resolveActiveTabOrClipboard(createRaycastCaptureSources(), {
      preferBrowserExtension: prefs.preferBrowserExtension,
    });

    if (!detected) {
      toast.style = Toast.Style.Failure;
      toast.title = "No active browser tab or clipboard URL found";
      await showHUD("QuickBrief: No active browser tab or clipboard URL found");
      return;
    }

    toast.message = detected.title || detected.url;

    const result = await captureAndMaybeSummarize(
      store,
      {
        title: detected.title,
        url: detected.url,
        tags: prefs.defaultCaptureTags,
        browserPageText: detected.pageText,
      },
      prefs,
      getProviderDeps(),
    );

    if (result.summarized) {
      await showHUD(`QuickBrief: Captured & summarized "${result.item.title}"`);
    } else if (result.error) {
      await showHUD(`QuickBrief: Saved "${result.item.title}" (summary failed: ${result.error})`);
    } else if (result.skipped) {
      await showHUD(`QuickBrief: Saved "${result.item.title}" (skipped by policy)`);
    } else {
      await showHUD(`QuickBrief: Captured "${result.item.title}"`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    toast.style = Toast.Style.Failure;
    toast.title = "Quick capture failed";
    toast.message = message;
    await showHUD(`QuickBrief: Capture failed — ${message}`);
  }
}
