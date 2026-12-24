import { useAtomValue } from "@effect/atom-react";
import {
  type HostStorageSummary,
  percentOf,
  summarizeHostStorage,
} from "@t3tools/client-runtime/host-storage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HostPressureLevel,
  HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, plural, part } from "gt-react";
import { use, useState, useSyncExternalStore } from "react";

import { cn } from "../../lib/utils";
import { useEnvironment } from "../../state/environments";
import { MenuGroup, MenuGroupLabel, MenuItem, MenuItemDetail, MenuItemLabel } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatBytes } from "../../lib/formatBytes";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { HiddenThreadContext } from "./backgroundThread";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadHeaderVisible } from "./ThreadHeaderVisible";
import { UsageRow, type UsageTone } from "./ThreadDetailsUsage";

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("thread-details:machine-load:idle"));

function subscribeDocumentVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function readDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const readServerDocumentVisible = () => true;

const toneOf = (level: HostPressureLevel | undefined): UsageTone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

function DiskTooltip({
  storage,
  diskPressure,
  pressureFreeBytes,
}: {
  readonly storage: HostStorageSummary;
  readonly diskPressure: HostPressureLevel | undefined;
  readonly pressureFreeBytes: number | null | undefined;
}) {
  const gt = useGT();
  const primaryFree = formatBytes(storage.primary.freeBytes);
  const primaryTotal = formatBytes(storage.primary.totalBytes);
  const diskCount = storage.disks.length;
  const hasWarning = diskPressure === "severe" || diskPressure === "elevated";
  const warningFreeBytes =
    storage.primarySource === "t3"
      ? pressureFreeBytes != null
        ? Math.min(storage.primary.freeBytes, pressureFreeBytes)
        : storage.primary.freeBytes
      : (pressureFreeBytes ?? null);
  const warningFree = warningFreeBytes === null ? null : formatBytes(warningFreeBytes);
  const singleDiskMatchesGauge =
    diskCount === 1 &&
    (storage.primarySource === "disks" ||
      (storage.disks[0]!.totalBytes === storage.primary.totalBytes &&
        storage.disks[0]!.freeBytes === storage.primary.freeBytes));
  const showDiskBreakdown = diskCount > 1 || (diskCount === 1 && !singleDiskMatchesGauge);

  let summaryHeadline: string;
  let summaryDetail: string;
  if (diskCount > 1 && storage.combined !== null) {
    const totalUsed = formatBytes(storage.combined.usedBytes);
    const totalCapacity = formatBytes(storage.combined.totalBytes);
    const totalFree = formatBytes(storage.combined.freeBytes);
    summaryHeadline = gt`${{ free: totalFree }} free across ${plural(
      { count: diskCount },
      {
        one: part`${{ count: diskCount }} disk`,
        other: part`${{ count: diskCount }} disks`,
      },
    )}`;
    summaryDetail = gt`${{ used: totalUsed }} / ${{ total: totalCapacity }} used (${{ percent: storage.combined.usedPercent }}%)`;
  } else if (singleDiskMatchesGauge) {
    summaryHeadline = gt`${{ free: primaryFree }} free of ${{ total: primaryTotal }}`;
    summaryDetail = gt`${{ percent: storage.primary.usedPercent }}% used · 1 disk · ${{ name: storage.disks[0]!.displayName }}`;
  } else {
    summaryHeadline = gt`${{ free: primaryFree }} free of ${{ total: primaryTotal }}`;
    summaryDetail = gt`${{ percent: storage.primary.usedPercent }}% used`;
  }

  return (
    <>
      {diskPressure === "severe" ? (
        <>
          <span className="text-error-foreground">
            {warningFree !== null
              ? gt`Almost out of disk space · ${{ free: warningFree }} free`
              : gt`Almost out of disk space`}
          </span>
          <span className="text-muted-foreground">
            {gt`Agents fail once the disk is full. Free space or remove unused worktrees.`}
          </span>
        </>
      ) : diskPressure === "elevated" ? (
        <span className="text-warning-foreground">
          {warningFree !== null
            ? gt`Running low on disk space · ${{ free: warningFree }} free`
            : gt`Running low on disk space`}
        </span>
      ) : null}
      <div
        className={
          hasWarning
            ? "mt-1.5 flex flex-col gap-0.5 border-t border-border/60 pt-1.5"
            : "flex flex-col gap-0.5"
        }
      >
        <span className="text-foreground">{summaryHeadline}</span>
        <span className="text-muted-foreground">{summaryDetail}</span>
      </div>
      {showDiskBreakdown ? (
        <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-0.5 border-t border-border/60 pt-1.5 tabular-nums">
          {storage.disks.map((disk) => (
            <div key={disk.mount} className="col-span-3 grid grid-cols-subgrid items-baseline">
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span
                  dir={disk.displayName === disk.mount ? "ltr" : "auto"}
                  className="truncate text-foreground"
                >
                  {disk.displayName}
                </span>
                {disk.isT3Storage ? (
                  <span className="shrink-0 text-3xs text-muted-foreground">T3</span>
                ) : null}
              </span>
              <span className="whitespace-nowrap text-end text-foreground/80">
                {`${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}`}
              </span>
              <span className="whitespace-nowrap text-end text-muted-foreground">
                {`${disk.usedPercent}%`}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** CPU, memory and disk on the machine the thread runs on, colored by whether work there stalls. */
export function ThreadDetailsMachineLoad({
  environmentId,
  display = "panel",
}: {
  readonly environmentId: EnvironmentId;
  readonly display?: "panel" | "header" | "menu";
}) {
  const gt = useGT();
  const hiddenThread = use(HiddenThreadContext);
  const documentVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    readDocumentVisible,
    readServerDocumentVisible,
  );
  const pollingActive = !hiddenThread && documentVisible;
  const result = useAtomValue(
    pollingActive
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  // A reconnecting query keeps its last sample, also briefly after it reconnects. Live gauges
  // stay hidden until a sample newer than the one held when the connection dropped arrives.
  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  if (!connected || sample === null || sample === staleSample) {
    // A menu row that vanished would leave the menu empty.
    return display === "menu" ? (
      <MenuItem disabled>
        <MenuItemLabel>{gt`Machine load`}</MenuItemLabel>
        <MenuItemDetail>{gt`Unavailable`}</MenuItemDetail>
      </MenuItem>
    ) : null;
  }
  const snapshot = sample;
  const usedMemory = snapshot.totalMemoryBytes - snapshot.availableMemoryBytes;
  const storage = summarizeHostStorage(snapshot);
  const cpuTone = toneOf(pressure?.cpu);
  const ioTone = toneOf(pressure?.io);
  const ioDetail = gt`Some tasks are waiting for disk reads or writes.`;
  const cpuFill = snapshot.cpuUtilization === null ? null : percentOf(snapshot.cpuUtilization);
  const cpu = {
    label: gt({ context: "machine load row label" })`CPU`,
    fill: cpuFill,
    value: cpuFill === null ? gt`Unavailable` : `${cpuFill}%`,
    tone: cpuTone,
  };
  const memory = {
    label: gt({ context: "machine load row label" })`Memory`,
    fill: snapshot.totalMemoryBytes > 0 ? percentOf(usedMemory / snapshot.totalMemoryBytes) : null,
    value: `${formatBytes(usedMemory)} / ${formatBytes(snapshot.totalMemoryBytes)}`,
    tone: toneOf(pressure?.memory),
  };
  const disk = {
    label: gt({ context: "machine load row label" })`Disk`,
    fill: storage?.primary.usedPercent ?? null,
    value: storage
      ? `${formatBytes(storage.primary.usedBytes)} / ${formatBytes(storage.primary.totalBytes)}`
      : gt`Unavailable`,
    tone: toneOf(pressure?.disk),
  };
  if (display === "menu") {
    return (
      <MenuGroup>
        <MenuGroupLabel>{gt`Machine load`}</MenuGroupLabel>
        {[cpu, memory, disk].map(({ label, value, tone }) => (
          <MenuItem key={label} closeOnClick={false}>
            <MenuItemLabel>{label}</MenuItemLabel>
            <MenuItemDetail>
              <span
                className={
                  tone === "error"
                    ? "text-error-foreground"
                    : tone === "warning"
                      ? "text-warning-foreground"
                      : undefined
                }
              >
                {value}
              </span>
            </MenuItemDetail>
          </MenuItem>
        ))}
      </MenuGroup>
    );
  }
  if (display === "header") {
    return (
      <HeaderMachineLoad
        environmentId={environmentId}
        meters={[
          cpu,
          { ...memory, shortLabel: gt({ context: "abbreviated machine memory label" })`Mem` },
          disk,
        ]}
      />
    );
  }
  return (
    <ThreadDetailsSection
      headingId="thread-details-machine-load-heading"
      title={gt`Machine load`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(1.5rem,1fr)_auto] gap-x-3 text-xs">
        <UsageRow
          {...cpu}
          muted
          tooltip={
            <span className="text-foreground">
              {cpuTone === null
                ? gt`${plural(
                    { count: snapshot.cpuCount },
                    {
                      one: part`${{ count: snapshot.cpuCount }} CPU`,
                      other: part`${{ count: snapshot.cpuCount }} CPUs`,
                    },
                  )}`
                : gt`Some tasks are waiting for a free CPU.`}
            </span>
          }
        />
        <UsageRow
          {...memory}
          muted
          tooltip={
            <span className="text-foreground">
              {pressure?.memory === undefined || pressure.memory === "none"
                ? gt`${{ available: formatBytes(snapshot.availableMemoryBytes) }} available`
                : gt`Agents keep waiting while the system frees up memory.`}
            </span>
          }
        />
        {storage !== null ? (
          <UsageRow
            {...disk}
            muted
            ariaValue={gt`${{ used: formatBytes(storage.primary.usedBytes) }} of ${{ total: formatBytes(storage.primary.totalBytes) }} used, ${{ free: formatBytes(storage.primary.freeBytes) }} free`}
            tooltip={
              <DiskTooltip
                storage={storage}
                diskPressure={pressure?.disk}
                pressureFreeBytes={pressure?.diskFreeBytes}
              />
            }
          />
        ) : null}
        {ioTone !== null ? (
          <UsageRow
            label={gt({ context: "machine load row label" })`Disk I/O`}
            fill={null}
            tone={ioTone}
            value={
              ioTone === "error"
                ? gt({ context: "disk I/O wait time" })`High wait time`
                : gt({ context: "disk I/O wait time" })`Elevated wait time`
            }
            description={[ioDetail]}
            tooltip={ioDetail}
          />
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

export function ThreadHeaderMachineLoad({ environmentId }: { environmentId: EnvironmentId }) {
  return (
    <ThreadHeaderVisible>
      <ThreadDetailsMachineLoad environmentId={environmentId} display="header" />
    </ThreadHeaderVisible>
  );
}

function HeaderMachineLoad({
  environmentId,
  meters,
}: {
  environmentId: EnvironmentId;
  meters: readonly {
    label: string;
    shortLabel?: string;
    fill: number | null;
    value: string;
    tone: UsageTone;
  }[];
}) {
  const gt = useGT();
  const machineName = useEnvironment(environmentId)?.label;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            tabIndex={0}
            className="flex items-center gap-2 text-xs text-muted-foreground"
          />
        }
        aria-label={gt`Machine load`}
      >
        {meters.map(({ label, shortLabel, fill, tone }) => (
          <span key={label} className="flex items-center gap-1 whitespace-nowrap" aria-hidden>
            {shortLabel ?? label}
            <span className="h-1 w-6 bg-muted-foreground/25 forced-colors:outline">
              <span
                className={cn(
                  "block h-full forced-colors:bg-[Highlight]",
                  tone === "error"
                    ? "bg-error"
                    : tone === "warning"
                      ? "bg-warning"
                      : "bg-muted-foreground",
                )}
                style={{ width: `${fill ?? 0}%` }}
              />
            </span>
          </span>
        ))}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <div className="flex flex-col gap-0.5">
          {machineName ? <span className="font-medium">{machineName}</span> : null}
          {meters.map(({ label, value }) => (
            <span key={label}>{gt`${{ label }}: ${{ value }}`}</span>
          ))}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
