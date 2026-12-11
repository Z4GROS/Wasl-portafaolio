// ---------------------------------------------------------------------------
// ILLUSTRATIVE EXAMPLE — not production code.
//
// Concept: force an LLM to return machine-usable output by calling it with a
// tool-use schema and `tool_choice` locked to that tool. This prevents free-text
// refusals/comments and makes the result trivial to validate. A lightweight
// output filter is a second line of defence for edge cases the schema alone
// doesn't catch.
// ---------------------------------------------------------------------------

const TRANSLATION_TOOL = {
  name: "translate",
  description: "Return the translation and whether it is usable.",
  input_schema: {
    type: "object",
    properties: {
      usable: { type: "boolean", description: "true if a translation can be produced" },
      translation: { type: "string", description: "The translation in the target language" },
      reason: {
        type: "string",
        enum: ["ok", "incomplete", "unintelligible"],
        description: "ok | fragment cut off | noise / not meaningful language",
      },
    },
    required: ["usable", "translation", "reason"],
  },
};

async function translate(text, targetLang, client) {
  const msg = await client.messages.create({
    model: "claude-haiku-5-5",
    max_tokens: 300,
    system: "You are an expert translator of religious sermons. " +
      "Always return your answer using the 'translate' tool.",
    tools: [TRANSLATION_TOOL],
    tool_choice: { type: "tool", name: "translate" },
    messages: [{ role: "user", content: `<transcript>${text}</transcript>` }],
  });

  // The model is forced to emit a tool_use block.
  const block = (msg.content || []).find((b) => b.type === "tool_use");
  const input = block ? block.input : null;
  if (!input) return { usable: false, translation: "", reason: "error" };

  const translation = typeof input.translation === "string" ? input.translation.trim() : "";
  if (input.usable && looksLikeRefusal(translation)) {
    return { usable: false, translation: "", reason: "unintelligible" };
  }
  return {
    usable: !!input.usable,
    translation,
    reason: input.reason || "ok",
  };
}

// Second line of defence: reject refusals and wrong-language output even if the
// model claimed usable:true.
function looksLikeRefusal(text) {
  if (!text || !text.trim()) return true;
  const arabic = (text.match(/[؀-ۿ]/g) || []).length;
  const latin = (text.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  if (arabic > latin) return true; // answered in the source language
  return /no (puedo|puede)|no es árabe|sin sentido|no tiene sentido/i.test(text);
}

module.exports = { translate, looksLikeRefusal };
