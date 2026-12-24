# Maintenance, power, and diagnostics

Control how aggressively T3 Code runs background checks, keep your computer awake while agents work, inspect server health, and analyze local trace files.

## Background activity and power

Configure in Settings. Choose **⋯** beside a setting to make it different on some machines:

- **Machines → Storage and upkeep → Background work**: Choose **Balanced**, **Fast**, or **Save battery**. How often T3 Code checks on two things is set apart: **Agents → Accounts and models → Refresh status every**, and **Projects and Git → Git and pull requests → Look for new commits every**.
- **Machines → Storage and upkeep → Stay awake while agents work**: Prevents the host OS from sleeping while an agent turn is running, or while a pull request watch waits on running checks to resume its thread.
- **Sessions → Limits and restarts → Continue after a restart**: Automatically resumes supported active threads after an update, crash, or reboot ([details](./updating.md#continue-threads-after-restarts)).
- **Updates → Look for agent updates**: Enables checking for newer provider CLIs and updated model catalogs.
- **Machines → Storage and upkeep → Space**: Manage disk cleanup ([Storage cleanup](./project-settings.md#storage-cleanup)). To shrink the database, see [Reclaim database space](./background-service.md#reclaim-database-space).

## Diagnostics view

Open **Settings → Advanced → Diagnostics → Processes and logs** (choose a machine if you have several) to inspect:

- Live server logs and recent failures
- Trace spans and CPU/memory resource history
- Running child processes (with controls to signal or stop them)

**Send data elsewhere** on the same page sets up **OpenTelemetry export** (OTLP HTTP endpoints; see [Export diagnostics](./telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver))

On mobile, startup crashes from the last 7 days are recorded under **Settings → Diagnostics** for bug reports.

## Inspect local trace files (`t3 trace`)

Summarize latency, rates, interrupts, and failures from the server's rotated trace files directly from the host terminal:

```sh
t3 trace summary                    # Top 25 busiest spans
t3 trace summary --since 30m        # Spans ended in the last 30 minutes
t3 trace summary --since 2h --limit 50
```

Pass `--base-dir <path>` (or set `T3CODE_HOME`) for a non-default data directory.
