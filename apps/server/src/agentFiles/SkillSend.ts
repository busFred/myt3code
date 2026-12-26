/**
 * Commits and pushes what the user ticked in a linked plugin repository. A saved text must survive
 * every failure: only the version is ever written here, and a commit is taken back only while
 * branch, index and files are as it left them. Otherwise it stays, and the next send goes on.
 */
// oxlint-disable effecttsgo/node-builtin-import -- links must be told from what they lead to, which Effect's FileSystem cannot do
import * as NodeFSP from "node:fs/promises";

import {
  type AgentFilesError,
  PluginName,
  type SkillRepositoryInput,
  type SkillSendCheck,
  SkillSendError,
  type SkillSendFile,
  type SkillSendInput,
  type SkillSendPlugin,
  type SkillSendResult,
  type SkillUnsent,
} from "@t3tools/contracts/agentFiles";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import * as AgentFiles from "./AgentFiles.ts";
import { parseStatus, type StatusEntry } from "./gitStatus.ts";
import {
  type ListedPlugin,
  type Marketplace,
  MARKETPLACE_FILE,
  parseMarketplace,
  pluginFile,
  raised,
  readVersion,
  withVersion,
} from "./pluginManifests.ts";
import { type CommandOutput, gitEnvironment, runCommand, shownOutput } from "./runCommand.ts";
import { contentId, layer as SkillEditsLayer, sha256, SkillEdits } from "./SkillEdits.ts";

const MAX_FILES = 500;
const NETWORK_TIMEOUT = Duration.minutes(2);
// The repository's own hooks and the user's signing run in these.
const COMMIT_TIMEOUT = Duration.minutes(2);
const PUSH_TIMEOUT = Duration.minutes(5);

const fail = (failure: SkillSendError["failure"], message: string) =>
  new SkillSendError({ failure, message });
const blocked = (message: string) => fail("blocked", message);
const changed = () =>
  fail("changed", "Something in the repo changed since this list was made. Nothing was sent.");

const orNull = <A>(promise: Promise<A>): Promise<A | null> => promise.catch(() => null);
const pointerId = (commit: string) => `commit:${commit}`;
const stateOf = (parts: ReadonlyArray<string | null | undefined>) =>
  sha256(parts.map((part) => part ?? "").join("\0"));
const onlyLine = (output: string) => output.replace(/\r?\n$/, "");

/** One Git repository: the linked one, or one inside it. */
interface Repository {
  readonly folder: string;
  readonly head: string;
  /** `refs/heads/…`; null for a detached head, which is usual for a repository inside another. */
  readonly headRef: string | null;
  readonly remote: string;
  /** The remote's branch that agents get, as `refs/heads/…`. */
  readonly target: string;
  /** What this machine last saw of it. */
  readonly pushed: string;
  readonly ahead: number;
  readonly behind: number;
}
interface InnerRepository extends Repository {
  /** Below the linked repository, with `/`. */
  readonly path: string;
  /** The commit the linked repository names for it; null before its first commit there. */
  readonly recorded: string | null;
  /** The commit it is at once a file inside is sent; the row for it names that one. */
  readonly next: string;
  /** That commit is not on its remote yet, so nobody could get it. */
  readonly mustPush: boolean;
}
interface VersionPlace {
  /** The inner repository's path, or null for the linked one itself. */
  readonly inner: string | null;
  /** Below the repository that holds it. */
  readonly file: string;
  /** The marketplace file's entry; null for a plugin's own file. */
  readonly entry: string | null;
  /** False for a link, or a file behind one: writing to it could change something else. */
  readonly isOwnFile: boolean;
}
interface FoundPlugin extends ListedPlugin {
  readonly versionPlace: VersionPlace | null;
  readonly version: { readonly now: string; readonly next: string | null } | null;
  readonly goesAlong: boolean;
}
interface Found {
  readonly marketplace: Marketplace;
  readonly outer: Repository;
  readonly inner: ReadonlyArray<InnerRepository>;
  readonly host: string;
  readonly files: ReadonlyArray<SkillSendFile>;
  readonly plugins: ReadonlyArray<FoundPlugin>;
  readonly commits: number;
  readonly commitFiles: ReadonlyArray<string>;
  readonly moreCommitFiles: number;
  readonly state: string;
}
interface Pointer {
  readonly to: string;
  /** Everything new in it was saved here. */
  readonly isSavedHere: boolean;
  readonly count: number;
  readonly files: ReadonlyArray<string>;
  readonly moreFiles: number;
}

const isBelow = (path: string, folder: string) =>
  folder === "" || path === folder || path.startsWith(`${folder}/`);

const pluginOf = (plugins: ReadonlyArray<ListedPlugin>, path: string) =>
  plugins
    .filter(({ folder }) => isBelow(path, folder))
    .toSorted((left, right) => right.folder.length - left.folder.length)[0];

/** The host of a remote's address, for people. Never the address, which can hold a password. */
function hostOf(address: string): string {
  const host = /^(?:[a-z][a-z\d+.-]*:\/\/)?(?:[^/@]*@)?(\[[^\]]+\]|[^/:]+)(?::|\/)/i
    .exec(address)?.[1]
    ?.toLowerCase();
  if (host === "github.com" || host === "ssh.github.com") return "GitHub";
  if (host === "gitlab.com") return "GitLab";
  if (host === undefined || /^file:/i.test(address) || !/[a-z\d]\.[a-z]/.test(host)) {
    return "the remote";
  }
  return host;
}

/** What to do about a Git failure, in words for someone who doesn't use Git. */
function explained(output: CommandOutput, host: string): string {
  const said = `${output.stderr}\n${output.stdout}`;
  if (output.code === null && output.stderr === "") {
    return "Git took too long and was stopped. A hook, a signing key or a sign-in may be waiting for an answer that can only be given in a terminal.";
  }
  if (
    /could not read (?:username|password)|authentication failed|terminal prompts disabled|permission denied \(|host key verification failed|invalid username|HTTP 40[13]|error: 40[13]/i.test(
      said,
    )
  ) {
    return `Git could not sign in to ${host}. Run "git push" in the repo's folder in a terminal on that machine once, then send again.`;
  }
  if (/please tell me who you are|empty ident name|unable to auto-detect email/i.test(said)) {
    return "Git has no name and email for you on that machine. Set user.name and user.email there, then send again.";
  }
  if (/failed to sign|signing failed|couldn't load public key|incorrect passphrase/i.test(said)) {
    return "Git could not sign the commit. Unlock your signing key in a terminal on that machine, then send again.";
  }
  if (/\.lock['"]?: file exists/i.test(said)) {
    return "Another program is using Git in this repo. Wait for it to finish, then send again.";
  }
  if (
    /could not resolve host|network is unreachable|connection (?:timed out|refused)/i.test(said)
  ) {
    return `${host} can't be reached from that machine.`;
  }
  const shown = shownOutput(said);
  return shown === "" ? "Git failed without saying why." : `Git said: ${shown}`;
}

export class SkillSend extends Context.Service<
  SkillSend,
  {
    /** What a linked repository still has to send, without asking its remote. */
    readonly unsent: (input: SkillRepositoryInput) => Effect.Effect<SkillUnsent, SkillSendError>;
    /** Asks the remote what is new there and lists what would be sent. */
    readonly check: (input: SkillRepositoryInput) => Effect.Effect<SkillSendCheck, SkillSendError>;
    /** Goes on when the caller leaves, and returns once everything is on the remote. */
    readonly send: (input: SkillSendInput) => Effect.Effect<SkillSendResult, SkillSendError>;
  }
>()("t3/agentFiles/SkillSend") {}

const NOTHING_UNSENT: SkillUnsent = {
  canSend: false,
  editedHere: 0,
  editedElsewhere: 0,
  commits: 0,
  isSending: false,
};

/**
 * Set while a page only looks at a repository, which anyone who may read files can make it do. Then
 * Git starts none of the programs that the repository's own configuration names.
 */
const OnlyLooks = Context.Reference<boolean>("t3/agentFiles/SkillSend/OnlyLooks", {
  defaultValue: () => false,
});
// Reading needs no watcher program, and the answer is the same without it.
const NO_WATCHER = ["core.fsmonitor", "false"] as const;

const KEPT_BRANCH = "refs/heads/t3-code/unsent-";

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const agentFiles = yield* AgentFiles.AgentFiles;
  const edits = yield* SkillEdits;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverScope = yield* Effect.scope;
  // Sending from two repositories at once is not worth a lock for each.
  const oneAtATime = yield* Semaphore.make(1);
  const sendingFolders = new Set<string>();

  const git = Effect.fn("SkillSend.git")(function* (
    folder: string,
    args: ReadonlyArray<string>,
    options: {
      readonly stdin?: string;
      readonly timeout?: Duration.Input;
      readonly config?: ReadonlyArray<readonly [string, string]>;
    } = {},
  ) {
    const { config, ...run } = options;
    const env = yield* gitEnvironment(config);
    return yield* runCommand(runner, {
      command: "git",
      args,
      cwd: folder,
      // A partial clone would otherwise fetch what it lacks, with the user's sign-in.
      env: (yield* OnlyLooks) ? { ...env, GIT_NO_LAZY_FETCH: "1" } : env,
      ...run,
    });
  });
  /** Git's answer to a question; one it could not be asked must never pass for a no. */
  const answer = Effect.fn("SkillSend.answer")(function* (
    folder: string,
    args: ReadonlyArray<string>,
    config: ReadonlyArray<readonly [string, string]> = [],
  ) {
    const output = yield* git(folder, args, { config: [NO_WATCHER, ...config] });
    if (output.code === null) return yield* blocked(explained(output, "the remote"));
    return output;
  });
  /** The output of a read that can only fail when something is wrong with the repository. */
  const read = Effect.fn("SkillSend.read")(function* (
    folder: string,
    args: ReadonlyArray<string>,
    config?: ReadonlyArray<readonly [string, string]>,
  ) {
    const output = yield* answer(folder, args, config);
    if (output.code !== 0) return yield* blocked(explained(output, "the remote"));
    return output.stdout;
  });
  /** Null when the answer is no. */
  const ask = (folder: string, args: ReadonlyArray<string>) =>
    Effect.map(answer(folder, args), ({ code, stdout }) => (code === 0 ? onlyLine(stdout) : null));
  const isAncestor = (folder: string, older: string, newer: string) =>
    Effect.map(
      answer(folder, ["merge-base", "--is-ancestor", older, newer]),
      ({ code }) => code === 0,
    );
  const count = (folder: string, range: string) =>
    Effect.map(read(folder, ["rev-list", "--count", range, "--"]), (output) => Number(output));

  const at = (folder: string, below: string) => path.join(folder, ...below.split("/"));
  const idOf = (target: string) =>
    Effect.tryPromise({
      try: () => contentId(target),
      catch: () => blocked(`${path.basename(target)} can't be read.`),
    });
  const textAt = (target: string) => Effect.promise(() => orNull(NodeFSP.readFile(target, "utf8")));

  const headOf = Effect.fn("SkillSend.headOf")(function* (folder: string) {
    const head = yield* ask(folder, ["rev-parse", "--quiet", "--verify", "HEAD^{commit}"]);
    if (head === null) return null;
    const headRef = yield* ask(folder, ["symbolic-ref", "--quiet", "HEAD"]);
    const upstream =
      headRef === null
        ? ""
        : yield* read(folder, [
            "for-each-ref",
            "--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)",
            headRef,
          ]);
    const [upstreamRemote = "", upstreamRef = "", upstreamHere = ""] =
      onlyLine(upstream).split("\0");
    return { head, headRef, upstreamRemote, upstreamRef, upstreamHere };
  });

  /** Whether `target`, below a real folder, is a file there and nothing on the way is a link. */
  const isOwnFile = (target: string) =>
    Effect.promise(async () => (await orNull(NodeFSP.realpath(target))) === target);

  /** `inside` is the branch the outer repository names for it, if any. */
  const describe = Effect.fn("SkillSend.describe")(function* (
    folder: string,
    options: { readonly ask: boolean; readonly inside: { readonly branch?: string } | null },
  ): Effect.fn.Return<Repository | null, SkillSendError> {
    const remotes = (yield* read(folder, ["remote"])).split("\n").filter(Boolean);
    const remoteFor = (upstreamRemote: string) =>
      [upstreamRemote, "origin", remotes.length === 1 ? remotes[0] : undefined].find(
        (name) => name !== undefined && remotes.includes(name),
      ) ?? null;
    if (options.ask) {
      const before = yield* headOf(folder);
      const remote = before === null ? null : remoteFor(before.upstreamRemote);
      if (remote === null) return null;
      const fetched = yield* git(folder, ["fetch", "--no-recurse-submodules", "--", remote], {
        timeout: NETWORK_TIMEOUT,
      });
      if (fetched.code !== 0) {
        const host = hostOf((yield* ask(folder, ["remote", "get-url", "--push", remote])) ?? "");
        return yield* blocked(explained(fetched, host));
      }
    }
    // Read after the fetch, which can take minutes: a commit made meanwhile must be seen.
    const now = yield* headOf(folder);
    const remote = now === null ? null : remoteFor(now.upstreamRemote);
    if (now === null || remote === null) return null;
    const { head, headRef, upstreamRef, upstreamHere } = now;
    const known = yield* ask(folder, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]);
    let main = known?.startsWith(`refs/remotes/${remote}/`)
      ? known.slice(`refs/remotes/${remote}/`.length)
      : undefined;
    if (main === undefined && options.ask) {
      const symbolic = yield* git(folder, ["ls-remote", "--symref", "--", remote, "HEAD"], {
        timeout: NETWORK_TIMEOUT,
      });
      main = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(symbolic.stdout)?.[1];
    }
    const { branch: named } = options.inside ?? {};
    const target = named ?? main ?? upstreamRef.replace(/^refs\/heads\//, "");
    const targetRef = `refs/heads/${target}`;
    if (options.ask) {
      if (target === "") return yield* blocked("The remote has no main branch yet.");
      if (headRef === null && options.inside === null) {
        return yield* blocked(
          `The repo is not on a branch. Agents get ${target}, so switch to it in a terminal first.`,
        );
      }
      if (headRef !== null && (upstreamRef || headRef) !== targetRef) {
        return yield* blocked(
          `The repo${options.inside === null ? "" : " inside this one"} is on ${headRef.replace(/^refs\/heads\//, "")}, but agents get ${target}. Switch to ${target} in a terminal first.`,
        );
      }
      const operations = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]
        .concat("rebase-merge", "rebase-apply", "BISECT_LOG")
        .flatMap((name) => ["--git-path", name]);
      const states = (yield* read(folder, ["rev-parse", ...operations])).split("\n");
      for (const state of states.filter(Boolean)) {
        if (yield* Effect.promise(() => orNull(NodeFSP.lstat(path.resolve(folder, state))))) {
          return yield* blocked(
            "A merge or another Git operation is not finished in the repo. Finish or stop it in a terminal first.",
          );
        }
      }
    }
    const tracked =
      upstreamRef === targetRef && upstreamHere !== ""
        ? upstreamHere
        : `refs/remotes/${remote}/${target}`;
    const pushed = yield* ask(folder, ["rev-parse", "--quiet", "--verify", `${tracked}^{commit}`]);
    if (pushed === null) return null;
    return {
      folder,
      head,
      headRef,
      remote,
      target: targetRef,
      pushed,
      ahead: yield* count(folder, `${pushed}..${head}`),
      behind: yield* count(folder, `${head}..${pushed}`),
    };
  });

  /** Turns the filter programs off that Git would send changed files through to compare them. */
  const withoutFilters = Effect.fn("SkillSend.withoutFilters")(function* (folder: string) {
    const names = yield* answer(folder, [
      "config",
      "--null",
      "--name-only",
      "--get-regexp",
      "^filter\\..*\\.(clean|process|required)$",
    ]);
    return names.stdout
      .split("\0")
      .filter(Boolean)
      .map((name) => [name, name.endsWith(".required") ? "false" : ""] as const);
  });

  const status = Effect.fn("SkillSend.status")(function* (folder: string) {
    const output = yield* read(
      folder,
      [
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        // Each one inside is asked by itself: Git would ask it without what is turned off here.
        "--ignore-submodules=all",
      ],
      (yield* OnlyLooks) ? yield* withoutFilters(folder) : [],
    );
    return parseStatus(output);
  });

  /** The repositories inside that are checked out, as `.gitmodules` lists them. */
  const innerFolders = Effect.fn("SkillSend.innerFolders")(function* (folder: string) {
    const listed = yield* answer(folder, [
      "config",
      "--null",
      "--file",
      at(folder, ".gitmodules"),
      "--get-regexp",
      "^submodule\\..*\\.(path|branch)$",
    ]);
    if (listed.code !== 0) return [];
    const values = new Map(
      listed.stdout
        .split("\0")
        .filter(Boolean)
        .map((entry) => {
          const end = entry.indexOf("\n");
          return [entry.slice(0, end), entry.slice(end + 1)] as const;
        }),
    );
    const found: Array<{ readonly path: string; readonly branch?: string }> = [];
    for (const [key, below] of values) {
      if (!key.endsWith(".path") || below.split("/").some((part) => /^(?:|\.\.?)$/.test(part))) {
        continue;
      }
      const target = at(folder, below);
      const real = yield* Effect.promise(() => orNull(NodeFSP.realpath(target)));
      const isCheckedOut =
        real === target &&
        isWithinRoot(path, real, folder) &&
        (yield* Effect.promise(() => orNull(NodeFSP.lstat(path.join(real, ".git"))))) !== null;
      if (!isCheckedOut) continue;
      const branch = values.get(`${key.slice(0, -".path".length)}.branch`);
      found.push({
        path: below,
        ...(branch === undefined || branch === "." ? {} : { branch }),
      });
    }
    return found;
  });

  const changedBetween = Effect.fn("SkillSend.changedBetween")(function* (
    folder: string,
    older: string,
    newer: string,
  ) {
    const output = yield* read(folder, [
      "diff",
      "--name-only",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "-z",
      `${older}...${newer}`,
      "--",
    ]);
    return output.split("\0").filter(Boolean);
  });

  /** Everything a send depends on. Null for a repository that can't be sent at all. */
  const inspect = Effect.fn("SkillSend.inspect")(function* (
    folder: string,
    asks: boolean,
  ): Effect.fn.Return<Found | null, SkillSendError> {
    const linked = yield* agentFiles.linkedFolders.pipe(
      Effect.mapError((error: AgentFilesError) => blocked(error.message)),
    );
    if (!linked.includes(folder)) return yield* blocked("This repo is not linked here.");
    const manifestText = yield* textAt(at(folder, MARKETPLACE_FILE));
    const marketplace = manifestText === null ? null : parseMarketplace(manifestText);
    // Empty at the top of a checkout; a folder further down is part of something else.
    if (marketplace === null || (yield* ask(folder, ["rev-parse", "--show-cdup"])) !== "") {
      return null;
    }
    const outer = yield* describe(folder, { ask: asks, inside: null });
    if (outer === null) return null;
    const outerStatus = yield* status(folder);
    const conflict = blocked("The repo has a merge conflict. Solve it in a terminal first.");
    if (outerStatus === null) return yield* conflict;

    const inner: Array<InnerRepository> = [];
    const entries: Array<StatusEntry & { readonly pointer?: Pointer }> = outerStatus.filter(
      (entry) => !entry.isRepository,
    );
    const savedHere = yield* edits.all;
    const commitFiles =
      outer.ahead === 0 ? [] : [...(yield* changedBetween(folder, outer.pushed, outer.head))];
    let commits = outer.ahead;
    for (const { path: below, branch } of yield* innerFolders(folder)) {
      const place = at(folder, below);
      const repository = yield* describe(place, {
        ask: asks,
        inside: branch === undefined ? {} : { branch },
      });
      if (repository === null) continue;
      const { head, pushed, ahead, behind } = repository;
      const recorded =
        /^160000 commit ([\da-f]+)\t/.exec(
          yield* read(folder, ["ls-tree", outer.head, "--", below]),
        )?.[1] ?? null;
      const innerStatus = yield* status(place);
      if (innerStatus === null) return yield* conflict;
      const changedInside = innerStatus.filter((entry) => !entry.isRepository);
      for (const entry of changedInside) {
        entries.push({ ...entry, path: `${below}/${entry.path}` });
      }
      const mustPush =
        recorded !== null && ahead > 0 && !(yield* isAncestor(place, recorded, pushed));
      if (mustPush) {
        commits += yield* count(place, `${pushed}..${recorded}`);
        for (const file of yield* changedBetween(place, pushed, recorded)) {
          commitFiles.push(`${below}/${file}`);
        }
      }
      // Sending a file inside first brings in what its remote has.
      const next = changedInside.length > 0 && behind > 0 && ahead === 0 ? pushed : head;
      inner.push({ ...repository, path: below, recorded, next, mustPush });
      // One that is behind what is recorded was not changed, only not brought up to date.
      const isNew =
        next !== recorded && (recorded === null || (yield* isAncestor(place, recorded, next)));
      if (!isNew) continue;
      const since = recorded ?? pushed;
      const newFiles = yield* changedBetween(place, since, next);
      let isSavedHere = recorded !== null && next === head;
      for (const file of newFiles) {
        const target = at(place, file);
        isSavedHere &&= savedHere.get(target) === (yield* idOf(target));
      }
      entries.push({
        path: below,
        change: "changed",
        isRepository: true,
        isPartlyStaged: false,
        pointer: {
          to: next,
          isSavedHere,
          count: yield* count(place, `${since}..${next}`),
          files: newFiles.slice(0, MAX_FILES).map((file) => `${below}/${file}`),
          moreFiles: Math.max(0, newFiles.length - MAX_FILES),
        },
      });
    }
    if (entries.length > MAX_FILES) {
      return yield* blocked(
        `More than ${MAX_FILES} files changed. Commit them in a terminal instead.`,
      );
    }

    const plugins: Array<FoundPlugin> = [];
    const versionFiles = new Map<string, Array<string>>();
    const dirty = new Set(entries.map((entry) => entry.path));
    for (const plugin of marketplace.plugins) {
      const holder = inner.find((repository) => isBelow(plugin.folder, repository.path));
      const ownFile = pluginFile(plugin.folder);
      const ownText = yield* textAt(at(folder, ownFile));
      const place: Omit<VersionPlace, "isOwnFile"> | null =
        ownText !== null && readVersion(ownText, null) !== undefined
          ? {
              inner: holder?.path ?? null,
              file: holder === undefined ? ownFile : ownFile.slice(holder.path.length + 1),
              entry: null,
            }
          : readVersion(manifestText ?? "", plugin.name) === undefined
            ? null
            : { inner: null, file: MARKETPLACE_FILE, entry: plugin.name };
      const versionPlace: VersionPlace | null = place && {
        ...place,
        isOwnFile: yield* isOwnFile(
          at(folder, place.inner === null ? place.file : `${place.inner}/${place.file}`),
        ),
      };
      let version: FoundPlugin["version"] = null;
      if (versionPlace !== null) {
        const repository = versionPlace.inner === null ? outer : (holder ?? outer);
        const shown = yield* ask(repository.folder, [
          "cat-file",
          "blob",
          `${repository.pushed}:${versionPlace.file}`,
        ]);
        const pushed = shown === null ? undefined : readVersion(shown, versionPlace.entry);
        const file =
          versionPlace.inner === null
            ? versionPlace.file
            : `${versionPlace.inner}/${versionPlace.file}`;
        versionFiles.set(file, [...(versionFiles.get(file) ?? []), plugin.name]);
        const here =
          readVersion(
            (versionPlace.entry === null ? ownText : manifestText) ?? "",
            versionPlace.entry,
          ) ?? "";
        // What is pushed comes in first, and brings its version unless the file is changed here.
        const isOlder = repository.behind > 0 && repository.ahead === 0 && !dirty.has(file);
        const now = isOlder && pushed !== undefined ? pushed : here;
        version = { now: pushed ?? now, next: pushed === now ? raised(now) : now };
      }
      plugins.push({
        ...plugin,
        versionPlace,
        version,
        goesAlong: commitFiles.some(
          (file) => pluginOf(marketplace.plugins, file)?.name === plugin.name,
        ),
      });
    }

    const files: Array<SkillSendFile> = [];
    for (const { path: below, change, pointer, isPartlyStaged } of entries.toSorted((left, right) =>
      left.path.localeCompare(right.path),
    )) {
      const target = at(folder, below);
      const id = pointer === undefined ? yield* idOf(target) : pointerId(pointer.to);
      const plugin = pluginOf(marketplace.plugins, below);
      files.push({
        path: below,
        id,
        change: pointer === undefined ? change : "pointer",
        editedHere: pointer?.isSavedHere ?? savedHere.get(target) === id,
        ...(plugin === undefined
          ? {}
          : {
              plugin: plugin.name,
              inPlugin: below.slice(plugin.folder.length).replace(/^\//, ""),
            }),
        versionOf: versionFiles.get(below) ?? [],
        isPartlyStaged,
        ...(pointer === undefined
          ? {}
          : {
              newCommits: {
                count: pointer.count,
                files: pointer.files,
                moreFiles: pointer.moreFiles,
              },
            }),
      });
    }
    return {
      marketplace,
      outer,
      inner,
      host: hostOf((yield* ask(folder, ["remote", "get-url", "--push", outer.remote])) ?? ""),
      files,
      plugins,
      commits,
      commitFiles: commitFiles.slice(0, MAX_FILES),
      moreCommitFiles: Math.max(0, commitFiles.length - MAX_FILES),
      state: stateOf([
        ...[outer, ...inner].flatMap(({ head, headRef, pushed }) => [head, headRef, pushed]),
        ...plugins.flatMap(({ name, version }) => [name, version?.now, version?.next]),
      ]),
    };
  });

  /** Why `found` can't be sent whatever is ticked. */
  const reasonAgainst = (found: Found): string | null => {
    const apart = [found.outer, ...found.inner.filter(({ mustPush }) => mustPush)].find(
      ({ ahead, behind }) => ahead > 0 && behind > 0,
    );
    if (apart !== undefined) {
      return `The repo has ${apart.ahead} commits that ${found.host} doesn't have, and ${found.host} has ${apart.behind} that it doesn't have. Bring them together in a terminal first.`;
    }
    const isGoing = ({ name, goesAlong }: FoundPlugin) =>
      goesAlong || found.files.some((file) => file.plugin === name);
    const linked = found.plugins.find(
      (plugin) => plugin.versionPlace?.isOwnFile === false && isGoing(plugin),
    );
    if (linked !== undefined) {
      return `The version of ${linked.name} is in a file that is a link or behind one (${linked.versionPlace?.file}), so it can't be raised. Put a file of its own there first.`;
    }
    const stuck = found.plugins.find((plugin) => plugin.version?.next === null && isGoing(plugin));
    return stuck === undefined
      ? null
      : `The version of ${stuck.name}, ${stuck.version?.now}, doesn't end in a number. Give it a new one yourself first.`;
  };

  const isTickedInside = (
    { path: repository }: InnerRepository,
    ticked: ReadonlyMap<string, string>,
  ) => [...ticked.keys()].some((below) => below !== repository && isBelow(below, repository));

  /** Why what is ticked can't go, though something else could. */
  const reasonAgainstTicked = (
    found: Found,
    ticked: ReadonlyMap<string, string>,
  ): string | null => {
    const staged = found.files.find((file) => file.isPartlyStaged && ticked.has(file.path));
    if (staged !== undefined) {
      return `${staged.path} has staged text in Git that differs from the file, and sending would lose it. Commit or unstage it in a terminal first.`;
    }
    // The commits it already has would go along, and nobody would have seen them.
    const unticked = found.inner.find(
      (repository) =>
        (repository.mustPush || isTickedInside(repository, ticked)) &&
        !ticked.has(repository.path) &&
        found.files.some((file) => file.path === repository.path),
    );
    return unticked === undefined
      ? null
      : `${unticked.path} has new commits of its own, which go along with its files. Tick it too.`;
  };

  /** Brings in what is new on the remote. Git refuses it over a changed file. */
  const catchUp = Effect.fn("SkillSend.catchUp")(function* (repository: Repository, host: string) {
    if (repository.behind === 0) return;
    if (repository.ahead > 0) {
      return yield* blocked(
        `The repo and ${host} both have commits the other one lacks. Bring them together in a terminal first.`,
      );
    }
    const merged = yield* git(
      repository.folder,
      [
        "merge",
        "--ff-only",
        "--no-autostash",
        // Without it Git writes over a file it was told to ignore.
        "--no-overwrite-ignore",
        "--quiet",
        repository.pushed,
      ],
      { timeout: COMMIT_TIMEOUT },
    );
    if (merged.code === 0) return;
    const inTheWay = [...merged.stderr.matchAll(/^\t(.+)$/gm)].map(([, file = ""]) => file.trim());
    return yield* blocked(
      /would be overwritten/i.test(merged.stderr)
        ? `${host} has newer versions of files that are changed or only kept here. Your files were left alone. Bring them together in a terminal: ${inTheWay.slice(0, 5).join(", ")}`
        : explained(merged, host),
    );
  });

  interface RaisedFile {
    readonly target: string;
    readonly before: string;
    readonly after: string;
    readonly savedAs: string | undefined;
  }
  const writeText = (target: string, contents: string) =>
    writeFileStringAtomically({ filePath: target, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.mapError(() => fail("not_sent", `${path.basename(target)} can't be written.`)),
    );
  const isStill = (target: string, contents: string) =>
    Effect.map(textAt(target), (text) => text === contents);

  /** Gives the versions back that were raised, where nothing else changed the file since. */
  const lowerAgain = Effect.fn("SkillSend.lowerAgain")(function* (
    files: ReadonlyArray<RaisedFile>,
  ) {
    for (const { target, before, after, savedAs } of files) {
      if (!(yield* isStill(target, after))) continue;
      yield* writeText(target, before);
      if (savedAs === undefined) yield* edits.forget([target]);
      else yield* edits.saved(target, savedAs);
    }
  });

  const raise = Effect.fn("SkillSend.raise")(function* (
    repository: Repository,
    plugins: ReadonlyArray<FoundPlugin>,
  ) {
    const raisedFiles = new Map<string, RaisedFile>();
    for (const { name, version, versionPlace } of plugins) {
      if (version === null || versionPlace === null) continue;
      const target = at(repository.folder, versionPlace.file);
      const text = (yield* textAt(target)) ?? "";
      if (readVersion(text, versionPlace.entry) === version.next) continue;
      const after =
        version.next === null || !(yield* isOwnFile(target))
          ? null
          : withVersion(text, versionPlace.entry, version.next);
      if (after === null) {
        yield* lowerAgain([...raisedFiles.values()]);
        return yield* fail("not_sent", `The version of ${name} can't be raised. Nothing was sent.`);
      }
      const earlier = raisedFiles.get(versionPlace.file);
      const savedAs = earlier?.savedAs ?? (yield* edits.all).get(target);
      yield* writeText(target, after);
      yield* edits.saved(target);
      raisedFiles.set(versionPlace.file, {
        target,
        before: earlier?.before ?? text,
        after,
        savedAs,
      });
    }
    return raisedFiles;
  });

  const pathList = (paths: ReadonlyArray<string>) =>
    paths.map((below) => `:(top,literal)${below}\0`).join("");
  const FROM_LIST = ["--pathspec-from-file=-", "--pathspec-file-nul"] as const;
  /** Whether index and files hold exactly what `commit` does. A repository inside may be busy. */
  const holdsCommit = Effect.fn("SkillSend.holdsCommit")(function* (
    folder: string,
    commit: string,
    paths: ReadonlyArray<string>,
  ) {
    const literal = paths.map((below) => `:(top,literal)${below}`);
    for (const where of [["--cached"], []]) {
      const same = yield* answer(folder, [
        "diff",
        "--quiet",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=dirty",
        ...where,
        commit,
        "--",
        ...literal,
      ]);
      if (same.code !== 0) return false;
    }
    return true;
  });

  interface Made {
    readonly repository: Repository;
    readonly before: string;
    readonly commit: string;
    /** What every path in it held when it was made. */
    readonly contents: ReadonlyMap<string, string>;
    readonly raised: ReadonlyArray<RaisedFile>;
  }

  const holdsContents = Effect.fn("SkillSend.holdsContents")(function* (
    folder: string,
    contents: ReadonlyMap<string, string>,
  ) {
    for (const [below, id] of contents) {
      if (!id.startsWith("commit:") && (yield* idOf(at(folder, below))) !== id) return false;
    }
    return true;
  });

  /**
   * Takes `made` back, so that its files are changed again as they were before. Only while branch,
   * index and files are as it left them; the branch moves only if it still names that commit.
   */
  const takeBack = Effect.fn("SkillSend.takeBack")(
    function* (made: Made) {
      const { repository, before, commit, contents } = made;
      const { folder, headRef } = repository;
      const paths = [...contents.keys()];
      const isUntouched =
        (yield* ask(folder, ["symbolic-ref", "--quiet", "HEAD"])) === headRef &&
        (yield* ask(folder, ["rev-parse", "--verify", "HEAD"])) === commit &&
        (yield* holdsCommit(folder, commit, paths)) &&
        (yield* holdsContents(folder, contents));
      if (!isUntouched) return false;
      const moved = yield* git(folder, [
        "update-ref",
        "-m",
        "t3 code: not sent",
        ...(headRef === null ? ["--no-deref", "HEAD"] : [headRef]),
        before,
        commit,
      ]);
      if (moved.code !== 0) return false;
      yield* git(folder, ["reset", "--quiet", ...FROM_LIST], { stdin: pathList(paths) });
      yield* lowerAgain(made.raised).pipe(Effect.ignore);
      return true;
    },
    Effect.orElseSucceed(() => false),
  );

  const KEPT =
    "The change is committed in the repo and stays there. No machine was updated. Send again to go on from it.";

  const orKept = Effect.mapError(({ message }: SkillSendError) =>
    fail("commit_kept", `${message} ${KEPT}`),
  );

  /** Commits exactly `contents`. Null when there is nothing to commit. */
  const commit = Effect.fn("SkillSend.commit")(function* (
    repository: Repository,
    ticked: ReadonlyMap<string, string>,
    plugins: ReadonlyArray<FoundPlugin>,
    message: string,
    host: string,
  ): Effect.fn.Return<Made | null, SkillSendError> {
    const { folder, head: before } = repository;
    // `--only` takes a new file just when the index knows its name.
    const known = new Set(
      (yield* answer(folder, [
        "ls-files",
        "-z",
        "--full-name",
        "--",
        ...[...ticked.keys()].map((below) => `:(top,literal)${below}`),
      ])).stdout.split("\0"),
    );
    const raisedFiles = yield* raise(repository, plugins);
    const files = [...raisedFiles.values()];
    const contents = new Map(ticked);
    for (const [below, { target }] of raisedFiles) contents.set(below, yield* idOf(target));
    if (contents.size === 0) return null;
    const paths = [...contents.keys()];

    const fresh = [...ticked].flatMap(([below, id]) =>
      known.has(below) || id === "deleted" ? [] : [below],
    );
    const giveUp = Effect.fn("SkillSend.giveUp")(function* (why: string) {
      if (fresh.length > 0) {
        yield* git(folder, ["reset", "--quiet", ...FROM_LIST], { stdin: pathList(fresh) });
      }
      yield* lowerAgain(files);
      return yield* fail("not_sent", `${why} Nothing was sent, and your files are as before.`);
    });
    if (fresh.length > 0) {
      const added = yield* git(folder, ["add", "--intent-to-add", ...FROM_LIST], {
        stdin: pathList(fresh),
      });
      if (added.code !== 0) return yield* giveUp(explained(added, host));
    }
    const committed = yield* git(
      folder,
      ["commit", "--quiet", "--only", `--message=${message}`, ...FROM_LIST],
      { stdin: pathList(paths), timeout: COMMIT_TIMEOUT },
    );
    const after = yield* ask(folder, ["rev-parse", "--verify", "HEAD"]).pipe(orKept);
    if (after === before) return yield* giveUp(explained(committed, host));
    if (
      after === null ||
      (yield* ask(folder, ["rev-parse", "--verify", `${after}^`]).pipe(orKept)) !== before
    ) {
      return yield* fail("commit_kept", `Something else committed at the same time. ${KEPT}`);
    }
    // A hook may have added or rewritten files, and the user may have saved again meanwhile.
    const isAsShown = yield* Effect.gen(function* () {
      const inCommit = (yield* read(folder, [
        "diff-tree",
        "-r",
        "-z",
        "--name-only",
        "--no-renames",
        "--no-commit-id",
        before,
        after,
      ]))
        .split("\0")
        .filter(Boolean);
      return (
        inCommit.length === contents.size &&
        inCommit.every((below) => contents.has(below)) &&
        (yield* holdsCommit(folder, after, paths)) &&
        (yield* holdsContents(folder, contents))
      );
    }).pipe(orKept);
    if (!isAsShown) {
      return yield* fail(
        "commit_kept",
        `The commit is not what was shown, because a hook or someone else changed files meanwhile. ${KEPT}`,
      );
    }
    return { repository, before, commit: after, contents, raised: files };
  });

  /**
   * Whether a push arrived, asked where it went: the remote can be read from another address, and
   * what this machine keeps of it can be set up in any way.
   */
  const arrival = Effect.fn("SkillSend.arrival")(function* (
    { folder, remote, target }: Repository,
    tip: string,
  ): Effect.fn.Return<"arrived" | "missing" | "unknown", SkillSendError> {
    const addresses = (yield* ask(folder, ["remote", "get-url", "--push", "--all", remote]))
      ?.split("\n")
      .filter(Boolean);
    const found = new Set<"arrived" | "missing">();
    for (const address of addresses ?? []) {
      const timeout = { timeout: NETWORK_TIMEOUT };
      const listed = yield* git(folder, ["ls-remote", "--refs", "--", address, target], timeout);
      if (listed.code !== 0) return "unknown";
      const there = listed.stdout
        .split("\n")
        .map((line) => line.split("\t"))
        .find(([, name]) => name === target)?.[0];
      if (there === undefined || there === tip) {
        found.add(there === undefined ? "missing" : "arrived");
        continue;
      }
      // Someone may have pushed on top of it since.
      const fetched = yield* git(
        folder,
        ["fetch", "--no-recurse-submodules", "--no-tags", "--no-write-fetch-head", "--"].concat(
          address,
          target,
        ),
        timeout,
      );
      if (fetched.code !== 0) return "unknown";
      found.add((yield* isAncestor(folder, tip, there)) ? "arrived" : "missing");
    }
    const [only] = found;
    return only !== undefined && found.size === 1 ? only : "unknown";
  });

  /** Fails unless `tip` is on the remote. `made` is the commit to take back then. */
  const push = Effect.fn("SkillSend.push")(function* (
    repository: Repository,
    tip: string,
    made: Made | null,
    host: string,
  ) {
    const { folder, remote, target } = repository;
    const output = yield* git(folder, ["push", "--quiet", "--", remote, `${tip}:${target}`], {
      timeout: PUSH_TIMEOUT,
    });
    if (output.code === 0) return;
    const why = explained(output, host);
    // The remote may have taken it and only the answer got lost.
    const state = yield* arrival(repository, tip).pipe(
      Effect.orElseSucceed(() => "unknown" as const),
    );
    if (state === "arrived") {
      yield* git(folder, ["fetch", "--no-recurse-submodules", "--", remote], {
        timeout: NETWORK_TIMEOUT,
      });
      return;
    }
    // One that was stopped may still be on its way.
    const isKnown = state === "missing" && output.code !== null;
    if (isKnown && made === null) return yield* fail("not_sent", `${why} Nothing was sent.`);
    if (isKnown && made !== null && (yield* takeBack(made))) {
      return yield* fail("not_sent", `${why} Nothing was sent, and your files are as before.`);
    }
    return yield* fail(
      "commit_kept",
      `${why} ${isKnown ? "" : `It is not certain whether it reached ${host}. `}${KEPT}`,
    );
  });

  /** A commit that stays on a detached head gets a branch, or a later checkout would lose it. */
  const keepOnBranch = Effect.fn("SkillSend.keepOnBranch")(
    function* (repository: InnerRepository, error: SkillSendError) {
      const { folder, headRef } = repository;
      const head = yield* ask(folder, ["rev-parse", "--verify", "HEAD"]);
      if (error.failure !== "commit_kept" || headRef !== null || head === null) return error;
      const branch = `${KEPT_BRANCH}${head.slice(0, 10)}`;
      const named = yield* git(folder, ["update-ref", branch, head]);
      return named.code === 0
        ? fail(
            "commit_kept",
            `${error.message} In ${repository.path} it is on the branch ${branch.slice("refs/heads/".length)}.`,
          )
        : error;
    },
    (effect, _repository, error) => Effect.orElseSucceed(effect, () => error),
  );
  /** Those branches go once what they hold is on the remote. */
  const dropKeptBranches = Effect.fn("SkillSend.dropKeptBranches")(function* (
    folder: string,
    sent: string,
  ) {
    const kept = yield* ask(folder, [
      "for-each-ref",
      "--format=%(objectname) %(refname)",
      `${KEPT_BRANCH}*`,
    ]);
    for (const line of (kept ?? "").split("\n").filter(Boolean)) {
      const [commit = "", ref = ""] = line.split(" ");
      if (yield* isAncestor(folder, commit, sent)) {
        yield* git(folder, ["update-ref", "-d", ref, commit]);
      }
    }
  });

  const titled = (plugins: ReadonlyArray<FoundPlugin>, message: string) => {
    const names = plugins.map(({ name, version }) =>
      version?.next ? `${name} ${version.next}` : name,
    );
    return names.length === 0 ? message : `${names.join(", ")}: ${message}`;
  };

  const sendNow = Effect.fn("SkillSend.sendNow")(function* (
    input: SkillSendInput,
  ): Effect.fn.Return<SkillSendResult, SkillSendError> {
    const cannot = blocked("This repo can't be sent to agents.");
    const { folder } = input;
    const shown = yield* inspect(folder, true);
    if (shown === null) return yield* cannot;
    const reason = reasonAgainst(shown);
    if (reason !== null) return yield* blocked(reason);
    const ticked = new Map(input.files.map(({ path: below, id }) => [below, id]));
    const isAsTicked = (found: Found) =>
      [...ticked].every(([below, id]) =>
        found.files.some((file) => file.path === below && file.id === id),
      );
    if (shown.state !== input.state || !isAsTicked(shown)) return yield* changed();
    const notSendable = reasonAgainstTicked(shown, ticked);
    if (notSendable !== null) return yield* blocked(notSendable);

    const { host } = shown;
    yield* catchUp(shown.outer, host);
    const heads = new Map([
      [folder, shown.outer.behind > 0 ? shown.outer.pushed : shown.outer.head],
      ...shown.inner.map((repository) => [repository.folder, repository.head] as const),
    ]);
    for (const repository of shown.inner) {
      const isInvolved =
        isTickedInside(repository, ticked) ||
        ticked.get(repository.path) === pointerId(repository.next);
      if (!isInvolved || repository.next === repository.head) continue;
      yield* catchUp(repository, host);
      heads.set(repository.folder, repository.next);
    }
    const found = yield* inspect(folder, false);
    if (found === null) return yield* cannot;
    const reasonNow = reasonAgainst(found);
    if (reasonNow !== null) return yield* blocked(reasonNow);
    // A commit someone else made since the list was shown would go along unseen.
    const isAsShown = [found.outer, ...found.inner].every(
      (repository) => heads.get(repository.folder) === repository.head,
    );
    if (!isAsShown || !isAsTicked(found)) return yield* changed();
    const notSendableNow = reasonAgainstTicked(found, ticked);
    if (notSendableNow !== null) return yield* blocked(notSendableNow);

    const going = found.plugins.filter(
      ({ name, goesAlong }) =>
        goesAlong || found.files.some((file) => file.plugin === name && ticked.has(file.path)),
    );
    const unasked = found.files.find(
      (file) =>
        !ticked.has(file.path) &&
        file.versionOf.some((name) => going.some((plugin) => plugin.name === name)),
    );
    if (unasked !== undefined) return yield* changed();
    if (ticked.size === 0 && found.commits === 0) {
      return yield* blocked("There is nothing to send.");
    }
    const message = input.message.replace(/[\s\p{Cc}]+/gu, " ").trim();

    const outerFiles = new Map(ticked);
    for (const repository of found.inner) {
      const inside = new Map<string, string>();
      for (const [below, id] of ticked) {
        if (below === repository.path || !isBelow(below, repository.path)) continue;
        inside.set(below.slice(repository.path.length + 1), id);
        outerFiles.delete(below);
      }
      const isPointerTicked = ticked.has(repository.path);
      if (inside.size === 0 && !isPointerTicked && !repository.mustPush) continue;
      if (
        (inside.size > 0 || repository.mustPush) &&
        !(yield* isAncestor(
          repository.folder,
          repository.recorded ?? repository.head,
          repository.head,
        ))
      ) {
        return yield* blocked(
          `${repository.path} is not at the version this repo uses. Bring it up to date in a terminal first.`,
        );
      }
      const versioned = going.filter(({ versionPlace }) => versionPlace?.inner === repository.path);
      const goingInside = going.filter(({ folder: below }) => isBelow(below, repository.path));
      const title = titled(goingInside, message);
      const tip = yield* Effect.gen(function* () {
        const made = yield* commit(repository, inside, versioned, title, host);
        const last = made?.commit ?? repository.head;
        if (made !== null || repository.ahead > 0) yield* push(repository, last, made, host);
        return last;
      }).pipe(
        Effect.catch((error) => Effect.flatMap(keepOnBranch(repository, error), Effect.fail)),
      );
      yield* dropKeptBranches(repository.folder, tip).pipe(Effect.ignore);
      if (tip !== repository.recorded) outerFiles.set(repository.path, pointerId(tip));
    }

    const made = yield* commit(
      found.outer,
      outerFiles,
      going.filter(({ versionPlace }) => versionPlace?.inner === null),
      titled(going, message),
      host,
    );
    if (made !== null || found.outer.ahead > 0) {
      yield* push(found.outer, made?.commit ?? found.outer.head, made, host);
    }
    yield* edits.forget([...ticked.keys(), ...outerFiles.keys()].map((below) => at(folder, below)));
    return {
      marketplace: PluginName.make(found.marketplace.name),
      host,
      plugins: going.map(({ name, version }) => ({
        name: PluginName.make(name),
        version: version?.next ?? null,
      })),
    };
  });

  return SkillSend.of({
    unsent: Effect.fn("SkillSend.unsent")(function* ({ folder }) {
      if (sendingFolders.has(folder)) return { ...NOTHING_UNSENT, canSend: true, isSending: true };
      const found = yield* inspect(folder, false).pipe(Effect.provideService(OnlyLooks, true));
      if (found === null) return NOTHING_UNSENT;
      const editedHere = found.files.filter((file) => file.editedHere).length;
      return {
        canSend: true,
        editedHere,
        editedElsewhere: found.files.length - editedHere,
        commits: found.commits,
        isSending: false,
      };
    }),
    check: Effect.fn("SkillSend.check")(function* ({ folder }) {
      const found = yield* inspect(folder, true).pipe(oneAtATime.withPermits(1));
      if (found === null) return yield* blocked("This repo can't be sent to agents.");
      return {
        marketplace: found.marketplace.name,
        host: found.host,
        blocked: reasonAgainst(found),
        files: found.files,
        plugins: found.plugins.map(({ name, version, goesAlong }): SkillSendPlugin => ({
          name,
          version:
            version === null ? null : { now: version.now, next: version.next ?? version.now },
          goesAlong,
        })),
        commits: found.commits,
        commitFiles: found.commitFiles,
        moreCommitFiles: found.moreCommitFiles,
        state: found.state,
      };
    }),
    send: Effect.fn("SkillSend.send")(function* (input) {
      // The server finishes it when the app closes; only its own end stops it halfway.
      const sending = yield* Effect.sync(() => sendingFolders.add(input.folder)).pipe(
        Effect.andThen(sendNow(input)),
        Effect.ensuring(Effect.sync(() => sendingFolders.delete(input.folder))),
        oneAtATime.withPermits(1),
        Effect.forkIn(serverScope),
      );
      return yield* Fiber.join(sending);
    }),
  });
});

export const layer = Layer.effect(SkillSend, make).pipe(Layer.provide(SkillEditsLayer));
