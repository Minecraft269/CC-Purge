// Passive Anthropic Messages SSE observer. It never stores or exposes raw
// reasoning/text, and it is not an early-stop/retry engine.
import { StringDecoder } from "node:string_decoder";
import { reasoningRefusalMatchIndex, classifyRefusal } from "./refusal.mjs";

export function createSseShadow({ reasoningPrefixChars = 900 } = {}) {
  const prefixLimit = Number.isInteger(reasoningPrefixChars) && reasoningPrefixChars >= 128 && reasoningPrefixChars <= 8000 ? reasoningPrefixChars : 900;
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  let reasoningSample = "";
  let textSample = "";
  const blocks = new Map();
  const state = {
    events: 0,
    malformedEvents: 0,
    model: null,
    thinkingChars: 0,
    textChars: 0,
    visibleStarted: false,
    reasoningMatchedBeforeVisible: false,
    toolUseStarted: false,
    toolInputChars: 0,
    reasoningRefusalMatched: false,
    reasoningRule: -1,
    reasoningAtChars: 0,
    textRefusalMatched: false,
    textRule: -1,
    textAtChars: 0,
    upstreamError: false,
    stopReason: null,
    outputTokens: null
  };

  function handle(raw) {
    const data = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n").trim();
    if (!data || data === "[DONE]") return;
    let event;
    try { event = JSON.parse(data); } catch { state.malformedEvents += 1; return; }
    if (!event || typeof event !== "object") return;
    state.events += 1;
    switch (event.type) {
      case "message_start":
        if (typeof event.message?.model === "string") state.model = event.message.model;
        break;
      case "content_block_start": {
        const type = event.content_block?.type;
        if (typeof event.index === "number") blocks.set(event.index, { type });
        if (type !== "thinking" && type !== "redacted_thinking") state.visibleStarted = true;
        if (type === "tool_use") state.toolUseStarted = true;
        break;
      }
      case "content_block_delta": {
        const index = event.index;
        const delta = event.delta || {};
        const block = blocks.get(index);
        if (delta.type === "thinking_delta" || block?.type === "thinking") {
          const text = String(delta.thinking || delta.text || "");
          state.thinkingChars += text.length;
          if (!state.reasoningRefusalMatched && reasoningSample.length <= prefixLimit + 64) {
            reasoningSample += text;
            const rule = reasoningRefusalMatchIndex(reasoningSample, prefixLimit);
            if (rule >= 0) {
              state.reasoningRefusalMatched = true;
              state.reasoningRule = rule;
              state.reasoningAtChars = Math.min(state.thinkingChars, reasoningSample.length);
              if (!state.visibleStarted) state.reasoningMatchedBeforeVisible = true;
            }
          }
        } else if (delta.type === "text_delta" || block?.type === "text") {
          state.visibleStarted = true;
          const text = String(delta.text || "");
          state.textChars += text.length;
          if (!state.textRefusalMatched && textSample.length < 1400) {
            textSample += text;
            const verdict = classifyRefusal(textSample);
            if (verdict.matched) {
              state.textRefusalMatched = true;
              state.textRule = verdict.index;
              state.textAtChars = state.textChars;
            }
          }
        } else if (delta.type === "input_json_delta") {
          state.visibleStarted = true;
          state.toolInputChars += String(delta.partial_json || "").length;
        } else if (delta.type !== "signature_delta") {
          state.visibleStarted = true;
        }
        break;
      }
      case "message_delta":
        if (typeof event.delta?.stop_reason === "string") state.stopReason = event.delta.stop_reason;
        if (Number.isFinite(event.usage?.output_tokens)) state.outputTokens = event.usage.output_tokens;
        break;
      case "error":
        state.upstreamError = true;
        break;
      default:
        break;
    }
  }

  return {
    push(chunk) {
      buffer += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      for (;;) {
        const match = /\r?\n\r?\n/.exec(buffer);
        if (!match) break;
        const raw = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        if (raw.trim()) handle(raw);
      }
    },
    end() {
      buffer += decoder.end();
      for (;;) {
        const match = /\r?\n\r?\n/.exec(buffer);
        if (!match) break;
        const raw = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        if (raw.trim()) handle(raw);
      }
      if (buffer.trim()) handle(buffer);
      buffer = "";
      reasoningSample = "";
      textSample = "";
      return { ...state };
    },
    snapshot() {
      return { ...state };
    }
  };
}
