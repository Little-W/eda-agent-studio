import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

describe("ChatGPT account login", () => {
  const request = (input: unknown) => ({
    type: "agent_core.auth.chatgpt.request",
    requestId: "req-1",
    input,
  });

  it.each([
    { action: "account" },
    { action: "start", method: "browser" },
    { action: "start", method: "device" },
    { action: "status", loginId: "login-1" },
    { action: "cancel", loginId: "login-1" },
  ])("accepts $action requests", (input) => {
    expect(SessionInboundMessageSchema.parse(request(input))).toEqual(request(input));
  });

  it.each([{ action: "start" }, { action: "cancel", loginId: "" }, { action: "status" }])(
    "requires the fields for $action",
    (input) => expect(SessionInboundMessageSchema.safeParse(request(input)).success).toBe(false),
  );

  it("delivers a pending device authorization through the generated WebSocket validator", () => {
    const message = {
      type: "agent_core.auth.chatgpt.response",
      payload: {
        requestId: "req-1",
        error: null,
        result: {
          status: "pending",
          loginId: "login-1",
          authUrl: "https://auth.openai.com/codex/device",
          userCode: "TEST-CODE",
        },
      },
    };
    expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
    expect(validateWSOutboundMessage({ type: "session", message })).toMatchObject({
      success: true,
      data: { type: "session", message },
    });
  });
});
