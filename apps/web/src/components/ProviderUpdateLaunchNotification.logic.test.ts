import { getProviderUpdateRunToastView } from "@t3tools/client-runtime/provider-update-all";
import { canUpdateProvider } from "@t3tools/client-runtime/provider-update";
import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  canOneClickUpdateProviderCandidate,
  isProviderUpdateCandidate,
  type ProviderUpdateCandidate,
} from "@t3tools/client-runtime/provider-update-all";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  reuseProviderUpdateCandidates,
  getProviderUpdateRows,
} from "./ProviderUpdateLaunchNotification.logic";

const checkedAt = "2026-04-23T10:00:00.000Z";
const sessionStartedAt = "2026-04-23T09:59:00.000Z";
const laterCheckedAt = "2026-04-23T10:01:00.000Z";

const driver = (value: string) => ProviderDriverKind.make(value);
const instanceId = (value: string) => ProviderInstanceId.make(value);

function provider(input: {
  readonly driver: ReturnType<typeof ProviderDriverKind.make>;
  readonly instanceId?: ReturnType<typeof ProviderInstanceId.make>;
  readonly enabled?: boolean;
  readonly version?: string | null;
  readonly latestVersion?: string | null;
  readonly canUpdate?: boolean;
  readonly updateCommand?: string | null;
  readonly updateState?: ServerProvider["updateState"];
  readonly advisoryStatus?: NonNullable<ServerProvider["versionAdvisory"]>["status"];
}): ServerProvider {
  const result: ServerProvider = {
    instanceId: input.instanceId ?? instanceId(String(input.driver)),
    driver: input.driver,
    enabled: input.enabled ?? true,
    installed: true,
    version: input.version ?? "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: input.advisoryStatus ?? "behind_latest",
      currentVersion: input.version ?? "1.0.0",
      latestVersion: "latestVersion" in input ? input.latestVersion : "1.1.0",
      updateCommand: "updateCommand" in input ? input.updateCommand : "npm install -g provider",
      canUpdate: input.canUpdate ?? true,
      checkedAt,
      message: "Update available.",
    },
  };

  if (input.updateState) {
    return { ...result, updateState: input.updateState };
  }

  return result;
}

function updateCandidate(input: Parameters<typeof provider>[0]): ProviderUpdateCandidate {
  return provider(input) as ProviderUpdateCandidate;
}

describe("provider update launch notification logic", () => {
  it("keeps update targets across check-time refreshes until the chosen instance changes", () => {
    const a = provider({ driver: driver("codex"), instanceId: instanceId("codex-a") });
    const b = provider({ driver: driver("codex"), instanceId: instanceId("codex-b") });
    const at = (id: string, time: string): ServerProvider => ({
      ...(id === "codex-a" ? a : b),
      checkedAt: time,
    });
    const first = reuseProviderUpdateCandidates(null, [
      at("codex-a", laterCheckedAt),
      at("codex-b", checkedAt),
    ]);
    expect(first.map((candidate) => candidate.instanceId)).toEqual(["codex-a"]);

    const refreshedA = reuseProviderUpdateCandidates(first, [
      at("codex-a", "2026-04-23T10:01:30.000Z"),
      at("codex-b", checkedAt),
    ]);
    expect(refreshedA).toBe(first);

    const refreshedB = reuseProviderUpdateCandidates(refreshedA, [
      at("codex-a", "2026-04-23T10:01:30.000Z"),
      at("codex-b", "2026-04-23T10:02:00.000Z"),
    ]);
    expect(refreshedB.map((candidate) => candidate.instanceId)).toEqual(["codex-b"]);
  });

  it("updates each outdated ACP Registry agent on its own", () => {
    const copilot = {
      ...updateCandidate({
        driver: driver("acpRegistry"),
        instanceId: instanceId("acpRegistry_github_copilot"),
        latestVersion: "1.0.120",
        updateCommand: "copilot registry install 1.0.120",
      }),
      displayName: "GitHub Copilot",
    };
    const other = updateCandidate({
      driver: driver("acpRegistry"),
      instanceId: instanceId("acpRegistry_other_agent"),
      latestVersion: "2.0.0",
      updateCommand: "other registry install 2.0.0",
    });

    expect(reuseProviderUpdateCandidates(null, [copilot, other])).toHaveLength(2);
    expect(canOneClickUpdateProviderCandidate(copilot, [copilot, other])).toBe(true);
    expect(canOneClickUpdateProviderCandidate(other, [copilot, other])).toBe(true);

    const failed = (finishedAt: string) => ({
      status: "failed" as const,
      startedAt: checkedAt,
      finishedAt,
      message: "Update failed: offline",
      output: null,
    });
    expect(
      getProviderUpdateRows([
        { ...copilot, updateState: failed(laterCheckedAt) },
        { ...other, updateState: failed(checkedAt) },
      ]).map(({ name }) => name),
    ).toEqual(["GitHub Copilot", "ACP Registry"]);
    expect(
      getProviderUpdateRunToastView([
        {
          environmentId: EnvironmentId.make("Linux"),
          machineLabel: "Linux",
          driver: copilot.driver,
          instanceId: copilot.instanceId,
          displayName: copilot.displayName,
          result: AsyncResult.failure(Cause.die(new Error("offline"))),
        },
      ]),
    ).toMatchObject({ description: "Linux · GitHub Copilot: offline" });
  });

  it("offers one-click updates for a managed runtime that has no update command", () => {
    const candidate = updateCandidate({
      driver: driver("antigravity"),
      latestVersion: "1.5.18",
      updateCommand: null,
    });
    const manual = updateCandidate({
      driver: driver("antigravity"),
      latestVersion: "1.5.18",
      canUpdate: false,
      updateCommand: null,
    });

    expect(canOneClickUpdateProviderCandidate(candidate, [candidate])).toBe(true);
    expect(canOneClickUpdateProviderCandidate(manual, [manual])).toBe(false);
    expect(canUpdateProvider(candidate)).toBe(true);
    expect(canUpdateProvider(manual)).toBe(false);
  });

  it("keeps a failed update listed beside newer ones until it is dismissed", () => {
    const updating = (
      name: string,
      status: "queued" | "running" | "succeeded" | "failed",
      time: string | null,
    ) =>
      provider({
        driver: driver(name),
        updateState: {
          status,
          startedAt: status === "queued" ? null : checkedAt,
          finishedAt: time,
          message: status === "failed" ? "Update command exited with code 1." : null,
          output: null,
        },
      });
    const providers = [
      updating("opencode", "queued", null),
      updating("claudeAgent", "failed", checkedAt),
      updating("codex", "succeeded", laterCheckedAt),
      updating("cursor", "running", null),
      updating("grok", "failed", "2026-04-23T09:00:00.000Z"),
    ];
    const rows = getProviderUpdateRows(providers, { visibleAfterIso: sessionStartedAt });
    expect(rows.map(({ key, status }) => [key, status])).toEqual([
      ["cursor", "running"],
      ["claudeAgent", "failed"],
      ["codex", "done"],
      ["opencode", "waiting"],
    ]);
    const failed = rows.find(({ status }) => status === "failed")!;
    expect(failed.detail).toBe("Update command exited with code 1.");
    expect(
      getProviderUpdateRows(providers, {
        visibleAfterIso: sessionStartedAt,
        dismissedKeys: new Set([failed.dismissKey!]),
      }).map(({ key }) => key),
    ).toEqual(["cursor", "codex", "opencode"]);
  });
});

it("does not offer incompatible latest versions and restores suggestions after policy relaxation", () => {
  const installed = provider({ driver: driver("codex") });
  for (const latestVersionStatus of ["broken", "unsupported", "supported", "unknown"] as const) {
    const snapshot: ServerProvider = {
      ...installed,
      compatibilityAdvisory: {
        status: "supported",
        latestVersionStatus,
        message: null,
        recommendedRange: null,
        recommendedVersion: null,
      },
    };
    const expected = latestVersionStatus === "supported" || latestVersionStatus === "unknown";
    expect(isProviderUpdateCandidate(snapshot)).toBe(expected);
    expect(canUpdateProvider(snapshot)).toBe(expected);
  }
});
