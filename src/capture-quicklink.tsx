import {
  Action,
  ActionPanel,
  Detail,
  Form,
  Icon,
  Keyboard,
  launchCommand,
  LaunchType,
  open,
  openExtensionPreferences,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { useEffect, useMemo, useState } from "react";
import { resolveActiveTabOrClipboard, type ActiveCaptureResult } from "./lib/capture-sources";
import { renderQuicklinkDetailMarkdown } from "./lib/markdown";
import { captureAndMaybeSummarize } from "./lib/pipeline";
import { evaluateSummarizationPolicy } from "./lib/policy";
import { parseTagList } from "./lib/preferences";
import {
  createRaycastCaptureSources,
  getProviderDeps,
  getQuickBriefPreferences,
  getQuicklinkStore,
} from "./lib/raycast-env";
import type { PerLinkAutoOverride, QuicklinkItem } from "./lib/types";
import {
  buildRaycastCreateQuicklinkUrl,
  canonicalCompareKey,
  findMatchingExclusionPattern,
  hasUnresolvedPlaceholders,
  isValidHttpUrl,
} from "./lib/url-utils";

export default function CaptureQuicklinkCommand() {
  const { push } = useNavigation();
  const store = useMemo(() => getQuicklinkStore(), []);
  const prefs = useMemo(() => getQuickBriefPreferences(), []);

  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>(prefs.defaultCaptureTags);
  const [newTags, setNewTags] = useState("");
  const [notes, setNotes] = useState("");
  const [override, setOverride] = useState<PerLinkAutoOverride>("inherit");
  const [alsoCreateRaycastQuicklink, setAlsoCreateRaycastQuicklink] = useState(false);
  const [prefillSource, setPrefillSource] = useState<ActiveCaptureResult | undefined>();
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [urlError, setUrlError] = useState<string | undefined>();

  const existingTags = useMemo(() => {
    const set = new Set<string>([...store.getAllTags(), ...prefs.autoSummarizeTags, ...prefs.defaultCaptureTags]);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [store, prefs.autoSummarizeTags, prefs.defaultCaptureTags]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const captured = await resolveActiveTabOrClipboard(createRaycastCaptureSources(), {
          preferBrowserExtension: prefs.preferBrowserExtension,
        });
        if (!cancelled && captured) {
          setPrefillSource(captured);
          setUrl(captured.url);
          if (captured.title) setTitle(captured.title);
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [prefs.preferBrowserExtension]);

  const mergedTags = useMemo(() => parseTagList([...selectedTags, ...parseTagList(newTags)]), [selectedTags, newTags]);

  const policyHint = useMemo(() => {
    if (!url.trim()) return "Enter or pre-fill a URL to see whether auto-summarization will run.";
    const excluded = findMatchingExclusionPattern(url, prefs.excludedDomains);
    if (excluded) return `Privacy exclusion matched (${excluded}) — will save link only without capture or AI.`;
    if (hasUnresolvedPlaceholders(url)) return "Raycast {argument} template detected — will save without auto-capture.";
    const decision = evaluateSummarizationPolicy({ url, tags: mergedTags, autoSummarizeOverride: override }, prefs);
    return decision.message;
  }, [url, mergedTags, override, prefs]);

  async function handleSubmit(forceSummarize = false) {
    if (!isValidHttpUrl(url)) {
      setUrlError("Enter a valid http:// or https:// URL");
      return;
    }

    setIsSubmitting(true);
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: forceSummarize ? "Capturing & summarizing…" : "Capturing Quicklink…",
    });

    try {
      const sameAsPrefill = prefillSource && canonicalCompareKey(prefillSource.url) === canonicalCompareKey(url);
      const result = await captureAndMaybeSummarize(
        store,
        {
          title: title.trim() || undefined,
          url: url.trim(),
          tags: mergedTags,
          notes: notes.trim() || undefined,
          autoSummarizeOverride: override,
          browserPageText: sameAsPrefill ? prefillSource.pageText : undefined,
          forceSummarize,
        },
        prefs,
        getProviderDeps(),
      );

      if (alsoCreateRaycastQuicklink) {
        await open(buildRaycastCreateQuicklinkUrl(result.item.title, result.item.url));
      }

      if (result.error) {
        toast.style = Toast.Style.Failure;
        toast.title = "Saved with error";
        toast.message = result.error;
      } else if (result.summarized) {
        toast.style = Toast.Style.Success;
        toast.title = "Captured & summarized";
        toast.message = result.item.title;
      } else {
        toast.style = Toast.Style.Success;
        toast.title = "Quicklink saved";
        toast.message = result.message;
      }

      push(<CapturedResultDetail item={result.item} snapshotText={result.snapshot?.text} />);
    } catch (error) {
      toast.style = Toast.Style.Failure;
      toast.title = "Capture failed";
      toast.message = error instanceof Error ? error.message : String(error);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Form
      isLoading={isLoading || isSubmitting}
      navigationTitle="Capture Quicklink"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Save & Capture" icon={Icon.CheckCircle} onSubmit={() => handleSubmit(false)} />
          <Action
            title="Save & Summarize Now"
            icon={Icon.Stars}
            shortcut={Keyboard.Shortcut.Common.Save}
            onAction={() => handleSubmit(true)}
          />
          <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
        </ActionPanel>
      }
    >
      {prefillSource && (
        <Form.Description
          title="Auto-Filled From"
          text={
            prefillSource.source === "browser-extension"
              ? prefillSource.pageText
                ? "Active Browser Tab (Raycast Browser Extension + rendered page text)"
                : "Active Browser Tab (Raycast Browser Extension)"
              : prefillSource.source === "applescript"
                ? "Active Browser Tab"
                : "Clipboard URL"
          }
        />
      )}
      <Form.TextField
        id="title"
        title="Title"
        value={title}
        onChange={setTitle}
        placeholder="Leave blank to auto-detect from page"
      />
      <Form.TextField
        id="url"
        title="URL"
        value={url}
        error={urlError}
        onChange={(value) => {
          setUrl(value);
          if (urlError) setUrlError(undefined);
        }}
        placeholder="https://example.com/article"
      />
      <Form.TagPicker id="tags" title="Tags" value={selectedTags} onChange={setSelectedTags}>
        {existingTags.map((tag) => (
          <Form.TagPicker.Item key={tag} value={tag} title={tag} />
        ))}
      </Form.TagPicker>
      <Form.TextField
        id="newTags"
        title="New Tags"
        value={newTags}
        onChange={setNewTags}
        placeholder="Comma-separated new tags (e.g. research, ai)"
      />
      <Form.TextArea
        id="notes"
        title="Notes / Context"
        value={notes}
        onChange={setNotes}
        placeholder="Optional personal notes or questions for the AI brief"
      />
      <Form.Dropdown
        id="override"
        title="Auto-Summarize"
        value={override}
        onChange={(val) => setOverride(val as PerLinkAutoOverride)}
      >
        <Form.Dropdown.Item value="inherit" title={`Follow Global Mode (${prefs.summarizationMode})`} />
        <Form.Dropdown.Item value="always" title="Always Auto-Summarize This Link" />
        <Form.Dropdown.Item value="never" title="Never Auto-Summarize This Link" />
      </Form.Dropdown>
      <Form.Checkbox
        id="alsoCreateRaycastQuicklink"
        label="Also create in Raycast Quicklinks"
        value={alsoCreateRaycastQuicklink}
        onChange={setAlsoCreateRaycastQuicklink}
      />
      <Form.Description title="Summarization Policy" text={policyHint} />
    </Form>
  );
}

function CapturedResultDetail({ item, snapshotText }: { item: QuicklinkItem; snapshotText?: string }) {
  const markdown = renderQuicklinkDetailMarkdown(
    item,
    snapshotText
      ? {
          id: item.id,
          url: item.url,
          finalUrl: item.url,
          text: snapshotText,
          wordCount: item.wordCount ?? 0,
          readingTimeMinutes: item.readingTimeMinutes ?? 1,
          truncated: false,
          captureMethod: item.captureMethod ?? "http-fetch",
          capturedAt: item.capturedAt ?? item.createdAt,
          contentHash: item.contentHash ?? "",
        }
      : undefined,
    false,
  );

  return (
    <Detail
      navigationTitle={item.title}
      markdown={markdown}
      actions={
        <ActionPanel>
          <Action
            title="Browse All Quicklinks"
            icon={Icon.List}
            onAction={() => launchCommand({ name: "browse-quicklinks", type: LaunchType.UserInitiated })}
          />
          <Action.OpenInBrowser url={item.url} />
          <Action
            title="Add to Raycast Quicklinks"
            icon={Icon.Link}
            onAction={() => open(buildRaycastCreateQuicklinkUrl(item.title, item.url))}
          />
        </ActionPanel>
      }
    />
  );
}
