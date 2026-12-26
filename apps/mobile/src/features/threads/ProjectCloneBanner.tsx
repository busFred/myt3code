import {
  projectCloneDisplayName,
  type ProjectCloneSnapshot,
  type ProjectCloneSubmodules,
} from "@t3tools/contracts/projectClone";
import { projectCloneProgressSummary } from "@t3tools/client-runtime/contract-labels";
import { T, useGT, useMessages, Var, part, plural } from "gt-react-native";
import { View, ScrollView } from "react-native";
import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { cn } from "../../lib/cn";
import { AppText as Text } from "../../components/ui/AppText";
import { SelectionRow } from "../../components/ui/SelectionRow";

export function ProjectCloneBanner(props: {
  readonly clone: ProjectCloneSnapshot;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onRemove: () => void;
  /** Fetches the chosen submodules of a done clone; no paths skips them. */
  readonly onFetchSubmodules: (paths: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { clone } = props;
  const name = projectCloneDisplayName(clone);
  if (clone.phase === "done" && clone.submodules) {
    if (clone.submodules.status === "fetching") {
      return (
        <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3">
          <AppActivityIndicator size="small" />
          <Text className="min-w-0 flex-1 font-t3-medium text-sm" numberOfLines={1}>
            {gt`Fetching submodules for ${{ name }}`}
          </Text>
          <BannerAction label={gt`Cancel`} onPress={props.onCancel} />
        </View>
      );
    }
    return (
      <SubmodulePicker
        name={name}
        submodules={clone.submodules}
        onFetch={props.onFetchSubmodules}
      />
    );
  }
  if (clone.phase === "running") {
    return (
      <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3">
        <AppActivityIndicator size="small" />
        <View className="min-w-0 flex-1">
          <Text className="font-t3-medium text-sm" numberOfLines={1}>
            <T>
              Cloning <Var>{name}</Var>
            </T>
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {projectCloneProgressSummary(clone, m)}
          </Text>
        </View>
        <BannerAction label={gt`Cancel`} onPress={props.onCancel} />
      </View>
    );
  }
  const cancelled = clone.phase === "cancelled";
  return (
    <View
      className={cn(
        "rounded-2xl border px-3.5 py-3",
        cancelled ? "border-warning-border bg-warning" : "border-danger-border bg-danger",
      )}
    >
      <Text
        className={cn(
          "font-t3-medium text-sm",
          cancelled ? "text-warning-foreground" : "text-danger-foreground",
        )}
        numberOfLines={1}
      >
        {cancelled ? gt`Cancelled cloning ${{ name }}` : gt`Failed to clone ${{ name }}`}
      </Text>
      {clone.error ? (
        <Text className="mt-0.5 text-xs text-danger-foreground" numberOfLines={3}>
          {clone.error}
        </Text>
      ) : null}
      <View className="mt-2 flex-row justify-end gap-2">
        <BannerAction label={gt`Remove project`} onPress={props.onRemove} />
        <BannerAction label={gt`Retry`} onPress={props.onRetry} />
      </View>
    </View>
  );
}

/** The submodules of a done clone, all ticked at first, to fetch or skip. */
function SubmodulePicker(props: {
  readonly name: string;
  readonly submodules: ProjectCloneSubmodules;
  readonly onFetch: (paths: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const { entries } = props.submodules;
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(entries.map((entry) => entry.path)),
  );
  const chosen = entries.filter((entry) => selected.has(entry.path)).map((entry) => entry.path);
  const allSelected = chosen.length === entries.length;
  const failed = props.submodules.status === "failed";
  const count = entries.length;
  const toggle = (path: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  return (
    <View
      className={cn(
        "gap-2 rounded-2xl border px-3.5 py-3",
        failed ? "border-danger-border bg-danger" : "border-border bg-card",
      )}
    >
      <View className="gap-0.5">
        <Text
          className={cn("font-t3-medium text-sm", failed && "text-danger-foreground")}
          numberOfLines={2}
        >
          {failed
            ? gt`Failed to fetch submodules for ${{ name: props.name }}`
            : gt`${plural(
                { count },
                {
                  one: part`${{ name: props.name }} has ${{ count }} submodule`,
                  other: part`${{ name: props.name }} has ${{ count }} submodules`,
                },
              )}`}
        </Text>
        <Text
          className={cn("text-xs", failed ? "text-danger-foreground" : "text-foreground-muted")}
          numberOfLines={3}
        >
          {failed && props.submodules.error
            ? props.submodules.error
            : gt`They are not fetched yet. Choose which to fetch.`}
        </Text>
      </View>
      <ScrollView className="rounded-2xl" style={{ maxHeight: 224 }} nestedScrollEnabled>
        <SelectionRow
          role="checkbox"
          title={gt`Select all`}
          subtitle={gt`${{ selected: chosen.length }} of ${{ total: count }}`}
          selected={allSelected}
          isFirst
          onPress={() =>
            setSelected(allSelected ? new Set() : new Set(entries.map((entry) => entry.path)))
          }
        />
        {entries.map((entry, index) => (
          <SelectionRow
            key={entry.path}
            role="checkbox"
            title={entry.path}
            {...(entry.url ? { subtitle: entry.url } : {})}
            selected={selected.has(entry.path)}
            isLast={index === entries.length - 1}
            onPress={() => toggle(entry.path)}
          />
        ))}
      </ScrollView>
      <View className="flex-row justify-end gap-2">
        <BannerAction
          label={gt({ context: "button, fetches no submodules" })`Skip`}
          onPress={() => props.onFetch([])}
        />
        <BannerAction
          label={gt`${plural(
            { count: chosen.length },
            {
              one: part`Fetch ${{ count: chosen.length }} submodule`,
              other: part`Fetch ${{ count: chosen.length }} submodules`,
            },
          )}`}
          disabled={chosen.length === 0}
          onPress={() => props.onFetch(chosen)}
        />
      </View>
    </View>
  );
}

function BannerAction(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <Button
      label={props.label}
      tone="secondary"
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
    />
  );
}
