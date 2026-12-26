import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Fork-only schema, kept out of the numbered ledger: the migrator skips every id up to the
 * highest recorded, so a fork id would hide upstream's next migration. Each step is idempotent
 * and runs after the numbered migrations.
 */
const missingParts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly pairingLifetime: number;
    readonly sessionWindow: number;
    readonly appInvites: number;
    readonly optOuts: number;
    readonly keptOnTasks: number;
    readonly gatePlaces: number;
    readonly lastThreads: number;
  }>`
    SELECT
      (SELECT COUNT(*) FROM pragma_table_info('auth_pairing_links')
        WHERE name = 'session_lifetime_json') AS "pairingLifetime",
      (SELECT COUNT(*) FROM pragma_table_info('auth_sessions')
        WHERE name = 'renewal_window_json') AS "sessionWindow",
      (SELECT COUNT(*) FROM sqlite_master
        WHERE type = 'table' AND name = 'auth_app_invites') AS "appInvites",
      (SELECT COUNT(*) FROM sqlite_master
        WHERE type = 'table' AND name = 'peer_link_opt_outs') AS "optOuts",
      (SELECT COUNT(*) FROM pragma_table_info('scheduled_tasks')
        WHERE name = 'kept_on_settled_at') AS "keptOnTasks",
      (SELECT COUNT(*) FROM pragma_table_info('scheduled_tasks')
        WHERE name = 'gate_place_json') AS "gatePlaces",
      (SELECT COUNT(*) FROM pragma_table_info('scheduled_tasks')
        WHERE name = 'last_thread_id') AS "lastThreads"
  `;
  return {
    pairingLifetime: row?.pairingLifetime === 0,
    sessionWindow: row?.sessionWindow === 0,
    appInvites: row?.appInvites === 0,
    optOuts: row?.optOuts === 0,
    keptOnTasks: row?.keptOnTasks === 0,
    gatePlaces: row?.gatePlaces === 0,
    lastThreads: row?.lastThreads === 0,
  };
});

export const forkSchemaPending = missingParts.pipe(
  Effect.map(
    (missing) =>
      missing.pairingLifetime ||
      missing.sessionWindow ||
      missing.appInvites ||
      missing.optOuts ||
      missing.keptOnTasks ||
      missing.gatePlaces ||
      missing.lastThreads,
  ),
);

export const applyForkSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const missing = yield* missingParts;
  if (missing.optOuts) {
    yield* sql`CREATE TABLE peer_link_opt_outs (environment_id TEXT PRIMARY KEY)`;
  }
  if (missing.pairingLifetime) {
    yield* sql`ALTER TABLE auth_pairing_links ADD COLUMN session_lifetime_json TEXT`;
  }
  // A sliding session's window (renewing device or peer link); NULL keeps the server default.
  if (missing.sessionWindow) {
    yield* sql`ALTER TABLE auth_sessions ADD COLUMN renewal_window_json TEXT`;
  }
  // The settling or archiving during which someone turned the task on again.
  if (missing.keptOnTasks) {
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN kept_on_settled_at TEXT`;
  }
  // The only place a gate script an agent set may run in, how often a gate could not run, and
  // the scripts agents set before.
  if (missing.gatePlaces) {
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN gate_failures INTEGER NOT NULL DEFAULT 0`;
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN gates_retired_json TEXT`;
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN gate_place_json TEXT`;
  }
  // Where the last run went, for a task whose runs each start a thread of their own.
  if (missing.lastThreads) {
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN last_thread_id TEXT`;
  }
  // The invite's pairing code lives in the secret store under `secret_name`.
  if (missing.appInvites) {
    yield* sql`
      CREATE TABLE auth_app_invites (
        id TEXT PRIMARY KEY,
        environment_id TEXT NOT NULL,
        label TEXT NOT NULL,
        urls_json TEXT NOT NULL,
        secret_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        revoked_at TEXT
      )
    `;
  }
});
