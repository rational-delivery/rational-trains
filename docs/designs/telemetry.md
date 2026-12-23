# Telemetry: the anonymous envelope of a car

> **Status:** built · **Issue:** #10

The owner's decision 9 (2026-11-02) and #10: run data is shared with the Omicron
journal **as numbers only**, anonymous and auditable: "the tracking code is
public, check what is tracked". Durations, verdicts, models, costs and the
system's version leave the machine. Repository names, issue titles, paths and any
other text never do. #10 draws the line inside our own schema:

- `findings` holds `title`, `place` and `note`, which quote the code;
- a category without a closed list would leak its own name;
- numbers are a fingerprint too, so every moment is rounded to its day and the
  data is **aggregated per car on this machine**.

This page is that promise, column by column. `quality/telemetry/fields.json` is
its machine copy: the exporter, the receiver (#204) and the consent's example
(#205) read the same file. #203 builds and prints the envelopes, and queues
them in a local outbox. #205 asks for the consent, registers the installation
and sends the outbox once a day, [below](#the-consent-registration-and-the-daily-send).
The receiver (#204) takes them in, [below](#the-receiver).

## The commands

`node rational-trains/quality/telemetry.mjs` does one of these. Only `--register`,
`--revoke`, `--reset`, `--send` and `--health` reach the receiver, and `--register` and
`--send` only under `RT_TELEMETRY=on`; `--print` and `--export` read the journal, which
is a cloud query where the journal is in BigQuery:

| flag | what it does |
|---|---|
| `--print [--days 14]` | builds the envelope of each car whose last merge is in the window and prints it, byte for byte the file `--export` would write |
| `--sample` | prints one envelope built from a fixed sample car (`quality/telemetry/sample-car.json`), for the consent question: no journal is read and no salt is made |
| `--export [--days 14]` | writes each envelope to the outbox, `~/.rational-trains/telemetry/<deployment>/`, as `telemetry-car.<car_key>.json`, through `folderTransport` (`lib/inbox.mjs`): written beside, then renamed over |
| `--register` | registers this installation with the receiver and keeps its token, [below](#the-token) |
| `--revoke` | revokes the token at the receiver, then removes its file |
| `--reset` | revokes, makes a new salt (every car then has a new key), forgets the earlier export and send (`outcomes.json`, #1126), and registers again |
| `--send` | posts the outbox, [below](#the-daily-send) |
| `--health` | prints the receiver's `GET /v1/health` answer as one JSON line, `{ "version", "supported" }` (`supported` is `[1]` for a receiver from before #956); it sends nothing of this machine's and needs no consent |

The first deployment's `<deployment>` is `first`, as the inbox's prefix on
Cloud Storage names it. **An envelope that fails `validateTelemetry` is never
printed or queued.** The exporter names the car's key and each problem, and
exits 1. A problem names a field and a rule, never the value.

An export run again writes the same file, so a car exported twice is one
file. A car of several PRs has one key, so its export after a later merge
rewrites that file with more `prs`, and its daily re-export rewrites it with
as many once a later stage, cost or verdict is in. The receiver takes a
repeated `car_key` with more `prs`, or with as many and other content, and its
readers keep, per `car_key`, the row with the most `prs`, then the newest
`received_at` (#204, #399, #643; [below](#the-receiver)).

## The envelope

One per merged car. A car is what `v_railgun` calls one: its issue, or a PR
that has no issue. A train's release PR (a `train/…` branch) is no car.

| field | what it holds |
|---|---|
| `v`, `kind` | `3` and `telemetry-car` (the newest the receiver takes where it takes no `3`, [below](#the-daily-send)) |
| `rt_version` | the system's version on the car's newest event (`car_events.rt_version`), semver or null |
| `day` | the UTC date of the car's last merge: no time of day, no other moment |
| `car_key` | an HMAC-SHA256 of the repository and the car (its issue, or minus its PR) under this installation's salt |
| `setup` | `journal` (`sqlite`, `bigquery`), `tests` (`local`, `cloud`), `os` (`linux`, `darwin`) |
| `car` | `prs`, the merged PRs counted; `code_added` and `code_deleted`, code files' lines less comments and blanks; `files`, the changed files; `lead_seconds`, from the first PR's opening to the last merge; `developer_model`; `developer_effort`; `review_rounds` |
| `reviews[]` | one per review row: `reviewer`, `model`, `effort`, `level` (`car` or `train`), `gate`, `kept`, `verified_real`, `verified_false`, `real_critical`, `dropped`, `same_place`, `changed_read`, `changed_files`, `seconds`, `cost_usd`, `billing`, `harness`, `tokens_input`, `tokens_cached`, `tokens_output`, `late` |
| `findings` | `by_severity` and `by_verdict`, counts only |
| `tests` | `runs`, `verdicts` (counts), `tests_total` and `scope` and `files_selected` of the newest run, `tests_failed`, `run_seconds` and `cost_usd` summed |
| `gate` | `runs`, `waits` (its WAITs), `waited_s` summed over its GOs (a GO's `waited_s` is the whole wait before it) |
| `stages` | seconds of `tests` and `review` (start and end paired by event id, as `v_car_stages` does), `merged_to_live` and `live_to_verified` |
| `costs` | `review_usd`, `test_usd` and `session_usd`, from `car_costs` |
| `errors` | since `v` 2 (#956): a count per error code, [below](#error-codes-956) |

A car of several PRs is one envelope. Its lines, files, rounds, runs, stages
and costs are summed over its merged PRs. Its model and effort are kept only
when all its PRs agree, as `v_railgun` reads them. Its lines and files are
null until every merged PR has its diff recorded. A side's code lines are
null too when one of its changed code files has no comment or blank counts
(GitHub sent no patch for it), never that file counted whole. A cost is
null unless every merged PR's `car_costs` row has it, never a partial sum, as
`project-fields` reads it (rt#297). `merged_to_live` and `live_to_verified`
take the product's own `live` (`isProductLive`), any project's only when there
is none, as `v_cars` does. The findings counted are the kept ones no older
than their review's newest row, as `review_runs_facts` counts them.

**Every field has its type and bounds, and every string has a closed list**:
`reviewer` (`REVIEWER_KEYS`), `effort` (`EFFORTS`), `model` (the known model
names), `level`, `gate`, `billing`, `harness`, `scope`, and the counts' keys.
The `stages` keys are a closed list too. A value outside its list is sent as
`other`, never as itself. Take a review's gate, `FAIL (…)`: only its first
word is read, because the words in brackets can name files. `validateTelemetry(envelope)`
checks every field `fields.json` names, and refuses any other field.

### Error codes (#956)

`errors` counts the car's failures by one closed list, `error_code`, read
from structured journal facts and never from a reason's words:

| code | counted from |
|---|---|
| `gate_reserves`, `gate_reviewers`, `gate_load`, `gate_account`, `gate_settings` | each of the car's `gate_runs` rows with `verdict = 'STOP'`, by its `stop_check`, the word `gate.sh` passes with every STOP (`STOP_CHECKS` in `train/gate-row.mjs`) |
| `test_failed` | each of the car's test runs counted in `tests.runs` whose verdict is `FAILED` |
| `review_fail` | each review row whose gate's first word is `FAIL` |
| `queue_start`, `queue_bring_in`, `queue_version`, `queue_generated`, `queue_copy`, `queue_tests`, `queue_crap`, `queue_merge`, `queue_verify` | each `queue_stopped` car event, by its `detail`, the step the release queue stopped at (`QUEUE_STOPS` in `train/queue-stop.mjs`) |
| `other` | a STOP from before #956 (no `stop_check`), a queue step no word names |

A v2 envelope's zeros are measured. A v1 envelope has no `errors`, so its row
stores NULL in every `errors_*` column: unknown, never a false zero (#956 G14).
A car is sent as v2 or later only when every one of its car events carries an
`rt_version` at or past `ERRORS_SINCE` (0.7.26, #956's release, the first copy
whose queue writes `queue_stopped`); a car merged before the upgrade, or with
any event an older copy wrote, goes as v1, so its row keeps NULL where an older
queue left no fact (#1051).

### Wire versions (#562)

`fields.json`'s `v` is the newest version this copy sends. `supported` lists
every version the receiver takes (today `[1, 2, 3]`). A field added after
version 1 carries `since: <v>`. A list value added later is in `values_since`
(`{ list: { value: v } }`): v3 adds three models, `claude-opus-5-6`,
`claude-sonnet-5-6` and `claude-fable-5-2`, which v1 and v2 send as `other`
(#2593). Version `v`'s **profile** is the fields and list values with `since ≤
v`. `validateTelemetry` reads the envelope's own `v` and holds it to that
profile. Within the profile an unknown field is still refused, and so is a value
its list did not have yet, or a missing counts key. A `v` outside `supported` is
refused with the supported versions named. A counts object of an older profile
lacks the keys its list gained since. `normalizeTelemetry` fills the current
shape before the row is stored, by the sender's own `v`: a field that `v` lacks
reads null, every key of a counts field it lacks too (#956 G14), and a counts
key its list gained later reads 0. So every version stores one row shape.

**The order rule.** A receiver that takes a profile is deployed before any
client sends it. A change to `fields.json` that adds a field, or a value to a
closed list, is a new profile: it raises `v`, adds it to `supported`, gives the
new parts their `since`, and adds their columns at the end of
`tables/telemetry_cars.json`, nullable. Since #956 (D4) both halves hold by
themselves: a client sends a version only once the receiver's health lists it
([the daily send](#the-daily-send)), and the factory's own update deploys the
receiver ([the deploy](#the-receiver)). Dropping a version from `supported`
refuses every client still on it, so it is done only once none sends it.

## The car's key and the salt

The salt is 32 random bytes, made on the first `--print` or `--export` and
kept on this machine only, in `~/.config/rt-train/telemetry-<deployment>.salt`
(mode 600). It is written beside and linked in, so a reader never sees half
of it. The key is the HMAC of `<repository>\n<car>` under it. The receiver
can tell one car's envelopes apart from another's. Without the salt, the keys
alone link neither two cars to each other nor a car to its repository. The
receiver does see, while it takes a car, the installation's token that sent
it, and it stores the car's row without it. A salt that is
removed is made again, and every car then has a new key.

## How the journal is read

Through `quality/journal.mjs`, the seam of #216, so the same code reads SQLite
and BigQuery. Each read is SQL both stores take as written, with no
`QUALIFY`, `ARRAY_AGG`, `STRUCT`, `UNNEST` or `REGEXP_*`, and the PR bound
as a parameter. The reads go to the `*_latest` views and `test_runs_cars`.
Their SQLite twins answer what BigQuery's views answer. **The newest row of a
key is the views' choice, never a second copy here**:

- a test run's rows are merged column by column;
- a car event takes its PR from its branch;
- the developer's model is read from the rows written while the PR was open.

A copy of those rules in JavaScript would drift from the views. The rest is
JavaScript: a car's PRs grouped, a path classed as code by `sizeClass`
(`quality/pr-size.mjs`), the sums and the counts.

## The consent, registration and the daily send

The owner's decision 9 (2026-11-02): the wizard asks, **the default is yes**, and
the question names Omicron as the destination, says it is anonymous and shows
what is sent. The system's own default stays **off**, so an installation that
was never asked (the first product's, rational-delivery's) sends nothing.

| setting | levels | system default | what |
|---|---|---|---|
| `RT_TELEMETRY` | local, system | `off` | `on` once the person says yes; nothing is sent while it is `off` |
| `RT_TELEMETRY_URL` | local, system | `https://telemetry.rational.delivery/v1/` | the receiver, an `https://` address ending in `/v1/`; unset, every call says "no receiver named" |

The HTTPS route is the only one: our own deployments' journals are in our
project already, so no route writes to our bucket.

### The wizard's question

`train/setup/steps/70-telemetry.mjs`, the step `telemetry`, asks one question,
`telemetry.sync`, default `yes`, in the owner's words (with no setting name or
internal word since #653), with the output of `--sample` where the example
goes:

> Sync run data with Omicron Software P.S.A.? Omicron Software P.S.A., who make
> Rational Trains, would receive anonymous numbers about each car your trains finish:
> durations, verdicts, which models reviewed and at what effort, costs, and
> the system's version. Never your code, file names, repository name, issue
> titles or any other text. One car looks like this: *(the `--sample`
> envelope)* To see exactly what would leave this machine at any time:
> `node rational-trains/quality/telemetry.mjs --print`. You can turn it off
> later: `node rational-trains/train/setup/wizard.mjs --only telemetry` asks
> again.

Yes writes `RT_TELEMETRY=on` to `rational-trains.env` through the settings
writer and registers; no writes `RT_TELEMETRY=off` and registers nothing. The
answer is a setting, so a later run asks again only with `--only telemetry`;
a run that finds `on` and no token registers. **Only an explicit answer is
consent** (#362): the question is marked `consent: true`, and the runner never
fills it from its default. A run without its answer (a bare run, or an answers
file without `telemetry.sync`, since the `rt-setup` skill writes only the
questions answered) writes nothing and registers nothing, and the step says
"➖ telemetry: not answered yet, so nothing is written and nothing
registered; the next run asks, or `` `node …/wizard.mjs --only telemetry` ``
alone". An installation with
no `RT_TELEMETRY` stays at the system's `off`. The default yes is only what
the person sees when asked. **A receiver that does not
answer holds nothing**: a registration answered `5xx` or `429`, or not at all,
is ➖, never the step's ❌. `on` stays written, the step says "registration
waits: the receiver did not answer; the daily send registers first", and the
deployment check has no telemetry item, so an outage never holds the check, a
proof car or a train.

### The token

`--register` posts `{ v, rt_version, os }` to `<RT_TELEMETRY_URL>register`
(`rt_version` null on a four-part release, which the receiver does not take)
and writes the token it answers to
`~/.config/rt-train/telemetry-<deployment>.token`, mode 600 from its first
byte, renamed over the old one. It is never printed: the output names the
file. `--revoke` posts to `<RT_TELEMETRY_URL>revoke` and removes the file on
`200`, or on `401` (the receiver knows the token no more); any other answer
keeps it, for `--revoke` again. `--revoke` and `--reset` work under `off` too.
Only `RT_TELEMETRY=off` stops the sending: while it is `on`, the next send
after a `--revoke` registers again.

### The daily send

`--send` first reads the receiver's `GET /v1/health` and takes the newest
version both sides list, `1` when it names no `supported` (#956 D4). Health
that does not answer sends nothing and leaves the outbox as it is, for the
next day: a v2 car sent as v1 would be claimed, and the next day's
identical export never posted again. It registers first when there is no token file, with
that `v`; a registration that does not succeed sends nothing and leaves the
outbox as it is, for the next day. Then it posts each
`telemetry-car.<car_key>.json` of the outbox as that version sends it
(`asVersion`: a newer field left out, a list value the older profile lacks sent
as `other`), as one line of JSON, to `<RT_TELEMETRY_URL>cars` through
`httpsTransport({ url, token })`, the write-only transport of `lib/inbox.mjs`:
it refuses any address that is not `https://`, puts the token in the
`Authorization` header, follows no redirect, and answers each status in fixed
words, a `400` with the field names the receiver gave; no body is printed.

| the receiver answers | the file |
|---|---|
| `202`, `409` | claimed: moved to `processed/`, and one line appended to the outbox's `receipts.jsonl` |
| `400`, `413` | rejected: moved to `rejected/`, the reason beside it with the field names |
| `401` | kept; the send stops: "this machine's token is unknown or revoked: --register" |
| `429`, a `5xx`, no answer, anything else | kept; the send stops, and the rest wait for the next day |

A receipt is `{ "car_key", "answer", "day" }`: `202` or `409` and the UTC
day, never the token. The ride check (#208) counts a car's telemetry as
received on its `202` (the owner, 2026-11-03, discussion #239, D1). Two guards keep
what leaves the machine to what was promised: a file `validateTelemetry`
refuses is rejected here and never posted, and a car whose `processed/` copy
holds the same bytes is claimed again without a post, since the export
rewrites every car of its window each day.

**After an update** (#562), the outbox may still hold files the older copy
queued. Each file is checked against its own `v`'s profile and posted as it
is, never raised to a newer one. Only a `v` outside `supported` is rejected here, with that reason. A file
taken once is claimed again without a post, as any other.

### Once a day, from the tick

`ingestLine` in `train/ingest.mjs` has a third part, `telemetryLine`: under
`RT_TELEMETRY=on`, when the outbox's `stamp` is older than 24 hours, it writes
the stamp, runs `--export` and then `--send`, and adds one line to the tick's
log (`telemetry: 2 taken, …`; a failed export is named in it). It never
throws, and sends nothing under `off` or in a test's environment
(`RT_QUALITY_OFF=1`).

It also runs inside the day (#605) when the stamp is older than:

- **the newest arrival** the signal saved (`arrivals[n].at` in
  `train-signal.json`, `train/arrival.mjs`), so the tick after a train's
  arrival exports and sends the whole train, and a rehearsal's
  `ride-check --wait` sees its first receipt without a hand-run `--send`;
- **this install's token file** (`tokenFile`, registered at install by
  `train/setup/steps/70-telemetry.mjs`), so a reinstall under the same name
  never inherits the old install's stamp. A token the `--send` itself
  registers moves the stamp to its own time, so it is not taken for a
  reinstall on the next tick.

The stamp says when the tick **started** an export and a send, never how they
ended. **Each `--export` and `--send` records its own attempt and outcome**
(#1111), by a person's run (`by: cli`) or the tick's (`by: schedule`), in the
outbox's `outcomes.json` (mode 600, renamed over): `attempted_at`,
`finished_at` (null while it runs, or when it never ended), `outcome`
(`running`, `ok` or `failed`), its exit `code` and its last `line`, and while
it runs its process id. An attempt still `running` whose process is gone (a
kill mid-run) is read as `interrupted`, never as running for good (#1126). An
unconsented `--send` records nothing, and `--reset` removes the file, so a
reset outbox reports no earlier export or send. `telemetryStatus()` reads the outbox for
the status source (`status.telemetry` in `snapshot.json`,
[Status source](status-source.md#the-contract)): the consent, the envelopes
waiting and rejected, the newest export and send (null with the reason when no
`outcomes.json` is there, as before #1111), the receipts taken and the newest
receipt's day (their own precision), the stamp as the scheduling stamp alone,
whether the machine has its salt, and each merged car's answer. It reads the
salt only to make the cars' keys, never the token, and makes neither.

## The receiver

`quality/telemetry/receiver.mjs` (#204) is a Node server with no dependency:
the Cloud Run service `rt-telemetry` in Omicron's project, one instance
(`--max-instances 1`), at `https://telemetry.rational.delivery/v1/`.
Strangers write to it, so its checks, its limits and what it stores are the
whole of the trust it asks for.

| route | it takes | it answers |
|---|---|---|
| `POST /v1/register` | `{ v, rt_version, os }`, `v` any supported version, the rest typed as that version's profile types them | `201 { token }`, the token once; `400` naming the failing fields, with `supported` when `v` is not; `429` past 10 registrations an hour from one address |
| `POST /v1/cars` | `Authorization: Bearer <token>` and one envelope of any supported `v`, 16 KB at most | `202` taken; `409` a `car_key` this instance took with more `prs`, or this same export; `400` with the failing fields' names, never a value, and `supported` when `v` is not one; `401` a token unknown or revoked; `413` a larger body; `429` past 200 cars a day for one token, or 60 token lookups an hour from one address |
| `POST /v1/revoke` | `Authorization: Bearer <token>` | `200 { revoked: true }`, the token refused from then on; `401` a token unknown or revoked already |
| `GET /v1/health` | nothing | `200 { ok, version, supported }`, the system's version and `fields.json`'s `supported` (#956); it reads nothing |

A store that does not answer is `503`, and the car is not counted as taken,
so its retry is.

**Older clients.** The receiver takes every version in `fields.json`'s
`supported`. It checks each envelope against its own `v`'s profile, then
stores it in the current shape (`normalizeTelemetry`, then `flatten`). An
adopter's older copy therefore keeps sending after we release a newer one.
The order rule (above, Wire versions) keeps the reverse from happening: a
newer client never meets an older receiver. `telemetry-receiver.test.mjs`
holds this. It sends the 0.7.15 copy's registration body and `--sample` car,
frozen in `cloud-reviewer/test/fixtures/telemetry-v1/`, and a next version that only the
test knows (`next.mjs`). Its BigQuery stand-in refuses a column the table lacks.

**The token** is 32 random bytes, base64url, made at registration and
answered once. Only its SHA-256 is stored, in `telemetry_installs`, with the
day, `rt_version` and `os`. A car's token is looked up there by its hash and
cached 10 minutes; a token the instance made or revoked is in its cache
already.

**Revoking.** `POST /v1/revoke` appends a revoked row for the token's hash
and marks it in the instance's cache, so its next car is `401` at once. Our
side stops a token with `node quality/telemetry/receiver.mjs --revoke <hash
prefix> --project <project>`, from a machine whose `gcloud` may write the
dataset: the prefix (8 to 64 hex characters) must begin exactly one hash, and
the same row is appended. That runs in another process, so the running
instance refuses the token once its cache entry lapses, within 10 minutes.
The prefix comes from the receiver's log: when a token reaches its 200 cars
of a day, the receiver logs the first 12 characters of its hash, once that
day.

**The limits live in the instance's memory**: exact while it lives, and from
zero again when Cloud Run stops or replaces it (after an idle spell, a
deploy, a crash). They are a brake on a flood, never an account; each of
their maps starts again when it holds 100,000 keys. `409` is the instance's
too (#399): it keeps the `car_key`s it took since it started, each with its
most `prs` and the digest of that export, the SHA-256 of its row as stored
(so other spacing or key order is the same export). A car's later export
carries more `prs` (the car merged another PR), or as many and another digest
(its daily re-export, with a later stage, cost or verdict), and is taken; one
with fewer `prs`, or the export it holds, is `409`. The digest is the row's
`insertId` too, so two exports of one car are two rows. It is kept only once
the store has taken the row: an identical export in flight beside it is taken
as well, under the same `insertId`, which BigQuery's best-effort
de-duplication keeps once; and if the first insert fails, the second is not
refused for it.

After a restart a repeat is taken again (`202`), so **the readers keep, per
`car_key`, the row with the most `prs`, then the newest `received_at`**, the
time the receiver took it (#643). The daily send runs at most once in 24 hours
(its stamp) beside one per train's arrival (#605), so a car the daily send
exported in the morning is sent again with its stages filled when its train
arrives that afternoon: two rows of one UTC day, which `received_day` alone
cannot order. A row stored before `received_at` has none: among those, the
newest `received_day`. Every row carries its `car_key`, and no answer
promises more.

**The client's address** comes from the header the front sets, never one
the client chose: behind the domain mapping (the default), the hop Google's
front end appends to `X-Forwarded-For`, its last; behind the fallback
Cloudflare Worker (the service started with `--front=worker`),
`CF-Connecting-IP`, which the Worker forwards unchanged. Under the mapping
`CF-Connecting-IP` is ignored.
The address is held in memory for the limits and never stored. The service's
`run.app` address stays public, so behind the Worker a caller who calls it
directly names its own `CF-Connecting-IP`: that is the fallback's bound.
**Cloud Run's own request log records each request's connecting address**
for its log bucket's retention (30 days in `_Default`). A person who wants
none kept adds a logging exclusion for the service's request log:
`logName="projects/<project>/logs/run.googleapis.com%2Frequests" AND
resource.labels.service_name="rt-telemetry"`.

**What is stored**: two tables in a dataset of their own, `rt_telemetry`,
outside `quality/schema/`, so never an installation's journal table and never
in `TABLES`.

- `telemetry_installs` (`quality/telemetry/tables/telemetry_installs.json`):
  `token_hash`, `day`, `revoked`, `rt_version`, `os`; a revocation's row has
  no `rt_version` or `os`.
- `telemetry_cars` (`telemetry_cars.json`): the envelope flattened, an
  object's fields joined by `_` (`car_prs`, `findings_by_severity_P2`),
  `reviews` a repeated record, `received_day`, the UTC day it came in, and
  `received_at`, the time (#643; NULL on a row stored before it).
  **No token, token hash or address is stored with it**, so the rows cannot
  be grouped by installation. `telemetry-receiver.test.mjs` holds its columns
  to `fields.json`'s fields.

**The deploy** is the factory's own update's (#956 D4). In the system's own
repository only, after the machine step and a passing health check, `node
train/update.mjs` reads the receiver's health through the installed copy's
`--health`. When it answers a version older than the one installed, and `git
diff` from that version's tag shows a change in what the receiver runs on
(`receiverInputs` in `train/update.mjs`: `quality/telemetry/`,
`settings.defaults.conf`, and every file `receiver.mjs`'s static imports
reach, `quality/journal.mjs` and `lib/config.mjs` among them), it runs the
installed copy's `deploy.sh` over the running service (#1051): in this
deployment's project (`lib/config.mjs`), `gcloud run services list` must
find exactly one `rt-telemetry`, and its region and its `--front` argument
(none is `mapping`, the receiver's default) are passed, never the
deployment's region or `deploy.sh`'s default front. After the deploy the
health is read again, and success needs it to answer the new version. Health
that does not answer, no service or more than one, a deploy that fails, a
health still on the old version after it, or `RT_GCP_PROJECT=none` is a line
of "What is left for you", and the next plain update tries again. A tick, `activate.mjs`, `--check`, a rollback and a
product's update never deploy it. By hand it is still:
`bash quality/telemetry/deploy.sh --project <project> --region <region>
[--front mapping|worker] [--build-account <email>]`. The project and region
are named, never a default; the region is one that offers Cloud Run domain
mappings (`europe-west1`, for one: check it at the deploy). It makes
`rt_telemetry` in the EU, where the receiver's queries run, its two tables
and the service account `rt-telemetry@<project>` when missing. A table that
is there has its schema updated in place from `tables/*.json` (`bq update
--schema`, which appends a new column), as `quality/setup.sh --tables` does.
This runs **before** `gcloud run deploy` (#562): the new receiver writes a
column only after its table has it. Then the script deploys
the service from the system's `lib/`, `quality/` and `train/`, with
`cloud-reviewer/lib/scrub.mjs`, the secret shapes `lib/result-file.mjs` checks an
owner's message by (#1939) (`quality/telemetry/Dockerfile`) with `--max-instances 1
--allow-unauthenticated`, built by Cloud Build as `--build-account` (the
project's default build account without it). The front reaches the service
as its argument (`--args=--front=<front>`, after the image's entrypoint
`node quality/telemetry/receiver.mjs [--port 8080] [--front mapping|worker]`),
never as a setting. A refused `--allow-unauthenticated` is only gcloud's
warning, and the service then answers every request 403 (#392 item 3.3), so
the deploy reads it back (#395): with no `allUsers` invoker and the invoker
IAM check on, it prints `!!` with the person's command (`gcloud run services
add-iam-policy-binding … --member=allUsers --role=roles/run.invoker`, or
`--no-invoker-iam-check` where an organisation policy refuses `allUsers`) and
exits 1 after the rest. It prints, and never runs:

- the grants the service account needs: Data Editor on `rt_telemetry` alone,
  and Job User on the project for the token lookup;
- under `--front mapping`: the domain mapping (`gcloud beta run
  domain-mappings create --service rt-telemetry --domain
  telemetry.rational.delivery --region <region>`, once `rational.delivery` is
  verified for the account that makes it) and the DNS-only (unproxied)
  `CNAME telemetry → ghs.googlehosted.com` in the Cloudflare zone
  `rational.delivery`; Google's managed certificate follows the mapping;
- under `--front worker`, where mappings are not offered: the Worker route on
  `telemetry.rational.delivery/*` and the Worker that forwards to the
  service's `run.app` address. The service then runs with `--front=worker`.

The HTTPS check after it: `curl -fsS https://telemetry.rational.delivery/v1/health`.

## Every column of every table

Each column of each table in `quality/schema/` is here, under its table, as
sent (by which field) or excluded. `telemetry-export.test.mjs` fails when a
schema file gains a column this page does not list. **Read** means the exporter
reads the column on this machine to build a figure, and the column itself is not
sent.

### `cars`

| column | sent as |
|---|---|
| `opened_at`, `merged_at` | `car.lead_seconds`, and `day` from the last `merged_at`; the window is read from `merged_at` |
| `developer_model` | `car.developer_model`, from the model list |
| `developer_effort` | `car.developer_effort`, from `EFFORTS` |
| `pr`, `car_issue`, `repo` | read: they group a car's PRs and make the input of `car_key`, which is all that is sent of them |
| `branch` | read: a `train/…` branch is a release, no car |
| `recorded_at`, `source`, `train_issue`, `version`, `title`, `state`, `head`, `merge_commit`, `url`, `developer_effort_turns`, `rt_version`, `plugin_version`, `node_version`, `settings_digest` | excluded: ids, text, exact moments |
| `set_developer_effort`, `set_review_effort`, `set_reviewers`, `set_runs_alone`, `set_developer_model`, `set_conductor_model`, `set_by_issue`, `set_feature_flag`, `set_max_code_lines`, `set_size_lines`, `set_size_captured`, `set_bug_fix`, `set_locked_test`, `set_developer_executor` | excluded: the `set_*` lines, a car's settings as its issue wrote them, the executor its developer ran on (#1737), the product's cap it was measured against (#801), its estimate as the PR opened (#1283), and its marking and arm in the locked-tests trial (#1739) |

### `car_diffs`

| column | sent as |
|---|---|
| `additions`, `deletions` | `car.code_added` and `car.code_deleted`, over the code files only |
| `comment_additions`, `comment_deletions`, `blank_additions`, `blank_deletions` | taken out of `car.code_added` and `car.code_deleted` |
| `path` | read: it classes a file as code (`sizeClass`); its rows are counted into `car.files` |
| `pr` | read: a row's PR |
| `car_issue`, `head`, `previous_path`, `status`, `type_comment_additions`, `moved_additions`, `moved_deletions`, `recorded_at`, `source`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest` | excluded: ids, paths, exact moments, and counts the envelope leaves out |

### `review_runs`

| column | sent as |
|---|---|
| `reviewer`, `model`, `effort`, `billing`, `harness` | `reviews[].reviewer`, `.model`, `.effort`, `.billing`, `.harness`, each from its list |
| `round` | `reviews[].level` (`car` when set, `train` when NULL); the highest per PR, summed, is `car.review_rounds` |
| `gate` | `reviews[].gate`: its first word, `PASS` or `FAIL`; each `FAIL` is counted in `errors.review_fail` |
| `kept`, `verified_real`, `verified_false`, `real_critical`, `dropped`, `same_place`, `changed_read`, `changed_files`, `seconds`, `cost_usd`, `tokens_input`, `tokens_cached`, `tokens_output`, `late` | `reviews[]`, the same names |
| `pr`, `recorded_at` | read: a row's PR, and its order; a finding older than its review's `recorded_at` is not counted |
| `head`, `train_run_at` | read: they match a finding to its review |
| `source`, `train_issue`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`, `car_issue` | excluded: ids, exact moments |
| `design`, `unchecked`, `pending`, `uncheckable` | excluded: counts the envelope leaves out |
| `plan_limit_hit`, `fallback`, `plan_cost_usd` | excluded: how the deployment's own Codex plan ran out, and what its attempt would have cost (#291) |
| `methodology_version` | excluded: the envelope has no field for it yet; sending it would be a new profile version (#44) |

### `review_rounds`

| column | sent as |
|---|---|
| `pr`, `round`, `rounds`, `head`, `recorded_at`, `source`, `round_at`, `reviewers`, `gate`, `on_ladder`, `kept`, `verified_real`, `verified_false`, `pending`, `real_critical`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`, `car_issue` | excluded: the telemetry reads each review from `review_runs`, which these repeat per round (#1593) |
| `body` | excluded: the round whole, its findings' titles, places and notes among them |

### `findings`

| column | sent as |
|---|---|
| `severity` | `findings.by_severity`, a count per severity (`none` for NULL) |
| `verdict` | `findings.by_verdict`, a count per verdict (`none` for NULL) |
| `pr` | read: a row's PR |
| `kind`, `head`, `reviewer`, `train_run_at`, `recorded_at` | read: only a `kept` finding no older than its review's row is counted |
| `title`, `place`, `note` | excluded: quotes of the code, the reason for this page |
| `finding_id`, `source`, `round`, `overlap_ids`, `train_issue`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`, `car_issue` | excluded: ids, exact moments, and what the counts leave out |
| `methodology_version` | excluded: as its review's (#44) |
| `finding_key` | excluded: the defect a report is of, a key the counts leave out (#1584) |

### `finding_status`

| column | sent as |
|---|---|
| `finding_key`, `recorded_at`, `source`, `pr`, `status`, `into_key`, `head`, `report_head`, `finding_id`, `verifier`, `verifier_model`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`, `car_issue` | excluded: each finding's status and who verified it; the telemetry counts verdicts from `findings` (#1584) |

### `test_runs`

| column | sent as |
|---|---|
| `verdict` | `tests.verdicts`, a count per verdict; each `FAILED` again in `errors.test_failed` |
| `tests_total`, `scope`, `files_selected` | `tests.tests_total`, `tests.scope`, `tests.files_selected`: the newest run's |
| `tests_failed`, `run_seconds`, `cost_usd` | `tests.tests_failed`, `tests.run_seconds`, `tests.cost_usd`: summed over the car's runs |
| `pr`, `branch` | read: they find a run's car (`test_runs_cars`, a run before its PR by its branch) |
| `coverage_build`, `dirty` | read: a coverage build or a dirty run is not the car's, as `v_cars` counts them |
| `started_at`, `run_id` | read: the runs' order |
| `recorded_at`, `source`, `build_id`, `commit`, `version`, `label`, `report_url`, `log_url`, `failed_gates`, `format_status`, `services_status`, `coverage_changed_base`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`, `car_issue`, `runner`, `runner_location`, `fell_back_from`, `fallback_reason` | excluded: ids, links, text, exact moments; where a run ran names the machine (#2168) |
| `exit_code`, `from_summary`, `tests_passed`, `tests_skipped`, `files_total`, `files_failed`, `lint_errors`, `lint_warnings`, `reviewer_lane_present`, `reviewer_lane_pass`, `reviewer_lane_fail`, `runner_lane_present`, `runner_lane_pass`, `runner_lane_fail`, `vitest_seconds`, `wall_seconds`, `build_seconds`, `provision_seconds`, `coverage_lines_pct`, `coverage_statements_pct`, `coverage_branches_pct`, `coverage_functions_pct`, `coverage_changed_lines_pct`, `coverage_changed_branches_pct`, `type_checked_pct`, `type_checked_files`, `type_checked_total`, `typing_failed`, `typecheck_errors`, `survey`, `cpu_cores`, `cpu_busy_avg`, `tests_retried` | excluded: figures the envelope leaves out |

### `gate_runs`

| column | sent as |
|---|---|
| `verdict` | `gate.runs` counts the rows, `gate.waits` the WAITs |
| `stop_check` | `errors.gate_<check>`, counted over the STOPs; a STOP without one is `errors.other` |
| `waited_s` | `gate.waited_s`, summed over the GOs |
| `car_issue`, `source` | read: the car's gate runs, `source = 'gate'` only |
| `run_id`, `recorded_at`, `started_at`, `train_issue`, `lane`, `account`, `reason`, `usage_from`, `lease_outcome`, `lease_id`, `lease_generation`, `lease_expires_at`, `lease_holder_train`, `lease_holder_car`, `five_hour_resets_at`, `weekly_resets_at`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest` | excluded: ids, the account, the reason's words, the lease, exact moments |
| `exit_code`, `load_1m`, `load_5m`, `cores`, `lanes_running`, `reserve_pct`, `weekly_reserve_pct`, `weekly_ignored`, `five_hour_left_pct`, `weekly_left_pct`, `usage_age_s` | excluded: the machine and the person's subscription |
| `bug_fix`, `locked_test` | excluded: a car's marking at its GO, which the cars row's arm reads (#1739) |

### `car_events`

| column | sent as |
|---|---|
| `stage`, `ts` | `stages.*`: seconds between two events, never a moment |
| `rt_version` | `rt_version`: the newest event's, when it is semver |
| `event_id`, `pr` | read: they pair a start with its end, per PR |
| `detail` | read: it tells the product's `live` from another project's; a `queue_stopped` event's is its step, counted as `errors.queue_<step>` |
| `recorded_at`, `source`, `branch`, `reviewer`, `head`, `link`, `repo`, `plugin_version`, `node_version`, `settings_digest`, `car_issue` | excluded: ids, text, links, exact moments |

### `car_costs`

| column | sent as |
|---|---|
| `review_cost_usd`, `test_cost_usd`, `session_cost_usd` | `costs.review_usd`, `costs.test_usd`, `costs.session_usd`, summed over the car's PRs; null unless every merged PR's row has it |
| `pr` | read: a row's PR |
| `recorded_at`, `source`, `car_issue`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest` | excluded: ids, exact moments |
| `session_requests`, `api_price_usd`, `human_hours`, `session_input_tokens`, `session_cache_write_tokens`, `session_cache_read_tokens`, `session_output_tokens`, `test_author_cost_usd` | excluded: figures the envelope leaves out |

### `usage_reads`

Excluded whole: the person's subscription. Columns: `read_id`, `recorded_at`,
`started_at`, `source`, `train_issue`, `car_issue`, `lane`, `account`,
`usage_from`, `reading_at`, `usage_age_s`, `five_hour_left_pct`,
`five_hour_resets_at`, `weekly_left_pct`, `weekly_resets_at`, `tries`, `error`,
`duration_ms`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `main_commits`

Excluded whole: commits, their subjects and paths. Columns: `sha`,
`committed_at`, `parents`, `subject`, `path`, `previous_path`, `additions`,
`deletions`, `recorded_at`, `source`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `car_commits`

Excluded whole: a car's commits and their paths. Columns: `pr`, `car_issue`,
`head`, `sha`, `committed_at`, `parents`, `path`, `status`, `additions`,
`deletions`, `recorded_at`, `source`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `manual_steps`

Excluded whole: a train's manual steps, in a person's words. Columns:
`event_id`, `step_id`, `train_issue`, `recorded_at`, `source`, `status`,
`issue`, `ordinal`, `title`, `why`, `blocks`, `owner`, `ts`, `kind`, `repo`,
`rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `train_inputs`

Excluded whole: what a person told a train. Columns: `event_id`,
`train_issue`, `input`, `value`, `said_at`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `benchmark_runs`

Excluded whole: the benchmark's tasks, which are no car's delivery (#799).
Columns: `recorded_at`, `source`, `set_name`, `task`, `arm`, `run_id`,
`repetition`, `model`, `effort`, `reviewers`, `status`, `reason`,
`resolved`, `regressions`, `not_evaluated`, `cost_usd`, `tokens`, `seconds`,
`methodology_version`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `probe_runs`

Excluded whole: the deployment's targets. Columns: `recorded_at`, `target`,
`ok`, `status`, `latency_ms`, `reason`, `pushed`, `since`, `repo`,
`rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `inbox_ledger`

Excluded whole: result files, their names and producers. Columns: `file`,
`event_id`, `recorded_at`, `kind`, `outcome`, `reason`, `subject`,
`producer`, `produced_at`, `row_counts`, `tests_total`, `verdict`,
`seconds`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `settings_snapshots`

Excluded whole: an installation's settings, its file paths and values (#938).
Columns: `digest`, `key`, `variable`, `level`, `source`, `value`,
`secret_set`, `recorded_at`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `journal_identity`

Excluded whole: facts about the journal itself, such as whose rows carry no `repo` (#941). Columns: `key`, `value`,
`recorded_at`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `deployment_health`

Excluded whole: one machine's health checks after its activations (#948), naming its deployment and commits. Columns:
`check_id`, `recorded_at`, `deployment`, `release_version`, `release_sha`, `activated_at`, `activation_caller`,
`verdict`, `failed_check`, `detail`, `paused`, `pushed`, `train_issue`, `repo`, `rt_version`, `plugin_version`,
`node_version`, `settings_digest`.

### `notifications`

Excluded whole: the words the system says to the owner (#1272), naming trains, cars, commands and links. Columns:
`notification_id`, `recorded_at`, `source`, `kind`, `severity`, `train_issue`, `car_issue`, `text`, `link`,
`finding_id`, `pushed`, `push_error`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `owner_messages`

Excluded whole: the owner's own words to a train's conductor (#1939), with the operator's id and GitHub login, and the
conductor's answer to them (#2271). Columns: `message_id`, `train_issue`, `car_issue`, `sender`, `sender_login`, `text`,
`sent_at`, `recorded_at`, `source`, `rung_at`, `read_at`, `read_run`, `repo`, `rt_version`, `reply_text`, `replied_at`,
`reply_url`, `plugin_version`, `node_version`, `settings_digest`.

### `finding_actions`

Excluded whole: the owner's closes and reopens of one deployment's health findings and their reasons (#2207), with the
operator's id and GitHub login, which only that deployment's Factory Center reads. Columns: `action_id`, `action`,
`finding_id`, `signal`, `severity`, `occurrence`, `what`, `reason`, `install`, `sender`, `sender_login`, `ends`, `acted_at`,
`recorded_at`, `source`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `policy_moments`

Excluded whole: one deployment's own rulings and when they took effect (#1986), which only its scorecard reads.
Columns: `moment`, `at`, `recorded_at`, `source`, `repo`, `rt_version`, `plugin_version`, `node_version`,
`settings_digest`.

### `read_refusals`

Excluded whole: the parts of one deployment's reports its SQLite journal did not read (#2111, #2112), which only its
own deployment check and history explain. Columns: `refusal_id`, `recorded_at`, `deployment`, `source`, `part`,
`reason`, `detail`, `sqlite_version`, `train_issue`, `repo`, `rt_version`, `plugin_version`, `node_version`,
`settings_digest`.

### `gemini_runs`

Excluded whole: one reviewer's executions, whose review is its `review_runs`
row. Columns: `execution`, `recorded_at`, `source`, `finished_at`, `pr`,
`head`, `model`, `gate`, `attempts`, `input_tokens`, `cached_tokens`,
`output_tokens`, `cost_usd`, `seconds`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`, `car_issue`.

### `static_findings`

Excluded whole: rules and places in the product's code. Columns: `run_id`,
`tool`, `kind`, `rule`, `recorded_at`, `source`, `started_at`, `commit`,
`branch`, `mode`, `status`, `reason`, `version`, `seconds`, `severity`,
`count`, `baseline`, `held`, `change`, `failed`, `value`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `e2e_runs`

Excluded whole: the product's flows. Columns: `run_id`, `recorded_at`,
`started_at`, `branch`, `commit`, `label`, `target`, `verdict`, `flows`,
`flows_passed`, `flows_failed`, `failed`, `p1`, `p2`, `p3`, `leftovers`,
`stale_removed`, `profile`, `exit_code`, `build_seconds`,
`provision_seconds`, `wall_seconds`, `cost_usd`, `report_url`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `car_proofs`

Excluded whole: a car's stored screenshots and files (#1507), whose captions and links show the product. Columns:
`pr`, `head`, `sha256`, `recorded_at`, `kind`, `caption`, `object`, `url`, `bytes`, `content_type`, `source`, `repo`,
`rt_version`, `plugin_version`, `node_version`, `settings_digest`, `car_issue`.

### `turn_usage`

Excluded whole: each developer turn on another executor (#1752), naming its execution; a car's share of it reaches
`costs` through `car_costs` once #1737 sums it there. Columns: `car_issue`, `execution`, `turn`, `recorded_at`,
`source`, `executor`, `outcome`, `pr`, `train_issue`, `model`, `effort`, `started_at`, `seconds`, `tokens_input`,
`tokens_cached`, `tokens_output`, `cost_usd`, `billing`, `detail`, `repo`, `rt_version`, `plugin_version`,
`node_version`, `settings_digest`.

### `locked_tests`

Excluded whole: a bug-fix car's locked test (#1740), its files' paths and blobs, its author's session and the flag's
words; its cost reaches `costs` through `car_costs` once #1743 sums it there. Columns: `car_issue`, `revision`, `path`,
`recorded_at`, `source`, `state`, `train_issue`, `pr`, `commit`, `blob`, `author`, `author_model`, `harness`, `reason`,
`none_cause`, `seconds`, `tokens_input`, `tokens_cached`, `tokens_output`, `cost_usd`, `billing`, `repo`, `rt_version`,
`plugin_version`, `node_version`, `settings_digest`.

### `sweep_runs`

Excluded whole: the product's pages. Columns: `run_id`, `recorded_at`,
`started_at`, `branch`, `commit`, `label`, `target`, `verdict`, `p1`, `p2`,
`p3`, `profiles`, `pages`, `exit_code`, `build_seconds`,
`provision_seconds`, `wall_seconds`, `cost_usd`, `report_url`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `coverage_dirs`

Excluded whole: the product's folders. Columns: `run_id`, `dir`,
`recorded_at`, `source`, `started_at`, `commit`, `files`, `lines_pct`,
`lines_covered`, `lines_total`, `statements_pct`, `statements_covered`,
`statements_total`, `branches_pct`, `branches_covered`, `branches_total`,
`functions_pct`, `functions_covered`, `functions_total`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `test_files`

Excluded whole: the product's test files. Columns: `run_id`, `path`,
`suite`, `component`, `target`, `recorded_at`, `source`, `started_at`, `commit`, `status`, `seconds`,
`tests`, `tests_failed`, `tests_skipped`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `trains`

Excluded whole: a train's own record, where an envelope is a car's. Columns:
`event_id`, `train_issue`, `recorded_at`, `source`, `state`, `forced`,
`from_state`, `kind`, `short_name`, `version`, `detail`, `repo`,
`rt_version`, `plugin_version`, `node_version`, `settings_digest`.

### `train_events`

Excluded whole: a train's own record, where an envelope is a car's. Columns:
`event_id`, `train_issue`, `ts`, `recorded_at`, `source`, `stage`,
`car_issue`, `pr`, `lane`, `detail`, `link`, `exception_session_pct`,
`new_error_types`, `repo`, `rt_version`, `plugin_version`, `node_version`, `settings_digest`.
