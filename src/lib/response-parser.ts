import { normalizeTag } from "./preferences";
import type { AiProviderId, QuicklinkSummary, SummaryActionItem, SummaryDetailTopic, SummaryStyle } from "./types";

const REASONING_BLOCK_RE = /<(think|thought|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const REASONING_OPEN_RE = /<(think|thought|thinking|reasoning)>/i;
const REASONING_CLOSE_RE = /<\/(think|thought|thinking|reasoning)>/i;
const WRAPPING_FENCE_RE = /^\s*```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```\s*$/;
const UNSTATED_RE = /^(?:none|null|n\/?a|unassigned|unknown|not stated|not specified|unspecified|tbd|-+)$/i;

/**
 * Strip reasoning-model blocks (`<think>...</think>`, `<thought>`, `<reasoning>`)
 * modeled after Pensiv's `note_sanitizer.strip_reasoning`.
 */
export function stripReasoningBlocks(raw: string): string {
  let text = String(raw ?? "");
  if (!text) return "";
  text = text.replace(REASONING_BLOCK_RE, "");
  const closeMatch = REASONING_CLOSE_RE.exec(text);
  if (closeMatch && !REASONING_OPEN_RE.test(text.slice(0, closeMatch.index))) {
    text = text.slice(closeMatch.index + closeMatch[0].length);
  }
  const openMatch = REASONING_OPEN_RE.exec(text);
  if (openMatch && !text.slice(0, openMatch.index).trim()) {
    const rest = text.slice(openMatch.index + openMatch[0].length);
    const jsonStart = rest.indexOf("{");
    const headingMatch = rest.match(/^[ \t]{0,3}#{1,6}[ \t]/m);
    if (jsonStart >= 0 && (!headingMatch || jsonStart < (headingMatch.index ?? Infinity))) {
      text = rest.slice(jsonStart);
    } else if (headingMatch && headingMatch.index !== undefined) {
      text = rest.slice(headingMatch.index);
    } else {
      text = "";
    }
  }
  return text.trim();
}

function stripWrappingFence(text: string): string {
  const match = WRAPPING_FENCE_RE.exec(text);
  return match ? match[1].trim() : text.trim();
}

function cleanLine(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\s+/g, " ")
    .replace(/^#{1,6}\s+/, "")
    .trim();
}

function cleanBullet(value: unknown): string {
  return cleanLine(value)
    .replace(/^(?:[-*•‣◦⁃]|\d+[.)]|\[[ xX]\])\s+/, "")
    .trim();
}

function cleanOptional(value: unknown): string | undefined {
  const cleaned = cleanLine(value);
  if (!cleaned || UNSTATED_RE.test(cleaned)) return undefined;
  return cleaned;
}

function coerceStringArray(value: unknown, limit = 12): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const cleaned = cleanBullet(item);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= limit) break;
  }
  return out;
}

function coerceDetails(value: unknown): SummaryDetailTopic[] {
  if (!Array.isArray(value)) return [];
  const out: SummaryDetailTopic[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const cleaned = cleanBullet(entry);
      if (cleaned) out.push({ title: "Detail", notes: cleaned });
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const title = cleanLine(rec.title ?? rec.topic ?? rec.heading);
    const notes = cleanLine(rec.notes ?? rec.analysis ?? rec.detail ?? rec.summary ?? rec.body);
    if (title || notes) {
      out.push({ title: title || "Detail", notes });
    }
    if (out.length >= 8) break;
  }
  return out;
}

function coerceActionItems(value: unknown): SummaryActionItem[] {
  if (!Array.isArray(value)) return [];
  const out: SummaryActionItem[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const action = cleanBullet(entry);
      if (action) out.push({ action });
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const action = cleanBullet(rec.action ?? rec.task ?? rec.text ?? rec.title);
    if (!action) continue;
    out.push({
      action,
      owner: cleanOptional(rec.owner ?? rec.assignee),
      due: cleanOptional(rec.due ?? rec.deadline),
    });
    if (out.length >= 10) break;
  }
  return out;
}

function coerceSuggestedTags(value: unknown): string[] {
  if (!Array.isArray(value)) {
    if (typeof value === "string") {
      return value
        .split(/[,;\n]+/)
        .map(normalizeTag)
        .filter((t) => t.length >= 2 && t.length <= 32)
        .slice(0, 6);
    }
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    const tag = normalizeTag(String(entry ?? ""));
    if (!tag || tag.length < 2 || tag.length > 32 || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 6) break;
  }
  return out;
}

function tryExtractJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = stripWrappingFence(text);
  const directCandidate = trimmed.startsWith("{") ? trimmed : null;
  const embeddedMatch = directCandidate ? null : trimmed.match(/\{[\s\S]*\}/);
  const candidate = directCandidate ?? embeddedMatch?.[0];
  if (!candidate) return null;

  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall back to Markdown parser below if JSON is malformed.
  }
  return null;
}

interface ParsedBody {
  tldr: string;
  keyTakeaways: string[];
  details: SummaryDetailTopic[];
  notableQuotes: string[];
  actionItems: SummaryActionItem[];
  suggestedTags: string[];
}

function parseStructuredJson(data: Record<string, unknown>): ParsedBody | null {
  const tldr = cleanLine(data.tldr ?? data.summary ?? data.overview ?? data.tl_dr);
  const keyTakeaways = coerceStringArray(
    data.keyTakeaways ?? data.key_takeaways ?? data.keyPoints ?? data.key_points ?? data.points ?? data.takeaways,
  );
  const details = coerceDetails(data.details ?? data.keyTopics ?? data.key_topics ?? data.topics ?? data.sections);
  const notableQuotes = coerceStringArray(
    data.notableQuotes ?? data.notable_quotes ?? data.quotes ?? data.highlights,
    6,
  );
  const actionItems = coerceActionItems(data.actionItems ?? data.action_items ?? data.nextSteps ?? data.next_steps);
  const suggestedTags = coerceSuggestedTags(data.suggestedTags ?? data.suggested_tags ?? data.tags);

  if (!tldr && keyTakeaways.length === 0 && details.length === 0) {
    return null;
  }

  return {
    tldr: tldr || keyTakeaways[0] || details[0]?.notes || "Summary generated.",
    keyTakeaways,
    details,
    notableQuotes,
    actionItems,
    suggestedTags,
  };
}

function parseMarkdownFallback(cleanedText: string): ParsedBody {
  const lines = cleanedText.split(/\r?\n/);
  const sections = new Map<string, string[]>();
  let current = "lead";
  sections.set(current, []);

  for (const line of lines) {
    const heading = line.match(/^\s{0,3}(?:#{1,4}\s+|\*\*)([A-Za-z0-9 &/'’()-]{2,40})(?:\*\*)?:?\s*$/);
    if (heading) {
      const label = heading[1].toLowerCase().trim();
      if (/^(?:tl;?dr|summary|overview|executive summary)$/.test(label)) {
        current = "tldr";
      } else if (/^(?:key takeaways?|key points?|takeaways?|highlights|main points?)$/.test(label)) {
        current = "takeaways";
      } else if (/^(?:details?|notable details?|key topics?|deep dive|analysis|notes)$/.test(label)) {
        current = "details";
      } else if (/^(?:quotes?|notable quotes?)$/.test(label)) {
        current = "quotes";
      } else if (/^(?:action items?|next steps?|follow[- ]?ups?|tasks?)$/.test(label)) {
        current = "actions";
      } else if (/^(?:tags?|suggested tags?)$/.test(label)) {
        current = "tags";
      } else {
        current = "details";
        sections.set(current, [...(sections.get(current) ?? []), `### ${heading[1].trim()}`]);
        continue;
      }
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    sections.set(current, [...(sections.get(current) ?? []), line]);
  }

  const extractBullets = (blockLines: string[] = []): string[] =>
    blockLines
      .map((line) => line.trim())
      .filter((line) => /^(?:[-*•‣◦⁃]|\d+[.)])\s+/.test(line))
      .map(cleanBullet)
      .filter(Boolean);

  const extractProse = (blockLines: string[] = []): string =>
    blockLines
      .map((line) => line.trim())
      .filter((line) => line && !/^(?:[-*•‣◦⁃]|\d+[.)]|>)\s+/.test(line))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

  const tldrText = extractProse(sections.get("tldr")) || extractProse(sections.get("lead"));
  const takeaways = [
    ...extractBullets(sections.get("takeaways")),
    ...(sections.get("takeaways")?.length ? [] : extractBullets(sections.get("lead"))),
  ].slice(0, 10);

  const detailLines = sections.get("details") ?? [];
  const details: SummaryDetailTopic[] = [];
  let activeTopicTitle = "";
  let activeTopicNotes: string[] = [];
  const flushTopic = () => {
    const notes = activeTopicNotes.join(" ").replace(/\s+/g, " ").trim();
    if (activeTopicTitle || notes) {
      details.push({ title: activeTopicTitle || "Key Detail", notes });
    }
    activeTopicTitle = "";
    activeTopicNotes = [];
  };
  for (const rawLine of detailLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const sub = trimmed.match(/^#{2,6}\s+(.+)$/);
    if (sub) {
      flushTopic();
      activeTopicTitle = sub[1].trim();
    } else if (/^(?:[-*•])\s+/.test(trimmed) && !activeTopicTitle) {
      details.push({ title: "Detail", notes: cleanBullet(trimmed) });
    } else {
      activeTopicNotes.push(cleanBullet(trimmed));
    }
  }
  flushTopic();

  const quotes = (sections.get("quotes") ?? [])
    .map((line) => line.trim().replace(/^>\s*/, ""))
    .map(cleanBullet)
    .filter(Boolean)
    .slice(0, 6);

  const actions = extractBullets(sections.get("actions")).map((action) => ({ action }));
  const suggestedTags = coerceSuggestedTags((sections.get("tags") ?? []).join(", "));

  const fallbackTldr = tldrText || takeaways[0] || cleanedText.replace(/\s+/g, " ").trim().slice(0, 320);

  return {
    tldr: fallbackTldr || "Summary generated.",
    keyTakeaways: takeaways,
    details,
    notableQuotes: quotes,
    actionItems: actions,
    suggestedTags,
  };
}

export interface SummaryParseMeta {
  style: SummaryStyle;
  provider: AiProviderId;
  model: string;
  contentHash: string;
  summarizedAt?: string;
}

/**
 * Resiliently parse AI output into a structured QuicklinkSummary.
 * Never throws on malformed JSON or plain-Markdown model replies—only throws
 * when the response is completely empty after stripping reasoning blocks.
 */
export function parseAiSummaryResponse(rawResponse: string, meta: SummaryParseMeta): QuicklinkSummary {
  const stripped = stripReasoningBlocks(rawResponse);
  const cleaned = stripWrappingFence(stripped);
  if (!cleaned) {
    throw new Error("The AI provider returned an empty summary.");
  }

  const jsonObj = tryExtractJsonObject(cleaned);
  const parsed = (jsonObj ? parseStructuredJson(jsonObj) : null) ?? parseMarkdownFallback(cleaned);

  return {
    ...parsed,
    style: meta.style,
    provider: meta.provider,
    model: meta.model,
    contentHash: meta.contentHash,
    summarizedAt: meta.summarizedAt ?? new Date().toISOString(),
    rawResponse: cleaned,
  };
}

export function mergeSuggestedTags(existingTags: string[], suggestedTags: string[], maxNew = 4): string[] {
  const result = existingTags.map(normalizeTag).filter(Boolean);
  const seen = new Set(result);
  let added = 0;
  for (const candidate of suggestedTags) {
    if (added >= maxNew) break;
    const normalized = normalizeTag(candidate);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
    added += 1;
  }
  return result;
}
