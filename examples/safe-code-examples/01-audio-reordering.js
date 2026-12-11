// ---------------------------------------------------------------------------
// ILLUSTRATIVE EXAMPLE — not production code.
//
// Concept: audio chunks arrive over a network with sequence numbers. They can
// be lost, duplicated, or reordered. A streaming speech recogniser (e.g.
// Deepgram) needs audio *in order*. This class forwards contiguous chunks
// immediately, requests a resend when it detects a gap, holds later chunks
// until the gap is filled, and gives up after a short timeout so a permanently
// lost chunk cannot stall the stream forever.
// ---------------------------------------------------------------------------

class AudioReorder {
  constructor({ onForward, onRequestResend, gapTimeoutMs = 500, maxGap = 64 } = {}) {
    this.onForward = onForward;             // (chunk, seq) => send to recogniser
    this.onRequestResend = onRequestResend; // (fromSeq, toSeq) => ask sender to resend
    this.gapTimeoutMs = gapTimeoutMs;
    this.maxGap = maxGap;

    this._nextSeq = null;   // next sequence number we expect (null = no baseline)
    this._pending = new Map(); // seq -> chunk (held while a gap is open)
    this._gapTimer = null;
  }

  push(chunk, seq) {
    // A client without sequence numbers cannot be reordered — forward as-is.
    if (typeof seq !== "number") {
      this.onForward(chunk);
      return;
    }

    if (this._nextSeq === null) this._nextSeq = seq; // establish baseline

    if (seq === this._nextSeq) {
      this.onForward(chunk, seq);          // contiguous: forward immediately
      this._nextSeq = seq + 1;
      this._drain();                       // release any held chunks now in order
    } else if (seq > this._nextSeq) {
      const gap = seq - this._nextSeq;
      if (gap <= this.maxGap) {
        this._pending.set(seq, chunk);     // hold + ask for the missing range
        this.onRequestResend(this._nextSeq, seq - 1);
        this._armGapTimer();
      } else {
        // Gap too large to recover: skip it and keep going.
        this.onForward(chunk, seq);
        this._nextSeq = seq + 1;
        this._pending.clear();
      }
    }
    // seq < nextSeq: duplicate or late resend — drop it.
  }

  _drain() {
    while (this._pending.has(this._nextSeq)) {
      this.onForward(this._pending.get(this._nextSeq), this._nextSeq);
      this._pending.delete(this._nextSeq);
      this._nextSeq++;
    }
    if (this._pending.size === 0) this._clearGapTimer();
  }

  _armGapTimer() {
    if (this._gapTimer) return;
    this._gapTimer = setTimeout(() => this._giveUp(), this.gapTimeoutMs);
  }

  _giveUp() {
    // The resend never arrived: forward what we have, in order, and move on.
    this._gapTimer = null;
    const held = [...this._pending.entries()].sort((a, b) => a[0] - b[0]);
    for (const [seq, chunk] of held) this.onForward(chunk, seq);
    this._nextSeq = held.length ? held[held.length - 1][0] + 1 : this._nextSeq;
    this._pending.clear();
  }

  _clearGapTimer() {
    if (this._gapTimer) clearTimeout(this._gapTimer);
    this._gapTimer = null;
  }
}

module.exports = { AudioReorder };
