import { expect, it } from "@effect/vitest";

import { namesGateRuns } from "./gateFiles.ts";

it.each([
  ["./check.sh", ["./check.sh"]],
  ["git fetch -q && ! ./scripts/new.sh --quiet", ["./scripts/new.sh", "git"]],
  // What an interpreter is given is run; what `test` or `grep` is given is only read.
  [
    "test -f ready && python3 -u tools/check.py state.json",
    ["python3", "state.json", "test", "tools/check.py"],
  ],
  ["CI=1 env sh -c './a.sh; . lib.sh'", [".", "./a.sh", "lib.sh", "sh"]],
  ['test -n "$(./pending.sh)"', ["./pending.sh", "test"]],
])("%s names the files it runs", (script, names) => {
  expect(namesGateRuns(script)).toEqual(names);
});
