import { environment, LaunchType, showHUD, updateCommandMetadata } from "@raycast/api";
import { runBackgroundSync } from "./lib/pipeline";
import { getProviderDeps, getQuickBriefPreferences, getQuicklinkStore, saveSyncMetadata } from "./lib/raycast-env";

export default async function SyncAndSummarizeCommand() {
  const prefs = getQuickBriefPreferences();
  const isManualLaunch = environment.launchType === LaunchType.UserInitiated;

  if (prefs.summarizationMode === "manual") {
    await updateCommandMetadata({ subtitle: "Paused (Manual mode)" });
    if (isManualLaunch) {
      await showHUD("QuickBrief Sync: Manual mode is active — no automatic summarization run.");
    }
    return;
  }

  const store = getQuicklinkStore();
  const { metadata } = await runBackgroundSync(store, prefs, {
    ...getProviderDeps(),
    concurrency: 2,
    rateLimitDelayMs: 400,
    maxBackgroundItems: 8,
  });

  await saveSyncMetadata(metadata);

  const summaryLine =
    metadata.processedCount === 0
      ? "All eligible Quicklinks up to date"
      : `${metadata.succeededCount} summarized · ${metadata.failedCount} failed`;
  await updateCommandMetadata({ subtitle: summaryLine });

  if (isManualLaunch) {
    await showHUD(`QuickBrief Sync: ${summaryLine}`);
  }
}
