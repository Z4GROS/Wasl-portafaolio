// ---------------------------------------------------------------------------
// ILLUSTRATIVE EXAMPLE — not production code.
//
// Concept: every external API call is wrapped in a circuit breaker so that, when
// an API is failing, the app fails fast instead of waiting on timeouts per
// request. Opossum opens the breaker after a failure threshold, rejects calls
// immediately while open, and transitions to half-open to test recovery.
//
// This is a simplified sketch of the breaker configuration used for the
// Anthropic, Deepgram, and citation APIs.
// ---------------------------------------------------------------------------

const Opossum = require("opossum");

function createBreaker(asyncFn, config) {
  const breaker = new Opossum(asyncFn, config);

  breaker.on("open", () =>
    console.warn(`[CB] ${config.name}: open — rejecting calls for ${config.resetTimeout / 1000}s`)
  );
  breaker.on("halfOpen", () =>
    console.log(`[CB] ${config.name}: half-open — allowing one test request`)
  );
  breaker.on("close", () =>
    console.log(`[CB] ${config.name}: closed — API recovered`)
  );
  breaker.on("failure", (err) =>
    console.warn(`[CB] ${config.name}: failure recorded (${err?.message || err})`)
  );

  return breaker;
}

// Example configuration for a translation API: open after ~5 failures, then
// re-test after 15 s. The exact thresholds are tuned per service in production.
const translationBreaker = createBreaker(
  (params) => translationClient.translate(params),
  {
    name: "translation-api",
    timeout: 15000,             // per-call timeout
    errorThresholdPercentage: 50,
    volumeThreshold: 5,         // open after 5 failures
    resetTimeout: 15000,        // 15 s before half-open
  }
);

// Usage: `await translationBreaker.fire(params)` — throws immediately while open.
module.exports = { createBreaker, translationBreaker };
