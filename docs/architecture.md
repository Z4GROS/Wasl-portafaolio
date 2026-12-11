# Architecture

This document describes the actual architecture of Wasl: the components, the data flow, and how they interact. It is based on the real implementation, not on assumptions.

## Overview

Wasl is a single Node.js process (CommonJS) that combines:

- An **Express** HTTP server (REST routes, authentication, admin API, video API).
- A **Socket.IO** server (real-time audio ingest and translation delivery).
- An **in-process worker** (asynchronous video subtitle jobs).

The frontend is split into three surfaces:

1. **Operator dashboard** — a server-rendered page (`views/index.html`) with vanilla JavaScript (`public/app.js`, `public/audio-processor.js`, `public/ui.js`). Captures the microphone and streams audio.
2. **Public display** — a static page (`public/display_io.html` + `public/display_io.js`). Joins a room by mosque slug and renders the subtitle feed.
3. **Admin panel** — a React single-page app (`client/`) built with Vite and served under `/admin`.

## Component map

```
src/
├── ai/            Claude client, translation, verification, fallback
├── auth/          RBAC middleware and permission registry
├── config/        env validation, Deepgram config, languages, detection thresholds
├── db/            pool, migrations, history, slug generation
├── domain/        Arabic normalisation, lexical gate, fuzzy alignment,
│                  Qur'an index, hadith index
├── http/          Express route modules (auth, admin, videos)
├── lib/           redis, circuit breakers, metrics, logger, instrumentation,
│                  latency, ai-usage, async helpers, audio reorder, index cache
├── pipeline/      the live sermon pipeline (processor, buffer, segmenter,
│                  reorder, speculative translator, pending queue)
├── sockets/       Socket.IO gateway and stream lifecycle
└── video/         video pipeline (worker, transcribe, chunk, translate-batch,
                   build-ass, burn, storage, serve)
```

## Data flow — live streaming

The flow below is the "happy path"; error paths are described in the reliability sections.

### 1. Audio capture

- The operator's browser requests the microphone (`getUserMedia`).
- An `AudioWorklet` runs on a dedicated audio thread and accumulates raw `Float32` samples into blocks.
- The main thread downsamples those blocks to 16 kHz and converts them to 16-bit little-endian PCM (the format Deepgram expects).
- Each block is sent over Socket.IO with a monotonically increasing sequence number and a timestamp, using **volatile** messages (dropped rather than delayed if the channel saturates).
- A circular buffer keeps the last ~64 chunks in case the server requests a resend.

### 2. Audio ingest and ordering

- The Socket.IO gateway receives `audio-chunk` events.
- An **AudioReorder** component checks the sequence numbers. Chunks are forwarded to Deepgram immediately while they are contiguous (no added latency in the normal case).
- If a gap is detected, it asks the browser to resend the missing range and holds later chunks until the gap is filled. If the resend never arrives, it gives up after a short timeout and skips the gap, bounding worst-case latency.

### 3. Speech recognition (Deepgram)

- The server opens a streaming WebSocket to Deepgram (`nova-3`, linear16, 16 kHz) and forwards the ordered PCM.
- Deepgram emits **interim** (`is_final: false`) and **final** (`is_final: true`) results, with word-level timing and confidence.
- If no final arrives for 15 seconds (a speaker who never pauses), the server sends a `Finalize` message to force a finalisation.

### 4. Context management

- Final transcripts are pushed into a **ContextBuffer**, which accumulates them and flushes a coherent segment only on:
  - a silence debounce (default ~1.8 s), or
  - a maximum length (default 400 characters), or
  - an explicit end-of-utterance signal from Deepgram, or
  - an explicit stop.
- The buffer also averages the confidence of the joined fragments, so the pipeline can apply a confidence threshold to the whole segment rather than to each fragment in isolation.

An optional **CommitSegmenter** can commit the *stable prefix* of interim results (words that stopped changing) before the final arrives, reducing perceived latency.

### 5. Citation detection and translation

Each segment is handled by a **SermonProcessor** (one instance per active stream). It:

1. Classifies the segment — is it a citation (Qur'an verse / hadith) or plain speech?
2. Emits the result to the room as ordered `translation` events.

Citation detection is **retrieval-first**:

- A deterministic **lexical gate** searches for a contiguous, word-for-word match in the normalised Qur'an text.
- If no exact match, a **fuzzy** stage (MiniSearch + Levenshtein-based word alignment) proposes candidates.
- A **fail-closed** Claude verifier confirms whether the candidate is genuinely being recited (not paraphrased). If it fails or times out, the citation is **not** shown.
- Confirmed citations are emitted as canonical verses with an official translation fetched from an external API.

Plain segments are translated by Claude to all configured target languages in parallel, through a **layered fallback** (retry → speculative cache → deferred queue → "down" mode).

### 6. Delivery

- Translation results are emitted to the Socket.IO room `mosque:<slug>`.
- A **SegmentReorder** computes segments with limited concurrency but emits them in **strict sequence order**, so a slow segment delays (but never reorders) the feed.
- Public displays joined to that room filter events by the language the viewer selected and render the feed.

## Data flow — video subtitles

1. **Upload** — an authorised user uploads a video (multipart, stored to a temporary file on disk). A row is created in the `video_jobs` table with status `en_cola` (queued).
2. **Claim** — an in-process worker polls the queue and atomically claims the next job with `FOR UPDATE SKIP LOCKED` (safe across instances).
3. **Extract audio** — `ffmpeg` converts the video to a 16 kHz mono WAV.
4. **Transcribe** — Deepgram's prerecorded API returns utterances with word-level timings.
5. **Chunk** — utterances are flattened and cut into timed subtitle cues (duration, punctuation, and word-count rules).
6. **Translate** — cues are translated in batches (with context overlap) by Claude; per-cue fallback on batch failure.
7. **Persist** — cues are saved to the `cues` table; the video is served with HTTP range support for the player.
8. **Burn (optional)** — a child job builds an `.ass` subtitle file and burns it into an MP4 with `ffmpeg` (libass), then stores the result.

## Components and responsibilities

| Component | Responsibility |
| --- | --- |
| Socket.IO gateway | Accepts connections, shares the Express session, manages rooms, owns the stream lifecycle (start/stop/disconnect). |
| AudioReorder | Keeps audio chunks in order; detects gaps; requests resends; bounds give-up latency. |
| ContextBuffer | Accumulates final transcripts; emits coherent segments on silence/length/end-of-utterance. |
| CommitSegmenter | Commits stable prefixes of interim results before the final (opt-in). |
| SermonProcessor | Per-stream stateful processor: classification, translation, citation handling, ordered emission. |
| SpeculativeTranslator | Translates partials on a debounce; caches provisional translations for the fallback. |
| SegmentReorder | Limited-concurrency compute with strict ordered emission. |
| TranslationFallback / PendingTranslations | Layered retry and deferred retry so sentences are not lost. |
| LexicalGate / fuzzy-align / quran.index / hadith.index | Deterministic and fuzzy citation retrieval over normalised source texts. |
| verifyCitation | Fail-closed AI verification of candidate citations. |
| Circuit breakers | Isolate the pipeline from failing external APIs (fail-fast). |
| Video worker + job model | Database-backed asynchronous job queue with atomic claim and stale recovery. |

## Multi-tenancy and security

- Data is scoped by **organisation** (a mosque/event). Each organisation has a unique, stable **slug**.
- Users belong to an organisation and are assigned **roles**, which grant **permissions** (RBAC). A super-admin bypasses all scoping.
- Every data access is scoped to the authenticated user's organisation (multi-tenant queries), including the video and history APIs.
- Authentication uses `bcrypt` password hashing and a server-side session (stored in PostgreSQL), hardened with `httpOnly`, `secure` and `sameSite` cookies.

## Diagram

See [diagrams/architecture.mmd](../diagrams/architecture.mmd) for the full Mermaid diagram.
