// ---------------------------------------------------------------------------
// ILLUSTRATIVE EXAMPLE — not production code.
//
// Concept: a live translation must never be lost silently. This class applies
// escalating fallback layers when the primary translation call fails:
//
//   Layer 1 — immediate retry (a few attempts, short timeout)
//   Layer 2 — reuse a cached provisional translation
//   Layer 3 — return "pending" so the caller queues a deferred retry
//   Down mode — after several consecutive failures, stop retrying and probe
//               periodically until the service recovers
//
// "Down mode" matters: when the API is truly down, hammering it per sentence is
// wasteful and slow. Showing the original with a notice + probing is better.
// ---------------------------------------------------------------------------

class TranslationFallback {
  constructor({
    translate,          // (text, lang, { attempts, timeoutMs }) => { usable, translation, reason }
    speculative,        // { get(text, lang) => string | null }   (Layer 2 cache)
    attempts = 3,
    timeoutMs = 4000,
    downConsecutive = 3,
    probeIntervalMs = 25000,
    onDownChange = null, // (down: boolean) => void
    onRecovered = null,  // () => void
  } = {}) {
    this._translate = translate;
    this._speculative = speculative;
    this._attempts = attempts;
    this._timeoutMs = timeoutMs;
    this._downConsecutive = downConsecutive;
    this._probeIntervalMs = probeIntervalMs;

    this._consecutiveFailures = 0;
    this._down = false;
    this._probeTimer = null;
  }

  async translate(text, lang) {
    if (this._down) return { status: "down", translation: "" };

    // Layer 1 — immediate retry.
    const r = await this._translate(text, lang, {
      attempts: this._attempts,
      timeoutMs: this._timeoutMs,
    });
    if (r.usable) return { status: "ok", translation: r.translation };
    if (r.reason === "incomplete") return { status: "incomplete", translation: "" };
    if (r.reason === "unintelligible") return { status: "rejected", translation: "" };

    // Layer 2 — cached provisional translation.
    const interim = this._speculative ? this._speculative.get(text, lang) : null;
    if (interim) return { status: "interim", translation: interim };

    // Layer 3 — caller will queue a deferred retry.
    return { status: "pending", translation: "" };
  }

  // Call once per phrase: did Layer 1 succeed for at least one language?
  notePhrase(layer1Ok) {
    if (this._down) return;
    if (layer1Ok) {
      this._consecutiveFailures = 0;
    } else if (++this._consecutiveFailures >= this._downConsecutive) {
      this._enterDown();
    }
  }

  _enterDown() {
    if (this._down) return;
    this._down = true;
    if (this._onDownChange) this._onDownChange(true);
    this._probeTimer = setInterval(() => this._probe(), this._probeIntervalMs);
    if (this._probeTimer.unref) this._probeTimer.unref();
  }

  async _probe() {
    try {
      const r = await this._translate("probe text", "es", { attempts: 1, timeoutMs: 8000 });
      if (r.usable) this._exitDown();
    } catch {
      // still down; the next probe will try again
    }
  }

  _exitDown() {
    if (!this._down) return;
    this._down = false;
    this._consecutiveFailures = 0;
    clearInterval(this._probeTimer);
    this._probeTimer = null;
    if (this._onDownChange) this._onDownChange(false);
    if (this._onRecovered) this._onRecovered();
  }
}

module.exports = { TranslationFallback };
