export type SummarizationMode = "all" | "by-tag" | "manual";

export type AiProviderId = "raycast-ai" | "openai" | "anthropic" | "gemini" | "ollama";

export type SummaryStyle = "pensiv-brief" | "concise" | "detailed" | "action-items" | "technical" | "custom";

export type StaleRefreshWindow = "never" | "24h" | "7d" | "30d";

export type PerLinkAutoOverride = "inherit" | "always" | "never";

export type SummarizationStatus = "summarized" | "pending" | "auto-queued" | "skipped" | "failed";

export type CaptureMethod = "browser-extension" | "http-fetch" | "manual-notes";

export interface RawExtensionPreferences {
  summarizationMode?: string;
  autoSummarizeTags?: string;
  aiProvider?: string;
  aiModel?: string;
  apiKey?: string;
  customBaseUrl?: string;
  summaryStyle?: string;
  customPrompt?: string;
  outputLanguage?: string;
  autoTagFromSummary?: boolean;
  preferBrowserExtension?: boolean;
  defaultCaptureTags?: string;
  autoRefreshStale?: string;
  excludedDomains?: string;
  maxContentLength?: string;
  markdownExportFolder?: string;
  includeActionItems?: boolean;
}

export interface QuickBriefPreferences {
  summarizationMode: SummarizationMode;
  autoSummarizeTags: string[];
  aiProvider: AiProviderId;
  aiModel: string;
  apiKey: string;
  customBaseUrl: string;
  summaryStyle: SummaryStyle;
  customPrompt: string;
  outputLanguage: string;
  autoTagFromSummary: boolean;
  preferBrowserExtension: boolean;
  defaultCaptureTags: string[];
  autoRefreshStale: StaleRefreshWindow;
  excludedDomains: string[];
  maxContentLength: number;
  markdownExportFolder: string;
  includeActionItems: boolean;
}

export interface SummaryDetailTopic {
  title: string;
  notes: string;
}

export interface SummaryActionItem {
  action: string;
  owner?: string;
  due?: string;
}

export interface QuicklinkSummary {
  tldr: string;
  keyTakeaways: string[];
  details: SummaryDetailTopic[];
  notableQuotes: string[];
  actionItems: SummaryActionItem[];
  suggestedTags: string[];
  style: SummaryStyle;
  provider: AiProviderId;
  model: string;
  summarizedAt: string;
  contentHash: string;
  rawResponse?: string;
}

export interface CapturedSnapshot {
  id: string;
  url: string;
  finalUrl: string;
  canonicalUrl?: string;
  title?: string;
  siteName?: string;
  description?: string;
  author?: string;
  publishedAt?: string;
  text: string;
  excerpt?: string;
  wordCount: number;
  readingTimeMinutes: number;
  truncated: boolean;
  captureMethod: CaptureMethod;
  capturedAt: string;
  contentHash: string;
}

export interface QuicklinkItem {
  id: string;
  title: string;
  url: string;
  domain: string;
  tags: string[];
  notes?: string;
  pinned: boolean;
  autoSummarizeOverride: PerLinkAutoOverride;
  status: SummarizationStatus;
  statusReason?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  capturedAt?: string;
  captureMethod?: CaptureMethod;
  contentHash?: string;
  wordCount?: number;
  readingTimeMinutes?: number;
  author?: string;
  publishedAt?: string;
  siteName?: string;
  canonicalUrl?: string;
  excerpt?: string;
  summary?: QuicklinkSummary;
}

export interface PolicyDecision {
  eligible: boolean;
  status: SummarizationStatus;
  reason:
    | "excluded-domain"
    | "placeholder-url"
    | "override-never"
    | "override-always"
    | "mode-all"
    | "tag-match"
    | "no-tag-match"
    | "mode-manual"
    | "stale-refresh"
    | "content-changed"
    | "already-fresh";
  matchedTags?: string[];
  message: string;
}

export interface UrlPlaceholder {
  raw: string;
  name: string;
  defaultValue?: string;
  percentEncoded: boolean;
}

export interface ImportCandidate {
  title: string;
  url: string;
  tags: string[];
  notes?: string;
  sourceFormat: "raycast-json" | "generic-json" | "csv" | "bookmark-html" | "plain-text";
  hasPlaceholders: boolean;
}

export type DigestWindow = "today" | "7d" | "30d" | "all";

export interface SyncMetadata {
  lastRunAt?: string;
  processedCount: number;
  succeededCount: number;
  failedCount: number;
  skippedCount: number;
  lastError?: string;
}
