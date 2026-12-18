import crypto from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import type { CaptureMethod } from "./types";
import { findMatchingExclusionPattern, hasUnresolvedPlaceholders } from "./url-utils";

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const WORDS_PER_MINUTE = 220;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  copy: "©",
  reg: "®",
  trade: "™",
  middot: "·",
  bull: "•",
  laquo: "«",
  raquo: "»",
};

export function decodeHtmlEntities(input: string): string {
  return String(input ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code =
        entity[1] === "x" || entity[1] === "X"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function readTagAttr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? "") : null;
}

function stripTags(htmlFragment: string): string {
  return decodeHtmlEntities(
    String(htmlFragment ?? "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

export function cleanPageTitle(rawTitle: string | null | undefined, siteName?: string | null): string {
  let title = String(rawTitle ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!title) return "";
  if (siteName) {
    const escaped = siteName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    title = title
      .replace(new RegExp(`\\s*[|\\-–—:·]\\s*${escaped}\\s*$`, "i"), "")
      .replace(new RegExp(`^${escaped}\\s*[|\\-–—:·]\\s*`, "i"), "");
  }
  return title.length > 140 ? `${title.slice(0, 137).trimEnd()}…` : title;
}

export function countWords(text: string): number {
  const cleaned = String(text ?? "").trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function estimateReadingTimeMinutes(wordCount: number): number {
  if (wordCount <= 0) return 1;
  return Math.max(1, Math.ceil(wordCount / WORDS_PER_MINUTE));
}

export function computeContentHash(url: string, text: string): string {
  return crypto.createHash("sha256").update(`${url}\n${text}`).digest("hex").slice(0, 24);
}

export function truncateCleanText(text: string, maxLength: number): { text: string; truncated: boolean } {
  const cleaned = String(text ?? "").trim();
  if (cleaned.length <= maxLength) {
    return { text: cleaned, truncated: false };
  }
  const head = cleaned.slice(0, maxLength);
  const lastParagraph = head.lastIndexOf("\n\n");
  if (lastParagraph > maxLength * 0.75) {
    return { text: head.slice(0, lastParagraph).trimEnd(), truncated: true };
  }
  const lastSpace = head.lastIndexOf(" ");
  const cut = lastSpace > maxLength * 0.85 ? head.slice(0, lastSpace) : head;
  return { text: cut.trimEnd(), truncated: true };
}

export interface ExtractedWebContent {
  title?: string;
  siteName?: string;
  description?: string;
  author?: string;
  publishedAt?: string;
  canonicalUrl?: string;
  excerpt?: string;
  text: string;
  wordCount: number;
  readingTimeMinutes: number;
  truncated: boolean;
}

function extractMetaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (readTagAttr(tag, "property") || readTagAttr(tag, "name") || readTagAttr(tag, "itemprop") || "")
      .trim()
      .toLowerCase();
    if (!key || map.has(key)) continue;
    const content = readTagAttr(tag, "content")?.trim();
    if (content) map.set(key, content);
  }
  return map;
}

function extractCanonicalUrl(html: string, baseUrl: string): string | undefined {
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (readTagAttr(tag, "rel") || "").toLowerCase().split(/\s+/);
    if (!rel.includes("canonical")) continue;
    const href = readTagAttr(tag, "href")?.trim();
    if (!href) continue;
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        return resolved.toString();
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Pure HTML-to-clean-Markdown/text extractor modeled after Pensiv's
 * `library-archive.js`, enriched with canonical URL, reading time, and
 * boundary-safe truncation.
 */
export function extractReadableContent(html: string, baseUrl: string, maxLength = 24000): ExtractedWebContent {
  const doc = String(html ?? "");
  const meta = extractMetaMap(doc);
  const pickMeta = (...keys: string[]) => keys.map((k) => meta.get(k)).find(Boolean);

  const rawTitleTag = (doc.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const siteName = pickMeta("og:site_name", "application-name");
  const ogTitle = pickMeta("og:title", "twitter:title");
  const rawTitle = ogTitle || (rawTitleTag ? stripTags(rawTitleTag) : "");
  const title = cleanPageTitle(rawTitle, siteName) || undefined;
  const description = pickMeta("og:description", "description", "twitter:description");
  const author = pickMeta("author", "article:author", "twitter:creator", "parsely-author");
  const publishedAt = pickMeta("article:published_time", "datepublished", "publishdate", "date", "dc.date.issued");
  const canonicalUrl = extractCanonicalUrl(doc, baseUrl);

  let body = doc
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<(script|style|noscript|svg|template|iframe|canvas|form|button|select|textarea|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi,
      "",
    )
    .replace(/<(nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, "");

  const primary =
    body.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) ||
    body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) ||
    body.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (primary) {
    body = primary[1];
  }

  const blocks: string[] = [];
  const blockRe = /<(h[1-6]|p|li|blockquote|pre|figcaption|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(body)) && blocks.length < 4000) {
    const tag = match[1].toLowerCase();
    const content = tag === "pre" ? decodeHtmlEntities(match[2].replace(/<[^>]+>/g, "")).trim() : stripTags(match[2]);
    if (!content || content.length < 2) continue;

    if (tag.startsWith("h")) {
      const level = Math.min(6, Number.parseInt(tag[1], 10) + 1);
      blocks.push(`${"#".repeat(level)} ${content}`);
    } else if (tag === "li") {
      blocks.push(`- ${content}`);
    } else if (tag === "blockquote") {
      blocks.push(`> ${content}`);
    } else if (tag === "pre") {
      blocks.push(`\`\`\`\n${content}\n\`\`\``);
    } else {
      blocks.push(content);
    }
  }

  let fullText = blocks.join("\n\n");
  if (fullText.length < 200) {
    const flat = stripTags(body)
      .split(/\n\s*\n|\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 25);
    if (flat.join(" ").length > fullText.length) {
      fullText = flat.join("\n\n");
    }
  }

  fullText = fullText.replace(/\n{3,}/g, "\n\n").trim();
  const wordCount = countWords(fullText);
  const readingTimeMinutes = estimateReadingTimeMinutes(wordCount);
  const { text, truncated } = truncateCleanText(fullText, maxLength);
  const firstParagraph = blocks.find((block) => !/^[#>`-]/.test(block) && block.length > 50);
  const excerpt = (description || firstParagraph || text).slice(0, 300).trim() || undefined;

  return {
    title,
    siteName,
    description,
    author,
    publishedAt,
    canonicalUrl,
    excerpt,
    text,
    wordCount,
    readingTimeMinutes,
    truncated,
  };
}

function isBlockedPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 127 || a === 0 || (a === 169 && b === 254);
  }
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (/^fe[89ab]/i.test(lower)) return true;
    if (lower.startsWith("::ffff:")) {
      const v4 = lower.slice("::ffff:".length);
      if (net.isIPv4(v4)) return isBlockedPrivateAddress(v4);
    }
    return false;
  }
  return true;
}

function detectCharset(contentType: string, headLatin1: string): string {
  const fromHeader = /charset=([\w-]+)/i.exec(contentType);
  if (fromHeader) return fromHeader[1];
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(headLatin1);
  return fromMeta ? fromMeta[1] : "utf-8";
}

export interface FetchPageOptions {
  maxLength?: number;
  timeoutMs?: number;
  maxBytes?: number;
  excludedDomains?: string[];
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<Array<{ address: string }>>;
  allowLoopback?: boolean;
}

export interface FetchPageResult {
  ok: boolean;
  finalUrl: string;
  captureMethod: CaptureMethod;
  content?: ExtractedWebContent & { contentHash: string };
  error?: string;
  skippedReason?: "excluded-domain" | "placeholder-url" | "non-html";
}

async function defaultLookup(hostname: string): Promise<Array<{ address: string }>> {
  const records = await dns.promises.lookup(hostname, { all: true });
  return records.map((r) => ({ address: r.address }));
}

/**
 * Fetch and cleanly extract a web page with timeout, redirect guard, byte cap,
 * excluded-domain privacy check, loopback SSRF protection, and binary rejection.
 */
export async function fetchPageContent(rawUrl: string, options: FetchPageOptions = {}): Promise<FetchPageResult> {
  const maxLength = options.maxLength ?? 24000;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const excludedDomains = options.excludedDomains ?? [];
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const lookupImpl = options.lookupImpl ?? defaultLookup;

  if (hasUnresolvedPlaceholders(rawUrl)) {
    return {
      ok: false,
      finalUrl: rawUrl,
      captureMethod: "http-fetch",
      skippedReason: "placeholder-url",
      error: "URL contains Raycast {argument} placeholders and cannot be fetched directly.",
    };
  }

  const initialExcluded = findMatchingExclusionPattern(rawUrl, excludedDomains);
  if (initialExcluded) {
    return {
      ok: false,
      finalUrl: rawUrl,
      captureMethod: "http-fetch",
      skippedReason: "excluded-domain",
      error: `URL is excluded by privacy pattern "${initialExcluded}".`,
    };
  }

  let currentUrl: URL;
  try {
    currentUrl = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      finalUrl: rawUrl,
      captureMethod: "http-fetch",
      error: "Invalid URL.",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Page fetch timed out.")), timeoutMs);

  try {
    let response: Response | undefined;
    for (let hop = 0; ; hop += 1) {
      if (currentUrl.protocol !== "http:" && currentUrl.protocol !== "https:") {
        return {
          ok: false,
          finalUrl: currentUrl.toString(),
          captureMethod: "http-fetch",
          error: "Only http:// and https:// pages can be captured.",
        };
      }
      if (currentUrl.username || currentUrl.password) {
        return {
          ok: false,
          finalUrl: currentUrl.toString(),
          captureMethod: "http-fetch",
          error: "URLs containing embedded credentials are not fetched.",
        };
      }
      const excludedHop = findMatchingExclusionPattern(currentUrl.toString(), excludedDomains);
      if (excludedHop) {
        return {
          ok: false,
          finalUrl: currentUrl.toString(),
          captureMethod: "http-fetch",
          skippedReason: "excluded-domain",
          error: `Redirect target is excluded by privacy pattern "${excludedHop}".`,
        };
      }
      if (!options.allowLoopback) {
        const host = currentUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        if (host === "localhost" || host.endsWith(".localhost")) {
          return {
            ok: false,
            finalUrl: currentUrl.toString(),
            captureMethod: "http-fetch",
            skippedReason: "excluded-domain",
            error: "Localhost URLs are not fetched automatically.",
          };
        }
        const addresses = net.isIP(host) ? [{ address: host }] : await lookupImpl(host);
        if (!addresses.length || addresses.some((entry) => isBlockedPrivateAddress(entry.address))) {
          return {
            ok: false,
            finalUrl: currentUrl.toString(),
            captureMethod: "http-fetch",
            skippedReason: "excluded-domain",
            error: "Loopback or link-local addresses are not fetched.",
          };
        }
      }

      response = await fetchImpl(currentUrl.toString(), {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.7,*/*;q=0.1",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15 QuickBrief",
        },
      });

      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => {});
        if (hop >= MAX_REDIRECTS) {
          return {
            ok: false,
            finalUrl: currentUrl.toString(),
            captureMethod: "http-fetch",
            error: "The page redirected too many times.",
          };
        }
        currentUrl = new URL(location, currentUrl);
        continue;
      }
      break;
    }

    if (!response) {
      return { ok: false, finalUrl: currentUrl.toString(), captureMethod: "http-fetch", error: "No HTTP response." };
    }

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false,
        finalUrl: currentUrl.toString(),
        captureMethod: "http-fetch",
        error:
          "Site requires sign-in or blocked automated fetch. Open the page in your browser and capture via Raycast Browser Extension.",
      };
    }
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false,
        finalUrl: currentUrl.toString(),
        captureMethod: "http-fetch",
        error: `Page not found (HTTP ${response.status}).`,
      };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false,
        finalUrl: currentUrl.toString(),
        captureMethod: "http-fetch",
        error: `Site returned HTTP ${response.status}.`,
      };
    }

    const contentType = response.headers.get("content-type") || "";
    if (contentType && !/(?:text\/html|application\/xhtml\+xml|text\/plain|text\/markdown)/i.test(contentType)) {
      await response.body?.cancel().catch(() => {});
      const mime = contentType.split(";")[0].trim();
      return {
        ok: false,
        finalUrl: currentUrl.toString(),
        captureMethod: "http-fetch",
        skippedReason: "non-html",
        error: `Unsupported non-HTML content type (${mime}). Only web pages and plain text can be summarized.`,
      };
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let byteTruncated = false;

    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            byteTruncated = true;
            await reader.cancel().catch(() => {});
            break;
          }
          chunks.push(Buffer.from(value));
        }
      }
    } else {
      const text = await response.text();
      chunks.push(Buffer.from(text, "utf8"));
    }

    const buffer = Buffer.concat(chunks);
    const charset = detectCharset(contentType, buffer.subarray(0, 2048).toString("latin1"));
    let decoded: string;
    try {
      decoded = new TextDecoder(charset).decode(buffer);
    } catch {
      decoded = buffer.toString("utf8");
    }

    if (/text\/(?:plain|markdown)/i.test(contentType)) {
      const wordCount = countWords(decoded);
      const readingTimeMinutes = estimateReadingTimeMinutes(wordCount);
      const { text, truncated } = truncateCleanText(decoded, maxLength);
      if (!text) {
        return {
          ok: false,
          finalUrl: currentUrl.toString(),
          captureMethod: "http-fetch",
          error: "The page returned empty text.",
        };
      }
      return {
        ok: true,
        finalUrl: currentUrl.toString(),
        captureMethod: "http-fetch",
        content: {
          text,
          excerpt: text.slice(0, 300),
          wordCount,
          readingTimeMinutes,
          truncated: truncated || byteTruncated,
          contentHash: computeContentHash(currentUrl.toString(), text),
        },
      };
    }

    const extracted = extractReadableContent(decoded, currentUrl.toString(), maxLength);
    if (!extracted.text && !extracted.description) {
      return {
        ok: false,
        finalUrl: currentUrl.toString(),
        captureMethod: "http-fetch",
        error: "No readable text found on this page (it may require JavaScript or sign-in).",
      };
    }

    const effectiveText = extracted.text || extracted.description || "";
    return {
      ok: true,
      finalUrl: currentUrl.toString(),
      captureMethod: "http-fetch",
      content: {
        ...extracted,
        text: effectiveText,
        wordCount: extracted.wordCount || countWords(effectiveText),
        readingTimeMinutes: extracted.readingTimeMinutes || estimateReadingTimeMinutes(countWords(effectiveText)),
        truncated: extracted.truncated || byteTruncated,
        contentHash: computeContentHash(currentUrl.toString(), effectiveText),
      },
    };
  } catch (error) {
    const message = controller.signal.aborted
      ? "Page fetch timed out."
      : error instanceof Error
        ? error.message
        : "Failed to fetch page content.";
    return {
      ok: false,
      finalUrl: currentUrl.toString(),
      captureMethod: "http-fetch",
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Wrap pre-captured browser extension Markdown/text into an ExtractedWebContent payload.
 */
export function normalizeBrowserCapturedContent(
  url: string,
  pageText: string,
  title: string | undefined,
  maxLength = 24000,
): ExtractedWebContent & { contentHash: string } {
  const cleaned = String(pageText ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const wordCount = countWords(cleaned);
  const readingTimeMinutes = estimateReadingTimeMinutes(wordCount);
  const { text, truncated } = truncateCleanText(cleaned, maxLength);
  const firstNonHeading = text.split("\n\n").find((para) => para.trim().length > 40 && !/^[#>`-]/.test(para.trim()));
  return {
    title: cleanPageTitle(title) || undefined,
    text,
    excerpt: (firstNonHeading || text).slice(0, 300).trim() || undefined,
    wordCount,
    readingTimeMinutes,
    truncated,
    contentHash: computeContentHash(url, text),
  };
}
