# FK Encore – Deployment with Docker Compose

## Requirements

- Docker (with Compose v2)
- At least **8 GB of RAM** (the ML models for face recognition and embeddings
  need memory)

## Quick start

```bash
# 1. Create the configuration
cp docker-compose.env.example .env

# 2. Adjust .env (at minimum change ADMIN_PASSWORD!)
nano .env

# 3. Start
docker compose up -d

# 4. Check the logs
docker compose logs -f
```

The app is then reachable at **http://localhost:8080**.

## Keeping your storage layout across upgrades

`docker-compose.yml` carries no volume definitions of its own. They live in
**`docker-compose.volumes.yml`** next to it, and the two are combined by
`COMPOSE_FILE` in `.env`:

```env
COMPOSE_FILE=docker-compose.yml:docker-compose.volumes.yml
```

so `docker compose up -d` still needs no `-f` flags. Leave it out and
compose stops with `volume "photos" is undefined`.

The point of the split is that a deployment keeps its own copy of that one
file and takes every future `docker-compose.yml` from the repository
**unedited**. Everything machine-specific is on one side of the line:

| Belongs in `docker-compose.volumes.yml` | Belongs in `.env` |
|---|---|
| Where the data sits, when it is not one `DEPLOY_DATA_ROOT` | `DEPLOY_DATA_ROOT`, ports, image tag, passwords, timeouts |
| External photo libraries mounted into `app` | anything else `DEPLOY_*` |

The old document folder tree (for the "Herkunftsordner nachtragen"
backfill under Dokumente › Verarbeitung) is the `documents_source` volume
in that file, mounted read-only at `/mnt/data/documents-source` in `app`.
Point its `device` at the tree, or leave the default
`${DEPLOY_DATA_ROOT}/documents-source` and copy the tree there. The
directory has to exist before `docker compose up`, like every other bind
mount; it may stay empty.

The photos of the house handbook (Haus › Anlagen) are the `home_media`
volume, mounted at `/mnt/data/home-media` in `app` (`HOME_MEDIA_DIR`).
A deployment that keeps its own copy of `docker-compose.volumes.yml`
adds the entry from the repository's copy and creates
`${DEPLOY_DATA_ROOT}/home-media` once before the next `docker compose up`;
without the entry compose stops with `volume "home_media" is undefined`,
without the directory the mount fails.

Extra photo libraries need two entries, both in that file: a volume bound
to the host path, and a mount on `app` under `/mnt/libraries/`. The
multi-file merge **appends** those to the mounts `docker-compose.yml`
already declares, so listing only the extra ones is enough — the standard
eight stay. The file ships with a commented example.

**Not a top-level `include:`.** That was the first attempt and it does not
work: an included file that also adds mounts to `app` is rejected with
`services.app conflicts with imported resource` on Compose 2.x, which is
what deployments actually run. `COMPOSE_FILE` works on every version,
including from `--env-file`, so the test stack is covered too.

## Multiple deployments on one host

A single `docker-compose.yml` covers any number of deployments
side-by-side. The wiring that differs per deployment — container
name suffix, image tag, host ports, postgres database name, volume
bind paths, OSM scope, watchtower scope — all flows from `DEPLOY_*`
env variables with sensible production defaults baked into the
compose file. The second stack on the host is the test stack, which runs
the `:test` image of every PR push on a copy of production — see
[Test stack](#test-stack) below.

The `geo` + `geo-db` containers are scoped via `DEPLOY_NAME_SUFFIX`, so
every stack has its own PostGIS volume.

The full list of `DEPLOY_*` overrides:

| Variable | Prod default | Notes |
|---|---|---|
| `COMPOSE_PROJECT_NAME` | `fk-encore` | Isolates compose state. |
| `DEPLOY_NAME_SUFFIX` | _(empty)_ | Suffix on every `container_name`. |
| `DEPLOY_IMAGE_BASE` | `ghcr.io/as19git67/fk-encore` | Registry + owner/repo every service image is pulled from (`<base>/<service>`). The one line to change to switch registries — e.g. `registry.example.com/group/fk-encore` for a self-hosted GitLab instance. |
| `DEPLOY_IMAGE_TAG` | `latest` | Pulled from `${DEPLOY_IMAGE_BASE}*`. |
| `DEPLOY_WATCHTOWER_SCOPE` | `fkprod` | Watchtower auto-updates only matching scope. |
| `DEPLOY_HOST_PORT_APP` | `8080` | Must be unique per deployment. |
| `DEPLOY_HOST_PORT_POSTGRES` | `5432` | dito. |
| `DEPLOY_HOST_PORT_WATCHTOWER` | `9000` | dito. |
| `DEPLOY_BIND_POSTGRES` | `127.0.0.1` | Host interface the Postgres port is published on. Loopback by default — see [Database password and reachability](#database-password-and-reachability). |
| `DEPLOY_BIND_WATCHTOWER` | `0.0.0.0` | Host interface the Watchtower update API listens on. All interfaces by default because the release pipeline triggers updates remotely; set to `127.0.0.1` if you deploy another way. See [Watchtower update API](#watchtower-update-api). |
| `DEPLOY_PG_DATABASE` | `encore` | Application's primary DB. |
| `DEPLOY_PG_EMBEDDINGS_DATABASE` | `embeddings` | Embedding service's DB. |
| `DEPLOY_RP_ID` / `DEPLOY_RP_NAME` / `DEPLOY_RP_ORIGIN` / `DEPLOY_APP_URL` | `localhost` / `F4mil App` / `http://localhost:8080` / `http://localhost:8080` | Passkey identity — don't change `RP_ID` after first user registers. |
| `DEPLOY_DATA_ROOT` | `./data` | Bind-mount root for every persisted volume. |
| `DEPLOY_DATA_UID` / `DEPLOY_DATA_GID` | `568` / `568` | Owner `chown-init` sets on the data directories. Not the same as the `user:` the services run as — that stays 568:568. Set `DEPLOY_DATA_GID` when a host group other than the apps group also needs to reach the data (files stay writable for uid 568 regardless, since it owns them). |
| `DEPLOY_INSIGHTFACE_START_PERIOD` | `180s` | Healthcheck grace for insightface — covers cold buffalo_l load. |
| `DEPLOY_EMBEDDING_START_PERIOD` | `600s` | Healthcheck grace for embedding_service — covers CLIP + DINOv2 first-time download. |
| `DEPLOY_LLM_START_PERIOD` | `600s` | Healthcheck grace for llm_service — covers Llama GGUF + embedder load (and download on a cold volume). |

### Test stack

The test stack runs the `:test` image that every PR push builds, on a copy
of production (`documentation/plans/dev-system.md`): its data directory is
a ZFS clone of prod's newest nightly snapshot, so a PR meets real data and
real history before it is merged. The clone costs no space until either
side changes, and nothing test does reaches prod.

```bash
cp docker-compose.env.test.example .env
# set PROD_DATASET, TEST_DATASET, DEPLOY_DATA_ROOT, the database names,
# own POSTGRES_PASSWORD / GEO_DB_PASSWORD / FINANCE_CREDENTIALS_KEY;
# INTERNAL_SERVICE_SECRET must be prod's (it talks to prod's llm-service)
bash /path/to/prod/data/backup/host-scripts/test-refresh.sh --dry-run "$PWD/.env"
bash /path/to/prod/data/backup/host-scripts/test-refresh.sh "$PWD/.env"
```

- **Layout.** `TEST_DATASET` is a child dataset of its own (e.g.
  `<pool>/…/f4mil_test/prod-copy`) that holds only the clone; the compose
  files and the env file sit one level up and survive every refresh.
  `DEPLOY_DATA_ROOT` is the mountpoint of `TEST_DATASET` plus the sub-path
  prod's data root has inside `PROD_DATASET`. The database names are
  prod's (`encore`, `embeddings`), because the clone carries prod's cluster.
  Extra photo libraries outside the prod dataset are mounted read-only in
  test's `docker-compose.volumes.yml`. Directories prod keeps outside its
  dataset (thumbnails or OSM data on a dataset without backup) are not in
  the snapshot: give test a directory of its own outside the copy, created
  before the first start (an empty one for thumbnails, which the app
  creates on their first request; its imported OSM regions for geo-db, geo
  and routing), or mirror them with `TEST_SYNC_DIRS` (`source:target`
  pairs, rsync while the stack is down). Point those lines of test's
  `docker-compose.volumes.yml` at the fixed paths, not at
  `${DEPLOY_DATA_ROOT}`.
- **Refresh.** `scripts/host/test-refresh.sh` stops the stack, destroys the
  previous clone (only when everything in `TEST_DATASET` is a clone of
  `PROD_DATASET`), clones the newest `daily-*` snapshot (`TEST_SNAPSHOT_PREFIX` picks the
  weekly or monthly tier; each child dataset too), mirrors `TEST_SYNC_DIRS`, removes prod's env files, dumps and backup token from the copy,
  sets the passwords of both Postgres clusters to the test env file's,
  runs `test-scrub.sql` and starts the stack. The app migrates the copy to
  its image at boot. Run it weekly from a TrueNAS cron job as root, a few
  hours after the nightly backup, and by hand for a newer copy. Cron's PATH
  lacks `/usr/sbin`, where `zfs` lives, so give it one:
  `PATH=/usr/sbin:/usr/bin:/sbin:/bin …/test-refresh.sh /path/to/test/.env >> /path/to/test/test-refresh.log 2>&1`
  (the log next to the env file survives every refresh). On the first
  refresh after switching an existing test stack, compose asks once per
  volume whether to recreate it, because its bind path moved into the
  clone; answering yes only replaces Docker's record, not the files; `--snapshot <label>`
  picks another snapshot, `--dry-run` shows the steps. It refuses an env
  file without `APP_ENVIRONMENT=dev`, a suffix without "test", a
  `TEST_DATASET` without "test" or inside `PROD_DATASET`, or a data root
  outside the clone. The image ships it (with `test-scrub.sql`) into
  `$DEPLOY_DATA_ROOT/backup/host-scripts/` of every stack; call prod's
  copy, since the refresh destroys test's own.
- **Scrub.** `test-scrub.sql` deletes push subscriptions, device tokens,
  sessions and public links, clears the bank logins, pauses the hotel and
  flight watches and the scheduled exports, and switches off the jobs that
  act outward on their own (Admin › Jobs shows them, one can be switched on
  by hand for a test).
- **Nothing goes out on its own.** `APP_ENVIRONMENT=dev` gives every
  outbound path a mode `off | redirect | on` (`lib/environment.ts`), set
  with `DEV_OUTBOUND_<KIND>` in the env file:

  | Kind | Default | `redirect` |
  |---|---|---|
  | `MAIL` | `redirect` | every mail to the mail catcher (`DEPLOY_HOST_PORT_MAIL`, default 18025), whatever the recipient |
  | `PUSH` (Web Push, APNs, Live Activities) | `off` | — |
  | `FINTS` | `off` | — |
  | `SERPAPI` (hotel and flight watches) | `off` | — |
  | `EODHD` | `off` | — (Onvista quotes and Yahoo news need no key and stay on) |
  | `PRINT` | `off` | a PNG per label in `<data root>/backup/dev-print` |
  | `LLM` (background work on prod's llm-service) | `off` | — |

  `off` sends nothing: the path reports itself unconfigured, and its
  lowest layer refuses. `on` sends for real with the key the env file
  gives — test's own, never prod's. Jobs that use an off path start
  paused on every boot (Admin › Jobs: "aus (Dev)", can be switched on by
  hand until the next restart); with `LLM` off, classification, tag
  suggestions and the nightly aesthetic run wait in their queues while a
  user's own request (the assistant, a critique) still runs. The app talks
  to prod's llm-service (`TEST_PROD_NETWORK`, `DEPLOY_LLM_SERVICE_URL`, as
  for the demo; prod has to be up first); its own aesthetic service does
  not start. `FINANCE_CREDENTIALS_KEY` is test's own, so copied bank logins
  could not be decrypted even if the scrub missed one. Every page shows a
  thin "Dev · Kopie vom …" bar and every title starts with "Dev ·"; the
  date comes from the `.test-copy` the refresh writes into the backup
  volume.
- **Reachable only on the LAN or VPN**, never through the public reverse
  proxy: the copy holds everyone's data. Passkeys of prod do not work on
  test (other `RP_ID`); sign in with the password.
- **Snapshots.** The clone pins its snapshot, so the backup's prune keeps
  it past its retention (and says so in the log) until the next refresh
  replaces the clone; the next backup then prunes it.

### Upgrade check

Prod takes an app image only after its migrations have run on a copy of
prod's data (documentation/plans/dev-system.md, "The upgrade check"). Every
merge to main pushes the image as `candidate` and `sha-<commit>`; with the
gate on, CI then calls the test stack's Watchtower, which replaces the `upgrade_check` container
(`docker-compose.test.yml`) with it. The container:

1. restores prod's newest `encore-daily-*.dump` into a scratch database
   `encore_upgrade_check` on the test stack's postgres,
2. runs the image's migrations on it with the same migrator as the boot,
   and on an empty `encore_upgrade_fresh`,
3. fails when one of the image's new journal entries was not applied on
   the copy (the skip of #1919; an old entry prod never recorded, such as
   0314 repaired by 0316, only counts through the schema), when a migration fails on prod's rows, or when the two schemas
   differ in a table, column, constraint, index, enum, view, function or
   trigger,
4. drops both databases and writes the commit status
   `prod-data/upgrade-check` — object names, migration tags and Postgres
   error codes only; the full log stays in the container
   (`docker logs fk-encore-upgrade-check-test`).

CI waits for that status (at most `UPGRADE_CHECK_MINUTES`, default 45),
then retags `sha-<commit>` as `latest` and deploys prod and the demo. On
red, prod keeps its image; the fix is the next merge. A `v*` tag still
builds `latest` directly, past the check.

Set it up once, in this order:

1. In the test stack's env file: `UPGRADE_CHECK_DUMP_DIR` (prod's backup
   directory on the host, mounted read-only) and
   `UPGRADE_CHECK_GITHUB_TOKEN` (fine-grained, this repository only,
   "Commit statuses: read and write").
2. Wait for the first merge to main after this change: every main build
   pushes `candidate` (without the gate, main still goes straight to
   `latest` as well).
3. Run the check once by hand and read its log:
   `docker compose --profile upgrade-check run --rm upgrade_check --no-report`
   (exit code 0 = passed). A difference prod carried from before the check
   can be left out with `UPGRADE_CHECK_IGNORE` (key prefixes from the log).
4. Add `COMPOSE_PROFILES=upgrade-check` to the env file and
   `docker compose up -d`.
5. Set the repository variable `UPGRADE_CHECK=on` (Settings › Secrets and
   variables › Actions › Variables). From the next merge on, main waits for
   the check.

### Demo stack

A third stack shows the app filled with synthetic demo data
(`documentation/plans/demodaten.md`, "Demo deployment"). It follows
`latest` like prod, fills itself at its first boot and is reset every
night.

```bash
cp docker-compose.env.demo.example .env.demo
# set ADMIN_PASSWORD, the secrets and DEPLOY_DATA_ROOT; INTERNAL_SERVICE_SECRET
# and WATCHTOWER_TOKEN must be the same values as prod's
docker compose --env-file .env.demo up -d
```

- **No llm-service of its own.** `docker-compose.demo.yml` (the third file
  in the demo's `COMPOSE_FILE`) parks the demo's llm-service under a
  profile, joins the app to prod's network (`DEMO_PROD_NETWORK`, default
  `fk-encore_default`) and points it at prod's llm-service
  (`DEPLOY_LLM_SERVICE_URL`, default `http://fk-encore-llm:8000`). Prod has
  to be up first. Needs Docker Compose 2.24 or later (`!override`).
- **First fill.** `DEMO_DATA=1` makes the app load the full demo at boot
  while the system is untouched. Progress is on Admin › Systemstatus.
- **Two logins.** The demo data belongs to `DEMO_OWNER_EMAIL`
  (`DEMO_OWNER_PASSWORD`), the account visitors sign in with: every module
  role, no Admin role, created by the demo run, kept when the demo is
  removed. `ADMIN_EMAIL` stays the operator's: only it can remove or reload
  the demo and manage users, so its password is never published. Without
  `DEMO_OWNER_EMAIL` the demo belongs to the admin who loads it. The full demo needs
  `api.openverse.org` (otherwise the photos are drawn) and a quote
  provider (otherwise the depot is left out).
- **Updates.** The image workflows call the demo's Watchtower after the
  prod deploy when the repository secret `WATCHTOWER_URL_DEMO`
  (`http://<host>:9002`) is set. A demo that is down only leaves a warning
  in the run.
- **Nightly reset.** `scripts/host/demo-reset.sh /path/to/.env.demo`
  stops the stack, empties its database and file directories (not the
  model caches or the OSM data) and starts it again, so the app loads the
  demo afresh: the seed creates the admin, the demo run the visitors'
  account with the password from the env file, so a password a visitor
  changed is back the next morning. Run it every hour from cron or a TrueNAS periodic task; it
  acts only in the hour 18 of `America/Los_Angeles` and once per day.
  It refuses an env file without `DEMO_DATA`, with an empty
  `DEPLOY_NAME_SUFFIX` or with a `DEPLOY_DATA_ROOT` that does not contain
  "demo". `--dry-run` shows what it would empty, `--now` resets right away.
  The image ships the script: every container start copies it, next to the
  backup hook, to `$DEPLOY_DATA_ROOT/backup/host-scripts/demo-reset.sh`, and
  the reset keeps that folder. The cron job calls it from there, so the
  host needs no checkout of the repo:
  `bash $DEPLOY_DATA_ROOT/backup/host-scripts/demo-reset.sh /path/to/.env.demo`.

### NVIDIA document-AI profile

The normal deployment remains CPU-only. To accelerate document classification
on one NVIDIA GPU while leaving all photo services on CPU, install the NVIDIA
driver and NVIDIA Container Toolkit on the host, then switch the `llm_service`
variables in `.env`:

```env
LLM_IMAGE_SUFFIX=-gpu
LLM_MODEL_PATH=/models/Qwen3-14B-Q4_K_M.gguf
LLM_MODEL_URL=https://huggingface.co/Qwen/Qwen3-14B-GGUF/resolve/main/Qwen3-14B-Q4_K_M.gguf
LLM_ACCELERATOR=cuda
LLM_GPU_LAYERS=-1
LLM_EMBED_DEVICE=cuda
LLM_GPU_COUNT=1
```

Then recreate the service from the single compose file:

```bash
docker compose --env-file .env up -d --pull always --force-recreate llm_service
```

These values select the separate amd64 CUDA image, Qwen3-14B Q4_K_M, all-layer
llama.cpp offload, and CUDA embeddings. Verify the active runtime at
`http://llm_service:8000/healthz`; it reports `llm_accelerator`,
`llm_gpu_layers`, `embedder_device`, and the CUDA device name. Set
`LLM_EMBED_DEVICE=cpu` if the card needs more VRAM headroom.

Return to the portable Qwen2.5-7B CPU profile by setting the `LLM_*` values
back to the CPU defaults from `docker-compose.env.example` and recreating:

```bash
docker compose --env-file .env up -d --force-recreate llm_service
```

## Services

| Service              | Description                                | Internal port | Default host port  |
|----------------------|--------------------------------------------|---------------|--------------------|
| `app`                | Encore.ts main application (frontend + API) | 8080          | 8080               |
| `insightface`        | Face recognition (InsightFace/buffalo_l)   | 8000          | – (internal only)  |
| `embedding_service`  | Photo embeddings (CLIP + DINOv2)           | 8000          | – (internal only)  |
| `aesthetic_service`  | Photo aesthetics (Q-Align, GPU lent at night; see `documentation/plans/foto-aesthetik.md`) | 8000 | – (internal only) |
| `embedding_postgres` | PostgreSQL with pgvector for embeddings    | 5432          | – (internal only)  |
| `geo`                | Reverse-geocoding + POI lookup (Node + osm2pgsql) | 8080  | – (internal only)  |
| `geo-db`             | PostGIS 16 — one DB per imported OSM region | 5432         | – (internal only)  |
| `script_runner`      | Runs the assistant's programs in QuickJS (see `documentation/plans/assistent-skripte.md`) | 7070 | – (internal network `scripts`, app only) |

The ML services (insightface, embedding_service, aesthetic_service) are only reachable
internally and not exposed to the outside.

## Configuration

### Required variables

| Variable           | Description |
|--------------------|-------------|
| `ADMIN_PASSWORD`   | Password for the initial admin account. No default — with it unset the seed creates no admin at all, rather than one whose password is published in the compose file. Set it before the first start. |
| `WATCHTOWER_TOKEN` | Shared secret for the Watchtower update API. The stack refuses to start while this is empty — see [Watchtower update API](#watchtower-update-api). |
| `INTERNAL_SERVICE_SECRET` | Shared secret between the app and the five internal AI services. The stack refuses to start while this is empty — see [Internal AI services](#internal-ai-services). |
| `GEO_SHARED_SECRET` | Shared secret between the app and the geo service. The stack refuses to start while this is empty — same reasoning as the AI services above. |

#### Internal AI services

`llm_service`, `embedding_service`, `insightface`, `receipt_ocr_service`
and `taxonomy_tools` each listen on port 8000 inside their container.
They publish no host port, so nothing outside the compose network reaches
them — but that was their *only* protection: any container on the same
bridge network had full access to services that run models on request,
and `taxonomy_tools` additionally spawns scripts and holds
`ANTHROPIC_API_KEY`.

They now require `Authorization: Bearer $INTERNAL_SERVICE_SECRET`, and
**refuse to start without one**, so a misconfigured deployment fails
loudly at boot instead of quietly serving whoever can route to it. The
app sends the header on every outbound call automatically.

```bash
openssl rand -hex 32
```

Put the result in `.env` as `INTERNAL_SERVICE_SECRET`. One value for all
six containers — the app and the five services read the same variable.
Change it by editing `.env` and restarting the stack; there is nothing
persisted that depends on the old value.

The `/health` and `/healthz` endpoints stay open, so the container
healthchecks remain a plain `curl` with no credentials in the compose
file. They report liveness only.

#### Watchtower update API

Watchtower updates only the containers named in its `command` list in
`docker-compose.yml`, and also those stuck in a restart loop
(`WATCHTOWER_INCLUDE_RESTARTING`). A service added to the compose file
must be added to that list too; otherwise its image is pulled once by
`docker compose up -d` and never again.

The `watchtower` container mounts the Docker socket, so anyone who can
call its HTTP update API can start containers on the host — that is host
root. Two settings guard it:

- **`WATCHTOWER_TOKEN` is mandatory.** Watchtower accepts *unauthenticated*
  update calls when its token is empty, so `docker-compose.yml` declares
  the variable as `${WATCHTOWER_TOKEN:?…}`. An unset or empty value aborts
  `docker compose up` with an explanatory message instead of bringing the
  API up unprotected. This is the one variable that deliberately breaks
  startup rather than defaulting to empty. Generate one with:

  ```bash
  openssl rand -hex 32
  ```

  The same value goes into the `WATCHTOWER_TOKEN` secret of whatever
  triggers deploys (GitHub Actions / GitLab CI), which sends it as
  `Authorization: Bearer <token>` to `${WATCHTOWER_URL}/v1/update`.

- **`DEPLOY_BIND_WATCHTOWER` limits reachability.** It defaults to
  `0.0.0.0` because the release pipeline calls the API over the internet.
  If you deploy by other means (SSH, a runner on the host, a VPN), set it
  to `127.0.0.1` or a private address so the port is not exposed publicly.
  Restricting it here is preferable to relying on the token alone.

#### Database password and reachability

The Postgres superuser password still defaults to `postgres`, so existing
deployments keep working without any change. What changed is that the value
is no longer hardcoded in `docker-compose.yml`: `POSTGRES_PASSWORD` in `.env`
now actually reaches the database, the app, the embedding service and the
taxonomy sidecar. Previously the compose file pinned the literal, so setting
the variable had no effect at all despite being documented as configurable.

The port is published on `127.0.0.1` by default (`DEPLOY_BIND_POSTGRES`).
Every in-stack consumer reaches the database over the compose network by
service name, and the host-side scripts under `scripts/` run on the Docker
host, so loopback covers them. Publishing a database that accepts a
well-known password to the whole network is what this closes. If you do need
to connect from another machine, set `DEPLOY_BIND_POSTGRES=0.0.0.0` **and**
set a real `POSTGRES_PASSWORD`.

Two things to know before changing the password on a stack that already ran:

- **The database keeps its old password.** The postgres image only applies
  `POSTGRES_PASSWORD` when it initialises an empty data directory; on an
  existing volume it is ignored. Change it in the database in the same
  maintenance window, otherwise the app can no longer log in:

  ```bash
  docker compose exec postgres \
    psql -U postgres -c "ALTER USER postgres WITH PASSWORD 'new-password';"
  docker compose up -d
  ```

- **Percent-encode URL metacharacters.** The embedding service receives the
  password inside a connection URL, so a value containing `@ : / ? #` has to
  be encoded there (`p@ss` → `p%40ss`). Picking a password without those
  characters avoids the issue entirely.

### Optional variables

| Variable                  | Default                  | Description |
|---------------------------|--------------------------|-------------|
| `APP_PORT`                | `8080`                   | Host port for the app |
| `ADMIN_EMAIL`             | `admin@example.com`      | Email of the admin account |
| `ADMIN_NAME`              | `Admin`                  | Name of the admin account |
| `RP_ID`                   | `localhost`              | WebAuthn domain (without protocol/port) |
| `RP_ORIGIN`               | `http://localhost:8080`  | WebAuthn origin (full URL) |
| `DB_TYPE`                 | `sqlite`                 | Database type (`sqlite` or `postgres`) |
| `ENABLE_LOCAL_FACES`      | `true`                   | Enable face recognition |
| `FACE_DISTANCE_THRESHOLD` | `0.42`                   | Threshold for face matching (lower = stricter) |
| `CLIP_MODEL_NAME`         | `ViT-B-32`               | OpenCLIP model |
| `CLIP_PRETRAINED`         | `openai`                 | Pretrained weights |
| `DINO_MODEL_NAME`         | `facebook/dinov2-base`   | DINOv2 model |
| `EMBEDDING_DB_PASSWORD`   | `postgres`               | Password for the embedding database |
| `TRUST_PROXY_HEADERS`     | _(off)_                  | Set to `true` only when a reverse proxy in front of this stack overwrites `X-Forwarded-For` / `X-Real-IP`. See [Forwarded client addresses](#forwarded-client-addresses). |
| `BACKUP_TRUST_XFF`        | _(off)_                  | Same, for the `/internal/backup/*` CIDR allow-list. |
| `SCRIPT_RUNNER_ADDR`      | `script_runner:7070`     | Where the app reaches the script runner. Set it empty to switch programs (`run_script`) off. |
| `SCRIPT_RUNNER_MAX_MINUTES` | `10`                   | Wall time of one program, waiting for tools included (at most 15). The program's own computing stays capped at 20 s. |
| `SCRIPT_RUNNER_MEMORY` / `SCRIPT_RUNNER_CPUS` | `768m` / `1.0` | Kernel limits of the script runner container. |
| `SCRIPT_RUNNER_RUNTIME`   | `runc`                   | `runsc` runs the script runner under gVisor, if the host has it installed. |

#### Forwarded client addresses

`X-Forwarded-For` and `X-Real-IP` say whatever the caller puts in them
unless something in front of the app overwrites them. Both flags above are
therefore off by default; turn them on only where that is actually the case.

With them off:

- **Login** is limited per account, keyed on the email being attempted. That
  is the limit an attacker cannot sidestep, whether by rotating a header or
  by reaching the app directly. The additional per-IP limit simply does not
  apply while there is no trustworthy address. 20 attempts per account per
  15 minutes; a successful login clears the count.
- **The backup endpoints** fall back to the bearer token alone. The CIDR
  allow-list was already inert for `api.raw` handlers, where Encore reports
  the peer as `0.0.0.0`, so this changes little in practice — but it stops a
  caller from naming its own source address to satisfy the check.

### Example: production setup behind a reverse proxy

```env
APP_PORT=8080
ADMIN_EMAIL=admin@my-domain.com
ADMIN_NAME=Administrator
ADMIN_PASSWORD=a-strong-password-here
RP_ID=photos.my-domain.com
RP_NAME=Family Photos
RP_ORIGIN=https://photos.my-domain.com
EMBEDDING_DB_PASSWORD=another-password
```

### Accounts and invitations

There is no open sign-up. `POST /users` used to accept anyone who could
reach the app; it now requires an invitation token, and the only way to
issue one is from **Benutzer → Einladen** in the app, which needs the
`users.create` permission (the Admin role has it).

The invited address gets a mail with a link that is valid for seven days
and can be used once. The person sets their own name and password; the
address comes from the invite, not from the form. An invitation grants
**no roles** — assign those afterwards on the user's detail page, which
needs `roles.assign`. That separation is deliberate: otherwise
`users.create` alone would be enough to create an administrator.

The first account still comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD` at
first start (see *Required variables*), and everything after it is an
invitation.

**This makes SMTP a requirement for onboarding.** With `SMTP_HOST` /
`SMTP_USER` / `SMTP_PASS` unset, the invitation link is only written to
the app container's log:

```
[Mail] SMTP not configured. Invite link for someone@example.com: https://…/app/register?token=…
```

which works (`docker compose logs app | grep 'Invite link'`) but is not a
flow to rely on. The same applies to password-reset mails.

### Three permissions that are really "Admin"

The permission list is finer-grained than the privileges behind it. Three
entries read like ordinary delegations and are not:

| Permission | What it reaches |
| --- | --- |
| `users.update` | `PUT /users/:id` may change **any** user's email and password. |
| `roles.assign` | May hand out any role, to anyone. |
| `roles.update` | May attach any permission to any role. |

**The Admin role is fenced off.** Whatever those permissions allow in
general, doing it to an administrator or to the Admin role additionally
requires being one:

- `users.update` / `users.delete` on someone holding Admin
- `roles.assign` / `roles.revoke` of the Admin role
- `roles.update` / `roles.delete` on the Admin role itself

So a delegate can manage ordinary accounts and ordinary roles and cannot
turn that into administrator access. Administrators are unaffected, and
editing your own account is never blocked.

**One gap stays open on purpose.** `roles.update` can still stack
permissions onto some *other* role its holder has. The obvious rule for
that — you may only grant what you hold yourself — would also stop
administrators granting `photos.purge` and `finance.admin`, which the seed
keeps off the Admin role deliberately. So `roles.update` remains
admin-equivalent by nature: grant it only to someone you would make an
administrator. The role editor repeats that warning next to each of the
three checkboxes.

`users.create` is **not** in this group: an invitation creates a
role-less account and the inviter cannot propose roles, so it is safe to
give to whoever manages people day to day.

#### Geo service

`geo` owns the imported OSM regions and the import endpoints, and it
publishes no host port either — but that was its only protection, and its
shared secret used to be optional: with the variable empty the service
installed no check at all and answered anyone on the compose network.

It now requires `Authorization: Bearer $GEO_SHARED_SECRET` and refuses to
start without one, like the five AI services. One value for the `app` and
`geo` containers:

```bash
openssl rand -hex 32
```

`/health` stays open for the container healthcheck. The comparison is
constant-time, so a wrong secret does not leak how much of it was right.

### Web Push notifications (optional)

Push notifications for feed events (album shares, comments, new photos
in shared albums) are delivered via the browser's Push API and require
a VAPID keypair. Without the keys the feature silently stays off:
`/push/vapid-public-key` reports `{ enabled: false }`, the Profile
page explains "Push is not configured on the server", and feed fan-out
skips the push leg entirely.

1. Generate a VAPID keypair once (any machine, throw-away Node):

   ```bash
   npx web-push generate-vapid-keys
   ```

2. Add the three values to `.env` next to `docker-compose.yml`:

   ```env
   VAPID_PUBLIC_KEY=<public key from step 1>
   VAPID_PRIVATE_KEY=<private key from step 1>
   VAPID_SUBJECT=mailto:admin@my-domain.com
   ```

   The compose file forwards them as the Encore secrets
   `VapidPublicKey` / `VapidPrivateKey` / `VapidSubject` (mapping
   defined in `infra-config.json` and baked into the image at build
   time).

3. Make sure your **host-side `docker-compose.yml`** has the three
   `VAPID_*` entries in the `app` service's `environment:` block. If
   you upgraded from an older release, the compose file on disk may
   predate this change — see [Upgrading](#upgrading) for a one-liner
   that pulls the current compose file. Without these entries the
   container never sees the variables, regardless of what's in `.env`.

4. Restart the app:

   ```bash
   docker compose up -d --no-deps app
   ```

   Users can then opt in per device under **Profil → Benachrichtigungen**.

See `documentation/push-notifications.md` for architecture, subscription
lifecycle and troubleshooting.

### iOS push notifications (optional)

The iOS app receives the same feed notifications the browser does
(comments, new photos in shared albums, shares) over Apple's push
service once the server has an APNs key. Without it the app's switch
under Einstellungen → Benachrichtigungen stays off with an explanation;
Web Push is unaffected.

1. In the Apple developer account (Certificates, Identifiers &
   Profiles → Keys) create a key with **Apple Push Notifications
   service (APNs)** enabled and download the `.p8` file. Note the
   **Key ID** shown next to it and your **Team ID** (Membership page,
   or `DEVELOPMENT_TEAM` in `ios/FKPhotos.xcodeproj/project.pbxproj`).
   The `.p8` can be downloaded only once; keep it somewhere safe.

2. Add the three values to `.env` next to `docker-compose.yml`. The
   PEM goes on one line with `\n` for its line breaks:

   ```env
   APNS_KEY_ID=ABCDE12345
   APNS_TEAM_ID=ABCDE12345
   APNS_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\nMIGT…\n-----END PRIVATE KEY-----\n
   ```

   If the app is built under a different bundle id, add
   `APNS_BUNDLE_ID=<that id>` — it is the topic every notification is
   sent under, and Apple rejects a token registered by another bundle.

3. Restart the app:

   ```bash
   docker compose up -d --no-deps app
   ```

4. The iOS app needs the **Push Notifications** capability on its App
   ID; the `aps-environment` entitlement is in
   `ios/App/FKPhotos.entitlements`, and Xcode enables the capability on
   the App ID with automatic signing. A build from Xcode registers a
   sandbox token, TestFlight and App Store builds a production token;
   the server keeps both apart, no configuration needed.

Users then opt in per phone under **Einstellungen → Benachrichtigungen**.
The per-kind preferences on that screen are the same the web profile
edits. See `documentation/push-notifications.md`, "iOS: APNs".

### iOS universal links (optional)

A link to an album, a photo, a person or the feed
(`https://<your host>/app/fotos/…`) opens in the F4mil Photos app rather
than in Safari once the server publishes an Apple App Site Association
document naming the app. Without it, links simply keep opening in the
browser; nothing else changes.

1. Find the **Team ID** the iOS app is signed with (Xcode → target
   → Signing & Capabilities, or `DEVELOPMENT_TEAM` in
   `ios/FKPhotos.xcodeproj/project.pbxproj`) and the bundle id
   (`de.f4mil.photos` unless you changed it).

2. Add them to `.env` as `TEAMID.bundle.id`:

   ```env
   APPLE_APP_IDS=ABCDE12345.de.f4mil.photos
   ```

3. Restart the app and check the document is served — it must come
   back as `application/json` over HTTPS, without a redirect:

   ```bash
   docker compose up -d --no-deps app
   curl -si https://<your host>/.well-known/apple-app-site-association
   ```

4. Build the app with the matching **associated domain**: set
   `F4MIL_ASSOCIATED_DOMAIN` in the app target's build settings (or
   `ios/App/FKPhotos.entitlements` directly) to your host, e.g.
   `photos.example.com`. The entitlement is `applinks:<host>`; the
   Associated Domains capability must be enabled on the App ID, which
   Xcode does on its own with automatic signing.

iOS fetches the document when the app is installed (via Apple's CDN,
which can lag by up to a day). The paths the app claims are listed in
`web/app-site-association.ts`; the app's own routing of them is in
`ios/Sources/F4milCore/Routing/AppDeepLink.swift`. Everything outside the
photo module stays in the browser.

## Data & volumes

| Volume             | Contents                                   |
|--------------------|--------------------------------------------|
| `app-data`         | SQLite database + uploaded photos          |
| `embedding-pgdata` | PostgreSQL data for photo embeddings       |

### Automatic daily backup (recommended)

The repo ships with a host-side hook that takes a daily
**application-consistent ZFS snapshot** including a `pg_dump` of the main DB.
Flow:

1. The host cron calls `POST /internal/backup/start` — fk-encore pauses the
   scan workers, puts the cluster into backup mode via `pg_backup_start()`,
   and writes a `pg_dump` to `/mnt/backup/encore-<label>.dump`.
2. The host runs `zfs snapshot -r tank/f4mil@<label>` — pgdata + photos
   + the dump that was just written are all consistently captured in the
   snapshot.
3. The host cron calls `POST /internal/backup/stop` — `pg_backup_stop()`,
   workers resume.

A safety timer (default 30 minutes) automatically ends backup mode if
`/stop` never arrives, so the WAL cannot grow without bound.

Every run produces a `daily-*` snapshot; on top of that, at the same
point in time, it also takes a `weekly-*` snapshot (default: every
Monday) and a `monthly-*` snapshot (default: the 1st of the month) — no
extra `pg_dump`/backup-mode cycle needed. Each tier is pruned on its own
schedule (defaults: 14 days / 8 weeks / 12 months), configurable via
`DAILY_SNAPSHOT_RETENTION_DAYS` / `WEEKLY_SNAPSHOT_RETENTION_DAYS` /
`MONTHLY_SNAPSHOT_RETENTION_DAYS` — see `scripts/host/README.md` for the
full list of env vars.

**Installation on the host (one time, as root):**

The fk-encore container ships the host-side hook scripts inside the image
and copies them onto the backup volume on every start. You do **not**
need to clone the fk-encore repo on the host. The path on the host is:

```
/mnt/<dataset>/<backup-dir>/host-scripts/
    ├── install-backup-hook.sh
    ├── fk-encore-backup.sh
    ├── format-backup-log.sh
    └── README.md
```

Run the installer from there:

```bash
sudo /mnt/<dataset>/<backup-dir>/host-scripts/install-backup-hook.sh
# or non-interactive:
sudo /mnt/<dataset>/<backup-dir>/host-scripts/install-backup-hook.sh \
    --dataset tank/f4mil
```

Why this layout? TrueNAS SCALE replaces the entire root filesystem on
every upgrade (new boot environment), so files under `/etc`,
`/usr/local/sbin` or `/etc/cron.d` would vanish. ZFS datasets survive
upgrades, so all persistent artefacts (the scripts and the token file
that the installer generates) live there.

The container only ever overwrites the three files it ships
(`install-backup-hook.sh`, `fk-encore-backup.sh`, `README.md`). The
`backup-token` file the installer writes is preserved across image
upgrades, and so is anything else you might have placed in that
directory.

The installer:

1. Asks for the dataset interactively (or takes `--dataset`).
2. Generates a random token at `<host-scripts>/backup-token`
   (`0600 root:root`). Re-runs preserve any existing non-empty token.
3. Prints both the `BACKUP_TOKEN=…` line for `.env` and the exact fields
   to fill in the TrueNAS UI cron-jobs form.

Add the printed token to `.env` next to `docker-compose.yml` and restart
the container:

```env
BACKUP_TOKEN=<value-printed-by-the-installer>
```

```bash
docker compose up -d --no-deps app
```

**Register the cron job via the TrueNAS UI** (do not write to
`/etc/cron.d/` — that does not survive a TrueNAS upgrade):

System Settings → Advanced → Cron Jobs → Add

| Field          | Value |
|----------------|-------|
| Description    | `fk-encore daily backup` |
| Command        | `ZFS_DATASET=<dataset> /mnt/<dataset>/<backup-dir>/host-scripts/fk-encore-backup.sh` |
| Run As User    | `root` |
| Schedule       | Custom → `0 3 * * *` (03:00 UTC) |
| Enabled        | yes |

The installer prints the exact command line to copy.

The `/internal/backup/*` endpoints are additionally guarded by a CIDR
allow-list (default: loopback + RFC1918 + IPv6 ULA). That rejects
requests from the public internet even if the token leaks. The defaults
already cover host-to-container traffic over the Docker bridge (SNAT-ed
to `172.17.0.1` or similar), so no adjustment is normally needed.
Override via `BACKUP_ALLOW_CIDRS` in `.env` if you have a non-standard
setup.

See `scripts/host/README.md` for full details and configuration.

### Restore

Two paths are supported:

**A) Full rollback (photos + DB, fast):**

```bash
docker compose down
sudo zfs rollback -r tank/f4mil@daily-2026-04-13_03-00
docker compose up -d
```

**B) Restore only the DB from a `pg_dump` (opt-in on startup):**

```bash
# 1. Place the dump file in the backup directory, renamed with the
#    "restore-" prefix
cp /mnt/backup/encore-daily-2026-04-13_03-00.dump \
   /mnt/backup/restore-20260414-rollback.dump

# 2. Restart the container
docker compose restart app
```

On boot, fk-encore detects the file, first writes a safety
`pre-restore-<ISO>.dump` of the current DB state, runs
`pg_restore --clean --if-exists`, and renames the trigger file to
`restored-…` so the restore is not re-applied on the next start.

**Emergency backup without ZFS snapshot (e.g. on non-TrueNAS systems):**

```bash
# Main DB only — back up photos separately via rsync/etc.
docker exec fk-encore-app sh -c \
    'pg_dump -Fc --no-owner "$POSTGRES_DATABASE" > /mnt/backup/encore-manual.dump'
```

## Common tasks

### Upgrading

New images published to GHCR are pulled automatically by Watchtower (see
the per-environment `WATCHTOWER_URL_*` secrets in the CI workflow). Two
things do **not** update themselves and must be synced manually whenever
you pull a newer release:

1. **`docker-compose.yml` on the host.** Only environment variables
   listed under a service's `environment:` block are forwarded into its
   container — putting a new variable into `.env` alone has no effect.
   When a release introduces new env vars, pull the updated compose
   file too:

   ```bash
   # Replace <branch-or-tag> with `main` (or the release tag you're on).
   curl -fsSL -o docker-compose.yml \
     https://raw.githubusercontent.com/as19git67/fk-encore/<branch-or-tag>/docker-compose.yml
   docker compose up -d app
   ```

   If you've hand-customised the compose file, diff it against the repo
   copy before overwriting and merge the new `environment:` keys.

2. **`.env`** — add any new variables documented in the release notes.
   Unset variables default to empty strings via `${VAR:-}` placeholders,
   so missing values never break the container — affected features just
   stay off.

### Connecting an AI chat app (MCP)

The house handbook is an MCP server at `<APP_URL>/mcp`
(documentation/plans/haus-anlagen.md, stages 6 and 7). A client that takes a
bearer header uses a personal access token from Profil › Verbindungen. A
hosted chat app that adds it as a custom connector signs in with OAuth
instead, and its servers call the app from the internet, so:

1. `DEPLOY_APP_URL` (`APP_URL` in the container) must be the **public
   https address** the chat app reaches, e.g. `https://f4mil.example.org`.
   The OAuth discovery documents and the issuer are built from it; a LAN
   address there makes the sign-in fail.
2. These paths must be reachable from the internet through the reverse
   proxy or tunnel in front of the stack, without an extra login or IP
   allow-list in front of them: `/mcp`,
   `/.well-known/oauth-protected-resource` (and `…/mcp`),
   `/.well-known/oauth-authorization-server`, `/oauth/register`,
   `/oauth/authorize`, `/oauth/token`, and the app itself under `/app/`
   with its API (the consent page `/app/verbindung-erlauben`, after the
   usual sign-in).
3. Set `TRUST_PROXY_HEADERS=true` if that proxy overwrites
   `X-Forwarded-For`, so client registration is rate-limited per address
   instead of for all callers together.

In the chat app, add a custom connector with the address `<APP_URL>/mcp`;
it registers itself, opens the consent page, and the connection then shows
up under Profil › Verbindungen, where it can be revoked.

### Rebuild all services

```bash
docker compose build --no-cache
docker compose up -d
```

### Logs of a single service

```bash
docker compose logs -f app
docker compose logs -f embedding_service
docker compose logs -f insightface
```

### Restart a service

```bash
docker compose restart app
```

### Stop everything and clean up

```bash
docker compose down          # Stop services
docker compose down -v       # Stop services + delete volumes (CAUTION: data loss!)
```

All services — including the `geo` + `geo-db` pair — are owned by
compose, so `docker compose down` stops them cleanly and the next
`docker compose up -d` brings them back. Imported regions live in the
bind-mounted `geo-db` volume and survive restarts unchanged.

## Troubleshooting

### "Embedding service unavailable"

The embedding service needs time on first start to load the ML models
(~1–2 minutes). Check the status:

```bash
docker compose logs embedding_service
curl http://localhost:8001/health  # if the port is exposed
```

### "FACE_MODELS_NOT_LOADED"

InsightFace loads the buffalo_l model on first start. That can take 1–2
minutes:

```bash
docker compose logs insightface
```

### Out of memory

The ML services together need about 4–6 GB of RAM. Increase the Docker
memory limit if necessary (Docker Desktop → Settings → Resources).

## Performance tuning

A server that is running large scan passes (embedding, face detection,
POI detection, quality, thumbnail prewarm) competes with the HTTP API for
CPU, DB connections and the libuv thread pool. The defaults below keep
the photo UI responsive under sustained scan load.

### Environment variables

| Variable                         | Default | Description |
|----------------------------------|---------|-------------|
| `UV_THREADPOOL_SIZE`             | `16`    | Raised automatically at boot so sharp, crypto and `fs` calls never queue behind one another. Set explicitly if you want another value. |
| `IMAGE_POOL_SIZE`                | half CPU count, min 2, max 8 | Dedicated worker threads for sharp image resizing. `0` disables the pool and falls back to in-process sharp. |
| `POSTGRES_POOL_MAX`              | `20`    | pg pool size. Must be ≥ `WORKER_DB_RESERVED_SLOTS + 5`. |
| `WORKER_DB_RESERVED_SLOTS`       | `3`     | Connections kept free for HTTP handlers (scan workers wait when all non-reserved slots are used). |
| `SCAN_EMBEDDING_CONCURRENCY`     | `1`     | Parallel embedding jobs. Increase cautiously — each job holds a DB connection during the RPC. |
| `SCAN_FACE_CONCURRENCY`          | `1`     | Parallel face-detection jobs. |
| `SCAN_FACE_ASSIGN_CONCURRENCY`   | `1`     | Parallel face-assignment jobs (local-only, cheap). |
| `SCAN_QUALITY_CONCURRENCY`       | `1`     | Parallel quality jobs. |
| `SCAN_THUMBNAIL_CONCURRENCY`     | `1`     | Parallel thumbnail-prewarm jobs. Sharp runs off the main thread via `IMAGE_POOL_SIZE`, so raising this scales mostly with disk IO. |
| `ENABLE_THUMBNAIL_PREWARM`       | `true`  | Generates 320/640/1280 thumbnails after every quality job. Set to `false` to save disk space at the cost of on-demand resizes. |
| `THUMBNAIL_PREWARM_WIDTHS`       | `320,640,1280` | Comma-separated list of widths the prewarm worker generates. |
| `EVENT_LOOP_SOFT_THRESHOLD_MS`   | `200`   | Lag above which expensive scan services are throttled. |
| `EVENT_LOOP_LAG_THRESHOLD_MS`    | `500`   | Lag above which all scan services pause dequeueing. |
| `WORKER_PRESSURE_DELAY_MS`       | `250`   | Delay between jobs under soft pressure. |
| `WORKER_HARD_PRESSURE_DELAY_MS`  | `1000`  | Delay between jobs under hard pressure. |
| `ML_RPC_TIMEOUT_MS`              | `600000` | Per-request timeout (ms) for worker-side ML RPCs (embedding/insightface). 10 min by default — raise on very slow hosts, lower when you have a GPU. |
| `ML_RPC_QUICK_TIMEOUT_MS`        | `60000`  | Per-request timeout (ms) for user-facing ML RPCs (`/search/text`, `/similar-groups`). |
| `ML_CONCURRENCY_EMBEDDING`       | `1`     | Max parallel requests to the embedding container. `embedding` and `quality` workers share this slot, so the default serializes them. Raise only with GPU. |
| `ML_CONCURRENCY_INSIGHTFACE`     | `1`     | Max parallel requests to the insightface container. |
| `ENABLE_POI_DETECTION`           | `false` | Turn on the osm-admin POI matcher. Off by default — only useful once at least one OSM region has been imported via the admin UI. See [`documentation/osm-admin-deployment.md`](./documentation/osm-admin-deployment.md). |
| `ENABLE_TEXT_OCR`                | `false` | Recognise text inside photos (signs, whiteboards, menus) via the receipt-ocr container, making it searchable and copyable. Off by default: the detection pass runs over every photo. |
| `PHOTO_OCR_LONG_SIDE`            | `1600`  | Long edge a photo is scaled to before recognition. Detection cost grows with area; legibility of scene text does not. |
| `PHOTO_OCR_MIN_CONFIDENCE`       | `0.5`   | Lines below this confidence are discarded — scene-text detection finds "text" in brickwork, and that noise costs search more than it adds. |
| `PHOTO_OCR_TIMEOUT_MS`           | `120000` | Per-request timeout for a photo OCR call. The service serialises inference, so a call may wait behind a receipt. |
| `APNS_KEY_ID` / `APNS_TEAM_ID` / `APNS_PRIVATE_KEY` | _(empty)_ | APNs key for push to the iOS app (Key ID, Team ID, `.p8` contents). Empty = no iOS push; Web Push is unaffected. See [iOS push notifications](#ios-push-notifications-optional). |
| `APNS_BUNDLE_ID`                 | `de.f4mil.photos` | Bundle id of the household's iOS build — the `apns-topic`. |
| `APPLE_APP_IDS`                  | _(empty)_ | `TEAMID.bundle.id` of the household's iOS app build (comma-separated for several). Publishes `/.well-known/apple-app-site-association` so `/app/fotos/…` links open in the app. See [iOS universal links](#ios-universal-links-optional). |
| `GEO_SERVICE_URL`                | `http://geo:8080` | Base URL the app uses to reach the geo service. Override only when running the app outside the compose stack. |
| `GEO_SHARED_SECRET`              | _(empty)_ | Optional bearer token; if set, every geo HTTP call must present `Authorization: Bearer <secret>`. |
| `GEO_DB_PASSWORD`                | `postgres` | Postgres superuser password inside the `geo-db` container. |
| `ROUTING_SERVICE_URL`            | `http://routing:8002` | Base URL of the Valhalla routing container. The trip planner uses it for real travel times and falls back to its estimate when it is absent. The `routing` service is new since September 2026: start it once with `docker compose up -d` (Watchtower updates it afterwards, but does not create containers) (it creates `${DEPLOY_DATA_ROOT}/routing`); on first start it builds tiles from the imported regions, which takes a while. The system status page in the web admin shows why it is unreachable. |
| `GEO_OSM2PGSQL_CACHE_MB`         | `2000`  | osm2pgsql `--cache` value, in MB. Raise on hosts with spare RAM to speed up imports of large regions. |
| `GEO_OSM2PGSQL_PROCS`            | `2`    | osm2pgsql `--number-processes`. |
| `GEO_REPLICATION_INTERVAL_MS`    | `3600000` | Background `osm2pgsql-replication update` loop interval, ms. Set to `off` (via `GEO_REPLICATION=off`) to disable entirely. |
| `OSM_REPLICATION_HEALING`        | enabled | Set to `off` to disable the `osm-admin` startup and 5-minute self-healing checks for registered regions. |
| `GEO_STATUS_TIMEOUT_MS`          | `10000` | Timeout for Geo replication-status checks initiated by `osm-admin`. |
| `GEO_REFRESH_TIMEOUT_MS`         | `1800000` | Timeout for a Geo replication initialization/update initiated by `osm-admin`. |
| `POI_REGION_AUTO_IMPORT_MAX_PBF_MB` | `1500` | PBF-size cutoff above which a region needs manual approval in the admin UI. |
| `HEALTH_CHECK_INTERVAL_MS`       | `60000` | Interval between ML `/health` pings. Lower = faster detection of container outages; the ping itself is cheap. |
| `HEALTH_CHECK_TIMEOUT_MS`        | `60000` | Timeout for a single health ping. Generous on purpose — a busy container may reply slowly without being unhealthy. |

> **Note on timeouts:** A worker-side timeout no longer marks the job
> as permanently failed. `MlRpcTimeoutError` is handled the same as
> `ServiceUnavailableError` — the job returns to `pending` and is
> retried by the next tick. This protects photos from losing their
> embedding/quality data when the ML container is briefly
> unresponsive.

### Reverse proxy for thumbnails

The Encore photo endpoint at `/photos/file/*` streams from the local
`THUMBNAIL_DIR` cache on cache-hit, but every request still enters the
Node.js event loop. For deployments with a front-end proxy (nginx,
Caddy, Traefik) it is cheaper to serve cached thumbnails directly from
disk and let Node handle only cache-misses.

Example nginx snippet (adjust paths to your `PHOTO_THUMBNAIL_DIR`):

```nginx
# Serve thumbnails directly from disk; fall through to Node on miss.
location ~* ^/photos/file/(?<rest>.+)$ {
    set $cache_base "";
    # Use Node for HEIC conversions and unsharded paths — only handle
    # sized thumbnails here because they match the prewarm output.
    if ($arg_w != "") {
        try_files /thumbnails/$cache_base $rest @node;
    }
    proxy_pass http://app:8080;
}

location @node {
    proxy_pass http://app:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

For most installations the simpler answer is to mount
`PHOTO_THUMBNAIL_DIR` as a shared volume and use nginx's built-in
proxy cache in front of Encore — the prewarm worker guarantees every
photo has its common widths ready, so the cache hit rate at the proxy
approaches 100 %.
