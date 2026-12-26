import type { AgentSkillFiles } from "@t3tools/contracts/agentFiles";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SkillName } from "@t3tools/contracts/agentFiles";
import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
} from "@t3tools/client-runtime/state/filesystem";
import { appendBrowsePathSegment } from "@t3tools/client-runtime/state/projects";
import {
  atomCommandFailureMessage,
  type AtomCommandResult,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { getMessages, T, useGT, Var } from "gt-react";
import { FolderIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { getEnvironmentBrowsePlatform } from "~/components/CommandPalette.logic";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import { agentFilesEnvironment } from "~/state/agentFiles";
import { useEnvironment } from "~/state/environments";
import { filesystemEnvironment } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl, SelectControl, TextControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { fileDocument } from "./agentFilesTree.logic";
import { Listed } from "./AgentFilesPage";
import { useAgentFileTabs } from "./useAgentFileTabs";

export type SkillScreenName = "create" | "import" | "link";

const isSkillName = Schema.is(SkillName);
const MAX_FOLDERS_SHOWN = 100;

/** Create a skill, import a folder or link a repository, on the machine the page shows. */
export function SkillScreen({
  name,
  environmentId,
}: {
  readonly name: SkillScreenName;
  readonly environmentId: EnvironmentId;
}) {
  const query = useEnvironmentQuery(agentFilesEnvironment.skills({ environmentId, input: {} }));
  if (name === "link") {
    return <LinkScreen environmentId={environmentId} onLinked={query.refresh} />;
  }
  return (
    <Listed query={query}>
      {(files) =>
        name === "create" ? (
          <CreateScreen environmentId={environmentId} files={files} onCreated={query.refresh} />
        ) : (
          <ImportScreen environmentId={environmentId} files={files} onImported={query.refresh} />
        )
      }
    </Listed>
  );
}

/** Runs one change at a time and keeps why the last one failed. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async <A, E>(
    run: () => Promise<AtomCommandResult<A, E>>,
    onDone: (value: A) => void,
  ) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await run();
    setBusy(false);
    if (result._tag === "Success") onDone(result.value);
    else if (!isAtomCommandInterrupted(result)) {
      setError(atomCommandFailureMessage(result, await getMessages()));
    }
  };
  return { busy, error, setError, submit };
}

function Failure({ children }: { readonly children: string | null }) {
  return children === null ? null : (
    <p role="alert" className="mt-3 text-sm text-destructive-foreground">
      {children}
    </p>
  );
}

function Footer({
  busy,
  onSubmit,
  children,
}: {
  readonly busy: boolean;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}) {
  const { back } = useSettingsWindowLocation();
  return (
    <>
      <Button size="sm" disabled={busy} onClick={onSubmit}>
        {children}
      </Button>
      <Button size="sm" variant="outline" onClick={back}>
        <T>Cancel</T>
      </Button>
    </>
  );
}

function useLocationChoice(files: AgentSkillFiles) {
  const [chosen, setChosen] = useState<string | null>(null);
  const location = files.ownLocations.find(({ path }) => path === chosen) ?? files.ownLocations[0];
  const row = (
    <Row
      name={<T>For</T>}
      help={location === undefined ? <T>No agent here reads skills.</T> : location.location}
      control={
        <SelectControl
          value={location?.path ?? null}
          options={files.ownLocations.map(({ path, location: shown, agents }) => ({
            value: path,
            label: (
              <span>
                {agents.join(", ")} <span className="text-muted-foreground">{shown}</span>
              </span>
            ),
          }))}
          onChange={setChosen}
        />
      }
    />
  );
  return { location, row };
}

function CreateScreen({
  environmentId,
  files,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly files: AgentSkillFiles;
  readonly onCreated: () => void;
}) {
  const gt = useGT();
  const { back } = useSettingsWindowLocation();
  const tabs = useAgentFileTabs("agents-skills", environmentId);
  const create = useAtomCommand(agentFilesEnvironment.createSkill, { reportFailure: false });
  const { busy, error, setError, submit } = useSubmit();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const { location, row } = useLocationChoice(files);
  const onSubmit = () => {
    if (location === undefined) return;
    if (!isSkillName(name)) {
      setError(gt`Use lowercase letters, digits and single dashes for the name.`);
      return;
    }
    void submit(
      () =>
        create({
          environmentId,
          input: {
            location: location.path,
            name,
            ...(description.trim() === "" ? {} : { description }),
          },
        }),
      ({ path }) => {
        onCreated();
        tabs.open(fileDocument(path));
        back();
      },
    );
  };
  return (
    <SubScreen
      title={<T>Create a skill</T>}
      footer={
        <Footer busy={busy} onSubmit={onSubmit}>
          <T context="verb, create the skill">Create</T>
        </Footer>
      }
    >
      <div data-saves-by-button>
        <Section title="">
          <Row
            name={<T>Name</T>}
            help={<T>Lowercase, with dashes. For example: release-notes</T>}
            control={
              <TextControl
                value={name}
                onCommit={(value) => setName(value.trim())}
                autoComplete="off"
                spellCheck={false}
              />
            }
          />
          <Row
            name={<T>When to use it</T>}
            help={<T>Agents read this to decide. You can change it later.</T>}
            control={<TextControl value={description} onCommit={setDescription} />}
          />
          {row}
        </Section>
      </div>
      <Failure>{error}</Failure>
    </SubScreen>
  );
}

function ImportScreen({
  environmentId,
  files,
  onImported,
}: {
  readonly environmentId: EnvironmentId;
  readonly files: AgentSkillFiles;
  readonly onImported: () => void;
}) {
  const gt = useGT();
  const { back } = useSettingsWindowLocation();
  const tabs = useAgentFileTabs("agents-skills", environmentId);
  const importSkill = useAtomCommand(agentFilesEnvironment.importSkill, { reportFailure: false });
  const { busy, error, submit } = useSubmit();
  const [folder, setFolder] = useState("~/");
  const { location, row } = useLocationChoice(files);
  const onSubmit = () => {
    if (location === undefined) return;
    void submit(
      () => importSkill({ environmentId, input: { location: location.path, folder } }),
      ({ path, skippedLinks }) => {
        if (skippedLinks > 0) {
          toastManager.add({
            type: "warning",
            title: gt`Imported without its links`,
            description: gt`${{ count: skippedLinks }} links in the folder were not copied.`,
          });
        }
        onImported();
        tabs.open(fileDocument(path));
        back();
      },
    );
  };
  return (
    <SubScreen
      title={<T>Import a folder</T>}
      help={<T>Copies a folder with a SKILL.md into your own skills.</T>}
      footer={
        <Footer busy={busy} onSubmit={onSubmit}>
          <T context="verb, import the folder">Import</T>
        </Footer>
      }
    >
      <Section title="">
        {row}
        <FolderRow environmentId={environmentId} value={folder} onChange={setFolder} />
      </Section>
      <Failure>{error}</Failure>
    </SubScreen>
  );
}

function LinkScreen({
  environmentId,
  onLinked,
}: {
  readonly environmentId: EnvironmentId;
  readonly onLinked: () => void;
}) {
  const { back } = useSettingsWindowLocation();
  const link = useAtomCommand(agentFilesEnvironment.linkRepository, { reportFailure: false });
  const { busy, error, submit } = useSubmit();
  const [folder, setFolder] = useState("~/");
  const onSubmit = () =>
    void submit(
      () => link({ environmentId, input: { folder } }),
      () => {
        onLinked();
        back();
      },
    );
  return (
    <SubScreen
      title={<T>Link a repo</T>}
      help={<T>Shows your own copy of a skills or plugin repo here, so you can edit it.</T>}
      footer={
        <Footer busy={busy} onSubmit={onSubmit}>
          <T context="verb, link the repository">Link</T>
        </Footer>
      }
    >
      <Section title="">
        <FolderRow environmentId={environmentId} value={folder} onChange={setFolder} />
      </Section>
      <Failure>{error}</Failure>
    </SubScreen>
  );
}

function FolderRow({
  environmentId,
  value,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const machine = useEnvironment(environmentId);
  const platform = getEnvironmentBrowsePlatform(machine?.serverConfig?.environment.platform.os);
  const browse = getFilesystemBrowsePath(value, platform, true);
  const query = useEnvironmentQuery(
    browse.isBrowsing && browse.directoryPath.length > 0
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: browse.directoryPath },
        })
      : null,
  );
  const { visibleEntries } = filterFilesystemBrowseEntries(
    query.data?.entries ?? [],
    browse.filterQuery,
  );
  const more = visibleEntries.length - MAX_FOLDERS_SHOWN;
  return (
    <Row
      wide
      name={<T>Folder</T>}
      help={
        <T>
          On <Var>{machine?.label ?? ""}</Var>. Type a path or choose one below.
        </T>
      }
      control={
        <div className="w-full">
          <div className="flex gap-2">
            <Input
              size="sm"
              font="mono"
              className="min-w-0 flex-1"
              aria-label={gt`Folder`}
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(event) => onChange(event.currentTarget.value)}
            />
            <ButtonControl
              disabled={!browse.canBrowseUp || browse.parentPath === null}
              onClick={() => browse.parentPath !== null && onChange(browse.parentPath)}
            >
              <T context="go to the folder above">Up</T>
            </ButtonControl>
          </div>
          <div className="mt-2 h-56 overflow-y-auto rounded-md border border-border p-1">
            {visibleEntries.slice(0, MAX_FOLDERS_SHOWN).map((entry) => (
              <button
                key={entry.fullPath}
                type="button"
                className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-start text-sm outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
                onClick={() => onChange(appendBrowsePathSegment(browse.directoryPath, entry.name))}
              >
                <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{entry.name}</span>
              </button>
            ))}
            {query.error !== null || more > 0 ? (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                {query.error ?? (
                  <T>
                    <Var>{more}</Var> more. Keep typing to find one.
                  </T>
                )}
              </p>
            ) : null}
          </div>
        </div>
      }
    />
  );
}
