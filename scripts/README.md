# Scripts

**English** · [简体中文](README.zh-CN.md)

Run commands from the repository root. Use the [Make targets](../deploy/dev/README.md#verification) for development and testing. Isolated environments create their own credentials and data.

## Operations

| Script | Purpose |
| --- | --- |
| [import_et.py](import_et.py) | Convert an independent ET Web snapshot or JSON export to a new network draft. |
| [stage_et.py](stage_et.py) | [Preserve ET identity in a new database](../docs/migration.md#stage-existing-et-identities-offline). Nodes start in observation mode. |
| [db_snapshot.py](db_snapshot.py) | [Back up and copy SQLite](../docs/backup.md#standalone-script). See [offline restore](../docs/backup.md#offline-restore) for server recovery. |

## Development and testing

- [release.py](release.py) checks versions, computes image tags and builds release archives. Use `make test-release-tools` and `make package`. See [Releases](../docs/release.md).
- [tests/](tests/) covers APIs, migrations, backups, storage, loopback and browser helpers. Use `make test-api`, `make test-postgres`, `make test-upgrade`, `make test-client` or `make test-browser`. To debug one module inside the test container, run e.g. `python3 -B -m scripts.tests.test_contract`.
- [network/](network/) contains Docker orchestration, NAT, WireGuard, probes and demo fixtures. `make preview` uses development volumes. [Network acceptance tests](../deploy/lab/README.md) use temporary environments.
- [local_client.py](local_client.py) and [fetch_et.py](fetch_et.py) support local client integration. Reserve [public_control.py](public_control.py) for [multi-host verification](../deploy/lab/README.md#three-host-rollout).

Keep databases, exported drafts, credentials, VPN profiles and test reports in the ignored `.local/` directory or another private location.
