import type {
  AiProviderId,
  QuickBriefPreferences,
  RawExtensionPreferences,
  StaleRefreshWindow,
  SummarizationMode,
  SummaryStyle,
} from "./types";

export const DEFAULT_EXCLUDED_DOMAINS = ["localhost", "127.0.0.1", "*.local"];

export const DEFAULT_PROVIDER_MODELS: Record<AiProviderId, string> = {
  "raycast-ai": "raycast-ai",
  openai: "gpt-4o-mini",
  anthropic: "claude-3-5-sonnet-latest",
  gemini: "gemini-2.5-flash",
  ollama: "llama3.2",
};

export const DEFAULT_PROVIDER_BASE_URLS: Partial<Record<AiProviderId, string>> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
  ollama: "http://127.0.0.1:11434",
};

export const PROVIDER_LABELS: Record<AiProviderId, string> = {
  "raycast-ai": "Raycast AI",
  openai: "OpenAI",
  anthropic: "Anthropic Claude",
  gemini: "Google Gemini",
  ollama: "Local Ollama",
};

export const STYLE_LABELS: Record<SummaryStyle, string> = {
  "pensiv-brief": "Structured Brief",
  concise: "Concise",
  detailed: "Detailed Deep Dive",
  "action-items": "Action-Oriented",
  technical: "Technical",
  custom: "Custom Prompt",
};

export function normalizeTag(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function parseTagList(raw: string | string[] | undefined): string[] {
  const rawItems = Array.isArray(raw) ? raw : [String(raw ?? "")];
  const parts = rawItems.flatMap((entry) => String(entry ?? "").split(/[,;\n|]+/));
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    const normalized = normalizeTag(part);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    tags.push(normalized);
  }
  return tags;
}

export function parsePatternList(raw: string | string[] | undefined): string[] {
  const parts = Array.isArray(raw) ? raw : String(raw ?? "").split(/[,\n]+/);
  const seen = new Set<string>();
  const patterns: string[] = [];
  for (const part of parts) {
    const cleaned = String(part ?? "")
      .trim()
      .toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    patterns.push(cleaned);
  }
  return patterns;
}

function asMode(value: string | undefined): SummarizationMode {
  if (value === "all" || value === "by-tag" || value === "manual") return value;
  return "by-tag";
}

function asProvider(value: string | undefined): AiProviderId {
  if (
    value === "raycast-ai" ||
    value === "openai" ||
    value === "anthropic" ||
    value === "gemini" ||
    value === "ollama"
  ) {
    return value;
  }
  return "raycast-ai";
}

function asStyle(value: string | undefined): SummaryStyle {
  if (
    value === "pensiv-brief" ||
    value === "concise" ||
    value === "detailed" ||
    value === "action-items" ||
    value === "technical" ||
    value === "custom"
  ) {
    return value;
  }
  return "pensiv-brief";
}

function asStaleWindow(value: string | undefined): StaleRefreshWindow {
  if (value === "never" || value === "24h" || value === "7d" || value === "30d") return value;
  return "never";
}

export function parsePreferences(raw: RawExtensionPreferences = {}): QuickBriefPreferences {
  const aiProvider = asProvider(raw.aiProvider);
  const maxLengthParsed = Number.parseInt(String(raw.maxContentLength ?? "24000"), 10);
  const maxContentLength = [12000, 24000, 48000].includes(maxLengthParsed) ? maxLengthParsed : 24000;
  const excludedDomains =
    raw.excludedDomains !== undefined ? parsePatternList(raw.excludedDomains) : [...DEFAULT_EXCLUDED_DOMAINS];

  return {
    summarizationMode: asMode(raw.summarizationMode),
    autoSummarizeTags: parseTagList(raw.autoSummarizeTags ?? "read, research, digest, ai"),
    aiProvider,
    aiModel: String(raw.aiModel ?? "").trim() || DEFAULT_PROVIDER_MODELS[aiProvider],
    apiKey: String(raw.apiKey ?? "").trim(),
    customBaseUrl: String(raw.customBaseUrl ?? "")
      .trim()
      .replace(/\/+$/, ""),
    summaryStyle: asStyle(raw.summaryStyle),
    customPrompt: String(raw.customPrompt ?? "").trim(),
    outputLanguage: String(raw.outputLanguage ?? "Match Source").trim() || "Match Source",
    autoTagFromSummary: Boolean(raw.autoTagFromSummary ?? false),
    preferBrowserExtension: raw.preferBrowserExtension !== false,
    defaultCaptureTags: parseTagList(raw.defaultCaptureTags ?? "inbox"),
    autoRefreshStale: asStaleWindow(raw.autoRefreshStale),
    excludedDomains,
    maxContentLength,
    markdownExportFolder: String(raw.markdownExportFolder ?? "").trim(),
    includeActionItems: raw.includeActionItems !== false,
  };
}

export function staleWindowToMs(window: StaleRefreshWindow): number | null {
  switch (window) {
    case "24h":
      return 24 * 60 * 60 * 1000;
    case "7d":
      return 7 * 24 * 60 * 60 * 1000;
    case "30d":
      return 30 * 24 * 60 * 60 * 1000;
    case "never":
    default:
      return null;
  }
}
