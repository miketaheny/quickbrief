import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseClipboardPrivacyOutput,
  readSafeClipboardText,
  resolveActiveTabOrClipboard,
} from "../src/lib/capture-sources";
import { parseImportContent } from "../src/lib/importers";
import {
  exportDigestToFolder,
  exportQuicklinkToFolder,
  filterItemsForDigest,
  renderDigestMarkdown,
  renderExportMarkdown,
  renderQuicklinkDetailMarkdown,
} from "../src/lib/markdown";
import { captureAndMaybeSummarize, refreshQuicklinkContent, runBackgroundSync } from "../src/lib/pipeline";
import { parsePreferences } from "../src/lib/preferences";
import { filterQuicklinks, QuicklinkStore } from "../src/lib/store";

const tempDirs: string[] = [];

function createTempDir(prefix = "quickbrief-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("QuicklinkStore CRUD, snapshots, and filtering", () => {
  it("supports CRUD, URL deduplication, snapshot separation, and tag/status filtering", () => {
    const store = new QuicklinkStore(createTempDir());
    const first = store.upsertQuicklink({
      title: "Raycast API",
      url: "https://developers.raycast.com/api-reference#top",
      tags: ["Dev", "Raycast"],
    });
    expect(first.created).toBe(true);
    expect(first.item.url).toBe("https://developers.raycast.com/api-reference");

    // Upserting same canonical URL merges tags instead of duplicating
    const second = store.upsertQuicklink({
      url: "https://developers.raycast.com/api-reference",
      tags: ["research"],
      pinned: true,
    });
    expect(second.created).toBe(false);
    expect(second.item.id).toBe(first.item.id);
    expect(second.item.tags).toEqual(["dev", "raycast", "research"]);
    expect(second.item.pinned).toBe(true);

    store.saveSnapshot(first.item.id, {
      url: first.item.url,
      finalUrl: first.item.url,
      text: "Full captured article content.",
      wordCount: 4,
      readingTimeMinutes: 1,
      truncated: false,
      captureMethod: "http-fetch",
      capturedAt: "2026-12-18T10:00:00.000Z",
      contentHash: "hash-a",
    });

    store.saveSummary(first.item.id, {
      tldr: "Official Raycast extension API docs.",
      keyTakeaways: ["Supports List, Detail, Form, AI, and LocalStorage."],
      details: [],
      notableQuotes: [],
      actionItems: [{ action: "Check BrowserExtension permission" }],
      suggestedTags: ["extensions"],
      style: "pensiv-brief",
      provider: "ollama",
      model: "llama3.2",
      summarizedAt: "2026-12-18T10:01:00.000Z",
      contentHash: "hash-a",
    });

    const loaded = store.getQuicklink(first.item.id)!;
    expect(loaded.status).toBe("summarized");
    expect(store.getSnapshot(first.item.id)?.text).toBe("Full captured article content.");
    expect(store.getAllTags()).toEqual(["dev", "raycast", "research"]);

    expect(filterQuicklinks(store.listQuicklinks(), { tag: "research", status: "summarized" })).toHaveLength(1);
    expect(filterQuicklinks(store.listQuicklinks(), { query: "extension api" })).toHaveLength(1);
    expect(filterQuicklinks(store.listQuicklinks(), { status: "failed" })).toHaveLength(0);

    expect(store.deleteQuicklink(first.item.id)).toBe(true);
    expect(store.listQuicklinks()).toHaveLength(0);
    expect(store.getSnapshot(first.item.id)).toBeUndefined();
  });
});

describe("Import parsers (Raycast JSON, TabsPlus JSON, CSV, HTML, plain text)", () => {
  it("parses Raycast Quicklink JSON including {argument} templates", () => {
    const raycastJson = JSON.stringify([
      { name: "GitHub Search", link: 'https://github.com/search?q={argument name="query"}' },
      { name: "Raycast Docs", link: "https://developers.raycast.com", tags: ["docs"] },
      { name: "Duplicate Docs", link: "https://developers.raycast.com/" },
    ]);

    const batch = parseImportContent(raycastJson, { fileNameHint: "quicklinks.json", bulkTags: ["imported"] });
    expect(batch.detectedFormat).toBe("raycast-json");
    expect(batch.candidates).toHaveLength(2);
    expect(batch.duplicatesRemoved).toBe(1);
    expect(batch.candidates[0].hasPlaceholders).toBe(true);
    expect(batch.candidates[1].tags).toEqual(["docs", "imported"]);
  });

  it("parses TabsPlus / nested Quick Links JSON, CSV, Bookmark HTML, and plain URLs", () => {
    const tabsPlus = JSON.stringify({
      quickLinks: [
        {
          folder: "Engineering",
          items: [{ title: "Vitest", url: "https://vitest.dev" }],
        },
      ],
    });
    const parsedNested = parseImportContent(tabsPlus);
    expect(parsedNested.candidates).toHaveLength(1);
    expect(parsedNested.candidates[0].tags).toContain("engineering");

    const csv = `title,url,tags,notes\n"Pensiv, Notes",https://pensiv.app,"ai, productivity","Great reference"\n`;
    const parsedCsv = parseImportContent(csv, { fileNameHint: "links.csv" });
    expect(parsedCsv.detectedFormat).toBe("csv");
    expect(parsedCsv.candidates[0]).toMatchObject({
      title: "Pensiv, Notes",
      url: "https://pensiv.app",
      tags: ["ai", "productivity"],
      notes: "Great reference",
    });

    const html = `<DL><DT><H3>Reading List</H3><DL><DT><A HREF="https://example.org/post" TAGS="ai,brief">Example Post</A></DL></DL>`;
    const parsedHtml = parseImportContent(html, { fileNameHint: "bookmarks.html" });
    expect(parsedHtml.detectedFormat).toBe("bookmark-html");
    expect(parsedHtml.candidates[0].tags).toEqual(["reading-list", "ai", "brief"]);

    const plain = `[MDN Docs](https://developer.mozilla.org)\nhttps://news.ycombinator.com\n`;
    const parsedPlain = parseImportContent(plain);
    expect(parsedPlain.detectedFormat).toBe("plain-text");
    expect(parsedPlain.candidates).toHaveLength(2);
    expect(parsedPlain.candidates[0].title).toBe("MDN Docs");
  });
});

describe("Markdown rendering, YAML frontmatter export, and Digest", () => {
  it("exports valid YAML frontmatter and generates filtered digests", () => {
    const store = new QuicklinkStore(createTempDir());
    const exportDir = createTempDir("quickbrief-export-");

    const { item } = store.upsertQuicklink({
      title: 'TypeScript 5.8: "Fast" Builds',
      url: "https://devblogs.microsoft.com/typescript/ts-5-8",
      tags: ["typescript", "research"],
    });
    store.saveSnapshot(item.id, {
      url: item.url,
      finalUrl: item.url,
      text: "TypeScript 5.8 improves incremental build performance significantly.",
      wordCount: 8,
      readingTimeMinutes: 1,
      truncated: false,
      captureMethod: "http-fetch",
      capturedAt: "2026-12-18T08:00:00.000Z",
      contentHash: "hash-ts",
    });
    const summarized = store.saveSummary(item.id, {
      tldr: "TypeScript 5.8 speeds up incremental builds.",
      keyTakeaways: ["Faster check mode for monorepos."],
      details: [{ title: "Performance", notes: "Cuts rebuild latency by 25%." }],
      notableQuotes: [],
      actionItems: [{ action: "Upgrade workspace compiler", owner: "Core Team" }],
      suggestedTags: ["compiler"],
      style: "technical",
      provider: "anthropic",
      model: "claude-3-5-sonnet-latest",
      summarizedAt: "2026-12-18T09:00:00.000Z",
      contentHash: "hash-ts",
    })!;

    const snapshot = store.getSnapshot(item.id);
    const briefDetail = renderQuicklinkDetailMarkdown(summarized, snapshot, false);
    const rawDetail = renderQuicklinkDetailMarkdown(summarized, snapshot, true);
    expect(briefDetail).toContain("## TL;DR");
    expect(rawDetail).toContain("Raw Captured Text");
    expect(rawDetail).toContain("incremental build performance");

    const exportedContent = renderExportMarkdown(summarized, snapshot);
    expect(exportedContent.startsWith("---\n")).toBe(true);
    expect(exportedContent).toContain('title: "TypeScript 5.8: \\"Fast\\" Builds"');
    expect(exportedContent).toContain('provider: "anthropic"');
    expect(exportedContent).toContain("## Action Items & Next Steps");

    const exportedPath = exportQuicklinkToFolder(summarized, exportDir, snapshot);
    expect(fs.existsSync(exportedPath)).toBe(true);

    const nowMs = Date.parse("2026-12-18T12:00:00.000Z");
    const digestItems = filterItemsForDigest([summarized], "today", "typescript", nowMs);
    expect(digestItems).toHaveLength(1);
    expect(filterItemsForDigest([summarized], "today", "other-tag", nowMs)).toHaveLength(0);

    const digestMd = renderDigestMarkdown(digestItems, { window: "today", tagFilter: "typescript" });
    expect(digestMd).toContain("## Action Items Across Links");
    expect(digestMd).toContain("Upgrade workspace compiler");

    const digestPath = exportDigestToFolder(digestItems, exportDir, { window: "today", tagFilter: "typescript" });
    expect(fs.existsSync(digestPath)).toBe(true);
  });
});

describe("End-to-end pipeline & active capture sources", () => {
  it("captures, auto-summarizes in by-tag mode, attaches auto-tags, preserves summary on refresh, and respects manual mode in background sync", async () => {
    const store = new QuicklinkStore(createTempDir());
    const prefs = parsePreferences({
      summarizationMode: "by-tag",
      autoSummarizeTags: "research",
      aiProvider: "ollama",
      autoTagFromSummary: true,
    });

    const mockHtmlFetch: typeof fetch = async () =>
      new Response("<article><h1>Edge Caching</h1><p>Edge caching cuts tail latency by 60 percent globally.</p></article>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    const mockAiFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              tldr: "Edge caching reduces global tail latency by 60%.",
              keyTakeaways: ["Cache static and semi-static responses near users."],
              details: [],
              notableQuotes: [],
              actionItems: [],
              suggestedTags: ["caching", "performance"],
            }),
          },
        }),
        { status: 200 },
      );

    // 1. Matching tag triggers immediate capture + AI summary + auto-tag merge
    const captured = await captureAndMaybeSummarize(
      store,
      { url: "https://example.com/edge-caching", tags: ["Research"] },
      prefs,
      {
        fetchImpl: mockAiFetch,
        fetchPageOptions: { fetchImpl: mockHtmlFetch, lookupImpl: async () => [{ address: "93.184.216.34" }] },
      },
    );
    expect(captured.summarized).toBe(true);
    expect(captured.item.status).toBe("summarized");
    expect(captured.item.tags).toEqual(["research", "caching", "performance"]);

    // 2. Refreshing content updates snapshot without discarding existing summary
    const refreshed = await refreshQuicklinkContent(store, captured.item.id, prefs, {
      browserPageText: "Updated rendered article body with new benchmark data.",
    });
    expect(refreshed.ok).toBe(true);
    expect(refreshed.item.summary?.tldr).toBe("Edge caching reduces global tail latency by 60%.");
    expect(store.getSnapshot(captured.item.id)?.text).toContain("new benchmark data");

    // 3. Background sync does nothing in manual mode
    const manualSync = await runBackgroundSync(
      store,
      parsePreferences({ summarizationMode: "manual", aiProvider: "ollama" }),
      { fetchImpl: mockAiFetch, rateLimitDelayMs: 0 },
    );
    expect(manualSync.metadata.processedCount).toBe(0);
    expect(manualSync.results).toHaveLength(0);

    // 4. Background sync picks up changed content in by-tag mode
    const autoSync = await runBackgroundSync(store, prefs, {
      fetchImpl: mockAiFetch,
      fetchPageOptions: { fetchImpl: mockHtmlFetch, lookupImpl: async () => [{ address: "93.184.216.34" }] },
      rateLimitDelayMs: 0,
    });
    expect(autoSync.metadata.processedCount).toBe(1);
    expect(autoSync.metadata.succeededCount).toBe(1);
  });

  it("prefers browser extension active tab and refuses private password-manager clipboard entries", async () => {
    const tabResult = await resolveActiveTabOrClipboard(
      {
        frontmostBundleId: async () => "com.google.Chrome",
        appleScriptTab: async () => ({ url: "https://example.com/app", title: "App" }),
        browserTabs: async () => [{ id: 7, url: "https://example.com/app#section", title: "App", active: true }],
        browserContent: async () => "# Authenticated Page\nRendered body content.",
      },
      { preferBrowserExtension: true },
    );
    expect(tabResult).toEqual({
      source: "browser-extension",
      url: "https://example.com/app",
      title: "App",
      pageText: "# Authenticated Page\nRendered body content.",
    });

    expect(parseClipboardPrivacyOutput("private 42")).toEqual({ isPrivate: true, changeCount: 42 });
    const hidden = await readSafeClipboardText(
      async () => ({ isPrivate: true, changeCount: 42 }),
      async () => "https://secret-password-reset.example.com",
    );
    expect(hidden).toBeUndefined();
  });
});
