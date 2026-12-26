import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { describe, expect, it } from "vite-plus/test";

import {
  mcpServerSecretSlots,
  reportSecretCopy,
  secretCopySlot,
  type SecretCopyOutcome,
} from "./secretCopy.logic";

const slot = secretCopySlot({ kind: "textGenerator", textGeneratorId: "work", field: "apiKey" })!;
const outcome = (machine: string, result: SecretCopyOutcome["result"]): SecretCopyOutcome => ({
  target: { environmentId: EnvironmentId.make(machine), label: machine },
  item: { slot, label: "Work key" },
  result,
});

describe("reportSecretCopy", () => {
  it("names each machine's refusal in plain words and offers replacing only held keys", () => {
    const report = reportSecretCopy([
      outcome("a", { outcome: "copied" }),
      outcome("b", { outcome: "exists" }),
      outcome("c", { outcome: "refused", reason: "relay_address_refused" }),
      outcome("d", { outcome: "refused", reason: "destination_mismatch" }),
      outcome("e", { outcome: "refused", reason: "policy_locked" }),
      outcome("f", { outcome: "refused", reason: "link_not_full_access" }),
    ]);
    expect(report.copiedTo).toEqual(["a"]);
    expect(report.replaceable.map(({ target }) => target.label)).toEqual(["b"]);
    expect(report.lines).toEqual([
      "b already has its own key for Work key.",
      "Could not copy Work key to c: only direct addresses are allowed, not T3 Connect.",
      "Could not copy Work key to d: it uses a different address for this server.",
      "Could not copy Work key to e: it is managed by your organization.",
      "Could not copy Work key to f: the link is not full access, so upgrade the link.",
    ]);
  });
});

describe("mcpServerSecretSlots", () => {
  it("lists only saved sensitive values, as headers for HTTP and variables for commands", () => {
    const http = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://mcp.example.com",
        headers: [
          { name: "Authorization", value: "", sensitive: true, valueRedacted: true },
          { name: "X-Plain", value: "1", sensitive: false },
          { name: "X-Unsaved", value: "typed", sensitive: true },
        ],
      },
    } as unknown as McpServerConfig;
    expect(mcpServerSecretSlots("docs", http).map(({ slot: s }) => s)).toEqual([
      { kind: "mcpServer", server: "docs", variable: "header", name: "Authorization" },
    ]);
    const stdio = {
      enabled: true,
      transport: {
        type: "stdio",
        command: "run",
        args: [],
        env: [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
      },
    } as unknown as McpServerConfig;
    expect(mcpServerSecretSlots("local", stdio).map(({ slot: s }) => s)).toEqual([
      { kind: "mcpServer", server: "local", variable: "env", name: "TOKEN" },
    ]);
  });
});
