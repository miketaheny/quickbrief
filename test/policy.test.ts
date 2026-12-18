import { describe, expect, it } from "vitest";
import { evaluateSummarizationPolicy, selectBackgroundCandidates } from "../src/lib/policy";
import { parsePreferences } from "../src/lib/preferences";
import type { QuicklinkItem } from "../src/lib/types";
import {
  buildRaycastCreateQuicklinkUrl,
  extractUrlPlaceholders,
  hasUnresolvedPlaceholders,
  isExcludedUrl,
  resolveUrlPlaceholders,
} from "../src/lib/url-utils";

function makeItem(overrides: Partial<QuicklinkItem> = {}): QuicklinkItem {
  return {
    id: "ql_test1",
    title: "Example Article",
    url: "https://example.com/posts/ai-architecture",
    domain: "example.com",
    tags: [],
    pinned: false,
    autoSummarizeOverride: "inherit",
    status: "pending",
    createdAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-10T10:00:00.000Z",
    ...overrides,
  };
}

describe("URL utilities & Raycast placeholders", () => {
  it("extracts and resolves named and unnamed {argument} placeholders", () => {
    const template =
      'https://github.com/search?q={argument name="query" default="raycast"}&lang={argument name="lang" percent-encoded="false"}';
    expect(hasUnresolvedPlaceholders(template)).toBe(true);

    const placeholders = extractUrlPlaceholders(template);
    expect(placeholders).toHaveLength(2);
    expect(placeholders[0]).toMatchObject({ name: "query", defaultValue: "raycast", percentEncoded: true });
    expect(placeholders[1]).toMatchObject({ name: "lang", percentEncoded: false });

    const resolved = resolveUrlPlaceholders(template, { query: "quick links", lang: "ts+react" });
    expect(resolved).toBe("https://github.com/search?q=quick%20links&lang=ts+react");
  });

  it("matches excluded domains, wildcards, subdomains, and path patterns", () => {
    const patterns = ["localhost", "127.0.0.1", "*.local", "internal.corp", "example.com/private/*"];
    expect(isExcludedUrl("http://localhost:3000/dashboard", patterns)).toBe(true);
    expect(isExcludedUrl("http://127.0.0.1:8080/api", patterns)).toBe(true);
    expect(isExcludedUrl("https://printer.local/status", patterns)).toBe(true);
    expect(isExcludedUrl("https://wiki.internal.corp/page", patterns)).toBe(true);
    expect(isExcludedUrl("https://example.com/private/secrets", patterns)).toBe(true);
    expect(isExcludedUrl("https://example.com/public/post", patterns)).toBe(false);
  });

  it("builds official Raycast Quicklink creation deeplink", () => {
    const link = buildRaycastCreateQuicklinkUrl("Docs", "https://developers.raycast.com");
    expect(link).toMatch(/^raycast:\/\/extensions\/raycast\/raycast\/create-quicklink\?context=/);
    const decoded = JSON.parse(decodeURIComponent(link.split("context=")[1])) as { name: string; link: string };
    expect(decoded).toEqual({ name: "Docs", link: "https://developers.raycast.com" });
  });
});

describe("Summarization policy engine", () => {
  it("auto-queues all non-excluded links in 'all' mode", () => {
    const prefs = parsePreferences({ summarizationMode: "all" });
    const decision = evaluateSummarizationPolicy(makeItem(), prefs);
    expect(decision.eligible).toBe(true);
    expect(decision.status).toBe("auto-queued");
    expect(decision.reason).toBe("mode-all");
  });

  it("matches tags case-insensitively and trimmed in 'by-tag' mode", () => {
    const prefs = parsePreferences({
      summarizationMode: "by-tag",
      autoSummarizeTags: " Read , RESEARCH, AI ",
    });

    const match = evaluateSummarizationPolicy(makeItem({ tags: ["news", "Research"] }), prefs);
    expect(match.eligible).toBe(true);
    expect(match.status).toBe("auto-queued");
    expect(match.reason).toBe("tag-match");
    expect(match.matchedTags).toEqual(["research"]);

    const miss = evaluateSummarizationPolicy(makeItem({ tags: ["shopping", "recipes"] }), prefs);
    expect(miss.eligible).toBe(false);
    expect(miss.status).toBe("pending");
    expect(miss.reason).toBe("no-tag-match");
  });

  it("never auto-summarizes in 'manual' mode unless per-link override is 'always' or manually triggered", () => {
    const prefs = parsePreferences({ summarizationMode: "manual" });

    const normal = evaluateSummarizationPolicy(makeItem({ tags: ["read"] }), prefs);
    expect(normal.eligible).toBe(false);
    expect(normal.reason).toBe("mode-manual");

    const manual = evaluateSummarizationPolicy(makeItem(), prefs, { manualTrigger: true });
    expect(manual.eligible).toBe(true);

    const overrideAlways = evaluateSummarizationPolicy(makeItem({ autoSummarizeOverride: "always" }), prefs);
    expect(overrideAlways.eligible).toBe(true);
    expect(overrideAlways.reason).toBe("override-always");
  });

  it("respects per-link 'never' override even in 'all' mode", () => {
    const prefs = parsePreferences({ summarizationMode: "all" });
    const decision = evaluateSummarizationPolicy(makeItem({ autoSummarizeOverride: "never" }), prefs);
    expect(decision.eligible).toBe(false);
    expect(decision.status).toBe("skipped");
    expect(decision.reason).toBe("override-never");
  });

  it("always skips excluded domains and {argument} placeholder URLs", () => {
    const prefs = parsePreferences({ summarizationMode: "all" });

    const localDecision = evaluateSummarizationPolicy(makeItem({ url: "http://localhost:8000/app" }), prefs, {
      manualTrigger: true,
    });
    expect(localDecision.eligible).toBe(false);
    expect(localDecision.status).toBe("skipped");
    expect(localDecision.reason).toBe("excluded-domain");

    const placeholderDecision = evaluateSummarizationPolicy(
      makeItem({ url: "https://google.com/search?q={argument}" }),
      prefs,
      { manualTrigger: true },
    );
    expect(placeholderDecision.eligible).toBe(false);
    expect(placeholderDecision.status).toBe("skipped");
    expect(placeholderDecision.reason).toBe("placeholder-url");
  });

  it("handles stale refresh TTLs and content hash changes", () => {
    const now = Date.parse("2026-12-18T12:00:00.000Z");
    const prefs = parsePreferences({ summarizationMode: "all", autoRefreshStale: "7d" });

    const fresh = makeItem({
      contentHash: "hash-1",
      summary: {
        tldr: "Fresh brief",
        keyTakeaways: [],
        details: [],
        notableQuotes: [],
        actionItems: [],
        suggestedTags: [],
        style: "pensiv-brief",
        provider: "ollama",
        model: "llama3.2",
        summarizedAt: "2026-12-15T12:00:00.000Z",
        contentHash: "hash-1",
      },
    });
    expect(evaluateSummarizationPolicy(fresh, prefs, { nowMs: now }).eligible).toBe(false);
    expect(evaluateSummarizationPolicy(fresh, prefs, { nowMs: now }).reason).toBe("already-fresh");

    const stale = makeItem({
      contentHash: "hash-1",
      summary: {
        ...fresh.summary!,
        summarizedAt: "2026-12-01T12:00:00.000Z",
      },
    });
    const staleDecision = evaluateSummarizationPolicy(stale, prefs, { nowMs: now });
    expect(staleDecision.eligible).toBe(true);
    expect(staleDecision.reason).toBe("stale-refresh");

    const changed = makeItem({
      contentHash: "hash-2",
      summary: fresh.summary,
    });
    const changedDecision = evaluateSummarizationPolicy(changed, prefs, { nowMs: now });
    expect(changedDecision.eligible).toBe(true);
    expect(changedDecision.reason).toBe("content-changed");
  });

  it("selectBackgroundCandidates returns empty in manual mode and prioritizes pinned & new items", () => {
    const manualPrefs = parsePreferences({ summarizationMode: "manual" });
    const items = [
      makeItem({ id: "ql_1", autoSummarizeOverride: "always" }),
      makeItem({ id: "ql_2", pinned: true }),
    ];
    expect(selectBackgroundCandidates(items, manualPrefs)).toEqual([]);

    const allPrefs = parsePreferences({ summarizationMode: "all" });
    const selected = selectBackgroundCandidates(items, allPrefs);
    expect(selected.map((c) => c.item.id)).toEqual(["ql_2", "ql_1"]);
  });
});
