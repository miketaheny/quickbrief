import {
  computeContentHash,
  fetchPageContent,
  normalizeBrowserCapturedContent,
  type FetchPageOptions,
} from "./html-extractor";
import { deriveInitialStatus, evaluateSummarizationPolicy, selectBackgroundCandidates } from "./policy";
import { buildSummaryPrompt } from "./prompts";
import { generateWithProvider, type ProviderDeps } from "./providers";
import { mergeSuggestedTags, parseAiSummaryResponse } from "./response-parser";
import type { QuicklinkStore } from "./store";
import type {
  CapturedSnapshot,
  PerLinkAutoOverride,
  QuickBriefPreferences,
  QuicklinkItem,
  SummaryStyle,
  SyncMetadata,
} from "./types";

export interface PipelineDeps extends ProviderDeps {
  fetchPageOptions?: FetchPageOptions;
  /** Polite delay between background items in ms (0 in tests). */
  rateLimitDelayMs?: number;
  /** Max concurrent jobs during batch/background processing. */
  concurrency?: number;
  /** Max items processed per background sync invocation. */
  maxBackgroundItems?: number;
  nowMs?: number;
}

export interface CaptureAndSaveInput {
  title?: string;
  url: string;
  tags?: string[];
  notes?: string;
  pinned?: boolean;
  autoSummarizeOverride?: PerLinkAutoOverride;
  /** Optional rendered Markdown/text already read via Raycast BrowserExtension. */
  browserPageText?: string;
  /** Force immediate summarization regardless of global mode (unless excluded/placeholder). */
  forceSummarize?: boolean;
  styleOverride?: SummaryStyle;
}

export interface PipelineItemResult {
  item: QuicklinkItem;
  snapshot?: CapturedSnapshot;
  captured: boolean;
  summarized: boolean;
  skipped: boolean;
  message: string;
  error?: string;
}

/**
 * Refresh captured content for an existing Quicklink WITHOUT overwriting or
 * discarding its existing summary.
 */
export async function refreshQuicklinkContent(
  store: QuicklinkStore,
  id: string,
  prefs: QuickBriefPreferences,
  options: { browserPageText?: string; fetchPageOptions?: FetchPageOptions } = {},
): Promise<{ item: QuicklinkItem; snapshot?: CapturedSnapshot; ok: boolean; error?: string }> {
  const existing = store.getQuicklink(id);
  if (!existing) {
    throw new Error("Quicklink not found.");
  }

  const nowIso = new Date().toISOString();

  if (options.browserPageText?.trim() && prefs.preferBrowserExtension) {
    const extracted = normalizeBrowserCapturedContent(
      existing.url,
      options.browserPageText,
      existing.title,
      prefs.maxContentLength,
    );
    const snapshot: Omit<CapturedSnapshot, "id"> = {
      url: existing.url,
      finalUrl: existing.url,
      title: extracted.title,
      text: extracted.text,
      excerpt: extracted.excerpt,
      wordCount: extracted.wordCount,
      readingTimeMinutes: extracted.readingTimeMinutes,
      truncated: extracted.truncated,
      captureMethod: "browser-extension",
      capturedAt: nowIso,
      contentHash: extracted.contentHash,
    };
    const updated = store.saveSnapshot(id, snapshot)!;
    return { item: updated, snapshot: { ...snapshot, id }, ok: true };
  }

  const fetched = await fetchPageContent(existing.url, {
    maxLength: prefs.maxContentLength,
    excludedDomains: prefs.excludedDomains,
    ...options.fetchPageOptions,
  });

  if (!fetched.ok || !fetched.content) {
    const errorMsg = fetched.error || "Could not capture page content.";
    if (fetched.skippedReason === "excluded-domain" || fetched.skippedReason === "placeholder-url") {
      const updated = store.updateQuicklink(id, {
        status: existing.summary ? existing.status : "skipped",
        statusReason: errorMsg,
      })!;
      return { item: updated, ok: false, error: errorMsg };
    }
    return { item: existing, ok: false, error: errorMsg };
  }

  const snapshot: Omit<CapturedSnapshot, "id"> = {
    url: existing.url,
    finalUrl: fetched.finalUrl,
    canonicalUrl: fetched.content.canonicalUrl,
    title: fetched.content.title,
    siteName: fetched.content.siteName,
    description: fetched.content.description,
    author: fetched.content.author,
    publishedAt: fetched.content.publishedAt,
    text: fetched.content.text,
    excerpt: fetched.content.excerpt,
    wordCount: fetched.content.wordCount,
    readingTimeMinutes: fetched.content.readingTimeMinutes,
    truncated: fetched.content.truncated,
    captureMethod: fetched.captureMethod,
    capturedAt: nowIso,
    contentHash: fetched.content.contentHash,
  };
  const updated = store.saveSnapshot(id, snapshot)!;
  return { item: updated, snapshot: { ...snapshot, id }, ok: true };
}

/**
 * Capture (if needed or requested) and summarize a single Quicklink.
 */
export async function summarizeQuicklink(
  store: QuicklinkStore,
  id: string,
  prefs: QuickBriefPreferences,
  deps: PipelineDeps = {},
  options: {
    manualTrigger?: boolean;
    refreshContent?: boolean;
    browserPageText?: string;
    styleOverride?: SummaryStyle;
  } = {},
): Promise<PipelineItemResult> {
  let item = store.getQuicklink(id);
  if (!item) {
    throw new Error("Quicklink not found.");
  }

  const decision = evaluateSummarizationPolicy(item, prefs, {
    manualTrigger: options.manualTrigger,
    nowMs: deps.nowMs,
  });

  if (!decision.eligible) {
    const updated = store.updateQuicklink(id, {
      status: decision.status,
      statusReason: decision.message,
    })!;
    return {
      item: updated,
      snapshot: store.getSnapshot(id),
      captured: false,
      summarized: false,
      skipped: true,
      message: decision.message,
    };
  }

  let snapshot = store.getSnapshot(id);
  let captured = false;

  if (!snapshot?.text || options.refreshContent || options.browserPageText?.trim()) {
    const refreshed = await refreshQuicklinkContent(store, id, prefs, {
      browserPageText: options.browserPageText,
      fetchPageOptions: deps.fetchPageOptions,
    });
    item = refreshed.item;
    if (refreshed.ok && refreshed.snapshot) {
      snapshot = refreshed.snapshot;
      captured = true;
    } else if (!snapshot?.text && !item.notes?.trim()) {
      const errorMsg = refreshed.error || "No page content available to summarize.";
      const failed = store.recordFailure(id, errorMsg, "failed")!;
      return {
        item: failed,
        captured: false,
        summarized: false,
        skipped: false,
        message: errorMsg,
        error: errorMsg,
      };
    }
  }

  const sourceText = snapshot?.text || item.notes || "";
  const contentHash = snapshot?.contentHash || computeContentHash(item.url, sourceText);

  try {
    const prompt = buildSummaryPrompt(
      {
        title: item.title,
        url: item.url,
        domain: item.domain,
        content: sourceText,
        excerpt: item.excerpt,
        author: item.author,
        publishedAt: item.publishedAt,
        notes: item.notes,
        existingTags: item.tags,
      },
      prefs,
      options.styleOverride,
    );

    const generation = await generateWithProvider(prompt, prefs, deps, { expectJson: true });
    const parsed = parseAiSummaryResponse(generation.text, {
      style: prompt.style,
      provider: generation.provider,
      model: generation.model,
      contentHash,
    });

    const mergedTags = prefs.autoTagFromSummary ? mergeSuggestedTags(item.tags, parsed.suggestedTags, 4) : undefined;

    const saved = store.saveSummary(id, parsed, { mergedTags })!;
    return {
      item: saved,
      snapshot,
      captured,
      summarized: true,
      skipped: false,
      message: `Summarized "${saved.title}".`,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    // Preserve any previous summary while recording the error if none exists, or update status.
    const failed = store.recordFailure(id, errorMsg, "failed")!;
    return {
      item: failed,
      snapshot,
      captured,
      summarized: false,
      skipped: false,
      message: errorMsg,
      error: errorMsg,
    };
  }
}

/**
 * Save a Quicklink, capture its content if permissible, and automatically
 * summarize if eligible under the configured summarization mode.
 */
export async function captureAndMaybeSummarize(
  store: QuicklinkStore,
  input: CaptureAndSaveInput,
  prefs: QuickBriefPreferences,
  deps: PipelineDeps = {},
): Promise<PipelineItemResult> {
  const initialPolicy = deriveInitialStatus(
    {
      url: input.url,
      tags: input.tags ?? [],
      autoSummarizeOverride: input.autoSummarizeOverride ?? "inherit",
    },
    prefs,
  );

  const { item: saved } = store.upsertQuicklink({
    title: input.title,
    url: input.url,
    tags: input.tags,
    notes: input.notes,
    pinned: input.pinned,
    autoSummarizeOverride: input.autoSummarizeOverride,
    status: initialPolicy.status,
    statusReason: initialPolicy.statusReason,
  });

  // Skip fetching excluded domains or placeholder URLs completely.
  if (initialPolicy.status === "skipped") {
    return {
      item: saved,
      captured: false,
      summarized: false,
      skipped: true,
      message: initialPolicy.statusReason,
    };
  }

  // Always try to capture clean content on save so the user has an instant snapshot.
  const refreshed = await refreshQuicklinkContent(store, saved.id, prefs, {
    browserPageText: input.browserPageText,
    fetchPageOptions: deps.fetchPageOptions,
  });
  const currentItem = refreshed.item;

  const shouldSummarize = Boolean(input.forceSummarize) || initialPolicy.shouldAutoSummarize;
  if (!shouldSummarize) {
    return {
      item: currentItem,
      snapshot: refreshed.snapshot,
      captured: refreshed.ok,
      summarized: false,
      skipped: false,
      message: refreshed.ok
        ? `Captured "${currentItem.title}" (${initialPolicy.statusReason})`
        : `Saved "${currentItem.title}" (content capture deferred: ${refreshed.error})`,
    };
  }

  return summarizeQuicklink(store, currentItem.id, prefs, deps, {
    manualTrigger: Boolean(input.forceSummarize),
    refreshContent: false,
    styleOverride: input.styleOverride,
  });
}

async function runBoundedPool<T, R>(
  items: T[],
  concurrency: number,
  delayMs: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const maxWorkers = Math.max(1, Math.min(concurrency, items.length));

  const runWorker = async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      if (idx > 0 && delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: maxWorkers }, () => runWorker()));
  return results;
}

/**
 * Background Sync & Summarize runner.
 * - Immediately exits as a no-op in `manual` mode.
 * - Respects concurrency bounds, rate-limit delay, max items per run,
 *   excluded domains, placeholder URLs, and stale-TTL refresh settings.
 */
export async function runBackgroundSync(
  store: QuicklinkStore,
  prefs: QuickBriefPreferences,
  deps: PipelineDeps = {},
): Promise<{ metadata: SyncMetadata; results: PipelineItemResult[] }> {
  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (prefs.summarizationMode === "manual") {
    return {
      metadata: {
        lastRunAt: nowIso,
        processedCount: 0,
        succeededCount: 0,
        failedCount: 0,
        skippedCount: 0,
      },
      results: [],
    };
  }

  const allItems = store.listQuicklinks();
  const maxItems = deps.maxBackgroundItems ?? 8;
  const candidates = selectBackgroundCandidates(allItems, prefs, nowMs).slice(0, maxItems);

  if (candidates.length === 0) {
    return {
      metadata: {
        lastRunAt: nowIso,
        processedCount: 0,
        succeededCount: 0,
        failedCount: 0,
        skippedCount: 0,
      },
      results: [],
    };
  }

  const concurrency = deps.concurrency ?? 2;
  const delayMs = deps.rateLimitDelayMs ?? 350;

  const results = await runBoundedPool(candidates, concurrency, delayMs, async ({ item, decision }) =>
    summarizeQuicklink(store, item.id, prefs, deps, {
      manualTrigger: false,
      refreshContent: decision.reason === "stale-refresh" || !item.capturedAt,
    }),
  );

  const succeededCount = results.filter((r) => r.summarized).length;
  const failedCount = results.filter((r) => Boolean(r.error)).length;
  const skippedCount = results.filter((r) => r.skipped).length;
  const firstError = results.find((r) => r.error)?.error;

  return {
    metadata: {
      lastRunAt: nowIso,
      processedCount: results.length,
      succeededCount,
      failedCount,
      skippedCount,
      lastError: firstError,
    },
    results,
  };
}
