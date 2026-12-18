import { describe, expect, it } from "vitest";
import {
  extractReadableContent,
  fetchPageContent,
  normalizeBrowserCapturedContent,
} from "../src/lib/html-extractor";

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Designing Local-First AI Tools | Engineering Blog</title>
    <meta property="og:site_name" content="Engineering Blog" />
    <meta property="og:description" content="How to build fast, privacy-first AI summarization pipelines." />
    <meta name="author" content="Jane Doe" />
    <meta property="article:published_time" content="2026-11-12T09:00:00Z" />
    <link rel="canonical" href="https://blog.example.com/local-first-ai" />
    <style>.nav { display: flex; }</style>
    <script>console.log("should be stripped");</script>
  </head>
  <body>
    <header><nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav></header>
    <main>
      <article>
        <h1>Designing Local-First AI Tools</h1>
        <p>Local-first tools keep user data on the device while delivering instant search &amp; structured briefs.</p>
        <h2>Core Principles</h2>
        <ul>
          <li>Strip boilerplate navigation, scripts, and footer links before sending context.</li>
          <li>Never call cloud APIs unless the user explicitly opted in and configured credentials.</li>
        </ul>
        <blockquote>Fast feedback beats waiting on heavy remote pipelines.</blockquote>
        <pre><code>npm run build &amp;&amp; npm test</code></pre>
      </article>
    </main>
    <aside>Subscribe to our newsletter!</aside>
    <footer>Copyright 2026 Example Corp</footer>
  </body>
</html>`;

describe("HTML content extractor", () => {
  it("strips boilerplate, parses metadata, and produces structured Markdown text", () => {
    const result = extractReadableContent(SAMPLE_HTML, "https://blog.example.com/local-first-ai?ref=hn", 24000);

    expect(result.title).toBe("Designing Local-First AI Tools");
    expect(result.siteName).toBe("Engineering Blog");
    expect(result.description).toBe("How to build fast, privacy-first AI summarization pipelines.");
    expect(result.author).toBe("Jane Doe");
    expect(result.publishedAt).toBe("2026-11-12T09:00:00Z");
    expect(result.canonicalUrl).toBe("https://blog.example.com/local-first-ai");
    expect(result.truncated).toBe(false);
    expect(result.wordCount).toBeGreaterThan(20);
    expect(result.readingTimeMinutes).toBeGreaterThanOrEqual(1);

    expect(result.text).toContain("## Designing Local-First AI Tools");
    expect(result.text).toContain("instant search & structured briefs.");
    expect(result.text).toContain("- Strip boilerplate navigation");
    expect(result.text).toContain("> Fast feedback beats waiting");
    expect(result.text).toContain("npm run build && npm test");

    // Boilerplate must be excluded
    expect(result.text).not.toContain("should be stripped");
    expect(result.text).not.toContain("Subscribe to our newsletter");
    expect(result.text).not.toContain("Copyright 2026 Example Corp");
    expect(result.text).not.toContain("Pricing");
  });

  it("truncates cleanly at maxLength and sets truncated=true", () => {
    const bigBody = `<article>${Array.from({ length: 120 }, (_, i) => `<p>Paragraph ${i}: ${"word ".repeat(30)}</p>`).join("\n")}</article>`;
    const result = extractReadableContent(bigBody, "https://example.com/long", 1200);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(1200);
    expect(result.wordCount).toBeGreaterThan(3000);
    expect(result.readingTimeMinutes).toBeGreaterThan(10);
  });

  it("normalizes browser extension captured text", () => {
    const normalized = normalizeBrowserCapturedContent(
      "https://example.com/doc",
      "# Title\n\n\n\nThis is a rendered single-page app article with clean markdown text.",
      "Title | Site",
      5000,
    );
    expect(normalized.text).not.toContain("\n\n\n");
    expect(normalized.wordCount).toBeGreaterThan(8);
    expect(normalized.contentHash).toHaveLength(24);
  });
});

describe("Safe HTTP page fetcher", () => {
  const publicLookup = async () => [{ address: "93.184.216.34" }];

  it("fetches HTML across redirects and returns extracted content", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async (input) => {
      calls += 1;
      const url = String(input);
      if (url === "https://example.com/short") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://blog.example.com/local-first-ai" },
        });
      }
      return new Response(SAMPLE_HTML, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    };

    const res = await fetchPageContent("https://example.com/short", {
      fetchImpl: mockFetch,
      lookupImpl: publicLookup,
      excludedDomains: ["localhost"],
    });

    expect(calls).toBe(2);
    expect(res.ok).toBe(true);
    expect(res.finalUrl).toBe("https://blog.example.com/local-first-ai");
    expect(res.content?.title).toBe("Designing Local-First AI Tools");
    expect(res.content?.contentHash).toHaveLength(24);
  });

  it("rejects non-HTML binary files before any AI call", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });

    const res = await fetchPageContent("https://example.com/whitepaper.pdf", {
      fetchImpl: mockFetch,
      lookupImpl: publicLookup,
    });

    expect(res.ok).toBe(false);
    expect(res.skippedReason).toBe("non-html");
    expect(res.error).toContain("application/pdf");
  });

  it("refuses excluded domains, loopback IPs, and unresolved placeholder URLs without fetching", async () => {
    let fetched = false;
    const mockFetch: typeof fetch = async () => {
      fetched = true;
      return new Response("ok");
    };

    const excluded = await fetchPageContent("https://secret.local/notes", {
      fetchImpl: mockFetch,
      lookupImpl: publicLookup,
      excludedDomains: ["*.local"],
    });
    expect(excluded.ok).toBe(false);
    expect(excluded.skippedReason).toBe("excluded-domain");

    const loopbackDns = await fetchPageContent("https://rebind.example.com/x", {
      fetchImpl: mockFetch,
      lookupImpl: async () => [{ address: "127.0.0.1" }],
    });
    expect(loopbackDns.ok).toBe(false);
    expect(loopbackDns.skippedReason).toBe("excluded-domain");

    const placeholder = await fetchPageContent("https://example.com/search?q={argument}", {
      fetchImpl: mockFetch,
      lookupImpl: publicLookup,
    });
    expect(placeholder.ok).toBe(false);
    expect(placeholder.skippedReason).toBe("placeholder-url");

    expect(fetched).toBe(false);
  });

  it("returns actionable messages for HTTP 401/403 and 404", async () => {
    const res403 = await fetchPageContent("https://example.com/member", {
      fetchImpl: async () => new Response("Forbidden", { status: 403 }),
      lookupImpl: publicLookup,
    });
    expect(res403.ok).toBe(false);
    expect(res403.error).toContain("Raycast Browser Extension");

    const res404 = await fetchPageContent("https://example.com/missing", {
      fetchImpl: async () => new Response("Not Found", { status: 404 }),
      lookupImpl: publicLookup,
    });
    expect(res404.ok).toBe(false);
    expect(res404.error).toContain("404");
  });
});
