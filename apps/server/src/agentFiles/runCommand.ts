/** Runs the user's own Git or Claude for them, in the background, without a terminal to ask in. */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type * as ProcessRunner from "../processRunner.ts";

// What the server got from its own launcher, an agent's session or a Git hook, not from the user.
const OF_THIS_APP = /^(?:T3_|T3CODE_|VITE_|ELECTRON_)/i;
const OF_AGENTS = /^(?:CLAUDECODE$|CLAUDE_|ANTHROPIC_|CODEX_|OPENAI_|GEMINI_|MUSE_)/i;
const OF_ANOTHER_REPOSITORY =
  /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|PREFIX|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE)$/i;

const WITHOUT_ASKING: NodeJS.ProcessEnv = {
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  GIT_TERMINAL_PROMPT: "0",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
  // Failures are read by their English text.
  LANGUAGE: "C",
};

/** `environment` as the whole of what the program gets. The runner adds the server's own to it. */
const onlyThese = (environment: NodeJS.ProcessEnv, server: NodeJS.ProcessEnv) => {
  const result: NodeJS.ProcessEnv = {};
  for (const name of Object.keys(server)) result[name] = undefined;
  for (const [name, value] of Object.entries(environment)) {
    if (!OF_THIS_APP.test(name) && !OF_ANOTHER_REPOSITORY.test(name)) result[name] = value;
  }
  return { ...result, ...WITHOUT_ASKING };
};

export const gitEnvironment = Effect.map(HostProcess.Environment, (server) =>
  onlyThese(
    Object.fromEntries(Object.entries(server).filter(([name]) => !OF_AGENTS.test(name))),
    server,
  ),
);

/** `environment` is what the account's own sessions run with. */
export const claudeEnvironment = (environment: NodeJS.ProcessEnv) =>
  Effect.map(HostProcess.Environment, (server) => onlyThese(environment, server));

const MAX_SHOWN = 400;
const HIDDEN = "…";

/** What a program said, short enough to show and without a password or token it repeated. */
export const shownOutput = (output: string): string => {
  const lines = output
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .replace(/([a-z][a-z\d+.-]*:\/\/)[^\s/@'"]*@/gi, "$1")
    .replace(/(:\/\/[^\s?#'"]+)[?#][^\s'"]*/g, "$1")
    .replace(/\b(?:gh[a-z]_|github_pat_|glpat-|sk-|xox[a-z]-)[\w-]+/g, HIDDEN)
    .replace(/\b(authorization|bearer|token|password)([:=]\s*|\s+)\S+/gi, `$1$2${HIDDEN}`)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "" && !line.startsWith("hint:"));
  const errors = lines.filter((line) => /^(?:fatal|error|remote|!)\b|^! /i.test(line));
  const text = (errors.length > 0 ? errors : lines).slice(-4).join(" ");
  return text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text;
};

export interface CommandOutput {
  /** Null when it was stopped for taking too long, or could not start. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeout?: Duration.Input;
  readonly stdin?: string;
}

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Never fails: a program that could not run is one without an exit code. */
export const runCommand = (
  runner: ProcessRunner.ProcessRunner["Service"],
  input: CommandInput,
): Effect.Effect<CommandOutput> =>
  runner
    .run({
      ...input,
      timeout: input.timeout ?? "30 seconds",
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: MAX_OUTPUT_BYTES,
      outputMode: "error",
    })
    .pipe(
      Effect.map(({ code, stdout, stderr }) => ({
        code: code === null ? null : Number(code),
        stdout,
        stderr,
      })),
      Effect.catch((error) =>
        Effect.succeed({ code: null, stdout: "", stderr: error.message } satisfies CommandOutput),
      ),
    );
