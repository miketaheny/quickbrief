import { DEFAULT_PROVIDER_BASE_URLS, DEFAULT_PROVIDER_MODELS } from "./preferences";
import type { PromptParts } from "./prompts";
import type { AiProviderId, QuickBriefPreferences } from "./types";

export interface ProviderDeps {
  fetchImpl?: typeof fetch;
  raycastAsk?: (prompt: string) => Promise<string>;
  timeoutMs?: number;
}

export interface ProviderGenerationResult {
  text: string;
  provider: AiProviderId;
  model: string;
}

const DEFAULT_AI_TIMEOUT_MS = 60_000;

function withAbortTimeout(timeoutMs: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("AI request timed out.")), timeoutMs);
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}

function readErrorMessage(status: number, bodyText: string, providerName: string): string {
  let detail = "";
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === "string") detail = parsed.error;
    else if (parsed.error?.message) detail = parsed.error.message;
    else if (parsed.message) detail = parsed.message;
  } catch {
    detail = bodyText.slice(0, 220).trim();
  }

  if (status === 401 || status === 403) {
    return `${providerName} rejected the API key (HTTP ${status}). Check your QuickBrief preferences.`;
  }
  if (status === 429) {
    return `${providerName} rate limit exceeded (HTTP 429). Try again shortly.`;
  }
  return detail
    ? `${providerName} error (HTTP ${status}): ${detail}`
    : `${providerName} request failed (HTTP ${status}).`;
}

function extractOpenAiContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object") {
        const record = part as { type?: string; text?: string };
        if ((record.type === undefined || record.type === "text") && typeof record.text === "string") {
          return record.text;
        }
      }
      return "";
    })
    .join("");
}

async function callOpenAi(
  prompt: PromptParts,
  prefs: QuickBriefPreferences,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  expectJson: boolean,
): Promise<ProviderGenerationResult> {
  const baseUrl = (prefs.customBaseUrl || DEFAULT_PROVIDER_BASE_URLS.openai!).replace(/\/+$/, "");
  const model = prefs.aiModel || DEFAULT_PROVIDER_MODELS.openai;
  const isCustomLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(baseUrl);

  if (!prefs.apiKey && !isCustomLocal) {
    throw new Error("OpenAI API key is not configured. Add it in QuickBrief Extension Preferences.");
  }

  const endpoint = `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (prefs.apiKey) {
    headers.Authorization = `Bearer ${prefs.apiKey}`;
  }

  const makePayload = (includeResponseFormat: boolean) => {
    const payload: Record<string, unknown> = {
      model,
      temperature: 0.2,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
    };
    if (includeResponseFormat) {
      payload.response_format = { type: "json_object" };
    }
    return payload;
  };

  const runOnce = async (includeResponseFormat: boolean) => {
    const { signal, clear } = withAbortTimeout(timeoutMs);
    try {
      return await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(makePayload(includeResponseFormat)),
        signal,
      });
    } finally {
      clear();
    }
  };

  let response = await runOnce(expectJson);
  let bodyText = await response.text();

  // Mirror Pensiv's single retry when an OpenAI-compatible server rejects `response_format`.
  if (response.status === 400 && expectJson && /response_format/i.test(bodyText)) {
    response = await runOnce(false);
    bodyText = await response.text();
  }

  if (!response.ok) {
    throw new Error(readErrorMessage(response.status, bodyText, "OpenAI"));
  }

  const json = JSON.parse(bodyText) as {
    choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
  };
  const choice = json.choices?.[0];
  if (choice?.finish_reason === "content_filter") {
    throw new Error("OpenAI filtered the response for this content.");
  }
  const text = extractOpenAiContent(choice?.message?.content).trim();
  if (!text) {
    throw new Error("OpenAI returned an empty response.");
  }
  return { text, provider: "openai", model };
}

async function callAnthropic(
  prompt: PromptParts,
  prefs: QuickBriefPreferences,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ProviderGenerationResult> {
  if (!prefs.apiKey) {
    throw new Error("Anthropic API key is not configured. Add it in QuickBrief Extension Preferences.");
  }
  const baseUrl = (prefs.customBaseUrl || DEFAULT_PROVIDER_BASE_URLS.anthropic!).replace(/\/+$/, "");
  const model = prefs.aiModel || DEFAULT_PROVIDER_MODELS.anthropic;
  const endpoint = `${baseUrl}/v1/messages`;

  const { signal, clear } = withAbortTimeout(timeoutMs);
  let response: Response;
  let bodyText: string;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": prefs.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature: 0.2,
        system: prompt.system,
        messages: [{ role: "user", content: prompt.user }],
      }),
      signal,
    });
    bodyText = await response.text();
  } finally {
    clear();
  }

  if (!response.ok) {
    throw new Error(readErrorMessage(response.status, bodyText, "Anthropic"));
  }

  const json = JSON.parse(bodyText) as {
    stop_reason?: string;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (json.stop_reason === "refusal") {
    throw new Error("Anthropic declined to summarize this content.");
  }
  // Extract all `text` blocks (skipping thinking blocks, mirroring Pensiv's `_anthropic_text`).
  const text = (json.content ?? [])
    .filter((block) => (!block.type || block.type === "text") && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("")
    .trim();
  if (!text) {
    throw new Error("Anthropic returned an empty response.");
  }
  return { text, provider: "anthropic", model };
}

async function callGemini(
  prompt: PromptParts,
  prefs: QuickBriefPreferences,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  expectJson: boolean,
): Promise<ProviderGenerationResult> {
  if (!prefs.apiKey) {
    throw new Error("Google Gemini API key is not configured. Add it in QuickBrief Extension Preferences.");
  }
  const baseUrl = (prefs.customBaseUrl || DEFAULT_PROVIDER_BASE_URLS.gemini!).replace(/\/+$/, "");
  const model = prefs.aiModel || DEFAULT_PROVIDER_MODELS.gemini;
  const encodedModel = encodeURIComponent(model);
  const endpoint = `${baseUrl}/v1beta/models/${encodedModel}:generateContent`;

  const generationConfig: Record<string, unknown> = {
    temperature: 0.2,
  };
  if (expectJson) {
    generationConfig.responseMimeType = "application/json";
  }

  const { signal, clear } = withAbortTimeout(timeoutMs);
  let response: Response;
  let bodyText: string;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": prefs.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: prompt.system }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: prompt.user }],
          },
        ],
        generationConfig,
      }),
      signal,
    });
    bodyText = await response.text();
  } finally {
    clear();
  }

  if (!response.ok) {
    throw new Error(readErrorMessage(response.status, bodyText, "Google Gemini"));
  }

  const json = JSON.parse(bodyText) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = (json.candidates?.[0]?.content?.parts ?? [])
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
  if (!text) {
    throw new Error("Google Gemini returned an empty response.");
  }
  return { text, provider: "gemini", model };
}

async function callOllama(
  prompt: PromptParts,
  prefs: QuickBriefPreferences,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  expectJson: boolean,
): Promise<ProviderGenerationResult> {
  const baseUrl = (prefs.customBaseUrl || DEFAULT_PROVIDER_BASE_URLS.ollama!).replace(/\/+$/, "");
  const model = prefs.aiModel || DEFAULT_PROVIDER_MODELS.ollama;
  const endpoint = `${baseUrl}/api/chat`;

  const payload: Record<string, unknown> = {
    model,
    stream: false,
    options: {
      temperature: 0.2,
      num_ctx: 16384,
    },
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
  };
  if (expectJson) {
    payload.format = "json";
  }

  const { signal, clear } = withAbortTimeout(timeoutMs);
  let response: Response;
  let bodyText: string;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    bodyText = await response.text();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not reach Ollama at ${baseUrl} (${detail}). Ensure Ollama is running.`);
  } finally {
    clear();
  }

  if (!response.ok) {
    throw new Error(readErrorMessage(response.status, bodyText, "Ollama"));
  }

  const json = JSON.parse(bodyText) as { message?: { content?: string }; response?: string };
  const text = String(json.message?.content ?? json.response ?? "").trim();
  if (!text) {
    throw new Error("Ollama returned an empty response.");
  }
  return { text, provider: "ollama", model };
}

/**
 * Generate raw AI text using ONLY the explicitly configured provider.
 * Never falls back silently to a different provider.
 */
export async function generateWithProvider(
  prompt: PromptParts,
  prefs: QuickBriefPreferences,
  deps: ProviderDeps = {},
  options: { expectJson?: boolean } = {},
): Promise<ProviderGenerationResult> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  const expectJson = options.expectJson !== false;

  switch (prefs.aiProvider) {
    case "raycast-ai": {
      if (!deps.raycastAsk) {
        throw new Error(
          "Raycast AI is not available in this environment. Enable Raycast Pro AI or switch AI Provider in QuickBrief Preferences.",
        );
      }
      const combinedPrompt = `${prompt.system}\n\n${prompt.user}`;
      const text = (await deps.raycastAsk(combinedPrompt)).trim();
      if (!text) {
        throw new Error("Raycast AI returned an empty response.");
      }
      return { text, provider: "raycast-ai", model: prefs.aiModel || "raycast-ai" };
    }
    case "openai":
      return callOpenAi(prompt, prefs, fetchImpl, timeoutMs, expectJson);
    case "anthropic":
      return callAnthropic(prompt, prefs, fetchImpl, timeoutMs);
    case "gemini":
      return callGemini(prompt, prefs, fetchImpl, timeoutMs, expectJson);
    case "ollama":
      return callOllama(prompt, prefs, fetchImpl, timeoutMs, expectJson);
  }
}
