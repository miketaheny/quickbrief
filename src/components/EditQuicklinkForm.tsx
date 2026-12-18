import { Action, ActionPanel, Form, Icon, showToast, Toast, useNavigation } from "@raycast/api";
import { useState } from "react";
import { deriveInitialStatus } from "../lib/policy";
import { parseTagList } from "../lib/preferences";
import type { QuicklinkStore } from "../lib/store";
import type { PerLinkAutoOverride, QuickBriefPreferences, QuicklinkItem } from "../lib/types";
import { isValidHttpUrl } from "../lib/url-utils";

interface EditQuicklinkFormProps {
  item: QuicklinkItem;
  allTags: string[];
  store: QuicklinkStore;
  prefs: QuickBriefPreferences;
  onSaved: (updated: QuicklinkItem) => void;
}

export function EditQuicklinkForm({ item, allTags, store, prefs, onSaved }: EditQuicklinkFormProps) {
  const { pop } = useNavigation();
  const [title, setTitle] = useState(item.title);
  const [url, setUrl] = useState(item.url);
  const [selectedTags, setSelectedTags] = useState<string[]>(item.tags);
  const [newTags, setNewTags] = useState("");
  const [notes, setNotes] = useState(item.notes ?? "");
  const [pinned, setPinned] = useState(item.pinned);
  const [override, setOverride] = useState<PerLinkAutoOverride>(item.autoSummarizeOverride);
  const [urlError, setUrlError] = useState<string | undefined>();

  const tagOptions = Array.from(new Set([...allTags, ...item.tags, ...prefs.autoSummarizeTags])).sort((a, b) =>
    a.localeCompare(b),
  );

  async function handleSubmit() {
    if (!isValidHttpUrl(url)) {
      setUrlError("Enter a valid http:// or https:// URL");
      return;
    }

    const mergedTags = parseTagList([...selectedTags, ...parseTagList(newTags)]);
    const nextPolicy = deriveInitialStatus(
      {
        url: url.trim(),
        tags: mergedTags,
        autoSummarizeOverride: override,
        summary: item.summary,
        contentHash: item.contentHash,
      },
      prefs,
    );

    const updated = store.updateQuicklink(item.id, {
      title: title.trim() || item.title,
      url: url.trim(),
      tags: mergedTags,
      notes,
      pinned,
      autoSummarizeOverride: override,
      status: item.summary ? item.status : nextPolicy.status,
      statusReason: item.summary ? item.statusReason : nextPolicy.statusReason,
    });

    if (updated) {
      onSaved(updated);
      await showToast({ style: Toast.Style.Success, title: "Quicklink updated" });
    }
    pop();
  }

  return (
    <Form
      navigationTitle={`Edit — ${item.title}`}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Save Changes" icon={Icon.CheckCircle} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextField id="title" title="Title" value={title} onChange={setTitle} placeholder="Quicklink title" />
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
        {tagOptions.map((tag) => (
          <Form.TagPicker.Item key={tag} value={tag} title={tag} />
        ))}
      </Form.TagPicker>
      <Form.TextField
        id="newTags"
        title="Add New Tags"
        value={newTags}
        onChange={setNewTags}
        placeholder="Comma-separated, e.g. ai, docs, quarterly"
      />
      <Form.Dropdown
        id="autoSummarizeOverride"
        title="Auto-Summarize Override"
        value={override}
        onChange={(val) => setOverride(val as PerLinkAutoOverride)}
      >
        <Form.Dropdown.Item value="inherit" title="Follow Global Mode" />
        <Form.Dropdown.Item value="always" title="Always Auto-Summarize" />
        <Form.Dropdown.Item value="never" title="Never Auto-Summarize" />
      </Form.Dropdown>
      <Form.Checkbox id="pinned" label="Pin Quicklink to top" value={pinned} onChange={setPinned} />
      <Form.TextArea
        id="notes"
        title="Notes / Context"
        value={notes}
        onChange={setNotes}
        placeholder="Optional context included during AI summarization"
      />
    </Form>
  );
}
