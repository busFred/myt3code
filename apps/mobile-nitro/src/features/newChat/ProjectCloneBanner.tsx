import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { projectCloneProgressSummary } from "@t3tools/client-runtime/contract-labels";
import {
  type AtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  projectCloneDisplayName,
  type ProjectCloneSnapshot,
  type ProjectCloneSubmodules,
} from "@t3tools/contracts/projectClone";
import { msg, part, plural } from "gt-i18n";
import { Text, View, ScrollView, ScrollViewContent } from "nitro-ui-renderer";
import { useState } from "react";
import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { leaveNewChatProject } from "../../state/newChat.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { sourceControlEnvironment } from "../../state/sourceControl.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";

async function runCloneAction(
  title: string,
  action: () => Promise<AtomCommandResult<unknown, unknown>>,
): Promise<boolean> {
  const result = await action();
  if (result._tag === "Success") return true;
  const error = squashAtomCommandFailure(result);
  alert(
    title,
    (error instanceof Error ? errorDisplayMessage(error, mNow) : null) ??
      mNow(msg("An error occurred.")),
  );
  return false;
}

/**
 * apps/mobile's ProjectCloneBanner above the new-thread composer: progress and Cancel while the
 * clone runs, then Retry or Remove project once it failed or was cancelled, and the submodule
 * choice once a clone with submodules is done.
 */
export function ProjectCloneBanner(props: {
  readonly clone: ProjectCloneSnapshot;
  readonly project: EnvironmentProject;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { clone, project } = props;
  const name = projectCloneDisplayName(clone);
  const ref = { environmentId: project.environmentId, input: { projectId: project.id } };
  const cancel = () =>
    void runCloneAction(m(msg("Failed to cancel clone")), () =>
      runAtomCommand(appAtomRegistry, sourceControlEnvironment.cancelProjectClone, ref, {
        reportFailure: false,
      }),
    );
  const retry = () =>
    void runCloneAction(m(msg("Failed to retry clone")), () =>
      runAtomCommand(appAtomRegistry, sourceControlEnvironment.retryProjectClone, ref, {
        reportFailure: false,
      }),
    );
  const remove = () =>
    void runCloneAction(m(msg("Failed to remove project")), () =>
      runAtomCommand(appAtomRegistry, projectEnvironment.delete, ref, { reportFailure: false }),
    ).then((removed) => {
      if (removed) leaveNewChatProject(project.environmentId, project.id);
    });

  if (clone.phase === "done" && clone.submodules) {
    if (clone.submodules.status === "fetching") {
      return (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            padding: 12,
            borderWidth: 1,
          }}
          style={{ background: theme.card, borderColor: theme.border, cornerRadius: 16 }}
        >
          <ActivityIndicator />
          <View layout={{ flex: 1 }}>
            <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
              {m(msg`Fetching submodules for ${{ name }}`)}
            </Text>
          </View>
          <Button label={m(msg("Cancel"))} compact onPress={cancel} />
        </View>
      );
    }
    const fetchSubmodules = (paths: ReadonlyArray<string>) =>
      void runCloneAction(m(msg("Failed to fetch submodules")), () =>
        runAtomCommand(
          appAtomRegistry,
          sourceControlEnvironment.fetchProjectCloneSubmodules,
          { environmentId: ref.environmentId, input: { ...ref.input, paths } },
          { reportFailure: false },
        ),
      );
    return <SubmodulePicker name={name} submodules={clone.submodules} onFetch={fetchSubmodules} />;
  }
  if (clone.phase === "running") {
    return (
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          padding: 12,
          borderWidth: 1,
        }}
        style={{ background: theme.card, borderColor: theme.border, cornerRadius: 16 }}
      >
        <ActivityIndicator />
        <View layout={{ flex: 1, gap: 2 }}>
          <Text
            fontSize={14}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={1}
            iosRenderer="label"
          >
            {m(msg`Cloning ${{ name }}`)}
          </Text>
          <Text fontSize={12} color={theme.secondary} numberOfLines={1} iosRenderer="label">
            {projectCloneProgressSummary(clone, m)}
          </Text>
        </View>
        <Button label={m(msg("Cancel"))} compact onPress={cancel} />
      </View>
    );
  }
  const cancelled = clone.phase === "cancelled";
  const foreground = cancelled ? theme.warningForeground : theme.danger;
  return (
    <View
      layout={{ gap: 4, padding: 12, borderWidth: 1 }}
      style={{
        background: cancelled ? theme.warningBackground : theme.dangerBackground,
        borderColor: cancelled ? theme.warningBorder : theme.dangerBorder,
        cornerRadius: 16,
      }}
    >
      <Text
        fontSize={14}
        fontWeight="medium"
        color={foreground}
        numberOfLines={1}
        iosRenderer="label"
      >
        {cancelled ? m(msg`Cancelled cloning ${{ name }}`) : m(msg`Failed to clone ${{ name }}`)}
      </Text>
      {clone.error ? (
        <Text fontSize={12} color={theme.danger} numberOfLines={3}>
          {clone.error}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
        <Button label={m(msg("Remove project"))} compact onPress={remove} />
        <Button label={m(msg("Retry"))} compact onPress={retry} />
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
  const theme = useTheme();
  const m = useMessages();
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
      layout={{ gap: 8, padding: 12, borderWidth: 1 }}
      style={{
        background: failed ? theme.dangerBackground : theme.card,
        borderColor: failed ? theme.dangerBorder : theme.border,
        cornerRadius: 16,
      }}
    >
      <View layout={{ gap: 2 }}>
        <Text
          fontSize={14}
          fontWeight="medium"
          color={failed ? theme.danger : theme.foreground}
          numberOfLines={2}
        >
          {failed
            ? m(msg`Failed to fetch submodules for ${{ name: props.name }}`)
            : m(
                msg`${plural(
                  { count },
                  {
                    one: part`${{ name: props.name }} has ${{ count }} submodule`,
                    other: part`${{ name: props.name }} has ${{ count }} submodules`,
                  },
                )}`,
              )}
        </Text>
        <Text fontSize={12} color={failed ? theme.danger : theme.secondary} numberOfLines={3}>
          {failed && props.submodules.error
            ? props.submodules.error
            : m(msg("They are not fetched yet. Choose which to fetch."))}
        </Text>
      </View>
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        isNestedScrollingEnabled
        layout={{ maxHeight: 224 }}
      >
        <ScrollViewContent>
          <SubmoduleRow
            title={m(msg("Select all"))}
            subtitle={m(msg`${{ selected: chosen.length }} of ${{ total: count }}`)}
            selected={allSelected}
            onPress={() =>
              setSelected(allSelected ? new Set() : new Set(entries.map((entry) => entry.path)))
            }
          />
          {entries.map((entry) => (
            <SubmoduleRow
              key={entry.path}
              title={entry.path}
              subtitle={entry.url}
              selected={selected.has(entry.path)}
              onPress={() => toggle(entry.path)}
            />
          ))}
        </ScrollViewContent>
      </ScrollView>
      <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button
          label={m(msg({ context: "button, fetches no submodules" })`Skip`)}
          compact
          onPress={() => props.onFetch([])}
        />
        <Button
          label={m(
            msg`${plural(
              { count: chosen.length },
              {
                one: part`Fetch ${{ count: chosen.length }} submodule`,
                other: part`Fetch ${{ count: chosen.length }} submodules`,
              },
            )}`,
          )}
          compact
          disabled={chosen.length === 0}
          onPress={() => props.onFetch(chosen)}
        />
      </View>
    </View>
  );
}

function SubmoduleRow(props: {
  readonly title: string;
  readonly subtitle: string | null;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 44,
        paddingTop: 6,
        paddingBottom: 6,
      }}
    >
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
          {props.title}
        </Text>
        {props.subtitle === null ? null : (
          <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
            {props.subtitle}
          </Text>
        )}
      </View>
      {props.selected ? <Icon name="checkmark" size={16} color={theme.primary} /> : null}
    </Pressable>
  );
}
