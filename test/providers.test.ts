import { describe, expect, it } from "vitest";
import { parsePreferences } from "../src/lib/preferences";
import type { PromptParts } from "../src/lib/prompts";
import { generateWithProvider } from "../src/lib/providers";

const SAMPLE_PROMPT: PromptParts = {
  system: "You are QuickBrief.",
  user: "Summarize this page.",
  style: "pensiv-brief",
};

describe("AI provider adapters (mocked fetch — zero external network)", () => {
  it("calls Raycast AI adapter when selected", async () => {
    let seenPrompt = "";
    const prefs = parsePreferences({ aiProvider: "raycast-ai" });
    const res = await generateWithProvider(SAMPLE_PROMPT, prefs, {
      raycastAsk: async (prompt) => {
        seenPrompt = prompt;
        return '{"tldr":"ok"}';
      },
    });
    expect(res.provider).toBe("raycast-ai");
    expect(res.text).toBe('{"tldr":"ok"}');
    expect(seenPrompt).toContain("You are QuickBrief.");
    expect(seenPrompt).toContain("Summarize this page.");
  });

  it("builds OpenAI request and retries once without response_format if HTTP 400 rejects it", async () => {
    const requests: Array<{ url: string; headers: HeadersInit | undefined; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url: String(input), headers: init?.headers, body: parsedBody });
      if (requests.length === 1) {
        return new Response(JSON.stringify({ error: { message: "response_format is not supported" } }), {
          status: 400,
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: '{"tldr":"Retried ok"}' } }],
        }),
        { status: 200 },
      );
    };

    const prefs = parsePreferences({
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      apiKey: "sk-test-123",
      customBaseUrl: "https://custom.openai.example/v1/",
    });

    const res = await generateWithProvider(SAMPLE_PROMPT, prefs, { fetchImpl: mockFetch });
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toBe("https://custom.openai.example/v1/chat/completions");
    expect((requests[0].headers as Record<string, string>).Authorization).toBe("Bearer sk-test-123");
    expect(requests[0].body.response_format).toEqual({ type: "json_object" });
    expect(requests[1].body.response_format).toBeUndefined();
    expect(res.text).toBe('{"tldr":"Retried ok"}');
  });

  it("builds Anthropic Messages request and ignores thinking blocks", async () => {
    let capturedHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      expect(String(input)).toBe("https://api.anthropic.com/v1/messages");
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          stop_reason: "end_turn",
          content: [
            { type: "thinking", text: "private chain of thought" },
            { type: "text", text: '{"tldr":"Claude summary"}' },
          ],
        }),
        { status: 200 },
      );
    };

    const prefs = parsePreferences({
      aiProvider: "anthropic",
      apiKey: "sk-ant-test",
    });

    const res = await generateWithProvider(SAMPLE_PROMPT, prefs, { fetchImpl: mockFetch });
    expect(capturedHeaders["x-api-key"]).toBe("sk-ant-test");
    expect(capturedHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(res.text).toBe('{"tldr":"Claude summary"}');
  });

  it("builds Google Gemini request using x-goog-api-key header (not URL query string)", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"tldr":"Gemini summary"}' }] } }],
        }),
        { status: 200 },
      );
    };

    const prefs = parsePreferences({
      aiProvider: "gemini",
      aiModel: "gemini-2.5-flash",
      apiKey: "AIza-test-key",
    });

    const res = await generateWithProvider(SAMPLE_PROMPT, prefs, { fetchImpl: mockFetch });
    expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    expect(capturedUrl).not.toContain("AIza-test-key");
    expect(capturedHeaders["x-goog-api-key"]).toBe("AIza-test-key");
    expect(res.text).toBe('{"tldr":"Gemini summary"}');
  });

  it("builds local Ollama /api/chat request with default localhost endpoint and no API key", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          message: { role: "assistant", content: '{"tldr":"Local Ollama brief"}' },
        }),
        { status: 200 },
      );
    };

    const prefs = parsePreferences({
      aiProvider: "ollama",
      aiModel: "llama3.2",
    });

    const res = await generateWithProvider(SAMPLE_PROMPT, prefs, { fetchImpl: mockFetch });
    expect(capturedUrl).toBe("http://127.0.0.1:11434/api/chat");
    expect(capturedBody.stream).toBe(false);
    expect(capturedBody.format).toBe("json");
    expect(res.text).toBe('{"tldr":"Local Ollama brief"}');
  });

  it("refuses unconfigured cloud providers and surfaces clear auth/rate-limit errors", async () => {
    await expect(
      generateWithProvider(SAMPLE_PROMPT, parsePreferences({ aiProvider: "openai", apiKey: "" })),
    ).rejects.toThrow(/API key is not configured/i);

    await expect(
      generateWithProvider(SAMPLE_PROMPT, parsePreferences({ aiProvider: "anthropic", apiKey: "" })),
    ).rejects.toThrow(/API key is not configured/i);

    await expect(
      generateWithProvider(
        SAMPLE_PROMPT,
        parsePreferences({ aiProvider: "gemini", apiKey: "bad" }),
        {
          fetchImpl: async () => new Response('{"error":{"message":"API key invalid"}}', { status: 401 }),
        },
      ),
    ).rejects.toThrow(/rejected the API key/i);

    await expect(
      generateWithProvider(
        SAMPLE_PROMPT,
        parsePreferences({ aiProvider: "openai", apiKey: "sk-123" }),
        {
          fetchImpl: async () => new Response("Too Many Requests", { status: 429 }),
        },
      ),
    ).rejects.toThrow(/rate limit/i);
  });
});
