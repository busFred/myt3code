import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { describe, expect, it } from "vite-plus/test";

import { compareTaskRows, taskRowState } from "./scheduledTasks.logic";

const NOW = new Date(2026, 10, 24, 12, 0);
const at = (days: number, hours: number, minutes = 0) =>
  new Date(2026, 10, 24 + days, hours, minutes).toISOString();
const task = (title: string, fields: Partial<ScheduledTask> = {}) =>
  ({
    id: title,
    title,
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    ...fields,
  }) as ScheduledTask;
const label = (fields: Partial<ScheduledTask>) =>
  taskRowState(task("one", fields), NOW.getTime(), "24-hour").label;

describe("scheduled task rows", () => {
  it("puts the next run first, what has no time after it and what is held back last", () => {
    const rows = [
      task("paused", { enabled: false, nextRunAt: at(0, 12, 1) }),
      task("webhook"),
      task("later", { nextRunAt: at(2, 9) }),
      task("not allowed", { nextRunAt: at(0, 12, 2), blockedByPolicy: "No webhooks" }),
      task("soon", { nextRunAt: at(0, 12, 12) }),
    ];
    expect(rows.toSorted(compareTaskRows).map(({ title }) => title)).toEqual([
      "soon",
      "later",
      "webhook",
      "paused",
      "not allowed",
    ]);
  });

  it("names a weekday only while it can mean one day", () => {
    expect(label({ nextRunAt: at(0, 12, 12) })).toBe("in 12 min");
    expect(label({ nextRunAt: at(0, 18) })).toBe("18:00");
    expect(label({ nextRunAt: at(6, 9) })).toBe("Mon 09:00");
    expect(label({ nextRunAt: at(7, 9) })).not.toContain("Tue");
  });

  it("shows a failed run until the next one starts, but not on a paused task", () => {
    const failed = { lastRunStatus: "failed", lastRunAt: at(0, 11), nextRunAt: at(0, 13) } as const;
    expect(taskRowState(task("one", failed), NOW.getTime(), "24-hour")).toMatchObject({
      dot: "failed",
      label: "failed 1h ago",
    });
    expect(label({ ...failed, lastRunStatus: "running" })).toBe("running");
    expect(
      taskRowState(task("one", { ...failed, enabled: false }), NOW.getTime(), "24-hour").dot,
    ).toBe(null);
  });
});
