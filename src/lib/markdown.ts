import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PROVIDER_LABELS, STYLE_LABELS } from "./preferences";
import type { CapturedSnapshot, DigestWindow, QuicklinkItem, SummaryActionItem } from "./types";

function yamlQuote(value: string): string {
  const cleaned = String(value ?? "")
    .replace(/\r?\n/g, " ")
    .trim();
  return JSON.stringify(cleaned);
}

export function formatActionItemLine(item: SummaryActionItem): string {
  const extras = [item.owner, item.due].filter(Boolean);
  return extras.length > 0 ? `${item.action} *(${extras.join(", ")})*` : item.action;
}

export function formatRelativeTimestamp(iso: string | undefined): string {
  if (!iso) return "Never";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return new Date(ms).toLocaleDateString();
}

export function renderSummaryBodyMarkdown(item: QuicklinkItem): string {
  const summary = item.summary;
  if (!summary) {
    const parts: string[] = [];
    if (item.status === "failed" && item.lastError) {
      parts.push(`> **Summarization failed:** ${item.lastError}`);
    } else if (item.status === "skipped" && item.statusReason) {
      parts.push(`> **Skipped:** ${item.statusReason}`);
    } else if (item.status === "auto-queued") {
      parts.push("> **Auto-queued** for AI summarization.");
    } else {
      parts.push("> No AI brief yet. Press **Summarize Now** (`⌘S`) to generate one.");
    }
    if (item.excerpt) {
      parts.push("", "### Page Excerpt", item.excerpt);
    }
    if (item.notes) {
      parts.push("", "### Your Notes", item.notes);
    }
    return parts.join("\n").trim();
  }

  const lines: string[] = [];
  lines.push("## TL;DR", summary.tldr, "");

  if (summary.keyTakeaways.length > 0) {
    lines.push("## Key Takeaways");
    for (const point of summary.keyTakeaways) {
      lines.push(`- ${point}`);
    }
    lines.push("");
  }

  if (summary.details.length > 0) {
    lines.push("## Details & Themes");
    for (const detail of summary.details) {
      lines.push(`### ${detail.title}`);
      if (detail.notes) lines.push(detail.notes);
      lines.push("");
    }
  }

  if (summary.notableQuotes.length > 0) {
    lines.push("## Notable Quotes & Figures");
    for (const quote of summary.notableQuotes) {
      lines.push(`> ${quote}`);
      lines.push("");
    }
  }

  if (summary.actionItems.length > 0) {
    lines.push("## Action Items & Next Steps");
    for (const action of summary.actionItems) {
      lines.push(`- [ ] ${formatActionItemLine(action)}`);
    }
    lines.push("");
  }

  if (item.notes) {
    lines.push("## Your Notes", item.notes, "");
  }

  return lines.join("\n").trim();
}

/**
 * Render the Raycast List Detail Markdown pane for a Quicklink, switching
 * between the structured AI brief and raw captured clean text.
 */
export function renderQuicklinkDetailMarkdown(
  item: QuicklinkItem,
  snapshot: CapturedSnapshot | undefined,
  showRawText: boolean,
): string {
  const header = `# ${item.title}\n\n[${item.domain}](${item.url})`;

  if (showRawText) {
    if (!snapshot?.text) {
      return `${header}\n\n---\n\n*No captured page text stored yet. Run **Capture Fresh Content** first.*`;
    }
    const metaLine = [
      `${snapshot.wordCount.toLocaleString()} words`,
      `~${snapshot.readingTimeMinutes} min read`,
      snapshot.truncated ? "truncated to max length" : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return `${header}\n\n*Raw Captured Text (${metaLine})*\n\n---\n\n${snapshot.text}`;
  }

  const body = renderSummaryBodyMarkdown(item);
  return `${header}\n\n---\n\n${body}`;
}

/**
 * Render a standalone Markdown export file with YAML frontmatter.
 */
export function renderExportMarkdown(item: QuicklinkItem, snapshot?: CapturedSnapshot): string {
  const frontmatter: string[] = [
    "---",
    `title: ${yamlQuote(item.title)}`,
    `url: ${yamlQuote(item.url)}`,
    `domain: ${yamlQuote(item.domain)}`,
    `status: ${yamlQuote(item.status)}`,
  ];

  if (item.tags.length > 0) {
    frontmatter.push("tags:");
    for (const tag of item.tags) {
      frontmatter.push(`  - ${yamlQuote(tag)}`);
    }
  } else {
    frontmatter.push("tags: []");
  }

  if (item.capturedAt) frontmatter.push(`capturedAt: ${yamlQuote(item.capturedAt)}`);
  if (item.summary?.summarizedAt) frontmatter.push(`summarizedAt: ${yamlQuote(item.summary.summarizedAt)}`);
  if (item.summary?.provider) frontmatter.push(`provider: ${yamlQuote(item.summary.provider)}`);
  if (item.summary?.model) frontmatter.push(`model: ${yamlQuote(item.summary.model)}`);
  if (item.summary?.style) frontmatter.push(`style: ${yamlQuote(item.summary.style)}`);
  if (item.author) frontmatter.push(`author: ${yamlQuote(item.author)}`);
  if (item.publishedAt) frontmatter.push(`publishedAt: ${yamlQuote(item.publishedAt)}`);
  if (item.readingTimeMinutes) frontmatter.push(`readingTimeMinutes: ${item.readingTimeMinutes}`);
  if (item.summary?.tldr) frontmatter.push(`summary: ${yamlQuote(item.summary.tldr)}`);
  frontmatter.push("---");

  const sections: string[] = [
    frontmatter.join("\n"),
    "",
    `# ${item.title}`,
    "",
    `Source: <${item.url}>`,
    "",
    renderSummaryBodyMarkdown(item),
  ];

  if (snapshot?.text) {
    sections.push("", "---", "", "## Captured Source Text", "", snapshot.text);
  }

  return sections.join("\n").trimEnd() + "\n";
}

export function slugifyFilename(input: string, fallback = "quicklink"): string {
  const slug = String(input ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || fallback;
}

export function expandHomeDir(folderPath: string): string {
  const trimmed = String(folderPath ?? "").trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

export function exportQuicklinkToFolder(item: QuicklinkItem, folderPath: string, snapshot?: CapturedSnapshot): string {
  const targetDir = expandHomeDir(folderPath);
  if (!targetDir) {
    throw new Error("Configure a Markdown Export Folder in QuickBrief Extension Preferences first.");
  }
  fs.mkdirSync(targetDir, { recursive: true });
  const datePrefix = (item.summary?.summarizedAt ?? item.createdAt).slice(0, 10);
  const fileName = `${datePrefix}-${slugifyFilename(item.title)}.md`;
  const filePath = path.join(targetDir, fileName);
  fs.writeFileSync(filePath, renderExportMarkdown(item, snapshot), "utf8");
  return filePath;
}

export function digestWindowLabel(window: DigestWindow): string {
  switch (window) {
    case "today":
      return "Today (Last 24 Hours)";
    case "7d":
      return "Last 7 Days";
    case "30d":
      return "Last 30 Days";
    case "all":
      return "All Time";
  }
}

export function filterItemsForDigest(
  items: QuicklinkItem[],
  window: DigestWindow,
  tagFilter?: string,
  nowMs = Date.now(),
): QuicklinkItem[] {
  const windowMsMap: Record<DigestWindow, number | null> = {
    today: 24 * 60 * 60 * 1000,
    "7d": 7 * 24 * 60 * 60 * 1000,
    "30d": 30 * 24 * 60 * 60 * 1000,
    all: null,
  };
  const cutoff = windowMsMap[window] !== null ? nowMs - windowMsMap[window]! : null;
  const normalizedTag = tagFilter?.trim().toLowerCase();

  return items
    .filter((item) => {
      if (!item.summary) return false;
      if (normalizedTag && !item.tags.some((t) => t.toLowerCase() === normalizedTag)) return false;
      if (cutoff !== null) {
        const ts = Date.parse(item.summary.summarizedAt);
        if (!Number.isFinite(ts) || ts < cutoff) return false;
      }
      return true;
    })
    .sort((a, b) => Date.parse(b.summary!.summarizedAt) - Date.parse(a.summary!.summarizedAt));
}

export function renderDigestMarkdown(
  items: QuicklinkItem[],
  options: { window: DigestWindow; tagFilter?: string; executiveSynthesis?: string; generatedAt?: string },
): string {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const windowTitle = digestWindowLabel(options.window);
  const tagNote = options.tagFilter ? ` · Tag: \`#${options.tagFilter}\`` : "";
  const totalReadingMins = items.reduce((sum, item) => sum + (item.readingTimeMinutes ?? 1), 0);

  const lines: string[] = [
    `# QuickBrief Digest — ${windowTitle}`,
    "",
    `*Generated ${generatedAt.slice(0, 10)} · ${items.length} summarized quicklink${items.length === 1 ? "" : "s"} · ~${totalReadingMins} min original reading time${tagNote}*`,
    "",
  ];

  if (items.length === 0) {
    lines.push("No summarized Quicklinks found in this window.");
    return lines.join("\n").trimEnd() + "\n";
  }

  if (options.executiveSynthesis?.trim()) {
    lines.push(options.executiveSynthesis.trim(), "", "---", "");
  }

  // Aggregated action items across all links in the digest
  const allActions: Array<{ title: string; url: string; action: SummaryActionItem }> = [];
  for (const item of items) {
    for (const action of item.summary?.actionItems ?? []) {
      allActions.push({ title: item.title, url: item.url, action });
    }
  }
  if (allActions.length > 0) {
    lines.push("## Action Items Across Links");
    for (const entry of allActions) {
      lines.push(`- [ ] ${formatActionItemLine(entry.action)} — *[${entry.title}](${entry.url})*`);
    }
    lines.push("");
  }

  lines.push("## Link Briefs", "");
  for (const item of items) {
    const summary = item.summary!;
    const meta = [
      item.domain,
      item.tags.length ? item.tags.map((t) => `#${t}`).join(" ") : null,
      `${PROVIDER_LABELS[summary.provider]} (${STYLE_LABELS[summary.style]})`,
    ]
      .filter(Boolean)
      .join(" · ");

    lines.push(`### [${item.title}](${item.url})`);
    lines.push(`*${meta}*`, "");
    lines.push(summary.tldr, "");
    if (summary.keyTakeaways.length > 0) {
      for (const point of summary.keyTakeaways.slice(0, 4)) {
        lines.push(`- ${point}`);
      }
      lines.push("");
    }
  }

  return lines.join("\n").trimEnd() + "\n";
}

export function exportDigestToFolder(
  items: QuicklinkItem[],
  folderPath: string,
  options: { window: DigestWindow; tagFilter?: string; executiveSynthesis?: string },
): string {
  const targetDir = expandHomeDir(folderPath);
  if (!targetDir) {
    throw new Error("Configure a Markdown Export Folder in QuickBrief Extension Preferences first.");
  }
  fs.mkdirSync(targetDir, { recursive: true });
  const nowIso = new Date().toISOString();
  const datePart = nowIso.slice(0, 10);
  const tagSlug = options.tagFilter ? `-${slugifyFilename(options.tagFilter)}` : "";
  const fileName = `${datePart}-quickbrief-digest-${options.window}${tagSlug}.md`;
  const filePath = path.join(targetDir, fileName);

  const frontmatter = [
    "---",
    `title: ${yamlQuote(`QuickBrief Digest — ${digestWindowLabel(options.window)}`)}`,
    `generatedAt: ${yamlQuote(nowIso)}`,
    `window: ${yamlQuote(options.window)}`,
    `count: ${items.length}`,
    options.tagFilter ? `tag: ${yamlQuote(options.tagFilter)}` : null,
    "---",
    "",
  ]
    .filter((line) => line !== null)
    .join("\n");

  const body = renderDigestMarkdown(items, { ...options, generatedAt: nowIso });
  fs.writeFileSync(filePath, `${frontmatter}${body}`, "utf8");
  return filePath;
}
