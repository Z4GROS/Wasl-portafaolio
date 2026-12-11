# Technical decisions

This document records the main engineering decisions in Wasl and the reasoning behind each. These are decisions that were made deliberately during development, not accidental consequences of the stack.

## 1. A single Node.js monolith, not microservices

**Decision:** one Node.js process serves HTTP, WebSockets, the live pipeline, and the video worker.

**Why:** the scale of the problem (live streams for individual mosques/events, plus a video pipeline) does not justify the operational cost of microservices. A monolith is easier to run, debug, and deploy for a solo developer. The boundaries are still kept clean in code (`src/http`, `src/sockets`, `src/pipeline`, `src/video`), so parts can be split out later if needed.

## 2. Socket.IO rather than raw WebSockets

**Decision:** use Socket.IO for both audio ingest and translation delivery.

**Why:** it provides rooms, automatic reconnection, and message acknowledgements out of the box. Rooms map naturally onto the multi-tenant model (one room per mosque slug). The optional Redis adapter extends rooms across multiple instances without changing application code.

## 3. Retrieval-first citation detection (not "ask the LLM")

**Decision:** detect Qur'an/hadith citations by deterministic lexical search over the source text first, and only then involve an LLM to *verify*.

**Why:** asking an LLM to "find the verse" from memory is error-prone and can hallucinate. Retrieval against the actual canonical text is deterministic and auditable. The LLM is used only where its judgement adds value: distinguishing a genuine verbatim quote from a paraphrase, and confirming ambiguous fuzzy matches.

## 4. Fail-closed citation verification

**Decision:** when the verifier cannot confirm a citation — including on error or timeout — do **not** show a citation card (treat it as plain speech).

**Why:** the asymmetry of the error. A false negative (missing a citation) is an annoyance; a false positive (showing the wrong verse as canonical) is unacceptable for the domain. Fail-closed is the correct bias.

## 5. Database-backed job queue instead of a message broker

**Decision:** implement the video job queue on PostgreSQL with `FOR UPDATE SKIP LOCKED` rather than adding Redis/BullMQ/RabbitMQ.

**Why:** the queue already needs durable state in the database, and PostgreSQL provides atomic, concurrency-safe claims for free. A restart cannot lose work (stale jobs are recovered on boot). This avoids an extra piece of infrastructure for a modest job volume.

## 6. Redis as an optional, graceful degradation

**Decision:** Redis is used only if `REDIS_URL` is configured. Without it the app still runs single-instance, and indices are fetched directly from their source APIs.

**Why:** Redis adds horizontal scaling (Socket.IO adapter) and a shared index cache, but it should not be a hard requirement for a basic deployment. Making it optional keeps the system runnable with a minimal setup and degrades gracefully.

## 7. Layered translation fallback (never lose a sentence)

**Decision:** rather than a single try/catch around the translation call, use four escalating layers: immediate retry → cached speculative translation → deferred background retry → "down" mode with automatic recovery.

**Why:** live speech is unforgiving — a dropped sentence is gone. The layers give progressively cheaper and more resilient recovery, and the "down" mode prevents hammering a dead API while still recovering automatically.

## 8. Parallel compute, ordered emission

**Decision:** compute segment translations with limited concurrency but emit results strictly in sequence order.

**Why:** translation latency is the bottleneck; serialising everything would pile latency up in bursts (one slow segment blocks all the rest). Concurrency helps throughput, while ordered emission preserves correctness for the audience and for order-dependent state.

## 9. Structured (tool-use) LLM output with an output filter

**Decision:** force translation through a tool-use schema and additionally filter the output for refusals/wrong-language responses.

**Why:** defence in depth. Forcing the schema makes the expected shape explicit; the filter is a safety net for cases the schema alone does not catch (for example, the model returning Arabic text or a refusal inside the structured field).

## 10. ffmpeg-static bundled, not a system dependency

**Decision:** ship the `ffmpeg` binary via `ffmpeg-static` rather than requiring the host to install it.

**Why:** the deployment target (a managed PaaS) does not guarantee a system `ffmpeg`. Bundling the binary makes audio extraction and subtitle burn-in work identically everywhere.

## 11. Environment validation fails fast

**Decision:** at boot, abort if required environment variables are missing, and generate a random admin password if none is set (rather than falling back to a known default).

**Why:** failing fast is better than silently running with a broken or insecure configuration. A known default admin password would be an exploitable backdoor.

## Trade-offs worth noting

- **Monolith** trades horizontal granularity for operational simplicity.
- **In-process worker** trades a separate worker process for simplicity; if video load grows, the worker can be extracted.
- **Give-up on lost audio** trades a small amount of loss for bounded latency.
- **In-memory metrics/usage counters** reset on restart; acceptable for the current scale, with a documented path to persist them later.
