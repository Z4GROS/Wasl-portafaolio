# Wasl — Real-time Speech Transcription & Translation

**Wasl** is a real-time speech transcription and translation platform built for sermons, lectures, conferences and live events. An imam or speaker speaks into a microphone in one language (Arabic, in practice) and the audience follows a live, accumulating subtitle feed in their own language — on a public screen, a projected display, or their own phone via a QR-code link.

This repository is a **technical portfolio** for the project. It documents the architecture, the engineering problems that had to be solved, and the decisions behind them. It does **not** contain the full application source code: the original repository is private, and only simplified, sanitised code examples are included here to illustrate the underlying concepts.

---

## The problem

Religious sermons and lectures are delivered live and in a single language. For a large part of the audience — people who do not fully understand the spoken language, non-native speakers, or attendees with hearing difficulties — the content is lost as it is spoken. Translating live speech is hard because:

- **Latency matters.** A translation that appears ten seconds after the words are spoken is already too late to follow.
- **Speech is noisy.** Automatic speech recognition (ASR) mishears words, drops segments, and splits sentences in the wrong places.
- **Religious speech quotes sacred texts.** An imam frequently recites verses from the Qur'an and narrations (hadith) word-for-word. Those citations must be detected and shown *exactly* as the canonical text — a paraphrase or a mis-detection would be unacceptable.
- **The speaker mixes registers.** Classical Arabic and Moroccan *darija* are often mixed in the same sentence (code-switching), which makes both recognition and translation harder.
- **Everything is real-time and networked.** Audio is captured in a browser, sent over the internet, recognised, translated, and pushed back to many viewers — all while the speaker keeps talking.

Wasl addresses these problems end to end: capture, streaming, recognition, translation, citation handling, delivery, and the reliability mechanisms that keep it running when an external service degrades.

---

## How it works

The system is a single Node.js service (Express + Socket.IO) with three browser-facing surfaces:

1. **Operator dashboard** — the person running the event starts and stops a live stream from a microphone.
2. **Public display** (`/live/:slug`) — the audience-facing screen. Anyone with the link joins a room for their mosque/event and picks their language.
3. **Admin panel** — a React single-page app for managing organisations, users, roles and permissions (RBAC).

The live pipeline, at a high level:

```
Microphone → AudioWorklet (PCM) → Socket.IO → Deepgram (STT)
          → context buffering → citation detection → Claude (translation)
          → Socket.IO → public displays
```

The service also includes a separate **video subtitling pipeline**: a user uploads a video of a recorded sermon, and the system extracts audio, transcribes it, produces timed subtitle cues, translates them, and can burn the translated subtitles back into the video.

See [docs/architecture.md](docs/architecture.md) for the full data flow and a component diagram.

---

## Main features

- **Live speech-to-text** with Deepgram's streaming API (Arabic and Spanish sources).
- **Live translation** into multiple languages simultaneously (Spanish, English and French in the current configuration).
- **Speculative translation** of partial transcripts to reduce perceived latency, replaced by the final translation when the sentence closes.
- **Deterministic citation detection**: a lexical gate finds Qur'anic verses quoted word-for-word, and a fail-closed AI verifier confirms them before showing the canonical verse and its official translation.
- **Layered translation fallback** so a sentence is never silently lost: immediate retry → cached speculative translation → deferred background retry → graceful "service down" mode.
- **Multi-tenant architecture** with organisations, roles and fine-grained permissions (RBAC).
- **Public rooms** per organisation: viewers join by a stable, slug-based URL and choose their language.
- **Session history** persisted to a database, so past sermons can be reviewed.
- **Video subtitling**: upload → transcribe → chunk into timed cues → translate → play with subtitles → burn hardcoded subtitles into an MP4.
- **Operational health**: structured logging, in-memory metrics, a `/health` endpoint, per-room AI cost caps, and circuit breakers around every external API.

---

## Technology stack

| Area | Technology |
| --- | --- |
| Runtime / server | Node.js (CommonJS), Express |
| Real-time transport | Socket.IO (with optional Redis adapter for horizontal scaling) |
| Speech-to-text | Deepgram SDK (`nova-3` model), streaming + prerecorded |
| AI translation / verification | Anthropic Claude (`claude-haiku-5-5`), structured tool-use output, streaming |
| Database | PostgreSQL (`pg`), sessions stored via `connect-pg-simple` |
| Search / retrieval | `minisearch` (fuzzy index) + a custom deterministic lexical gate |
| Resilience | `opossum` circuit breakers, custom retries and timeouts |
| Caching / scale-out | Redis (optional) — Socket.IO pub/sub + index cache |
| Video processing | `ffmpeg-static` (audio extraction, subtitle burn-in, libass) |
| Object storage | Cloudflare R2 via the AWS S3 SDK |
| Logging / observability | `pino` structured logs, custom in-memory metrics |
| Security | `helmet` (CSP), `express-rate-limit`, `bcrypt`, session hardening |
| Uploads | `multer` |
| Admin frontend | React 18 + Vite |
| Operator / display frontend | Vanilla JS + Socket.IO client + Web Audio API |

---

## System architecture

```
┌─────────────── Browser clients ───────────────┐
│  Operator dashboard  │  Public display  │  Admin (React SPA)  │
└───────────────┬──────────────┬───────────────┬────────────────┘
                │ Socket.IO    │ Socket.IO     │ HTTP
                ▼              ▼               ▼
        ┌─────────────────────────────────────────────┐
        │        Node.js service (Express + Socket.IO) │
        │  ┌─────────────┐  ┌───────────────────────┐  │
        │  │ Socket.IO    │  │ SermonProcessor        │  │
        │  │ gateway      │  │ (per-stream state)     │  │
        │  └─────────────┘  └───────────────────────┘  │
        │  ┌─────────────┐  ┌───────────────────────┐  │
        │  │ Audio reorder │  │ Translation + citation │  │
        │  └─────────────┘  └───────────────────────┘  │
        │  ┌───────────────────────────────────────┐   │
        │  │ Video worker (async job queue)        │   │
        │  └───────────────────────────────────────┘   │
        └──────┬──────────┬──────────┬──────────┬──────┘
               ▼          ▼          ▼          ▼
          Deepgram     Claude     PostgreSQL  Cloudflare R2
                                   (Neon)     + Redis (opt.)
```

A full Mermaid diagram is available in [diagrams/architecture.mmd](diagrams/architecture.mmd).

---

## Audio processing workflow

1. **Capture** — the operator's browser captures the microphone with `getUserMedia`, feeds it through an `AudioWorklet` (dedicated audio thread), and accumulates raw `Float32` samples.
2. **Convert** — samples are downsampled to 16 kHz and converted to 16-bit linear PCM, the format Deepgram expects.
3. **Transmit** — PCM chunks are sent over Socket.IO (as volatile messages) with a sequence number and timestamp.
4. **Reorder & recover** — the server keeps chunks in order. If a chunk is missing (a sequence gap), it asks the browser to resend it and holds the later chunks until the gap is filled; if the resend never arrives, it gives up and moves on to bound latency.
5. **Recognise** — the server forwards the audio to Deepgram's streaming WebSocket and receives interim and final transcripts (with word-level timing).
6. **Commit** — if a speaker does not pause, the server forces a finalisation every 15 seconds so text is never stuck as a partial.

Details: [docs/audio-processing.md](docs/audio-processing.md).

---

## AI translation workflow

1. **Context buffering** — final transcripts are accumulated and emitted as a coherent segment only on silence (debounce) or a length limit, rather than on every pause. This gives the translation more context and avoids splitting a cited verse mid-recitation.
2. **Citation detection (retrieval-first)** — the segment is checked against a deterministic lexical gate over the normalised Qur'an. If a contiguous word-for-word match is found, a fail-closed Claude verifier confirms it is a real citation (not a paraphrase). Confirmed citations are shown as canonical verses with an official translation.
3. **Translation** — plain segments are translated to all configured target languages in parallel via Claude, using forced structured output (a tool-use schema) so the model cannot return free-text refusals.
4. **Layered fallback** — if a translation fails, the system retries, then reuses a speculative translation, then queues it for deferred retry, and finally enters a "service down" mode with a probe that auto-recovers.
5. **Ordered delivery** — translations are computed with limited concurrency but emitted in strict sequence order, so a slow sentence delays rather than reorders the feed.

Details: [docs/ai-translation-pipeline.md](docs/ai-translation-pipeline.md).

---

## Technical challenges

The project's most interesting engineering problems, all of which are addressed in the code:

- **Out-of-order / lost audio** over an unreliable network (sequence tracking + resend + bounded give-up).
- **Sentence loss from race conditions** (serialised per-stream processing).
- **False-positive citation detection** (deterministic lexical gate + fail-closed verification).
- **Premature detection** of a verse quoted with pauses (context buffering by silence).
- **Repeated citation cards** (active-citation deduplication).
- **End-to-end latency** (speculative translation, stable-prefix committing, streamed translation deltas, parallel compute with ordered emission).
- **External API outages** (circuit breakers, layered fallback, automatic "down" detection and recovery).
- **ASR errors on specialised vocabulary** (Deepgram keyterms, fuzzy word alignment).
- **Code-switching** between classical Arabic and *darija* (handled in the translation prompt).
- **Arabic rendering and shaping** (text normalisation, reshaping, bidi handling, and an embedded Amiri font for hardcoded subtitles).
- **Reliable video jobs across restarts** (a database-backed queue with atomic claim and stale-job recovery).

Each is explained with the corresponding solution in [docs/challenges-and-solutions.md](docs/challenges-and-solutions.md).

---

## Engineering decisions

A few decisions worth highlighting (all covered in [docs/technical-decisions.md](docs/technical-decisions.md)):

- **Single Node.js monolith** instead of microservices — appropriate for the scale, and much easier to operate for a solo project.
- **Retrieval-first citation detection** instead of asking the LLM to "guess" the verse — determinism where correctness is non-negotiable.
- **Fail-closed verification** — when in doubt, do *not* show a citation card.
- **Database-backed job queue** (`FOR UPDATE SKIP LOCKED`) instead of a message broker — survives restarts without adding infrastructure.
- **Redis as an optional, graceful degradation** rather than a hard dependency.

---

## Repository structure

```
wasl-portfolio/
├── README.md
├── docs/
│   ├── architecture.md
│   ├── audio-processing.md
│   ├── ai-translation-pipeline.md
│   ├── technical-decisions.md
│   ├── challenges-and-solutions.md
│   └── deployment-overview.md
├── examples/
│   ├── README.md
│   └── safe-code-examples/
├── diagrams/
│   └── architecture.mmd
├── screenshots/
│   └── README.md
├── .gitignore
└── LICENSE
```

---

## Screenshots

*Screenshots are not included in this repository yet.*

| View | Description | Status |
| --- | --- | --- |
| Operator dashboard | Start/stop streaming, public link + QR code | placeholder |
| Public display | Live accumulating subtitle feed with Qur'an styling | placeholder |
| Admin panel | Organisations, users, roles and permissions | placeholder |
| Video subtitles | Recorded sermon with translated subtitles | placeholder |

See [screenshots/README.md](screenshots/README.md) for the list of screenshots to add.

---

## A note on this repository

This is a **documentation and portfolio repository**, not the application itself:

- The application was **designed, built and tested by its author as an independent project** — it is a real, working system, not a tutorial demo.
- The source code is **not** included to keep the original (private) repository and its business logic private.
- The code in `examples/` is **simplified and illustrative**, written to explain the engineering concepts; it is not verbatim production code and is not intended to run as-is.
- No credentials, environment variables, private URLs or user data are included anywhere in this repository.

---

## Future improvements

Ideas that are already anticipated by the architecture but not yet built out:

- **More languages**, both source and target (the language layer is data-driven).
- **Better latency** by promoting the streaming-translation and stable-prefix paths from opt-in flags to defaults, once measured against real data.
- **Persistent metrics and tracing** (the instrumentation currently logs structured events; aggregating them into a dashboard is a natural next step).
- **Automatic subtitle-burn styling** and further video pipeline refinements.
- **A dedicated worker process** for video jobs if load grows beyond a single instance.
- **Word-level highlighting** in the public display (timings are already received from Deepgram).

---

## License

See [LICENSE](LICENSE).
