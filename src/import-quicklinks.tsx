import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Form,
  Icon,
  launchCommand,
  LaunchType,
  List,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import fs from "node:fs";
import path from "node:path";
import { useMemo, useState } from "react";
import { parseImportContent, type ParsedImportBatch } from "./lib/importers";
import { runBackgroundSync } from "./lib/pipeline";
import { deriveInitialStatus } from "./lib/policy";
import { parseTagList } from "./lib/preferences";
import { getProviderDeps, getQuickBriefPreferences, getQuicklinkStore } from "./lib/raycast-env";
import type { QuickBriefPreferences } from "./lib/types";
import { canonicalCompareKey, extractDomain } from "./lib/url-utils";

export default function ImportQuicklinksCommand() {
  const { push } = useNavigation();
  const store = useMemo(() => getQuicklinkStore(), []);
  const prefs = useMemo(() => getQuickBriefPreferences(), []);

  const [files, setFiles] = useState<string[]>([]);
  const [pastedText, setPastedText] = useState("");
  const [bulkTagsText, setBulkTagsText] = useState("");
  const [skipExisting, setSkipExisting] = useState(true);
  const [summarizeEligibleNow, setSummarizeEligibleNow] = useState(false);

  async function handlePasteClipboard() {
    const clip = await Clipboard.readText();
    if (!clip?.trim()) {
      await showToast({ style: Toast.Style.Failure, title: "Clipboard is empty" });
      return;
    }
    setPastedText(clip);
    await showToast({ style: Toast.Style.Success, title: "Loaded clipboard contents" });
  }

  async function handlePreview() {
    let rawText = pastedText.trim();
    let fileNameHint: string | undefined;

    if (files.length > 0 && files[0]) {
      const selectedFile = files[0];
      try {
        rawText = fs.readFileSync(selectedFile, "utf8");
        fileNameHint = path.basename(selectedFile);
      } catch (error) {
        await showToast({
          style: Toast.Style.Failure,
          title: "Could not read file",
          message: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }

    if (!rawText) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Nothing to import",
        message: "Choose a JSON/CSV/HTML/TXT file or paste Quicklinks first.",
      });
      return;
    }

    const bulkTags = parseTagList(bulkTagsText);
    const batch = parseImportContent(rawText, { fileNameHint, bulkTags });

    if (batch.candidates.length === 0) {
      await showToast({
        style: Toast.Style.Failure,
        title: "No valid HTTP(S) Quicklinks found",
        message: "Supported formats: Raycast JSON, TabsPlus JSON, generic JSON, CSV, bookmark HTML, or URLs.",
      });
      return;
    }

    push(
      <ImportPreviewList
        batch={batch}
        skipExisting={skipExisting}
        summarizeEligibleNow={summarizeEligibleNow}
        prefs={prefs}
        onImport={async () => {
          const existingKeys = new Set(store.listQuicklinks().map((item) => canonicalCompareKey(item.url)));
          let importedCount = 0;
          let updatedCount = 0;
          let skippedDupes = 0;

          for (const candidate of batch.candidates) {
            const key = canonicalCompareKey(candidate.url);
            if (skipExisting && existingKeys.has(key)) {
              skippedDupes += 1;
              continue;
            }
            const policy = deriveInitialStatus(
              {
                url: candidate.url,
                tags: candidate.tags,
                autoSummarizeOverride: "inherit",
              },
              prefs,
            );
            const { created } = store.upsertQuicklink({
              title: candidate.title,
              url: candidate.url,
              tags: candidate.tags,
              notes: candidate.notes,
              status: policy.status,
              statusReason: policy.statusReason,
            });
            if (created) importedCount += 1;
            else updatedCount += 1;
            existingKeys.add(key);
          }

          if (summarizeEligibleNow && prefs.summarizationMode !== "manual") {
            const toast = await showToast({
              style: Toast.Style.Animated,
              title: `Imported ${importedCount} link${importedCount === 1 ? "" : "s"} — summarizing eligible…`,
            });
            const { metadata } = await runBackgroundSync(store, prefs, {
              ...getProviderDeps(),
              maxBackgroundItems: 12,
            });
            toast.style = Toast.Style.Success;
            toast.title = `Imported ${importedCount}, summarized ${metadata.succeededCount}`;
            toast.message =
              skippedDupes > 0 ? `${skippedDupes} existing skipped · ${metadata.failedCount} failed` : undefined;
          } else {
            await showToast({
              style: Toast.Style.Success,
              title: `Imported ${importedCount} Quicklink${importedCount === 1 ? "" : "s"}`,
              message: [
                updatedCount > 0 ? `${updatedCount} updated` : null,
                skippedDupes > 0 ? `${skippedDupes} existing skipped` : null,
              ]
                .filter(Boolean)
                .join(" · "),
            });
          }

          await launchCommand({ name: "browse-quicklinks", type: LaunchType.UserInitiated });
        }}
      />,
    );
  }

  return (
    <Form
      navigationTitle="Import Quicklinks"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Preview Import" icon={Icon.Eye} onSubmit={handlePreview} />
          <Action
            title="Load from Clipboard"
            icon={Icon.Clipboard}
            shortcut={{ modifiers: ["cmd", "shift"], key: "v" }}
            onAction={handlePasteClipboard}
          />
        </ActionPanel>
      }
    >
      <Form.Description
        title="Supported Formats"
        text="Raycast Quicklink JSON, TabsPlus / browser Quick Links JSON, generic JSON ({ title/name, url/link, tags }), CSV, Bookmark HTML, or newline-separated URLs."
      />
      <Form.FilePicker
        id="file"
        title="Import File"
        allowMultipleSelection={false}
        canChooseDirectories={false}
        value={files}
        onChange={setFiles}
      />
      <Form.TextArea
        id="pastedText"
        title="Or Paste JSON / CSV / URLs"
        value={pastedText}
        onChange={setPastedText}
        placeholder={'[{"name": "Raycast Docs", "link": "https://developers.raycast.com"}]'}
      />
      <Form.TextField
        id="bulkTags"
        title="Bulk Tags (Optional)"
        value={bulkTagsText}
        onChange={setBulkTagsText}
        placeholder="Comma-separated tags to add to every imported link (e.g. imported, research)"
      />
      <Form.Checkbox
        id="skipExisting"
        label="Skip URLs that already exist in QuickBrief"
        value={skipExisting}
        onChange={setSkipExisting}
      />
      <Form.Checkbox
        id="summarizeEligibleNow"
        label="Immediately summarize eligible imported links (up to 12)"
        value={summarizeEligibleNow}
        onChange={setSummarizeEligibleNow}
      />
    </Form>
  );
}

function ImportPreviewList({
  batch,
  skipExisting,
  summarizeEligibleNow,
  prefs,
  onImport,
}: {
  batch: ParsedImportBatch;
  skipExisting: boolean;
  summarizeEligibleNow: boolean;
  prefs: QuickBriefPreferences;
  onImport: () => Promise<void>;
}) {
  const [isImporting, setIsImporting] = useState(false);

  const eligibleCount = useMemo(
    () =>
      batch.candidates.filter(
        (c) =>
          deriveInitialStatus({ url: c.url, tags: c.tags, autoSummarizeOverride: "inherit" }, prefs)
            .shouldAutoSummarize,
      ).length,
    [batch.candidates, prefs],
  );

  async function confirmImport() {
    setIsImporting(true);
    try {
      await onImport();
    } finally {
      setIsImporting(false);
    }
  }

  return (
    <List
      isLoading={isImporting}
      navigationTitle={`Preview Import (${batch.candidates.length} links)`}
      searchBarPlaceholder="Filter previewed Quicklinks…"
    >
      <List.Section
        title={`Detected: ${batch.detectedFormat}`}
        subtitle={`${eligibleCount} eligible for auto-summary (${prefs.summarizationMode} mode)${
          batch.duplicatesRemoved > 0 ? ` · ${batch.duplicatesRemoved} duplicates deduped` : ""
        }`}
      >
        {batch.candidates.map((candidate, idx) => {
          const policy = deriveInitialStatus(
            { url: candidate.url, tags: candidate.tags, autoSummarizeOverride: "inherit" },
            prefs,
          );
          const badgeColor =
            policy.status === "auto-queued"
              ? Color.Blue
              : policy.status === "skipped"
                ? Color.Orange
                : Color.SecondaryText;

          return (
            <List.Item
              key={`${candidate.url}-${idx}`}
              title={candidate.title}
              subtitle={extractDomain(candidate.url)}
              accessories={[
                ...(candidate.tags.length > 0
                  ? [
                      {
                        tag: {
                          value: candidate.tags
                            .slice(0, 2)
                            .map((t) => `#${t}`)
                            .join(" "),
                          color: Color.Blue,
                        },
                      },
                    ]
                  : []),
                {
                  tag: {
                    value: candidate.hasPlaceholders ? "Template" : policy.status,
                    color: badgeColor,
                  },
                  tooltip: policy.statusReason,
                },
              ]}
              actions={
                <ActionPanel>
                  <Action
                    title={
                      summarizeEligibleNow
                        ? `Import ${batch.candidates.length} Links & Summarize Eligible`
                        : `Import ${batch.candidates.length} Links (${skipExisting ? "Skip Existing" : "Merge"})`
                    }
                    icon={Icon.Download}
                    onAction={confirmImport}
                  />
                  <Action.OpenInBrowser url={candidate.url} />
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
    </List>
  );
}
