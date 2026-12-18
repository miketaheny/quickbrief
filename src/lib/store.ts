import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseTagList } from "./preferences";
import type {
  CapturedSnapshot,
  PerLinkAutoOverride,
  QuicklinkItem,
  QuicklinkSummary,
  SummarizationStatus,
} from "./types";
import { canonicalCompareKey, extractDomain, fallbackTitleFromUrl, normalizeUrl } from "./url-utils";

const INDEX_FILE = "quicklinks.json";
const SNAPSHOTS_DIR = "snapshots";

interface StoreFileData {
  version: 1;
  items: QuicklinkItem[];
}

export interface UpsertQuicklinkInput {
  title?: string;
  url: string;
  tags?: string[];
  notes?: string;
  pinned?: boolean;
  autoSummarizeOverride?: PerLinkAutoOverride;
  status?: SummarizationStatus;
  statusReason?: string;
}

export interface UpdateQuicklinkInput {
  title?: string;
  url?: string;
  tags?: string[];
  notes?: string;
  pinned?: boolean;
  autoSummarizeOverride?: PerLinkAutoOverride;
  status?: SummarizationStatus;
  statusReason?: string;
  lastError?: string | undefined;
}

export interface FilterQuicklinksOptions {
  query?: string;
  status?: SummarizationStatus | "all" | "pinned";
  tag?: string;
}

function writeFileAtomicSync(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`,
  );
  try {
    fs.writeFileSync(tempPath, content, "utf8");
    fs.renameSync(tempPath, targetPath);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors.
    }
    throw error;
  }
}

export class QuicklinkStore {
  readonly dataDir: string;
  private readonly indexPath: string;
  private readonly snapshotsDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.indexPath = path.join(dataDir, INDEX_FILE);
    this.snapshotsDir = path.join(dataDir, SNAPSHOTS_DIR);
  }

  private readData(): StoreFileData {
    try {
      if (!fs.existsSync(this.indexPath)) {
        return { version: 1, items: [] };
      }
      const raw = fs.readFileSync(this.indexPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreFileData>;
      if (!Array.isArray(parsed.items)) {
        return { version: 1, items: [] };
      }
      return { version: 1, items: parsed.items };
    } catch {
      return { version: 1, items: [] };
    }
  }

  private writeData(data: StoreFileData): void {
    writeFileAtomicSync(this.indexPath, JSON.stringify(data, null, 2) + "\n");
  }

  private snapshotPath(id: string): string {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
    return path.join(this.snapshotsDir, `${safeId}.json`);
  }

  listQuicklinks(): QuicklinkItem[] {
    const { items } = this.readData();
    return [...items].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt);
    });
  }

  getQuicklink(id: string): QuicklinkItem | undefined {
    return this.readData().items.find((item) => item.id === id);
  }

  findByUrl(rawUrl: string): QuicklinkItem | undefined {
    const targetKey = canonicalCompareKey(rawUrl);
    return this.readData().items.find((item) => canonicalCompareKey(item.url) === targetKey);
  }

  upsertQuicklink(input: UpsertQuicklinkInput): { item: QuicklinkItem; created: boolean } {
    const data = this.readData();
    const normalizedUrl = normalizeUrl(input.url);
    const compareKey = canonicalCompareKey(normalizedUrl);
    const now = new Date().toISOString();
    const existingIndex = data.items.findIndex((item) => canonicalCompareKey(item.url) === compareKey);

    if (existingIndex >= 0) {
      const existing = data.items[existingIndex];
      const mergedTags = parseTagList([...existing.tags, ...(input.tags ?? [])]);
      const updated: QuicklinkItem = {
        ...existing,
        title: input.title?.trim() || existing.title,
        url: normalizedUrl,
        domain: extractDomain(normalizedUrl),
        tags: mergedTags,
        notes: input.notes !== undefined ? input.notes.trim() || undefined : existing.notes,
        pinned: input.pinned !== undefined ? input.pinned : existing.pinned,
        autoSummarizeOverride: input.autoSummarizeOverride ?? existing.autoSummarizeOverride,
        status: input.status ?? existing.status,
        statusReason: input.statusReason ?? existing.statusReason,
        updatedAt: now,
      };
      data.items[existingIndex] = updated;
      this.writeData(data);
      return { item: updated, created: false };
    }

    const id = `ql_${crypto.randomBytes(6).toString("hex")}`;
    const item: QuicklinkItem = {
      id,
      title: input.title?.trim() || fallbackTitleFromUrl(normalizedUrl),
      url: normalizedUrl,
      domain: extractDomain(normalizedUrl),
      tags: parseTagList(input.tags ?? []),
      notes: input.notes?.trim() || undefined,
      pinned: Boolean(input.pinned),
      autoSummarizeOverride: input.autoSummarizeOverride ?? "inherit",
      status: input.status ?? "pending",
      statusReason: input.statusReason,
      createdAt: now,
      updatedAt: now,
    };
    data.items.unshift(item);
    this.writeData(data);
    return { item, created: true };
  }

  updateQuicklink(id: string, patch: UpdateQuicklinkInput): QuicklinkItem | undefined {
    const data = this.readData();
    const index = data.items.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const current = data.items[index];
    const nextUrl = patch.url ? normalizeUrl(patch.url) : current.url;
    const updated: QuicklinkItem = {
      ...current,
      title: patch.title !== undefined ? patch.title.trim() || current.title : current.title,
      url: nextUrl,
      domain: extractDomain(nextUrl),
      tags: patch.tags !== undefined ? parseTagList(patch.tags) : current.tags,
      notes: patch.notes !== undefined ? patch.notes.trim() || undefined : current.notes,
      pinned: patch.pinned !== undefined ? patch.pinned : current.pinned,
      autoSummarizeOverride: patch.autoSummarizeOverride ?? current.autoSummarizeOverride,
      status: patch.status ?? current.status,
      statusReason: patch.statusReason !== undefined ? patch.statusReason : current.statusReason,
      lastError: "lastError" in patch ? patch.lastError : current.lastError,
      updatedAt: new Date().toISOString(),
    };
    data.items[index] = updated;
    this.writeData(data);
    return updated;
  }

  deleteQuicklink(id: string): boolean {
    const data = this.readData();
    const nextItems = data.items.filter((item) => item.id !== id);
    if (nextItems.length === data.items.length) return false;
    data.items = nextItems;
    this.writeData(data);
    const snapFile = this.snapshotPath(id);
    try {
      if (fs.existsSync(snapFile)) fs.unlinkSync(snapFile);
    } catch {
      // Ignore snapshot cleanup failure.
    }
    return true;
  }

  /**
   * Save captured clean content snapshot for a Quicklink without discarding
   * any existing summary.
   */
  saveSnapshot(id: string, snapshot: Omit<CapturedSnapshot, "id">): QuicklinkItem | undefined {
    const data = this.readData();
    const index = data.items.findIndex((item) => item.id === id);
    if (index < 0) return undefined;

    const fullSnapshot: CapturedSnapshot = { ...snapshot, id };
    writeFileAtomicSync(this.snapshotPath(id), JSON.stringify(fullSnapshot, null, 2) + "\n");

    const current = data.items[index];
    const shouldUpgradeTitle =
      Boolean(snapshot.title) &&
      (!current.title || current.title === current.domain || current.title === fallbackTitleFromUrl(current.url));

    const updated: QuicklinkItem = {
      ...current,
      title: shouldUpgradeTitle && snapshot.title ? snapshot.title : current.title,
      capturedAt: snapshot.capturedAt,
      captureMethod: snapshot.captureMethod,
      contentHash: snapshot.contentHash,
      wordCount: snapshot.wordCount,
      readingTimeMinutes: snapshot.readingTimeMinutes,
      author: snapshot.author ?? current.author,
      publishedAt: snapshot.publishedAt ?? current.publishedAt,
      siteName: snapshot.siteName ?? current.siteName,
      canonicalUrl: snapshot.canonicalUrl ?? current.canonicalUrl,
      excerpt: snapshot.excerpt ?? current.excerpt,
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    };
    data.items[index] = updated;
    this.writeData(data);
    return updated;
  }

  getSnapshot(id: string): CapturedSnapshot | undefined {
    const file = this.snapshotPath(id);
    try {
      if (!fs.existsSync(file)) return undefined;
      return JSON.parse(fs.readFileSync(file, "utf8")) as CapturedSnapshot;
    } catch {
      return undefined;
    }
  }

  saveSummary(
    id: string,
    summary: QuicklinkSummary,
    options: { mergedTags?: string[] } = {},
  ): QuicklinkItem | undefined {
    const data = this.readData();
    const index = data.items.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const current = data.items[index];
    const updated: QuicklinkItem = {
      ...current,
      tags: options.mergedTags ? parseTagList(options.mergedTags) : current.tags,
      summary,
      status: "summarized",
      statusReason: undefined,
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    };
    data.items[index] = updated;
    this.writeData(data);
    return updated;
  }

  recordFailure(id: string, errorMessage: string, status: SummarizationStatus = "failed"): QuicklinkItem | undefined {
    return this.updateQuicklink(id, {
      status,
      statusReason: errorMessage,
      lastError: errorMessage,
    });
  }

  getAllTags(): string[] {
    const tagSet = new Set<string>();
    for (const item of this.readData().items) {
      for (const tag of item.tags) tagSet.add(tag);
    }
    return [...tagSet].sort((a, b) => a.localeCompare(b));
  }
}

export function filterQuicklinks(items: QuicklinkItem[], options: FilterQuicklinksOptions = {}): QuicklinkItem[] {
  const query = String(options.query ?? "")
    .trim()
    .toLowerCase();
  const status = options.status ?? "all";
  const tag = options.tag ? options.tag.trim().toLowerCase() : "";

  return items.filter((item) => {
    if (status === "pinned" && !item.pinned) return false;
    if (status !== "all" && status !== "pinned" && item.status !== status) return false;
    if (tag && !item.tags.some((t) => t.toLowerCase() === tag)) return false;
    if (!query) return true;

    const haystack = [
      item.title,
      item.url,
      item.domain,
      item.tags.join(" "),
      item.notes ?? "",
      item.summary?.tldr ?? "",
      ...(item.summary?.keyTakeaways ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}
