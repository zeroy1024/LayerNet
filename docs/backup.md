# SQLite backup and recovery

**English** · [简体中文](backup.zh-CN.md)

## Automatic backups

Under System → Maintenance → Automatic backups, choose an interval of 6, 12 or 24 hours or 7 days and keep 7, 14, 30 or 60 snapshots. Defaults are 24 hours and 30. This controller-wide policy travels with the database. Use [database-side backups for PostgreSQL](../deploy/README.md#postgresql).

The scheduler checks every minute, on startup and on policy changes. Time starts at the latest manual or automatic backup's modification time or policy creation if none exists. Missed intervals trigger one catch-up. Failures raise a log entry and alert. The running process retries after 30 minutes. Disabling the schedule preserves files and manual backups.

The sibling `<database filename>.snapshots/` directory uses mode `0700` and files use `0600`. Automatic, manual and web-generated restore copies use `auto-<UUID>.backup`, `<UUID>.backup` and `<UUID>.restored`. Rotation follows successful validation and publication, separately per type. Keep up to 30 manual backups and 30 restore copies. Keep live databases elsewhere and leave timestamps intact.

Reserve space for full snapshots, the next backup and temporary restore files. **A disk failure can destroy local backups.** Download snapshots from Maintenance or copy completed files off-host. They contain network secrets, private keys, settings and logs without whole-database encryption. Protect copies and admin credentials. Generating a restore copy validates it without switching databases.

## Offline restore

Use the LayerNet version that produced the backup. Stop the target and isolate clients. The snapshot must contain required tables, columns and valid policies. Legacy formats are not converted automatically. Set `LAYERNET_DB` explicitly. No admin login is required offline. Use a local or downloaded backup or an independent restore copy. Prefer a **new path** for rollback.

```sh
LAYERNET_DB=/data/recovered.db layernet-server restore /data/snapshot.backup
```

For Compose, place the backup at `./data/snapshot.backup` in the mounted directory.

```sh
docker compose -f deploy/compose.yaml stop layernet
docker compose -f deploy/compose.yaml run --rm --no-deps -e LAYERNET_DB=/data/recovered.db layernet restore /data/snapshot.backup
```

Set the service's `LAYERNET_DB` to the restored path before starting. To replace an existing file after stopping the service, use the following command. Compose defaults to `/data/managed.db`.

```sh
docker compose -f deploy/compose.yaml run --rm --no-deps layernet restore /data/snapshot.backup --replace
```

The command stages a temporary file in the target directory, checks integrity, foreign keys, mode, secret format and policy, and runs migrations and startup checks. Existing targets require `--replace`. A hard link named `before-restore-<UUID>.backup` preserves the original before atomic replacement and is exempt from rotation. The filesystem must support hard links and file locks. Restore refuses a running database or WAL, SHM or rollback journal sidecars at either path. Never delete logs or locks manually. Shut down cleanly or use a standalone backup and new path.

After restart, sign in and inspect networks, nodes, Gateway address, backup policy and revisions. Review credentials revoked or rotated since the snapshot before allowing access. To roll back, stop the service and return to the original path or restore the preserved link. Clients can retain previously applied changes.

## Standalone script

[db_snapshot.py](../scripts/db_snapshot.py) supports `backup` against a running database. `restore` takes a self-contained backup. The SQLite backup API includes committed WAL data. Both commands validate integrity and foreign keys before creating a destination and refuse overwrites. Use a writable directory with hard-link support.

```sh
python3 -B scripts/db_snapshot.py backup .local/dev.db .local/snapshot.db
python3 -B scripts/db_snapshot.py restore .local/snapshot.db .local/rehearsal.db
```

If read-only SQLite cannot open a WAL-mode main file after a clean shutdown and checkpoint, substitute `backup-offline` only for an unused database with no sidecars. Never delete WAL or SHM files to qualify. Always use `backup` on a running database. It will never fall back to a static read that could miss transactions.

Rehearse on a fresh path, separate loopback ports and separate credentials. Verify login, networks, nodes, policies and revisions without taking over clients. Before upgrading, record the old binary version and retain a snapshot. On failure stop the new process and use the previous binary with a backup restored to a new path. Reconcile changes and revoked credentials before reconnecting.
