import type { UrlPlaceholder } from "./types";

const ARGUMENT_PLACEHOLDER_RE = /\{argument(?:\s+([^}]*))?\}/gi;

/**
 * Extract Raycast Quicklink `{argument}` placeholders (e.g. `{argument}`,
 * `{argument name="query" default="raycast" percent-encoded="true"}`).
 */
export function extractUrlPlaceholders(rawUrl: string): UrlPlaceholder[] {
  const placeholders: UrlPlaceholder[] = [];
  let index = 0;
  for (const match of String(rawUrl ?? "").matchAll(ARGUMENT_PLACEHOLDER_RE)) {
    index += 1;
    const raw = match[0];
    const attrs = match[1] ?? "";
    const nameMatch = attrs.match(/\bname\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s}]+))/i);
    const defaultMatch = attrs.match(/\bdefault\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/i);
    const percentMatch = attrs.match(/\bpercent-encoded\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/i);
    const name = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? `Argument ${index}`).trim();
    const defaultValue = defaultMatch?.[1] ?? defaultMatch?.[2] ?? defaultMatch?.[3];
    const percentRaw = (percentMatch?.[1] ?? percentMatch?.[2] ?? percentMatch?.[3] ?? "true").toLowerCase();
    placeholders.push({
      raw,
      name,
      defaultValue,
      percentEncoded: percentRaw !== "false",
    });
  }
  return placeholders;
}

export function hasUnresolvedPlaceholders(rawUrl: string): boolean {
  return /\{(?:argument(?:\s+[^}]*)?|clipboard|selection)\}/i.test(String(rawUrl ?? ""));
}

export function resolveUrlPlaceholders(rawUrl: string, values: Record<string, string>): string {
  let index = 0;
  return String(rawUrl ?? "").replace(ARGUMENT_PLACEHOLDER_RE, (_full, attrs = "") => {
    index += 1;
    const nameMatch = String(attrs).match(/\bname\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s}]+))/i);
    const defaultMatch = String(attrs).match(/\bdefault\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/i);
    const percentMatch = String(attrs).match(/\bpercent-encoded\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/i);
    const name = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? `Argument ${index}`).trim();
    const defaultValue = defaultMatch?.[1] ?? defaultMatch?.[2] ?? defaultMatch?.[3] ?? "";
    const percentRaw = (percentMatch?.[1] ?? percentMatch?.[2] ?? percentMatch?.[3] ?? "true").toLowerCase();
    const value = values[name] ?? defaultValue;
    return percentRaw === "false" ? value : encodeURIComponent(value);
  });
}

/**
 * Strip `{argument...}` templates for hostname/protocol parsing without losing
 * the original URL template.
 */
function parseUrlSafely(rawUrl: string): URL | null {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed);
  } catch {
    if (!hasUnresolvedPlaceholders(trimmed)) return null;
    try {
      const substituted = trimmed.replace(/\{[^}]+\}/g, "placeholder");
      return new URL(substituted);
    } catch {
      return null;
    }
  }
}

export function isValidHttpUrl(rawUrl: string | undefined): rawUrl is string {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed.replace(/\{[^}]+\}/g, ""))) return false;
  const parsed = parseUrlSafely(trimmed);
  return parsed !== null && (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
}

export function normalizeUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? "").trim();
  if (hasUnresolvedPlaceholders(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export function canonicalCompareKey(rawUrl: string): string {
  const trimmed = String(rawUrl ?? "").trim();
  if (hasUnresolvedPlaceholders(trimmed)) return trimmed.toLowerCase();
  try {
    const parsed = new URL(trimmed);
    parsed.hash = "";
    parsed.hostname = parsed.hostname.toLowerCase();
    const str = parsed.toString();
    return str.endsWith("/") && parsed.pathname === "/" ? str.slice(0, -1) : str;
  } catch {
    return trimmed.toLowerCase();
  }
}

export function extractDomain(rawUrl: string): string {
  const parsed = parseUrlSafely(rawUrl);
  if (!parsed) return "unknown";
  return parsed.hostname.replace(/^www\./i, "").toLowerCase();
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * Matches a URL against an excluded domain or URL pattern:
 * - `localhost`, `127.0.0.1`, `::1`
 * - `*.local`, `*.internal.example.com`
 * - `example.com` (matches `example.com` and `sub.example.com`)
 * - `example.com/admin/*` or `https://secret.site/*`
 */
export function matchesExcludedPattern(rawUrl: string, rawPattern: string): boolean {
  const pattern = String(rawPattern ?? "")
    .trim()
    .toLowerCase();
  if (!pattern) return false;
  const parsed = parseUrlSafely(rawUrl);
  if (!parsed) return false;

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const fullUrl = parsed.toString().toLowerCase();
  const hostAndPath = `${hostname}${parsed.pathname}${parsed.search}`.toLowerCase();

  if (pattern.includes("://")) {
    return wildcardToRegex(pattern).test(fullUrl);
  }
  if (pattern.includes("/")) {
    return wildcardToRegex(pattern).test(hostAndPath) || wildcardToRegex(`*.${pattern}`).test(hostAndPath);
  }
  if (pattern.includes("*")) {
    return wildcardToRegex(pattern).test(hostname);
  }
  return hostname === pattern || hostname.endsWith(`.${pattern}`);
}

export function findMatchingExclusionPattern(rawUrl: string, patterns: string[]): string | null {
  for (const pattern of patterns) {
    if (matchesExcludedPattern(rawUrl, pattern)) return pattern;
  }
  return null;
}

export function isExcludedUrl(rawUrl: string, patterns: string[]): boolean {
  return findMatchingExclusionPattern(rawUrl, patterns) !== null;
}

/**
 * Build the official Raycast Quicklink creation deeplink.
 */
export function buildRaycastCreateQuicklinkUrl(name: string, link: string): string {
  const context = JSON.stringify({
    name: name.trim(),
    link: link.trim(),
  });
  return `raycast://extensions/raycast/raycast/create-quicklink?context=${encodeURIComponent(context)}`;
}

export function fallbackTitleFromUrl(rawUrl: string): string {
  const parsed = parseUrlSafely(rawUrl);
  if (!parsed) return rawUrl.slice(0, 80);
  const host = parsed.hostname.replace(/^www\./i, "");
  const segment = parsed.pathname
    .split("/")
    .filter(Boolean)
    .pop()
    ?.replace(/[-_]+/g, " ")
    .replace(/\.[a-z0-9]+$/i, "");
  if (segment && segment.length >= 3 && !/^\d+$/.test(segment)) {
    const titled = segment.charAt(0).toUpperCase() + segment.slice(1);
    return `${titled} — ${host}`;
  }
  return host;
}
