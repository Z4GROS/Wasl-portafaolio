// ---------------------------------------------------------------------------
// ILLUSTRATIVE EXAMPLE — not production code.
//
// Concept: detect when a speaker is quoting a known text (e.g. a Qur'an verse)
// *word-for-word*. Instead of fuzzy similarity or asking an LLM, this builds a
// deterministic inverted index of n-grams over the source text and searches for
// the longest contiguous match. It is deliberately NOT fuzzy: a transcription
// error simply breaks the sequence, so there is no match (fail-closed).
// ---------------------------------------------------------------------------

class LexicalGate {
  constructor({ seedNgram = 3 } = {}) {
    this.seedNgram = seedNgram;
    this._docs = [];       // indexed documents: { id, words: string[], ...meta }
    this._index = new Map(); // n-gram key -> [{ docIdx, start }]
  }

  // records: [{ id, words: string[], ...anythingElse }]
  index(records) {
    this._docs = records.map((r) => ({ ...r }));
    this._index = new Map();
    for (let d = 0; d < this._docs.length; d++) {
      const words = this._docs[d].words;
      for (let s = 0; s + this.seedNgram <= words.length; s++) {
        const key = words.slice(s, s + this.seedNgram).join(" ");
        const list = this._index.get(key) || [];
        list.push({ docIdx: d, start: s });
        this._index.set(key, list);
      }
    }
  }

  search(queryWords, { minWords = this.seedNgram } = {}) {
    if (!queryWords || queryWords.length < this.seedNgram) return null;

    let best = null;
    const seen = new Set();

    for (let q = 0; q + this.seedNgram <= queryWords.length; q++) {
      const key = queryWords.slice(q, q + this.seedNgram).join(" ");
      const hits = this._index.get(key);
      if (!hits) continue;

      for (const { docIdx, start } of hits) {
        const sig = `${docIdx}:${start}`;
        if (seen.has(sig)) continue;
        seen.add(sig);

        const match = this._extend(queryWords, q, docIdx, start);
        if (!best || match.matchedWords > best.matchedWords) best = match;
      }
    }

    if (!best || best.matchedWords < minWords) return null;
    return best; // { ...doc, matchedWords, matchedArray }
  }

  // Extend a seed hit left and right while words match exactly.
  _extend(queryWords, q, docIdx, start) {
    const docWords = this._docs[docIdx].words;
    const n = this.seedNgram;

    let left = 0;
    while (q - left - 1 >= 0 && start - left - 1 >= 0 &&
           queryWords[q - left - 1] === docWords[start - left - 1]) {
      left++;
    }
    let right = 0;
    while (q + n + right < queryWords.length && start + n + right < docWords.length &&
           queryWords[q + n + right] === docWords[start + n + right]) {
      right++;
    }

    const startQ = q - left;
    const matchedWords = n + left + right;
    return {
      ...this._docs[docIdx],
      matchedWords,
      matchedArray: queryWords.slice(startQ, startQ + matchedWords),
    };
  }
}

module.exports = { LexicalGate };
