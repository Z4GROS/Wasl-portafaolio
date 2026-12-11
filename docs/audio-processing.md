# Audio streaming and processing

This document explains how audio is captured, prepared, transmitted, and turned into text. The pipeline is designed around two hard constraints: Deepgram expects a specific PCM format, and the audio must arrive **in order** despite travelling over an unreliable network.

## Capture and format conversion

The browser is the capture point:

1. **`getUserMedia`** acquires the microphone stream.
2. An **AudioWorklet** (`pcm-processor`) runs on a dedicated audio thread and accumulates raw `Float32` samples into blocks of a fixed size. Using an AudioWorklet (rather than the deprecated `ScriptProcessorNode`) keeps audio work off the UI thread, so rendering stays smooth.
3. The main thread receives each block, **downsamples** it to 16 kHz and converts it to **16-bit linear PCM** (little-endian). This is the exact format Deepgram's streaming endpoint expects (`linear16`, `sample_rate: 16000`).

## Transmission over Socket.IO

Each PCM chunk is sent with:

- a **sequence number** (monotonic, per stream),
- a **timestamp** (for lag measurement),
- a **stream id** (generated in the browser, used to correlate all server-side logs for that stream).

Two properties of the transport matter:

- **Volatile messages** — if the Socket.IO output buffer saturates, volatile chunks are dropped rather than queued and delivered late. Late delivery is worse than a drop here because it would reorder the audio.
- **Flow control** — the client checks the socket's buffered amount and drops the chunk before sending if the buffer is too full (avoiding out-of-order enqueueing).

The client also keeps a **circular resend buffer** (~64 chunks, roughly 5.5 seconds) so it can honour a server request to re-send a lost range.

## Ordering and gap recovery (server side)

The server wraps the audio in an **AudioReorder** component before forwarding to Deepgram. Its behaviour:

- **Contiguous chunk** → forwarded immediately (zero added latency in the normal case).
- **Sequence gap** (a chunk is missing) → the server asks the browser to resend the missing range and holds the later chunks in a pending map until the gap is filled.
- **Give-up** — if the resend does not arrive within a short timeout, the server stops waiting, forwards the held chunks in order, and skips the gap. This bounds worst-case latency: a permanently lost chunk cannot stall the stream forever.
- **Duplicates / late resends** → dropped.

This is a deliberate trade-off: a small loss is tolerated to keep latency bounded, but ordering is never violated.

## Speech recognition (Deepgram streaming)

The ordered PCM is forwarded over Deepgram's streaming WebSocket. The relevant configuration:

- **Model**: `nova-3`
- **Encoding**: `linear16`, 16 kHz, mono
- **Features**: punctuation, interim results, smart formatting
- **Endpointing**: ~400 ms with an utterance-end window of ~1 s
- **Keyterms**: a list of Islamic vocabulary (names of prophets, common religious formulas) that Deepgram would otherwise frequently mis-hear. Keyterms bias recognition toward those spellings.

Deepgram returns two kinds of results:

- **Interim** (`is_final: false`) — the current best guess while speech continues. These are shown as partials and can feed speculative translation.
- **Final** (`is_final: true`) — a settled fragment. These drive the real translation pipeline.

The server also handles **utterance end** events and, if no final has arrived for a long time (a speaker who never pauses), sends a `Finalize` message every 15 seconds to force a finalisation so text is not stuck as a partial.

## Resilience of the audio path

- **Browser throttling** — a Wake Lock is requested to prevent the browser from throttling a background tab (which would introduce gaps in the audio).
- **Reconnect** — if the Deepgram connection drops, the server marks the stream as reconnecting; the client is informed via status events.
- **Shutdown** — on graceful shutdown, all active Deepgram connections are closed cleanly and rooms are notified.

## Why this design

The two non-negotiable properties are **order** and **bounded latency**:

- Deepgram is a streaming recogniser: it processes audio in the order it arrives. Out-of-order audio produces garbled or split transcriptions, so the server never forwards out of order.
- But waiting indefinitely for a lost chunk would stall the whole stream, so the recovery is bounded by a give-up timeout.

Together these give a recogniser input that is always correctly ordered and never stalls.

See also the illustrative example in [examples/safe-code-examples/01-audio-reordering.js](../examples/safe-code-examples/01-audio-reordering.js).
