import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ServerProvider } from "@t3tools/contracts/server";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { mSource } from "gt-react";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { collectLimitGroups } from "./limitGroups";

const now = Date.parse("2026-12-24T12:00:00.000Z");
const decodeProvider = Schema.decodeUnknownSync(ServerProvider);
const provider = (driver: string, instanceId: string, fields: Record<string, unknown>) =>
  decodeProvider({
    driver,
    instanceId,
    displayName: instanceId,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    checkedAt: "2026-12-24T11:00:00.000Z",
    models: [],
    ...fields,
  });
const limits = (windows: readonly Record<string, unknown>[], more = {}) => ({
  usageLimits: { checkedAt: "2026-12-24T11:00:00.000Z", windows, ...more },
});
const window = (id: string, kind: string, label: string, usedPercent: number, hours = 5) => ({
  id,
  kind,
  label,
  usedPercent,
  resetsAt: new Date(now + hours * 3_600_000).toISOString(),
});

it("lists every account once, with a reason where there is no number", () => {
  const claude = provider(
    "claudeAgent",
    "claude-1",
    limits([window("seven_day", "weekly", "Weekly", 46, 50)]),
  );
  const unread = provider(
    "claudeAgent",
    "claude-2",
    limits([], { unavailable: { reason: "probeFailed", message: "Sign in again." } }),
  );
  const bare = provider("pi", "pi", limits([], { unavailable: { reason: "unsupported" } }));
  const antigravity = provider(
    "antigravity",
    "antigravity",
    limits([
      window("gemini-5h", "session", "Session", 0),
      window("gemini-weekly", "weekly", "Weekly", 98),
      window("3p-weekly", "weekly", "Claude and GPT weekly", 50),
    ]),
  );
  const presentations: LimitPresentations = new Map(
    [
      [claude, unread, bare],
      [claude, unread, antigravity],
    ].map((providers, index) => [
      EnvironmentId.make(`machine-${index}`),
      { entry: { target: { label: `Machine ${index}` } }, serverConfig: { providers } },
    ]),
  );
  const groups = collectLimitGroups(presentations, now, String, mSource);
  expect(
    groups.map(({ label, heads, lines }) => [
      label,
      heads,
      lines.map(({ name, cells }) => [name, ...cells.map((c) => c.remaining ?? c.reason)]),
    ]),
  ).toEqual([
    [
      "claudeAgent",
      ["Weekly"],
      [
        ["claude-1", 54],
        ["claude-2", "Sign in again."],
      ],
    ],
    [
      "antigravity",
      ["Session", "Weekly"],
      [
        ["Gemini", 100, 2],
        ["Claude and GPT", "Not reported for this account", 50],
      ],
    ],
  ]);
  expect(groups[0]?.lines[1]?.account?.environments).toHaveLength(2);
});
