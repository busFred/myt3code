import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  PluginName,
  type SkillSendCheck,
  type SkillSendFile,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { getMessages, T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useEffectEvent, useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { agentFilesEnvironment } from "~/state/agentFiles";
import { useAtomCommand } from "~/state/use-atom-command";

import { everywhereMachinesAtom } from "../../everywhere/everywhereStore";
import { useSettingsWindowLocation } from "../../location";
import { ButtonControl } from "../../ui/controls";
import { Section } from "../../ui/Section";
import { SubScreen } from "../../ui/SubScreen";
import { isDirty } from "../agentFilesTree.logic";
import { useAgentFileTabs } from "../useAgentFileTabs";
import { shownPath, suggestedMessage } from "./openSends";
import { SENT_SCREEN } from "./SendRow";
import { startSend } from "./sendRunner";

type CheckState =
  | { readonly status: "loading" }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "ready"; readonly check: SkillSendCheck };

const isPluginName = Schema.is(PluginName);
const MESSAGE_MAX_LENGTH = 500;

/** Lists what would be sent from `folder`, as the machine and the remote are now. */
export function CheckSendScreen({
  environmentId,
  folder,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string;
}) {
  const { page, go, back } = useSettingsWindowLocation();
  const runCheck = useAtomCommand(agentFilesEnvironment.checkSend, { reportFailure: false });
  const canSend = useAtomValue(agentFilesEnvironment.send.permissionAtom(environmentId));
  const machines = useAtomValue(everywhereMachinesAtom, ({ length }) => length);
  const tabs = useAgentFileTabs("agents-skills", environmentId);
  const [state, setState] = useState<CheckState>({ status: "loading" });
  const [isStarting, setIsStarting] = useState(false);
  const ask = async (): Promise<CheckState | null> => {
    const result = await runCheck({ environmentId, input: { folder } });
    if (result._tag === "Success") return { status: "ready", check: result.value };
    if (isAtomCommandInterrupted(result)) return null;
    return { status: "failed", error: atomCommandFailureMessage(result, await getMessages()) };
  };
  const askFirst = useEffectEvent(ask);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine and the remote, which only opening this screen should do
  useEffect(() => {
    let isShown = true;
    void askFirst().then((answer) => {
      if (isShown && answer !== null) setState(answer);
    });
    return () => {
      isShown = false;
    };
  }, []);
  const hasUnsaved = Object.entries(tabs.documents).some(
    ([path, document]) => path.startsWith(folder) && isDirty(document),
  );
  return (
    <CheckSendView
      state={state}
      canSend={canSend && !isStarting}
      hasUnsaved={hasUnsaved}
      machines={machines}
      onCheckAgain={() => {
        setState({ status: "loading" });
        void ask().then((answer) => answer !== null && setState(answer));
      }}
      onCancel={back}
      onSend={async (check, files, message) => {
        setIsStarting(true);
        await startSend({
          environmentId,
          check,
          send: {
            folder,
            state: check.state,
            files: files.map(({ path, id }) => ({ path, id })),
            message,
          },
          plugins: goingPlugins(check, files),
        });
        go({ page, screens: [{ name: SENT_SCREEN, item: check.marketplace }] });
      }}
    />
  );
}

/** The plugins that change with `files`, and those earlier commits changed. */
const goingPlugins = (check: SkillSendCheck, files: ReadonlyArray<SkillSendFile>) =>
  check.plugins
    .filter(({ name, goesAlong }) => goesAlong || files.some(({ plugin }) => plugin === name))
    .flatMap(({ name, version }) =>
      isPluginName(name) ? [{ name, version: version?.next ?? null }] : [],
    );

export function CheckSendView({
  state,
  canSend,
  hasUnsaved,
  machines,
  onCheckAgain,
  onCancel,
  onSend,
}: {
  readonly state: CheckState;
  readonly canSend: boolean;
  /** Text in an open tab that was not saved. */
  readonly hasUnsaved: boolean;
  /** How many machines are the user's. */
  readonly machines: number;
  readonly onCheckAgain: () => void;
  readonly onCancel: () => void;
  readonly onSend: (
    check: SkillSendCheck,
    files: ReadonlyArray<SkillSendFile>,
    message: string,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const messageId = useId();
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [typed, setTyped] = useState<string | null>(null);
  const cancel = (
    <ButtonControl onClick={onCancel}>
      <T>Cancel</T>
    </ButtonControl>
  );
  if (state.status === "loading") {
    return (
      <SubScreen title={<T>Send to agents</T>} footer={cancel}>
        <p role="status" className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          <T>Looking for changes, here and on the remote</T>
        </p>
      </SubScreen>
    );
  }
  const problem = state.status === "failed" ? state.error : state.check.blocked;
  if (state.status === "failed" || problem !== null) {
    return (
      <SubScreen
        title={<T>Send to agents</T>}
        footer={
          <>
            <Button size="sm" onClick={onCheckAgain}>
              <T>Check again</T>
            </Button>
            {cancel}
          </>
        }
      >
        <p role="alert" className="mt-4 text-sm text-destructive-foreground">
          {problem}
        </p>
      </SubScreen>
    );
  }

  const { check } = state;
  const isPicked = (file: SkillSendFile) =>
    !file.isPartlyStaged && (picked.get(file.path) ?? file.editedHere);
  const picks = check.files.filter(isPicked);
  const going = new Set(goingPlugins(check, picks).map(({ name }) => String(name)));
  /** A version goes along with its plugin, and with it whatever else changed in its file. */
  const versionFor = (file: SkillSendFile) => file.versionOf.find((name) => going.has(name));
  const files = check.files.filter((file) => isPicked(file) || versionFor(file) !== undefined);
  const message = typed ?? suggestedMessage(files, m);
  const isNothing = files.length === 0 && check.commits === 0;
  const staged = files.find(({ isPartlyStaged }) => isPartlyStaged);
  // Its commits go along with any file in it, so the user has to say yes to them.
  const repositoryToTick = check.files.find(
    (file) =>
      file.newCommits !== undefined &&
      !files.includes(file) &&
      files.some(({ path }) => path.startsWith(`${file.path}/`)),
  );
  return (
    <SubScreen
      title={<T>Send to agents</T>}
      footer={
        <>
          <Button
            size="sm"
            disabled={
              !canSend ||
              isNothing ||
              message.trim() === "" ||
              staged !== undefined ||
              repositoryToTick !== undefined
            }
            onClick={() => onSend(check, files, message.trim())}
          >
            <T context="verb, send the changed skills">Send</T>
          </Button>
          {cancel}
        </>
      }
    >
      <Section
        title={
          <T>
            Changed files in <Var>{check.marketplace}</Var>
          </T>
        }
      >
        {check.files.map((file) => {
          const version = versionFor(file);
          return (
            <FileRow
              key={file.path}
              file={file}
              checked={isPicked(file) || version !== undefined}
              versionOf={version}
              onChange={(next) => setPicked((now) => new Map(now).set(file.path, next))}
            />
          );
        })}
        {check.files.length === 0 ? (
          <p className="border-b border-border py-2 text-sm text-muted-foreground">
            <T>No changed files.</T>
          </p>
        ) : null}
      </Section>
      {check.commits === 0 ? null : (
        <Section
          title={
            check.commits === 1
              ? gt`1 earlier commit, goes along`
              : gt`${{ count: check.commits }} earlier commits, go along`
          }
        >
          <div className="border-b border-border px-1 py-1.5">
            <CommittedFiles files={check.commitFiles} />
          </div>
        </Section>
      )}
      {check.files.length === 0 && isNothing ? null : (
        <Section title={<label htmlFor={messageId}>{gt`What changed`}</label>}>
          <Input
            id={messageId}
            size="sm"
            className="mt-1"
            maxLength={MESSAGE_MAX_LENGTH}
            value={message}
            onChange={(event) => setTyped(event.currentTarget.value)}
          />
        </Section>
      )}
      {repositoryToTick === undefined && staged === undefined ? null : (
        <p role="alert" className="mt-3.5 text-sm text-destructive-foreground">
          {staged === undefined ? (
            <T>
              Tick <Var>{shownPath(repositoryToTick!)}</Var> too. Its new commits go along with the
              files in it.
            </T>
          ) : (
            <T>
              <Var>{shownPath(staged)}</Var> has staged text in Git that differs from the file.
              Commit or unstage it in a terminal first.
            </T>
          )}
        </p>
      )}
      <p className="mt-3.5 text-sm text-muted-foreground">
        {files.length === 0 ? (
          isNothing ? (
            check.files.length === 0 ? (
              <T>Everything is sent.</T>
            ) : (
              <T>Tick what to send.</T>
            )
          ) : (
            <T>
              Pushes to <Var>{check.host}</Var>
            </T>
          )
        ) : (
          <T>
            Pushes the ticked files to <Var>{check.host}</Var>
          </T>
        )}
        {isNothing ? null : <GoingText check={check} going={going} machines={machines} />}
        {hasUnsaved ? (
          <>
            {" "}
            <T>Text you did not save is not part of it.</T>
          </>
        ) : null}
      </p>
    </SubScreen>
  );
}

/** ` as orchestra 0.1.22 (now 0.1.21), then updates Claude and Codex on all your computers.` */
function GoingText({
  check,
  going,
  machines,
}: {
  readonly check: SkillSendCheck;
  readonly going: ReadonlySet<string>;
  readonly machines: number;
}) {
  const plugins = check.plugins.filter(({ name }) => going.has(name));
  if (plugins.length === 0) return <T>. No plugin changes, so agents get nothing new.</T>;
  return (
    <>
      {" "}
      <T context="followed by plugins with their versions">as</T>{" "}
      {plugins.map(({ name, version }, index) => (
        <span key={name}>
          {index === 0 ? (
            ""
          ) : index < plugins.length - 1 ? (
            ", "
          ) : (
            <T context="before the last name of a list"> and </T>
          )}
          {name}
          {version === null ? null : (
            <>
              {" "}
              <b className="font-semibold text-foreground">{version.next}</b>
              {version.next === version.now ? null : (
                <T>
                  {" "}
                  (now <Var>{version.now}</Var>)
                </T>
              )}
            </>
          )}
        </span>
      ))}
      {machines > 1 ? (
        <T>, then updates Claude and Codex on all your computers.</T>
      ) : (
        <T>, then updates Claude and Codex on this computer.</T>
      )}
    </>
  );
}

/** What was committed before, which the user can't untick. */
function CommittedFiles({ files }: { readonly files: ReadonlyArray<string> }) {
  return files.length === 0 ? null : (
    <ul className="max-h-40 overflow-y-auto text-xs leading-4.25 text-muted-foreground">
      {files.map((file) => (
        <li key={file} className="[overflow-wrap:anywhere]">
          {file}
        </li>
      ))}
    </ul>
  );
}

function FileRow({
  file,
  checked,
  versionOf,
  onChange,
}: {
  readonly file: SkillSendFile;
  readonly checked: boolean;
  /** The plugin whose new version is written into it. */
  readonly versionOf: string | undefined;
  readonly onChange: (checked: boolean) => void;
}) {
  const gt = useGT();
  const id = useId();
  const by = file.editedHere ? gt`edited here` : gt`changed outside T3 Code`;
  const { newCommits } = file;
  const what =
    file.change === "deleted"
      ? gt`deleted`
      : newCommits === undefined
        ? null
        : newCommits.count === 1
          ? gt`1 new commit`
          : gt`${{ count: newCommits.count }} new commits`;
  return (
    <div className="flex min-h-8.75 items-center gap-2.25 border-b border-border px-1 py-1 text-sm pointer-coarse:min-h-11">
      <Checkbox
        id={id}
        checked={checked}
        disabled={versionOf !== undefined || file.isPartlyStaged}
        onCheckedChange={(next) => onChange(next)}
      />
      <label htmlFor={id} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {shownPath(file)}
        {newCommits === undefined ? null : <CommittedFiles files={newCommits.files} />}
      </label>
      <span className="max-w-1/2 text-end text-xs text-muted-foreground">
        {versionOf !== undefined
          ? gt`goes along: it holds the version of ${{ name: versionOf }}`
          : file.isPartlyStaged
            ? gt`partly staged in Git, so it can't be sent`
            : [what, by].filter((part) => part !== null).join(", ")}
      </span>
    </div>
  );
}
