# Challenges and solutions

This document describes the concrete engineering problems encountered while building Wasl and how each was solved. These are real problems that appear in the code, not hypothetical concerns.

## 1. Out-of-order and lost audio over the network

**Problem:** audio chunks travelling from a browser to the server over the internet can arrive out of order, be duplicated, or be lost. A streaming speech recogniser processes audio in arrival order, so a single missing chunk desynchronises everything after it and garbles transcription.

**Solution:** sequence every chunk, keep them in order server-side, and recover gaps:

- A dedicated **AudioReorder** buffer forwards chunks immediately when contiguous, requests a resend when a gap is detected, and gives up after a bounded timeout so a permanently lost chunk cannot stall the stream.
- The browser keeps a circular resend buffer and sends chunks as **volatile** messages, dropping (rather than delaying) when the channel saturates.

## 2. Sentence loss from race conditions

**Problem:** naively firing a translation for every final transcript without serialising them led to race conditions — sentences could be dropped or duplicated.

**Solution:** a stateful **SermonProcessor** per stream, with a serialised internal queue, so processing happens one segment at a time and shared state is only touched at ordered emission time.

## 3. False positives in citation detection

**Problem:** detecting "is this a Qur'an verse?" by fuzzy similarity or by asking an LLM produced false positives — showing a verse that was not actually quoted.

**Solution:** invert the order — **retrieval-first**:

- A deterministic **lexical gate** looks for a contiguous, word-for-word match against the normalised Qur'an (no fuzziness; a recognition error simply means no match).
- A **fail-closed** verifier confirms the candidate is genuinely being recited and rejects on any doubt.
- Common pious interjections (which would otherwise false-trigger) are explicitly filtered out.

## 4. Premature detection of a verse quoted with pauses

**Problem:** a speaker quoting a verse with natural pauses would trigger detection on a *fragment* of the verse before the full verse was spoken.

**Solution:** accumulate final transcripts in a **context buffer** and emit a coherent segment only on silence/length, not on every pause, so the detector sees the full verse rather than a fragment.

## 5. Repeated citation cards

**Problem:** as the speaker continued reciting the same verse, the same citation card could be emitted repeatedly.

**Solution:** track the **active citation** per stream and deduplicate — a repeated fragment of the currently-displayed citation is ignored instead of re-emitted.

## 6. End-to-end latency

**Problem:** the audience sees a translation seconds after the words are spoken; the pipeline must feel live.

**Solution:** several complementary techniques:

- **Speculative translation** of partial transcripts (debounced, latest-wins) so a provisional translation appears while the sentence is still forming.
- **Stable-prefix committing** (opt-in) to translate words that have stopped changing before the sentence closes.
- **Streamed translation deltas** (opt-in) so text appears token-by-token.
- **Parallel compute with ordered emission** so a slow sentence does not block the pipeline.
- **Explicit latency instrumentation** to measure each stage (first-final → closed → translated → emitted) and guide further tuning.

## 7. External API outages

**Problem:** Deepgram, Claude, and the free citation APIs can be slow or down; an outage must not take down the whole pipeline.

**Solution:**

- **Circuit breakers** around every external API (fail-fast instead of waiting for timeouts).
- **Layered fallback** for translation (retry → cache → deferred → "down" mode with auto-recovery).
- **Graceful degradation** for citations: if an index or API is unavailable, the system still translates as plain speech.

## 8. ASR errors on specialised vocabulary

**Problem:** generic speech recognition mishears Islamic names and religious formulas.

**Solution:**

- **Deepgram keyterms** bias recognition toward the correct spellings of common religious vocabulary.
- **Fuzzy alignment** (Levenshtein-based) tolerates small recognition errors when matching a transcribed segment against a canonical verse.

## 9. Code-switching (fusha + darija)

**Problem:** speakers mix classical Arabic and Moroccan *darija* in the same sentence, which confuses a translator that assumes a single register.

**Solution:** the translation prompt explicitly tells the model that both registers are expected and may be mixed, and instructs it to translate both faithfully.

## 10. Arabic rendering and shaping

**Problem:** Arabic is right-to-left and uses contextual letter shapes; naive rendering (and especially burning subtitles into video) breaks it.

**Solution:**

- Normalise Arabic for matching (diacritics, hamza/alef forms, `ta marbuta`, `alef maqsura`).
- Use reshaping + bidi handling for console/log output.
- Bundle an **Amiri** font and route Arabic subtitle burn-in through libass with the correct font, so hardcoded subtitles render correctly.

## 11. Reliable video jobs across restarts

**Problem:** video processing is long-running; a server restart must not lose queued or in-progress work.

**Solution:**

- Persist job state in PostgreSQL and claim jobs atomically with `FOR UPDATE SKIP LOCKED`.
- On boot, mark jobs left in "processing" by a dead worker as errored, so they are recoverable and never stuck.

## 12. Cost control

**Problem:** every translation is a paid API call; an open tab or a forgotten test could generate unbounded spend.

**Solution:**

- Debounce and min-length thresholds on speculative translation.
- Optional per-room daily token/call caps enforced *before* the API call.
- Detailed token-usage logging with call attribution (`kind`, room, stream).
