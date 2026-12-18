import {
  Action,
  ActionPanel,
  Alert,
  Clipboard,
  Color,
  confirmAlert,
  Icon,
  Keyboard,
  launchCommand,
  LaunchType,
  List,
  open,
  openExtensionPreferences,
  showInFinder,
  showToast,
  Toast,
} from "@raycast/api";
import { getFavicon } from "@raycast/utils";
import { useCallback, useMemo, useState } from "react";
import { EditQuicklinkForm } from "./components/EditQuicklinkForm";
import { ResolveArgumentsForm } from "./components/ResolveArgumentsForm";
import {
  exportQuicklinkToFolder,
  formatRelativeTimestamp,
  renderExportMarkdown,
  renderQuicklinkDetailMarkdown,
} from "./lib/markdown";
import { refreshQuicklinkContent, runBackgroundSync, summarizeQuicklink } from "./lib/pipeline";
import { PROVIDER_LABELS, STYLE_LABELS } from "./lib/preferences";
import { getProviderDeps, getQuickBriefPreferences, getQuicklinkStore } from "./lib/raycast-env";
import { filterQuicklinks } from "./lib/store";
import type { QuicklinkItem, SummarizationStatus, SummaryStyle } from "./lib/types";
import { buildRaycastCreateQuicklinkUrl, hasUnresolvedPlaceholders } from "./lib/url-utils";

const STATUS_META: Record<SummarizationStatus, { label: string; color: Color; icon: Icon }> = {
  summarized: { label: "Summarized", color: Color.Green, icon: Icon.CheckCircle },
  pending: { label: "Pending", color: Color.SecondaryText, icon: Icon.Circle },
  "auto-queued": { label: "Auto-queued", color: Color.Blue, icon: Icon.Clock },
  skipped: { label: "Skipped / Excluded", color: Color.Orange, icon: Icon.MinusCircle },
  failed: { label: "Failed", color: Color.Red, icon: Icon.ExclamationMark },
};

const ALL_STYLES: SummaryStyle[] = ["pensiv-brief", "concise", "detailed", "action-items", "technical", "custom"];

export default function BrowseQuicklinksCommand() {
  const store = useMemo(() => getQuicklinkStore(), []);
  const prefs = useMemo(() => getQuickBriefPreferences(), []);

  const [items, setItems] = useState<QuicklinkItem[]>(() => store.listQuicklinks());
  const [filterValue, setFilterValue] = useState<string>("status:all");
  const [showRawText, setShowRawText] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState<boolean>(false);

  const reload = useCallback(() => {
    setItems(store.listQuicklinks());
  }, [store]);

  const allTags = useMemo(() => {
    const tagSet = new Set<string>(prefs.autoSummarizeTags);
    for (const item of items) {
      for (const tag of item.tags) tagSet.add(tag);
    }
    return [...tagSet].sort((a, b) => a.localeCompare(b));
  }, [items, prefs.autoSummarizeTags]);

  const visibleItems = useMemo(() => {
    if (filterValue.startsWith("tag:")) {
      return filterQuicklinks(items, { tag: filterValue.slice("tag:".length) });
    }
    const status = filterValue.replace(/^status:/, "") as SummarizationStatus | "all" | "pinned";
    return filterQuicklinks(items, { status });
  }, [items, filterValue]);

  async function handleSummarize(item: QuicklinkItem, styleOverride?: SummaryStyle) {
    setBusyId(item.id);
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: styleOverride ? `Summarizing (${STYLE_LABELS[styleOverride]})…` : "Summarizing Quicklink…",
      message: item.title,
    });
    try {
      const result = await summarizeQuicklink(store, item.id, prefs, getProviderDeps(), {
        manualTrigger: true,
        styleOverride,
      });
      reload();
      if (result.summarized) {
        toast.style = Toast.Style.Success;
        toast.title = "Brief generated";
        toast.message = item.title;
      } else if (result.skipped) {
        toast.style = Toast.Style.Failure;
        toast.title = "Skipped";
        toast.message = result.message;
      } else {
        toast.style = Toast.Style.Failure;
        toast.title = "Summarization failed";
        toast.message = result.error || result.message;
      }
    } catch (error) {
      toast.style = Toast.Style.Failure;
      toast.title = "Summarization failed";
      toast.message = error instanceof Error ? error.message : String(error);
    } finally {
      setBusyId(null);
    }
  }

  async function handleRefreshContent(item: QuicklinkItem) {
    setBusyId(item.id);
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: "Capturing fresh content…",
      message: item.domain,
    });
    try {
      const refreshed = await refreshQuicklinkContent(store, item.id, prefs);
      reload();
      if (refreshed.ok) {
        toast.style = Toast.Style.Success;
        toast.title = "Content refreshed";
        toast.message = `${refreshed.snapshot?.wordCount.toLocaleString() ?? 0} words captured (previous brief kept)`;
      } else {
        toast.style = Toast.Style.Failure;
        toast.title = "Capture failed";
        toast.message = refreshed.error;
      }
    } catch (error) {
      toast.style = Toast.Style.Failure;
      toast.title = "Capture failed";
      toast.message = error instanceof Error ? error.message : String(error);
    } finally {
      setBusyId(null);
    }
  }

  async function handleSummarizeAllPending(forceAll: boolean) {
    setBatchBusy(true);
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: forceAll ? "Summarizing all pending Quicklinks…" : "Summarizing eligible Quicklinks…",
    });
    try {
      if (!forceAll) {
        const { metadata } = await runBackgroundSync(store, prefs, {
          ...getProviderDeps(),
          maxBackgroundItems: 20,
        });
        reload();
        toast.style =
          metadata.failedCount > 0 && metadata.succeededCount === 0 ? Toast.Style.Failure : Toast.Style.Success;
        toast.title =
          metadata.processedCount === 0
            ? prefs.summarizationMode === "manual"
              ? "Manual mode active — no auto-eligible links"
              : "All eligible Quicklinks are up to date"
            : `Processed ${metadata.processedCount} link${metadata.processedCount === 1 ? "" : "s"}`;
        toast.message =
          metadata.processedCount > 0
            ? `${metadata.succeededCount} summarized, ${metadata.failedCount} failed, ${metadata.skippedCount} skipped`
            : undefined;
      } else {
        const pending = store.listQuicklinks().filter((ql) => !ql.summary && ql.status !== "skipped");
        let succeeded = 0;
        let failed = 0;
        for (const ql of pending) {
          toast.message = ql.title;
          const res = await summarizeQuicklink(store, ql.id, prefs, getProviderDeps(), { manualTrigger: true });
          if (res.summarized) succeeded += 1;
          else if (res.error) failed += 1;
        }
        reload();
        toast.style = failed > 0 && succeeded === 0 ? Toast.Style.Failure : Toast.Style.Success;
        toast.title = pending.length === 0 ? "No pending Quicklinks" : `Summarized ${succeeded} of ${pending.length}`;
        toast.message = failed > 0 ? `${failed} failed` : undefined;
      }
    } catch (error) {
      toast.style = Toast.Style.Failure;
      toast.title = "Batch summarization failed";
      toast.message = error instanceof Error ? error.message : String(error);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleExport(item: QuicklinkItem) {
    try {
      const snapshot = store.getSnapshot(item.id);
      const filePath = exportQuicklinkToFolder(item, prefs.markdownExportFolder, snapshot);
      await showToast({
        style: Toast.Style.Success,
        title: "Exported Markdown",
        message: filePath,
        primaryAction: {
          title: "Reveal in Finder",
          onAction: () => showInFinder(filePath),
        },
      });
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Export failed",
        message: error instanceof Error ? error.message : String(error),
        primaryAction: {
          title: "Open Preferences",
          onAction: openExtensionPreferences,
        },
      });
    }
  }

  async function handleDelete(item: QuicklinkItem) {
    const confirmed = await confirmAlert({
      title: `Delete "${item.title}"?`,
      message: "This removes the Quicklink, its captured snapshot, and its AI brief from QuickBrief.",
      primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
    });
    if (!confirmed) return;
    store.deleteQuicklink(item.id);
    reload();
    await showToast({ style: Toast.Style.Success, title: "Quicklink deleted" });
  }

  async function handleTogglePin(item: QuicklinkItem) {
    store.updateQuicklink(item.id, { pinned: !item.pinned });
    reload();
    await showToast({
      style: Toast.Style.Success,
      title: item.pinned ? "Unpinned Quicklink" : "Pinned Quicklink",
    });
  }

  return (
    <List
      isShowingDetail
      isLoading={batchBusy || busyId !== null}
      searchBarPlaceholder="Search Quicklinks, tags, or AI summaries…"
      searchBarAccessory={
        <List.Dropdown tooltip="Filter by Status or Tag" value={filterValue} onChange={setFilterValue}>
          <List.Dropdown.Section title="Status">
            <List.Dropdown.Item title="All Quicklinks" value="status:all" icon={Icon.List} />
            <List.Dropdown.Item title="Summarized" value="status:summarized" icon={Icon.CheckCircle} />
            <List.Dropdown.Item title="Pending" value="status:pending" icon={Icon.Circle} />
            <List.Dropdown.Item title="Auto-queued" value="status:auto-queued" icon={Icon.Clock} />
            <List.Dropdown.Item title="Failed" value="status:failed" icon={Icon.ExclamationMark} />
            <List.Dropdown.Item title="Skipped / Excluded" value="status:skipped" icon={Icon.MinusCircle} />
            <List.Dropdown.Item title="Pinned" value="status:pinned" icon={Icon.Pin} />
          </List.Dropdown.Section>
          {allTags.length > 0 && (
            <List.Dropdown.Section title="Tags">
              {allTags.map((tag) => (
                <List.Dropdown.Item key={tag} title={`#${tag}`} value={`tag:${tag}`} icon={Icon.Tag} />
              ))}
            </List.Dropdown.Section>
          )}
        </List.Dropdown>
      }
    >
      {visibleItems.length === 0 ? (
        <List.EmptyView
          icon={Icon.Bookmark}
          title={items.length === 0 ? "No Quicklinks Yet" : "No Matching Quicklinks"}
          description={
            items.length === 0
              ? "Capture your active browser tab or import existing Raycast Quicklinks to get started."
              : "Try clearing the search query or switching the status/tag filter."
          }
          actions={
            <ActionPanel>
              <Action
                title="Capture Quicklink"
                icon={Icon.Plus}
                onAction={() => launchCommand({ name: "capture-quicklink", type: LaunchType.UserInitiated })}
              />
              <Action
                title="Import Quicklinks"
                icon={Icon.Download}
                onAction={() => launchCommand({ name: "import-quicklinks", type: LaunchType.UserInitiated })}
              />
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      ) : (
        visibleItems.map((item) => {
          const statusInfo = STATUS_META[item.status];
          const snapshot = store.getSnapshot(item.id);
          const hasArgs = hasUnresolvedPlaceholders(item.url);
          const markdown = renderQuicklinkDetailMarkdown(item, snapshot, showRawText);

          return (
            <List.Item
              key={item.id}
              title={item.title}
              subtitle={item.domain}
              icon={hasArgs ? Icon.Link : getFavicon(item.url, { fallback: Icon.Globe })}
              keywords={[item.domain, ...item.tags, item.summary?.tldr ?? ""]}
              accessories={[
                ...(item.pinned ? [{ icon: { source: Icon.Pin, tintColor: Color.Yellow }, tooltip: "Pinned" }] : []),
                {
                  icon: { source: statusInfo.icon, tintColor: statusInfo.color },
                  tooltip: item.statusReason ? `${statusInfo.label}: ${item.statusReason}` : statusInfo.label,
                },
              ]}
              detail={
                <List.Item.Detail
                  markdown={markdown}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label
                        title="Status"
                        text={statusInfo.label}
                        icon={{ source: statusInfo.icon, tintColor: statusInfo.color }}
                      />
                      <List.Item.Detail.Metadata.Link title="Domain" target={item.url} text={item.domain} />
                      <List.Item.Detail.Metadata.TagList title="Tags">
                        {item.tags.length > 0 ? (
                          item.tags.map((tag) => (
                            <List.Item.Detail.Metadata.TagList.Item key={tag} text={`#${tag}`} color={Color.Blue} />
                          ))
                        ) : (
                          <List.Item.Detail.Metadata.TagList.Item text="untagged" color={Color.SecondaryText} />
                        )}
                      </List.Item.Detail.Metadata.TagList>
                      <List.Item.Detail.Metadata.Separator />
                      <List.Item.Detail.Metadata.Label
                        title="Last Captured"
                        text={formatRelativeTimestamp(item.capturedAt)}
                      />
                      {item.summary && (
                        <>
                          <List.Item.Detail.Metadata.Label
                            title="Summarized"
                            text={formatRelativeTimestamp(item.summary.summarizedAt)}
                          />
                          <List.Item.Detail.Metadata.Label
                            title="Provider & Style"
                            text={`${PROVIDER_LABELS[item.summary.provider]} · ${STYLE_LABELS[item.summary.style]}`}
                          />
                        </>
                      )}
                      {item.wordCount ? (
                        <List.Item.Detail.Metadata.Label
                          title="Length"
                          text={`${item.wordCount.toLocaleString()} words (~${item.readingTimeMinutes ?? 1} min)`}
                        />
                      ) : null}
                      {item.autoSummarizeOverride !== "inherit" && (
                        <List.Item.Detail.Metadata.Label
                          title="Auto-Summarize"
                          text={item.autoSummarizeOverride === "always" ? "Always (Override)" : "Never (Override)"}
                        />
                      )}
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  <ActionPanel.Section title="Open & Summarize">
                    {hasArgs ? (
                      <Action.Push
                        title="Open URL with Arguments…"
                        icon={Icon.Globe}
                        target={<ResolveArgumentsForm title={item.title} urlTemplate={item.url} />}
                      />
                    ) : (
                      <Action.OpenInBrowser title="Open URL in Browser" url={item.url} />
                    )}
                    <Action
                      title={item.summary ? "Re-Summarize Now" : "Summarize Now"}
                      icon={Icon.Stars}
                      shortcut={Keyboard.Shortcut.Common.Save}
                      onAction={() => handleSummarize(item)}
                    />
                    <ActionPanel.Submenu
                      title="Summarize with Style…"
                      icon={Icon.Wand}
                      shortcut={{ modifiers: ["cmd", "shift"], key: "y" }}
                    >
                      {ALL_STYLES.map((style) => (
                        <Action key={style} title={STYLE_LABELS[style]} onAction={() => handleSummarize(item, style)} />
                      ))}
                    </ActionPanel.Submenu>
                    <Action
                      title="Capture Fresh Content"
                      icon={Icon.ArrowClockwise}
                      shortcut={Keyboard.Shortcut.Common.Refresh}
                      onAction={() => handleRefreshContent(item)}
                    />
                    <Action
                      title={showRawText ? "Show AI Brief" : "View Raw Captured Text"}
                      icon={showRawText ? Icon.Stars : Icon.Document}
                      shortcut={{ modifiers: ["cmd"], key: "t" }}
                      onAction={() => setShowRawText((prev) => !prev)}
                    />
                  </ActionPanel.Section>

                  <ActionPanel.Section title="Organize & Batch">
                    <Action.Push
                      title="Edit Quicklink & Tags"
                      icon={Icon.Pencil}
                      shortcut={Keyboard.Shortcut.Common.Edit}
                      target={
                        <EditQuicklinkForm item={item} allTags={allTags} store={store} prefs={prefs} onSaved={reload} />
                      }
                    />
                    <Action
                      title={item.pinned ? "Unpin Quicklink" : "Pin Quicklink"}
                      icon={Icon.Pin}
                      shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}
                      onAction={() => handleTogglePin(item)}
                    />
                    <Action
                      title="Summarize Eligible Pending"
                      icon={Icon.Bolt}
                      shortcut={{ modifiers: ["cmd", "opt"], key: "s" }}
                      onAction={() => handleSummarizeAllPending(false)}
                    />
                    <Action
                      title="Summarize All Pending (Force)"
                      icon={Icon.Layers}
                      onAction={() => handleSummarizeAllPending(true)}
                    />
                  </ActionPanel.Section>

                  <ActionPanel.Section title="Copy, Export & Raycast">
                    <Action
                      title="Copy Summary (Markdown)"
                      icon={Icon.Clipboard}
                      shortcut={Keyboard.Shortcut.Common.Copy}
                      onAction={async () => {
                        await Clipboard.copy(renderExportMarkdown(item));
                        await showToast({ style: Toast.Style.Success, title: "Copied Markdown brief" });
                      }}
                    />
                    {item.summary?.tldr && (
                      <Action.CopyToClipboard
                        title="Copy TL;DR"
                        content={item.summary.tldr}
                        shortcut={{ modifiers: ["cmd", "shift"], key: "t" }}
                      />
                    )}
                    {snapshot?.text && <Action.CopyToClipboard title="Copy Captured Text" content={snapshot.text} />}
                    <Action.CopyToClipboard title="Copy URL" content={item.url} />
                    <Action
                      title="Export to Markdown File"
                      icon={Icon.Upload}
                      shortcut={{ modifiers: ["cmd", "shift"], key: "e" }}
                      onAction={() => handleExport(item)}
                    />
                    <Action
                      title="Add to Raycast Quicklinks"
                      icon={Icon.Link}
                      shortcut={{ modifiers: ["cmd", "shift"], key: "q" }}
                      onAction={() => open(buildRaycastCreateQuicklinkUrl(item.title, item.url))}
                    />
                  </ActionPanel.Section>

                  <ActionPanel.Section title="Workspace">
                    <Action
                      title="Capture New Quicklink"
                      icon={Icon.Plus}
                      shortcut={Keyboard.Shortcut.Common.New}
                      onAction={() => launchCommand({ name: "capture-quicklink", type: LaunchType.UserInitiated })}
                    />
                    <Action
                      title="Import Quicklinks"
                      icon={Icon.Download}
                      onAction={() => launchCommand({ name: "import-quicklinks", type: LaunchType.UserInitiated })}
                    />
                    <Action
                      title="Quicklink Digest"
                      icon={Icon.Book}
                      onAction={() => launchCommand({ name: "quicklink-digest", type: LaunchType.UserInitiated })}
                    />
                    <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
                    <Action
                      title="Delete Quicklink"
                      icon={Icon.Trash}
                      style={Action.Style.Destructive}
                      shortcut={{ modifiers: ["ctrl"], key: "x" }}
                      onAction={() => handleDelete(item)}
                    />
                  </ActionPanel.Section>
                </ActionPanel>
              }
            />
          );
        })
      )}
    </List>
  );
}
