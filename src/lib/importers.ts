import { decodeHtmlEntities } from "./html-extractor";
import { parseTagList } from "./preferences";
import type { ImportCandidate } from "./types";
import { canonicalCompareKey, fallbackTitleFromUrl, hasUnresolvedPlaceholders, isValidHttpUrl } from "./url-utils";

const URL_KEYS = ["link", "url", "href", "uri", "permalink", "address"];
const TITLE_KEYS = ["name", "title", "label", "text", "caption"];
const TAG_KEYS = ["tags", "tag", "labels", "categories", "folder", "group"];
const NOTE_KEYS = ["notes", "note", "description", "comment", "excerpt"];

function extractStringField(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function extractTagsField(obj: Record<string, unknown>): string[] {
  const collected: string[] = [];
  for (const key of TAG_KEYS) {
    const value = obj[key];
    if (Array.isArray(value)) {
      collected.push(...value.map((entry) => String(entry ?? "")));
    } else if (typeof value === "string" && value.trim()) {
      collected.push(value);
    }
  }
  return parseTagList(collected);
}

function walkJsonRecords(node: unknown, out: ImportCandidate[], inheritedTags: string[] = [], depth = 0): void {
  if (depth > 10 || out.length >= 5000 || node == null) return;
  if (Array.isArray(node)) {
    for (const child of node) {
      walkJsonRecords(child, out, inheritedTags, depth + 1);
    }
    return;
  }
  if (typeof node !== "object") return;

  const record = node as Record<string, unknown>;
  const lowered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    lowered[k.toLowerCase().replace(/\s+/g, "_")] = v;
  }

  const rawUrl = extractStringField(lowered, URL_KEYS);
  if (rawUrl && isValidHttpUrl(rawUrl)) {
    const isRaycastShape = typeof lowered.link === "string" && typeof lowered.name === "string";
    const title = extractStringField(lowered, TITLE_KEYS) || fallbackTitleFromUrl(rawUrl);
    const tags = parseTagList([...inheritedTags, ...extractTagsField(lowered)]);
    const notes = extractStringField(lowered, NOTE_KEYS);
    out.push({
      title,
      url: rawUrl,
      tags,
      notes,
      sourceFormat: isRaycastShape ? "raycast-json" : "generic-json",
      hasPlaceholders: hasUnresolvedPlaceholders(rawUrl),
    });
    return;
  }

  // Inherit group/folder title as a tag for nested TabsPlus / bookmark-group objects.
  const folderName = extractStringField(lowered, ["folder", "group", "category"]);
  const nextTags = folderName ? parseTagList([...inheritedTags, folderName]) : inheritedTags;
  for (const value of Object.values(record)) {
    if (value && typeof value === "object") {
      walkJsonRecords(value, out, nextTags, depth + 1);
    }
  }
}

export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function parseCsvImport(text: string): ImportCandidate[] {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));

  const iUrl = col("url", "link", "href", "uri", "permalink");
  if (iUrl < 0) return [];
  const iTitle = col("title", "name", "label");
  const iTags = col("tags", "tag", "labels", "folder", "category");
  const iNotes = col("notes", "note", "description", "excerpt");

  const out: ImportCandidate[] = [];
  for (const row of rows.slice(1)) {
    const rawUrl = (row[iUrl] ?? "").trim();
    if (!isValidHttpUrl(rawUrl)) continue;
    const title = (iTitle >= 0 ? row[iTitle] : "")?.trim() || fallbackTitleFromUrl(rawUrl);
    const tags = iTags >= 0 ? parseTagList(row[iTags] ?? "") : [];
    const notes = iNotes >= 0 ? (row[iNotes] ?? "").trim() || undefined : undefined;
    out.push({
      title,
      url: rawUrl,
      tags,
      notes,
      sourceFormat: "csv",
      hasPlaceholders: hasUnresolvedPlaceholders(rawUrl),
    });
  }
  return out;
}

function parseBookmarkHtmlImport(text: string): ImportCandidate[] {
  const out: ImportCandidate[] = [];
  const folders: string[] = [];
  const tokenRe = /<(h3)\b[^>]*>([\s\S]*?)<\/h3>|<a\b([^>]*)>([\s\S]*?)<\/a>|<\/dl>/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text))) {
    if (match[1]) {
      const folder = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, "")).trim();
      folders.push(folder);
      continue;
    }
    if (match[0].toLowerCase() === "</dl>") {
      folders.pop();
      continue;
    }
    const attrs = match[3] ?? "";
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const rawUrl = decodeHtmlEntities(hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim();
    if (!isValidHttpUrl(rawUrl)) continue;
    const rawTagsAttr = (attrs.match(/\btags\s*=\s*(?:"([^"]*)"|'([^']*)')/i) ?? [])[1] ?? "";
    const title = decodeHtmlEntities((match[4] ?? "").replace(/<[^>]+>/g, "")).trim() || fallbackTitleFromUrl(rawUrl);
    const tags = parseTagList([...folders.filter(Boolean), rawTagsAttr]);
    out.push({
      title,
      url: rawUrl,
      tags,
      sourceFormat: "bookmark-html",
      hasPlaceholders: hasUnresolvedPlaceholders(rawUrl),
    });
  }
  return out;
}

function parsePlainTextImport(text: string): ImportCandidate[] {
  const out: ImportCandidate[] = [];
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    // Markdown link: [Title](https://example.com)
    const mdMatch = line.match(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/);
    if (mdMatch && isValidHttpUrl(mdMatch[2])) {
      out.push({
        title: mdMatch[1].trim() || fallbackTitleFromUrl(mdMatch[2]),
        url: mdMatch[2].trim(),
        tags: [],
        sourceFormat: "plain-text",
        hasPlaceholders: hasUnresolvedPlaceholders(mdMatch[2]),
      });
      continue;
    }

    // Pipe or tab separated: Title | https://example.com | tag1, tag2
    const splitParts = line.includes("\t") ? line.split("\t") : line.includes(" | ") ? line.split(" | ") : null;
    if (splitParts && splitParts.length >= 2) {
      const urlPart = splitParts.find((part) => isValidHttpUrl(part.trim()));
      if (urlPart) {
        const cleanUrl = urlPart.trim();
        const others = splitParts.filter((p) => p !== urlPart).map((p) => p.trim());
        out.push({
          title: others[0] || fallbackTitleFromUrl(cleanUrl),
          url: cleanUrl,
          tags: others[1] ? parseTagList(others[1]) : [],
          sourceFormat: "plain-text",
          hasPlaceholders: hasUnresolvedPlaceholders(cleanUrl),
        });
        continue;
      }
    }

    // Bare URL(s) on the line
    const urls = line.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
    for (const candidateUrl of urls) {
      const cleaned = candidateUrl.replace(/[.,;!?)]+$/, "");
      if (!isValidHttpUrl(cleaned)) continue;
      out.push({
        title: fallbackTitleFromUrl(cleaned),
        url: cleaned,
        tags: [],
        sourceFormat: "plain-text",
        hasPlaceholders: hasUnresolvedPlaceholders(cleaned),
      });
    }
  }
  return out;
}

export interface ParsedImportBatch {
  candidates: ImportCandidate[];
  duplicatesRemoved: number;
  detectedFormat: ImportCandidate["sourceFormat"] | "empty";
}

/**
 * Auto-detect and parse Raycast Quicklink JSON, TabsPlus/generic JSON, CSV,
 * Netscape Bookmark HTML, or plain newline-separated URL lists.
 */
export function parseImportContent(
  rawText: string,
  options: { fileNameHint?: string; bulkTags?: string[] } = {},
): ParsedImportBatch {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) {
    return { candidates: [], duplicatesRemoved: 0, detectedFormat: "empty" };
  }

  const ext = (options.fileNameHint ?? "").toLowerCase();
  const bulkTags = parseTagList(options.bulkTags ?? []);
  let parsed: ImportCandidate[] = [];

  if (ext.endsWith(".json") || trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const json = JSON.parse(trimmed) as unknown;
      walkJsonRecords(json, parsed);
    } catch {
      // Fall through to other formats if text merely started with `{`.
    }
  }

  if (parsed.length === 0 && (ext.endsWith(".html") || ext.endsWith(".htm") || /<a\b[^>]*href=/i.test(trimmed))) {
    parsed = parseBookmarkHtmlImport(trimmed);
  }

  if (parsed.length === 0 && (ext.endsWith(".csv") || /^[^,\n]*,(?:[^,\n]*,?)*/.test(trimmed))) {
    parsed = parseCsvImport(trimmed);
  }

  if (parsed.length === 0) {
    parsed = parsePlainTextImport(trimmed);
  }

  const seen = new Set<string>();
  const deduped: ImportCandidate[] = [];
  let duplicatesRemoved = 0;

  for (const candidate of parsed) {
    const key = canonicalCompareKey(candidate.url);
    if (seen.has(key)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(key);
    deduped.push({
      ...candidate,
      tags: parseTagList([...candidate.tags, ...bulkTags]),
    });
  }

  return {
    candidates: deduped,
    duplicatesRemoved,
    detectedFormat: deduped[0]?.sourceFormat ?? "empty",
  };
}
