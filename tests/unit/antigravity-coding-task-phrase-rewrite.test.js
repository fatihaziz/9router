import { describe, expect, it } from "vitest";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { openaiToAntigravityRequest } from "../../open-sse/translator/request/openai-to-gemini.js";

const MODEL = "gemini-3.8-flash-high";
const TRIGGER = "You are pair programming with a user to solve coding tasks. Be concise, practical, and tool-aware.";
const REPLACEMENT = "work on their coding tasks. Keep responses concise and practical, and use the available tools when they help.";

function transform(systemText, secondSystemPart) {
  const translated = openaiToAntigravityRequest(MODEL, {
    messages: [
      { role: "system", content: systemText },
      { role: "user", content: TRIGGER },
    ],
  }, false);
  if (secondSystemPart) translated.request.systemInstruction.parts.push({ text: secondSystemPart });
  return new AntigravityExecutor().transformRequest(MODEL, translated, false, {}).request;
}

describe("Antigravity coding instruction compatibility", () => {
  it("rewrites the affected phrase in each system part without altering the user message", () => {
    const request = transform(`Before.\n${TRIGGER}\nAfter.`,
      "Help the user SOLVE CODING TASKS.\nBE CONCISE, PRACTICAL, AND TOOL-AWARE. Then report the result.");
    expect(request.systemInstruction.parts[0].text).toContain(
      `Before.\nYou are pair programming with a user to ${REPLACEMENT}\nAfter.`,
    );
    expect(request.systemInstruction.parts[1].text).toBe(
      `Help the user ${REPLACEMENT} Then report the result.`,
    );
    expect(request.contents[0].parts[0].text).toBe(TRIGGER);
  });

  it("preserves unrelated system text", () => {
    const text = "Explain the result in plain English.";
    expect(transform(text).systemInstruction.parts[0].text).toContain(text);
  });
});
