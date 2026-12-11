// ---------------------------------------------------------------------------
// ILLUSTRATIVE EXAMPLE — not production code.
//
// Concept: a speech recogniser emits many short "final" fragments. Processing
// each one in isolation loses context (and can split a verse mid-recitation).
// This buffer accumulates fragments and only emits a coherent segment on
// silence (a debounce), on a maximum length, or when flushed explicitly.
// ---------------------------------------------------------------------------

class ContextBuffer {
  constructor({ flushDelayMs = 1800, maxChars = 400, onFlush } = {}) {
    this.flushDelayMs = flushDelayMs;
    this.maxChars = maxChars;
    this.onFlush = onFlush || (() => {});

    this._items = []; // { text, confidence }
    this._timer = null;
  }

  push(text, confidence) {
    const t = (text || "").trim();
    if (!t) return;
    this._items.push({
      text: t,
      confidence: typeof confidence === "number" ? confidence : null,
    });
    this._resetTimer();
    if (this._totalChars() >= this.maxChars) this.flush("max_chars");
  }

  flush(reason) {
    this._clearTimer();
    const items = this._items.splice(0);
    if (!items.length) return;
    const segment = items.map((i) => i.text).join(" ").trim();
    const avgConfidence = this._avgConfidence(items);
    if (segment) this.onFlush(segment, avgConfidence, reason);
  }

  _totalChars() {
    return this._items.reduce((sum, s) => sum + s.text.length, 0);
  }

  _avgConfidence(items) {
    const nums = items.map((i) => i.confidence).filter((c) => typeof c === "number");
    if (!nums.length) return null;
    return nums.reduce((sum, c) => sum + c, 0) / nums.length;
  }

  _resetTimer() {
    this._clearTimer();
    this._timer = setTimeout(() => this.flush("silence"), this.flushDelayMs);
    if (this._timer.unref) this._timer.unref(); // don't keep the process alive alone
  }

  _clearTimer() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
  }
}

module.exports = { ContextBuffer };
