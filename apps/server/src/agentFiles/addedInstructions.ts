import type { AgentFeedbackMode } from "@t3tools/contracts/settings";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_QUESTION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as Effect from "effect/Effect";

import { buildCodexAdditionalContext } from "../provider/CodexDeveloperInstructions.ts";

/**
 * What T3 Code adds to a session of `driver` that has the browser and device tools, from the same
 * builders the adapters call. Undefined for an agent Settings does not show instructions of.
 */
export const addedInstructions = Effect.fn("addedInstructions")(function* (
  driver: ProviderDriverKind,
  agentFeedback: AgentFeedbackMode,
) {
  switch (driver as string) {
    case "claudeAgent": {
      // Loaded when asked for: the adapter brings the Claude SDK, which the server starts without.
      const { makeClaudeQueryOptions } = yield* Effect.promise(
        () => import("../orchestration-v2/Adapters/ClaudeAdapter.ts"),
      );
      const { systemPrompt } = makeClaudeQueryOptions({
        modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "default" },
        nativeThreadId: "",
        resume: false,
        cwd: null,
        mcpServers: { "t3-code": { type: "http", url: "" } },
        agentFeedback,
        browserToolsAvailable: true,
        deviceToolsAvailable: true,
      });
      return typeof systemPrompt === "object" && "append" in systemPrompt
        ? systemPrompt.append
        : undefined;
    }
    case "codex":
      return Object.values(
        buildCodexAdditionalContext({ agentFeedback, model: "" }, { browser: true, device: true }),
      )
        .map((entry) => entry.value.trim())
        .join("\n\n");
    case "antigravity": {
      const prompt = t3AcpPromptWithInstructions({
        prompt: "",
        state: {
          interactionMode: "default",
          hasT3Mcp: true,
          hasBrowserTools: true,
          hasDeviceTools: true,
        },
      });
      return [
        prompt.slice(0, prompt.lastIndexOf("<user_request>")).trim(),
        buildRuntimeInstructions({ agentFeedback, harness: "Antigravity" }),
      ].join("\n\n");
    }
    case "muse":
      return [
        buildRuntimeInstructions({ agentFeedback, harness: "Muse Code" }),
        T3_CODE_QUESTION_INSTRUCTIONS,
        T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim(),
      ].join("\n\n");
    default:
      return undefined;
  }
});
