# Code examples

This directory contains **simplified, illustrative code examples** that explain the core engineering concepts behind Wasl.

> **Important:** these files are **not** verbatim copies of the production source. The application's actual code is private. Each example here is a self-contained, sanitised sketch written to demonstrate a pattern — it omits application-specific business logic, error-handling details, and private configuration. They are meant to be read, not run as-is.

## List of examples

| File | Concept |
| --- | --- |
| [`01-audio-reordering.js`](safe-code-examples/01-audio-reordering.js) | Keeping a stream of audio chunks in order with gap detection, resend requests, and bounded give-up. |
| [`02-context-buffer.js`](safe-code-examples/02-context-buffer.js) | Debounced accumulation of transcripts into coherent segments. |
| [`03-lexical-gate.js`](safe-code-examples/03-lexical-gate.js) | A deterministic n-gram inverted index for exact (fail-closed) phrase matching. |
| [`04-layered-translation-fallback.js`](safe-code-examples/04-layered-translation-fallback.js) | Layered retry for a translation that must never be silently lost. |
| [`05-circuit-breakers.js`](safe-code-examples/05-circuit-breakers.js) | Wrapping external APIs in circuit breakers to fail fast during outages. |
| [`06-db-backed-job-queue.js`](safe-code-examples/06-db-backed-job-queue.js) | A database-backed job queue with atomic `FOR UPDATE SKIP LOCKED` claims. |
| [`07-structured-output-translation.js`](safe-code-examples/07-structured-output-translation.js) | Forcing an LLM to return structured output via a tool-use schema. |

Each file starts with a short note marking it as illustrative and describing what it demonstrates.
