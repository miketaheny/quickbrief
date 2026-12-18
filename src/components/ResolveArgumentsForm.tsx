import { Action, ActionPanel, Form, Icon, open, showToast, Toast, useNavigation } from "@raycast/api";
import { useState } from "react";
import { extractUrlPlaceholders, resolveUrlPlaceholders } from "../lib/url-utils";

interface ResolveArgumentsFormProps {
  title: string;
  urlTemplate: string;
}

export function ResolveArgumentsForm({ title, urlTemplate }: ResolveArgumentsFormProps) {
  const { pop } = useNavigation();
  const placeholders = extractUrlPlaceholders(urlTemplate);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const p of placeholders) {
      initial[p.name] = p.defaultValue ?? "";
    }
    return initial;
  });

  const resolvedPreview = resolveUrlPlaceholders(urlTemplate, values);

  async function handleSubmit() {
    const targetUrl = resolveUrlPlaceholders(urlTemplate, values);
    await open(targetUrl);
    await showToast({ style: Toast.Style.Success, title: "Opened Quicklink", message: targetUrl });
    pop();
  }

  return (
    <Form
      navigationTitle={`Open ${title}`}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Open in Browser" icon={Icon.Globe} onSubmit={handleSubmit} />
          <Action.CopyToClipboard title="Copy Resolved URL" content={resolvedPreview} />
        </ActionPanel>
      }
    >
      <Form.Description title="Quicklink Template" text={urlTemplate} />
      {placeholders.map((placeholder, idx) => (
        <Form.TextField
          key={`${placeholder.name}-${idx}`}
          id={`arg-${idx}`}
          title={placeholder.name}
          value={values[placeholder.name] ?? ""}
          placeholder={placeholder.defaultValue || `Enter ${placeholder.name}`}
          onChange={(val) => setValues((prev) => ({ ...prev, [placeholder.name]: val }))}
        />
      ))}
      <Form.Description title="Resolved URL" text={resolvedPreview} />
    </Form>
  );
}
