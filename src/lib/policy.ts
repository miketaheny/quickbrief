import { normalizeTag, staleWindowToMs } from "./preferences";
import type { PolicyDecision, QuickBriefPreferences, QuicklinkItem, SummarizationStatus } from "./types";
import { findMatchingExclusionPattern, hasUnresolvedPlaceholders } from "./url-utils";

export interface PolicyEvaluationOptions {
  /** Force evaluation as an explicit user-triggered summarize request. */
  manualTrigger?: boolean;
  /** Current timestamp in ms for deterministic stale-TTL checks in tests. */
  nowMs?: number;
}

/**
 * Evaluates whether a Quicklink should be summarized under the current mode,
 * tags, per-link override, exclusion rules, placeholder rules, and stale TTL.
 */
export function evaluateSummarizationPolicy(
  item: Pick<QuicklinkItem, "url" | "tags" | "autoSummarizeOverride" | "summary" | "contentHash">,
  prefs: QuickBriefPreferences,
  options: PolicyEvaluationOptions = {},
): PolicyDecision {
  const nowMs = options.nowMs ?? Date.now();
  const manualTrigger = options.manualTrigger === true;

  // 1. Privacy exclusion always wins — never send excluded domains to AI.
  const excludedPattern = findMatchingExclusionPattern(item.url, prefs.excludedDomains);
  if (excludedPattern) {
    return {
      eligible: false,
      status: "skipped",
      reason: "excluded-domain",
      message: `Excluded by privacy rule (${excludedPattern}).`,
    };
  }

  // 2. Dynamic Raycast `{argument}` template URLs cannot be fetched as a static page.
  if (hasUnresolvedPlaceholders(item.url)) {
    return {
      eligible: false,
      status: "skipped",
      reason: "placeholder-url",
      message: "Skipped automatic capture because URL contains Raycast {argument} placeholders.",
    };
  }

  // 3. Explicit manual triggers bypass auto-mode & per-link "never" gating.
  if (manualTrigger) {
    return {
      eligible: true,
      status: "pending",
      reason: "mode-all",
      message: "Manually triggered summarization.",
    };
  }

  // 4. Per-link override takes precedence over global mode.
  if (item.autoSummarizeOverride === "never") {
    return {
      eligible: false,
      status: item.summary ? "summarized" : "skipped",
      reason: "override-never",
      message: "Per-link auto-summarize is disabled.",
    };
  }

  let autoEligible = false;
  let baseReason: PolicyDecision["reason"] = "mode-manual";
  let matchedTags: string[] = [];

  if (item.autoSummarizeOverride === "always") {
    autoEligible = true;
    baseReason = "override-always";
  } else if (prefs.summarizationMode === "all") {
    autoEligible = true;
    baseReason = "mode-all";
  } else if (prefs.summarizationMode === "by-tag") {
    const targetTags = new Set(prefs.autoSummarizeTags.map(normalizeTag).filter(Boolean));
    const itemTags = (item.tags ?? []).map(normalizeTag).filter(Boolean);
    matchedTags = itemTags.filter((tag) => targetTags.has(tag));
    if (matchedTags.length > 0) {
      autoEligible = true;
      baseReason = "tag-match";
    } else {
      autoEligible = false;
      baseReason = "no-tag-match";
    }
  } else {
    autoEligible = false;
    baseReason = "mode-manual";
  }

  if (!autoEligible) {
    return {
      eligible: false,
      status: item.summary ? "summarized" : "pending",
      reason: baseReason,
      message:
        baseReason === "no-tag-match"
          ? "No tags match your Auto-Summarize Tags."
          : "Manual summarization mode is active.",
    };
  }

  // 5. If already summarized, check whether content changed or summary is stale.
  if (item.summary) {
    if (item.contentHash && item.summary.contentHash && item.contentHash !== item.summary.contentHash) {
      return {
        eligible: true,
        status: "auto-queued",
        reason: "content-changed",
        matchedTags: matchedTags.length ? matchedTags : undefined,
        message: "Captured content changed since last summary.",
      };
    }

    const staleMs = staleWindowToMs(prefs.autoRefreshStale);
    if (staleMs !== null) {
      const summarizedAtMs = Date.parse(item.summary.summarizedAt);
      if (Number.isFinite(summarizedAtMs) && nowMs - summarizedAtMs >= staleMs) {
        return {
          eligible: true,
          status: "auto-queued",
          reason: "stale-refresh",
          matchedTags: matchedTags.length ? matchedTags : undefined,
          message: `Summary is older than ${prefs.autoRefreshStale} and due for refresh.`,
        };
      }
    }

    return {
      eligible: false,
      status: "summarized",
      reason: "already-fresh",
      matchedTags: matchedTags.length ? matchedTags : undefined,
      message: "Summary is up to date.",
    };
  }

  return {
    eligible: true,
    status: "auto-queued",
    reason: baseReason,
    matchedTags: matchedTags.length ? matchedTags : undefined,
    message:
      baseReason === "tag-match"
        ? `Queued automatically (matched tags: ${matchedTags.join(", ")}).`
        : baseReason === "override-always"
          ? "Queued automatically (per-link override)."
          : "Queued automatically (All quicklinks mode).",
  };
}

export function deriveInitialStatus(
  item: Pick<QuicklinkItem, "url" | "tags" | "autoSummarizeOverride" | "summary" | "contentHash">,
  prefs: QuickBriefPreferences,
): { status: SummarizationStatus; statusReason: string; shouldAutoSummarize: boolean } {
  const decision = evaluateSummarizationPolicy(item, prefs);
  return {
    status: decision.status,
    statusReason: decision.message,
    shouldAutoSummarize: decision.eligible,
  };
}

/**
 * Selects Quicklinks eligible for background Sync & Summarize.
 * In `manual` mode, returns an empty list (respecting "Does nothing in manual mode!").
 */
export function selectBackgroundCandidates(
  items: QuicklinkItem[],
  prefs: QuickBriefPreferences,
  nowMs = Date.now(),
): Array<{ item: QuicklinkItem; decision: PolicyDecision }> {
  if (prefs.summarizationMode === "manual") {
    return [];
  }
  const candidates: Array<{ item: QuicklinkItem; decision: PolicyDecision }> = [];
  for (const item of items) {
    const decision = evaluateSummarizationPolicy(item, prefs, { nowMs });
    if (decision.eligible) {
      candidates.push({ item, decision });
    }
  }
  // Prioritize never-summarized items before stale refreshes, and pinned items first.
  candidates.sort((a, b) => {
    if (a.item.pinned !== b.item.pinned) return a.item.pinned ? -1 : 1;
    const aHasSummary = Boolean(a.item.summary);
    const bHasSummary = Boolean(b.item.summary);
    if (aHasSummary !== bHasSummary) return aHasSummary ? 1 : -1;
    return Date.parse(b.item.createdAt) - Date.parse(a.item.createdAt);
  });
  return candidates;
}
