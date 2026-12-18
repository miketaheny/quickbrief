# QuickBrief — Raycast Extension

Capture web content for Raycast Quicklinks and turn them into clean, structured Pensiv-style AI briefs—automatically for all links, selectively by tag, or manually on demand.

## Features

- **Flexible Summarization Modes**
  - **All quicklinks automatically** (`all`)
  - **By tag** (`by-tag`, case-insensitive matching against your configured Auto-Summarize Tags)
  - **Manual only** (`manual`, background sync stays paused)
  - Per-link override (`Follow Global Mode`, `Always Auto-Summarize`, `Never Auto-Summarize`)
- **Pensiv-Inspired AI Briefs**
  - Structured sections: **TL;DR**, **Key Takeaways**, **Details & Themes**, **Notable Quotes & Figures**, **Action Items & Next Steps**, plus optional **AI-Suggested Tags**.
  - Six summary styles: *Structured Brief (Pensiv-style)*, *Concise*, *Detailed Deep Dive*, *Action-Oriented*, *Technical*, and *Custom Prompt Template*.
  - Resilient parsing that strips reasoning blocks (`<think>…</think>`) and gracefully falls back to Markdown parsing if a model returns prose instead of JSON.
- **Multi-Provider AI Support**
  - **Raycast AI** (`@raycast/api` `AI.ask`)
  - **OpenAI** (or OpenAI-compatible custom endpoints)
  - **Anthropic Claude**
  - **Google Gemini**
  - **Local Ollama** (privacy-first local summarization, default `http://127.0.0.1:11434`)
- **Privacy & Capture Safeguards**
  - Prefers Raycast Browser Extension rendered DOM capture for authenticated/SPA pages, falling back to safe HTTP fetch with redirect, timeout, size, and non-HTML guards.
  - Excludes `localhost`, `127.0.0.1`, `*.local` (and custom domain/URL patterns) from both capture and AI calls.
  - Detects Raycast `{argument}` placeholder URLs cleanly: skips automatic capture and prompts for placeholder values when opening in the browser.
  - Ignores concealed, transient, or auto-generated macOS pasteboard entries (password managers).

## Commands

| Command | Mode | Description |
| --- | --- | --- |
| **Browse Quicklinks** | View | Searchable split view with status/tag dropdown filtering, AI brief & raw captured text toggle, re-summarize with style override, refresh content, edit tags/overrides, batch summarize, copy, Markdown export, and Raycast Quicklink deeplink creation. |
| **Capture Quicklink** | View | Form pre-filled from the active browser tab or clipboard URL with tag picker, inline new tags, notes, per-link override, and optional Raycast Quicklink creation. |
| **Quick Capture Active Tab** | No-view | One-keystroke capture of the active browser tab (with clipboard fallback), default capture tags, immediate auto-summarization when eligible, and crisp HUD feedback. |
| **Import Quicklinks** | View | Import from Raycast Quicklink JSON, TabsPlus/browser Quick Links JSON, generic JSON, CSV, Bookmark HTML, or plain URL lists with bulk tagging and pre-import preview. |
| **Sync & Summarize Background** | No-view (`1h`) | Background processor for eligible pending/stale Quicklinks respecting concurrency bounds, rate limits, stale refresh TTL, and privacy exclusions. No-op in `manual` mode. |
| **Quicklink Digest** | View | Daily, weekly, monthly, or all-time Markdown digest filterable by tag, with aggregated action items, optional AI executive synthesis, and 1-click copy or Markdown export. |

## Load in Raycast

1. Install dependencies and build:
   ```bash
   npm install
   npm run build
   ```
2. In Raycast, run **Import Extension** and select `/Users/taheny/vault/quickbrief` (or run `npm run dev` for live development).
3. Open **QuickBrief → Extension Preferences** to choose your **Summarization Mode**, **AI Provider**, **Summary Style**, and optional **Markdown Export Folder**.

## Development & Verification

```bash
npm run typecheck   # TypeScript strict check
npm run lint        # Raycast ESLint + manifest check
npm test            # Vitest unit test suite
npm run build       # Production Raycast bundle
```
