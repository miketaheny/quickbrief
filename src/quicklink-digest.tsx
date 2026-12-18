import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Detail,
  Icon,
  Keyboard,
  openExtensionPreferences,
  showInFinder,
  showToast,
  Toast,
} from "@raycast/api";
import { useMemo, useState } from "react";
import { digestWindowLabel, exportDigestToFolder, filterItemsForDigest, renderDigestMarkdown } from "./lib/markdown";
import { buildDigestSynthesisPrompt } from "./lib/prompts";
import { generateWithProvider } from "./lib/providers";
import { getProviderDeps, getQuickBriefPreferences, getQuicklinkStore } from "./lib/raycast-env";
import type { DigestWindow } from "./lib/types";

const WINDOWS: DigestWindow[] = ["today", "7d", "30d", "all"];

export default function QuicklinkDigestCommand() {
  const store = useMemo(() => getQuicklinkStore(), []);
  const prefs = useMemo(() => getQuickBriefPreferences(), []);

  const [window, setWindow] = useState<DigestWindow>("7d");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [executiveSynthesis, setExecutiveSynthesis] = useState<string>("");
  const [isSynthesizing, setIsSynthesizing] = useState(false);

  const allItems = useMemo(() => store.listQuicklinks(), [store]);
  const allTags = useMemo(() => store.getAllTags(), [store]);

  const filteredItems = useMemo(
    () => filterItemsForDigest(allItems, window, tagFilter || undefined),
    [allItems, window, tagFilter],
  );

  const markdown = useMemo(
    () =>
      renderDigestMarkdown(filteredItems, {
        window,
        tagFilter: tagFilter || undefined,
        executiveSynthesis: executiveSynthesis || undefined,
      }),
    [filteredItems, window, tagFilter, executiveSynthesis],
  );

  const coveredTags = useMemo(() => {
    const tags = new Set<string>();
    for (const item of filteredItems) {
      for (const tag of item.tags) tags.add(tag);
    }
    return [...tags].sort((a, b) => a.localeCompare(b));
  }, [filteredItems]);

  const totalReadingMins = useMemo(
    () => filteredItems.reduce((sum, item) => sum + (item.readingTimeMinutes ?? 1), 0),
    [filteredItems],
  );

  async function handleCopyDigest() {
    await Clipboard.copy(markdown);
    await showToast({ style: Toast.Style.Success, title: "Copied digest Markdown" });
  }

  async function handleExportDigest() {
    try {
      const filePath = exportDigestToFolder(filteredItems, prefs.markdownExportFolder, {
        window,
        tagFilter: tagFilter || undefined,
        executiveSynthesis: executiveSynthesis || undefined,
      });
      await showToast({
        style: Toast.Style.Success,
        title: "Exported Digest",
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

  async function handleGenerateSynthesis() {
    if (filteredItems.length === 0) {
      await showToast({ style: Toast.Style.Failure, title: "No summarized Quicklinks in this window" });
      return;
    }
    setIsSynthesizing(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Synthesizing executive overview…" });
    try {
      const prompt = buildDigestSynthesisPrompt(filteredItems, digestWindowLabel(window), prefs.outputLanguage);
      const res = await generateWithProvider(prompt, prefs, getProviderDeps(), { expectJson: false });
      setExecutiveSynthesis(res.text);
      toast.style = Toast.Style.Success;
      toast.title = "Executive synthesis ready";
    } catch (error) {
      toast.style = Toast.Style.Failure;
      toast.title = "Synthesis failed";
      toast.message = error instanceof Error ? error.message : String(error);
    } finally {
      setIsSynthesizing(false);
    }
  }

  return (
    <Detail
      isLoading={isSynthesizing}
      navigationTitle={`Quicklink Digest — ${digestWindowLabel(window)}`}
      markdown={markdown}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title="Date Window" text={digestWindowLabel(window)} />
          <Detail.Metadata.Label title="Tag Filter" text={tagFilter ? `#${tagFilter}` : "All Tags"} />
          <Detail.Metadata.Label title="Summarized Links" text={String(filteredItems.length)} />
          <Detail.Metadata.Label title="Reading Time Distilled" text={`~${totalReadingMins} min`} />
          <Detail.Metadata.Separator />
          <Detail.Metadata.TagList title="Tags Covered">
            {coveredTags.length > 0 ? (
              coveredTags
                .slice(0, 12)
                .map((tag) => <Detail.Metadata.TagList.Item key={tag} text={`#${tag}`} color={Color.Blue} />)
            ) : (
              <Detail.Metadata.TagList.Item text="none" color={Color.SecondaryText} />
            )}
          </Detail.Metadata.TagList>
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <ActionPanel.Section title="Export & Synthesize">
            <Action
              title="Copy Digest as Markdown"
              icon={Icon.Clipboard}
              shortcut={Keyboard.Shortcut.Common.Copy}
              onAction={handleCopyDigest}
            />
            <Action
              title="Export Digest to Markdown File"
              icon={Icon.Upload}
              shortcut={{ modifiers: ["cmd", "shift"], key: "e" }}
              onAction={handleExportDigest}
            />
            <Action
              title="Generate AI Executive Synthesis"
              icon={Icon.Stars}
              shortcut={Keyboard.Shortcut.Common.Save}
              onAction={handleGenerateSynthesis}
            />
          </ActionPanel.Section>

          <ActionPanel.Section title="Filter Digest">
            <ActionPanel.Submenu
              title="Date Window…"
              icon={Icon.Calendar}
              shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
            >
              {WINDOWS.map((win) => (
                <Action
                  key={win}
                  title={digestWindowLabel(win)}
                  icon={window === win ? Icon.Checkmark : Icon.Calendar}
                  onAction={() => {
                    setWindow(win);
                    setExecutiveSynthesis("");
                  }}
                />
              ))}
            </ActionPanel.Submenu>
            <ActionPanel.Submenu title="Filter by Tag…" icon={Icon.Tag} shortcut={{ modifiers: ["cmd"], key: "t" }}>
              <Action
                title="All Tags"
                icon={tagFilter === "" ? Icon.Checkmark : Icon.Tag}
                onAction={() => {
                  setTagFilter("");
                  setExecutiveSynthesis("");
                }}
              />
              {allTags.map((tag) => (
                <Action
                  key={tag}
                  title={`#${tag}`}
                  icon={tagFilter === tag ? Icon.Checkmark : Icon.Tag}
                  onAction={() => {
                    setTagFilter(tag);
                    setExecutiveSynthesis("");
                  }}
                />
              ))}
            </ActionPanel.Submenu>
          </ActionPanel.Section>

          <ActionPanel.Section>
            <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}
