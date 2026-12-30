# The Factory Center (the operations center, `train/ops/`)

> **Status:** built · **Issue:** #1260

One local page for the trains, the plan and the quality of a deployment, read from the **status MCP** alone, with two
temporary sources beside it, each named below (#1260, #1253, [Discussion #1203](https://github.com/omicron-soft/rational-trains/discussions/1203)).
It was built by hand on 2026-11-15 to 17 outside every repository and moved into the factory whole, its look and its
tests with it. It writes nothing to the factory but the owner's message (**Send to the conductor**, below, through `train/say.mjs`), a finding's close (#2207) and an upgrade step its button runs ([the upgrade screen](#the-upgrade-screen-2209)): a drag or a ✓ on the page lives in that browser only.

## Open it

In Claude Code, **`/rational-trains:factory`** (the `factory` skill, #1261): it gives this project's address on the
hub, `http://127.0.0.1:8787/d/<this deployment>/` (#1424; the first deployment's key is `first`), or starts the hub,
detached, when none answers, and gives the address it prints. The proof's watch block and the install's finale name it
beside `tw`. One project's server on its own, by hand, in the factory's own checkout:

```
node train/ops/server.mjs --product .
```

In a product, from its copy:

```
node rational-trains/train/ops/server.mjs --product .
```

Then open `http://127.0.0.1:8787/` (`--port <n>` for another port; `0` takes a free one, and the first line it prints
names it). The server listens on **127.0.0.1 only**. A copy of the system that the product does not hold hands the
product over to the product's own copy, as the status server does, and refuses a product with none (exit 2).

### Every project at one address: the hub (#1416)

One server per machine shows every project deployed on it, each served by its own copy:

```
node train/ops/hub.mjs                       # the factory's checkout
node rational-trains/train/ops/hub.mjs       # a product's copy
```

Then open `http://127.0.0.1:8787/`: the list of the projects in the Factory Center's own look (`train/ops/hub.html`,
read once at the hub's start: its palette, light or dark as the system is, the logo over a framed list), one row each
with its name, its repository, its trains running and its red findings (a red pill above 0, `?` with the reason beside
it when unknown) or the reason it cannot open, each linking to `/d/<deployment>/`, that project's own Factory Center
(`/?d=<deployment>` opens one by link; the first deployment's key is `first`, a name no deployment may take). With
exactly one project, and that one ready, `/` opens it at once (a 302 to `/d/<deployment>/`, #2091); `/?list` shows the
list always. `--port <n>` takes another port, and `--product <checkout>` (any number of times) adds a checkout the schedule
does not name; its state is read again at each 30 s refresh, and its deployment asked again, so a copy updated since
the start shows its new release (#1457).

- **Where it finds the projects.** The deployments are the state root (the first deployment, when it holds a snapshot)
  and each folder of its `deployments/`; a deployment's checkout is the one its dispatcher's schedule line runs from
  (`lib/schedule.mjs`'s `readSchedule`: the crontab, or the LaunchAgents on macOS), the dispatcher's worktree at
  `origin/main`, whose copy is the project's released one and whose settings are its primary checkout's. No remote is
  read: a project outside GitHub is served the same. A deployment no line names is listed without a checkout. One whose
  line runs a folder that is not there is `no-worktree` (#2092): the worktree was removed under its schedule, every tick
  fails, and the cure is `rational-trains/train/dispatch.sh --install` from its primary checkout, in manual mode, never
  `--product`; the list finds it again at its next 30 s read once the worktree is back.
- **Its own copy, its own settings.** On the first request for a project the hub starts that copy's
  `train/ops/server.mjs --product <checkout> --port 0 --hub <its pid>` from the checkout, reads the address it prints,
  and proxies `/d/<deployment>/…` to it, the event stream included. The child's environment drops every setting the
  registry names and every path that moves them (`RT_PRODUCT_ROOT`, `RT_LOCAL_SETTINGS_DIR`, `RT_INSTALL_ID`, the
  dispatcher's state and checkout stand-ins), so a hub started in a shell of project A's opens project B with B's
  snapshot, journal, name and install; the platform's names (`HOME`, `PATH`, …) stay. A child ends with the hub,
  however the hub ended (`--hub`: it stops once that process is gone).
- **Nothing for a project not opened**: no server, no MCP, no journal read. Each child defers its heavy reads while
  none of its pages is open, as below.
- **`GET /deployments.json`**: each project's key, deployment, name, repository (optional), checkout, state (`ready`,
  `no-checkout`, `no-worktree`, `no-factory-center`, `older`) and why, whether its server runs, and the hub's last
  restart of it (`restarted`: `at` and `why`, or null). The name and the repository are
  what the project's own copy reports (`lib/config.mjs systemName` and `repo`, run in its checkout with its own
  settings), never read from its files by the hub.
- **A copy that cannot be opened is listed as such**: one with no `train/ops/server.mjs`, or one whose page still asks
  for its files at the root (older than #1416, which made every URL of the page relative), opens on its own server
  only.
- **The same checks as the server** (#1371): the hub answers only its own `127.0.0.1:<port>` and `localhost:<port>`,
  and a POST only from its own page or with no Origin; it rewrites the Host and Origin for the child it forwards to.
- **A server behind its copy restarts by itself** (#1862). A server keeps the code it imported at its start, so a copy
  updated under it serves the old code until it restarts. Each server reports what it loaded on `GET /code.json`: its
  copy's `VERSION` and a hash of every file under its `train/ops/`, both read at its start, before its imports, and
  `busy` while a refresh, the snapshot's writer, a journal read, a train's quality read, a to-do read or an upgrade step runs (#2399), the ones a request starts and answers before they end included. Once a minute the hub reads the same two from
  each running server's checkout; where either differs, and no request of that page is in flight (the hub counts the
  ones it forwards, the event stream excepted) and the server is not busy, the hub ends that server, with one log line
  naming the project and both versions (`<id>: restarting its Factory Center: it runs 0.7.45 (…), its copy is 0.7.46
  (…)`). The next request starts the new code, and the page's event stream reconnects within 3 seconds. A server from
  a copy older than `/code.json` is compared as the hub read its copy when it started it; a copy that cannot be read
  is never a reason to restart.
- **A server whose folder was made again, or whose MCP cannot import, restarts too** (#2092). On JN5 a project's
  dispatcher worktree was removed and made again under its running server: the copy's code was the same, so the
  check above saw nothing, while its status MCP answered `board`, `health` and others with an import error until the
  whole hub was restarted. The hub keeps the system folder's identity (`dev`, `ino`, birth time) as it starts a
  server; a folder removed and made again has another, even where its inode number comes back. The server counts its
  MCP's answers that read as a failed import (Node's `Cannot find module` or `Cannot find package`): three in a row,
  with no ok answer between them, set `broken` (`<tool>: <the error's first line>`) on `/code.json`, which an ok
  answer clears. Under the same rules (nothing in flight, not busy) the hub restarts on either, with one log line
  naming the cause: "its code folder was removed and made again (`<path>`)", "its status MCP fails to import its tools
  (`<broken>`)". A folder not there now is never a reason; each of the two causes restarts one project at most once
  every 10 minutes, so a copy that stays broken is not restarted every minute, and its next line says it is the
  second. `/hub.json` names each project's last restart (`restarted`, beside `servers`), and so do the list's row and
  the project page's header, for 10 minutes: "The hub restarted this page's server at 16:20: its code folder was
  removed and made again".
- **A server whose settings changed restarts too** (#2093). A server reads its settings once, at its start (its to-do
  place, its direction), and its status MCP refuses journal tools once they change (#1951). The hub keeps the
  fingerprint of the `rational-trains.env` a server started under (`settingsHash`: its path and a SHA-256 of its bytes,
  the status MCP's guard's own), read before the spawn; under the same rules, once a minute, a new fingerprint restarts
  it, "its settings changed (`<file>`)", at most once every 10 minutes. The same bytes rewritten, or a file that cannot
  be read, restart nothing, but for a server whose copy is older than 0.8.1, whose guard takes the file's time for a
  change: the hub also restarts it when its `rational-trains.env`'s time moves, "its copy `<version>` takes a settings
  file's time for a change: update the copy to 0.8.1 or newer" (#2285). An activation writes a live settings file only
  when its bytes change, so an equal file keeps its time. A server on its own, with no hub, checks the same fingerprint every 3 seconds and on a change
  restarts its status MCP and reads its to-do place and direction again. Either way, a `SETTINGS_MOVED` answer that
  arrives first is mended by the server's MCP client: one restart of the MCP, after the old child has exited, however
  many calls it refused, each of them asked again once; a second refusal reads "the settings changed while this server
  ran: the hub restarts it within a minute (or Restart above)".
- **The one handover after the update that brings #1862** (a release step): a hub started before it runs the old hub
  code, which never restarts a server. Once the copy is updated, run, once, from the updated checkout,
  `node rational-trains/train/ops/hub-address.mjs --hand-over` (`node train/ops/hub-address.mjs --hand-over` in the
  factory's own checkout). It finds the running hub through its address file, reads the `--product` checkouts it was
  started with (from `/proc`, or `ps` and `lsof` on macOS; a relative one against the hub's folder), stops it
  (its servers stop with it), and starts this copy's hub, detached, on the same port with the same checkouts, so the
  address and every browser's state on it stay. It prints one JSON line (`started`, `url`, `products`, `why`) and
  exits 0 once the new hub listens. Exit 1 says why: no hub at the address file, or arguments it cannot read (the old
  hub left running), a hub still running 15 seconds after its SIGTERM, or a new hub that did not start. After it, a project's copy updated later is
  picked up by the restart above, with nothing to run.
- **The hub is kept current as the watchdog is: a service of the machine** (#2011).
  - **Its unit.** `train/systemd/rt-factory-center.service` runs the hub with `Restart=always` and
    `RT_HUB_SUPERVISED=1`; on macOS a LaunchAgent, `software.omicron.rational-trains.hub`, run at load and kept alive.
    `node rational-trains/train/machine.mjs --hub [--dry-run]` lays it, the wizard's machine step offers it (the command, for you to run), and the
    0.8.0 update's machine step lays it on a machine that had none. Where `systemctl --user` cannot run (a tick from
    cron, with no user bus), that step is left with its line and command, recorded beside the ledger
    (`update-migrations.left.json`, which an older controller's ledger write leaves alone), never applied, and every later machine step to 0.8.0 or past takes it again until one lays the unit (#2217).
    A machine whose 0.8.0 step was recorded applied before that, with no unit laid, gets it from the 0.8.5 step
    `factory-hub-repair` (#2374): it runs the same install, last as the 0.8.0 step does, only where the 0.8.0 step is
    recorded applied and neither the hub's record nor its unit is here (another deployment's record keeps its hub), and
    every later machine step takes it again until it is applied, left file or none.
  - **Never an older copy** (#2374). The install, from the update, the catch-up or `--hub` by hand, reads the running
    hub's version first: one newer than the copy that would replace it is kept, nothing changed, its line naming both
    versions, and the step stays left for a later run. It reads the hub through the running copy's own
    `hub-address.mjs --running`, never the dispatcher worktree's, which may be too old to report a version, and takes
    the version from the hub's `/hub.json`, else its checkout's `VERSION`; a hub whose version stays unknown is kept the
    same way (#2399). A hub that is down is judged by the copy its record names, and a copy that says no release replaces none (#2676).
  - **Where it runs from** (#2676, `hubSource` in `train/machine.mjs`). The hub runs from an
    [installed release](binary-install.md#the-model), `~/.local/share/rational-trains/versions/<version>/rational-trains/`: the
    newest that any live deployment of this machine runs, read from each deployment's own dispatcher worktree. One that is only
    installed, as `rt check` lays the next release, never moves it. A deployment whose release cannot be read is named and counts for
    none. Where that release is not installed, the dispatcher's worktree that runs it supplies the hub, as it did before #2676.
  - **Who moves it: whoever comes last** (#2676). `rt upgrade` moves it once, after its last deployment and before its own end is on
    record, and an activation or a catch-up beside a live `rt upgrade` leaves it to that end. Any other activation moves it once its
    own release is on record, so a failed move undoes no activation, and `catch-up.mjs` and `machine.mjs --hub` do the same. They call
    one function, `hubStep`, so the newest release is left running whatever the order. A service a person switched off is left off. A process the
    hub itself started (a page's step) cannot move it, since the service's restart would end that process: it says the command for a terminal.
  - **Its record.** `<state root>/factory-hub-service.json` names the release (`release`), or the deployment whose worktree supplies the
    hub (`deployment`), the port and the `--product` checkouts. A record from before #2676 names a deployment and is read as it is. The
    install keeps the address and checkouts of the hub running then (read as the handover reads them; 8787 and none
    without one): a hub started detached is stopped first, so the new one never meets its own port held. It waits up to
    30 seconds for the supervised hub to answer there and list each checkout (`hub-address.mjs --served`). Another
    deployment's worktree of the same release, or an older one, leaves the hub where it is.
  - **A failed install.** The unit's and the record's files, each unit's enabled and running state, and a detached hub
    are put back as they were. The activation keeps the same files and states in its snapshot, so a later failure,
    the record's included, puts them back too, and starts again the detached hub the install stopped, which the record
    names (`detached`), from the activating copy. Within the update's machine step the hub comes last, once everything
    else passed. A 0.7.x controller driving the first 0.8.0 update keeps no snapshot of them: where its own record
    fails after the machine step, the supervised hub serves on from the rolled-back worktree, the next update lays
    it again.
  - **A hand-made `factory-center` unit.** One that runs a `hub.mjs` is stopped and disabled, its file kept. Its file
    becomes `factory-center.service.bak` only after the activation's record, when no rollback can bring the old hub
    back. A machine updated by a 0.7.x controller retires it at its next activation; `--hub` by hand retires it at once.
    A hand-made unit under another name is the one the running hub's cgroup names (#2217): its file and its enabled and
    running state go into the install's and the activation's snapshot, and it is stopped, put back and retired as
    `factory-center` is. A hub started inside another service's cgroup (an editor's terminal under its own unit),
    one whose unit here runs no `hub.mjs`, is a detached one; a LaunchAgent made by hand that runs a hub is refused
    before anything changes.
  - **Who runs it, on `/hub.json`** (#2217). `service` names the systemd user unit whose cgroup holds the hub
    (`/proc/self/cgroup`, under `user@<uid>.service`), or on macOS its LaunchAgent's label (`XPC_SERVICE_NAME`), and
    is null for a hub started detached, from a terminal or from cron. `supervised` keeps its meaning: true only under
    `RT_HUB_SUPERVISED=1`, the managed unit's, so a hub under a hand-made unit reads `supervised: false` with its
    `service`. A hub older than the field is read by its pid's cgroup; where that is not read (macOS), its launch is
    unknown, never taken for a detached one.
  - **Its self-restart**, on a dispatcher's worktree alone: an installed release never changes, so there the move is always the unit's.
    Every 20 seconds a supervised hub compares the code it started with (its `VERSION` and
    `train/ops/`, as `/hub.json` reports it) against its checkout's. Where they differ and nothing of a page loads, it
    ends its servers and exits 75. Loading means a request in flight through the hub or to its project list, a server
    still starting, or one busy with work it answered before it ended (a refresh's `202`); the counts are read again
    after the servers' answers. The service manager then starts the new code, on the same address. It exits once for
    one change, and a hub started by hand never exits on new code. So a supervised hub that finds its port held by a
    hub started by hand (one the band started while the service restarted it, say) stops that one and serves there;
    where another supervised hub holds it, it exits 78, which the unit's `RestartPreventExitStatus` starts no more
    (launchd, which has no such list, starts it again at most every 10 seconds).
  - **An uninstall.** The uninstall of the deployment that supplies the hub moves it first to a surviving deployment's
    worktree whose copy ships the unit, on the same address and checkouts. One on an installed release stays where it is. The last
    deployment's uninstall disables and removes the unit or LaunchAgent.
- **The Components line: what runs the current version** (#1865). The header says, in place of the one version,
  `Rational Trains™ ✓ all on 0.7.46` when every component of this installation runs the copy on `main`, or
  `⚠ 2 behind` otherwise; its hover has one line per component, its version and ✓, ⚠ or – (not applicable, with why).
  The components are the copy on `main` (the reference), the primary checkout, the dispatcher's worktree, this
  project's server, the hub, the watchdog's installed copy, the status MCP of each open session, and the host's own:
  Claude Code's plugin (`lib/plugin-version.mjs`), read at the primary checkout, whose path a project-scope install
  names, even when the snapshot is written from the dispatcher's worktree (#1951). Each is its own system folder's `VERSION`, never a product's release
  version; the watchdog is ✓ when its files are main's bytes, ⚠ when they differ. One this installation lacks (no
  dispatcher, no hub answering, no watchdog, no open session, no Claude Code on the machine or no scope enabling the
  plugin), or a plugin of pointers of another release, which serves every one (#2867), is not applicable and never counted; one that applies and cannot be read is ⚠, never ✓. The snapshot's
  writer reads them (`rt-version.mjs readComponents`, the hub's `/hub.json`, which now names its own version and each
  running server's) into `versions.components`, and one function (`core/components.mjs components`) makes the mark for
  the header, `tw` and the pane's foot, which show the snapshot's `versions.line`. The page reads its own server
  (`/code.json`, now with its `copy` on disk beside what it loaded) and the hub every 30 seconds and at each reconnect,
  over the snapshot's reading. A session's status MCP says its version while it serves, in
  `~/.cache/rt-mcp-sessions/<pid>.json` (under `XDG_CACHE_HOME` where set; removed when the session ends) with the state folder it reads (`train/status/mcp-sessions.mjs`), never in
  the state folder itself; the Factory Center's own MCP is not a session's.
- **The Restart strip, the fallback** (#1865). When this page's server still runs other code than its copy 90 seconds
  after the page saw it (the hub's own check is a minute apart), a yellow strip says both (`This page's server runs
  0.7.45, its copy is 0.7.46.`) with **Restart on 0.7.46**, which posts to the hub's `POST /d/<id>/restart`: the hub
  ends that project's server alone, with one log line, and the page reloads on the new code. On a server opened on its
  own, without the hub, the strip says to restart it where it runs. A session's status MCP behind gets the strip with
  what helps, "open a new session here, or Rewind", and no button. Each strip shows once per pair of versions: shown,
  it is kept in this browser (`rt-factory-center-strips-shown`), so neither its ✕ nor a reload brings it back.

### Behind a reverse proxy (#2091)

The hub answers `127.0.0.1` alone and has no sign-in of its own. To reach it from another machine through a reverse
proxy (Caddy, nginx), the proxy does the sign-in and passes, in every one of the three contracts below:

- `GET` and `HEAD` on the five paths at the hub's root, `/`, `/?d=<id>`, `/deployments.json`, `/hub.json` and
  `/viewer.json` (`GET` alone, [below](#one-small-answer-for-a-viewer-viewerjson-2871)), and on
  everything under `/d/<id>/`. The project page reads `../../deployments.json` (the switcher) and `../../hub.json`
  (the Components line and the Restart strip); the list reads `deployments.json`.
- `/d/<id>/events` unbuffered, with no read timeout shorter than a few minutes: it is a server-sent event stream, a
  beat every 25 seconds, and the page's whole view comes through it.
- `Host` set to `127.0.0.1:<port>`, and on every POST it passes, `Origin` set to `http://127.0.0.1:<port>`. The hub
  refuses any other Host with 403 (#1371), and a POST from another Origin; Say refuses a POST with no Origin, so a
  proxy that drops it stops Say.
- The hub at the root of its host, never under a sub-path: its redirects are absolute paths (`/d/<id>/`).

The proxy is the access control: whoever it lets through reads every project and may use every POST it passes.

**The probe, one per action.** The page POSTs five actions under `/d/<id>/`: `refresh` (Refresh and Refresh all),
`say` (Send to the conductor), `restart` (the Restart strip, the hub's own), `train-quality` (a train's figures) and
`finding` (a health finding's Close and Reopen, #2207).
When the page loads it asks, for each one it shows (`restart` only under the hub), the probe beside it:

```
POST /d/<id>/can-post?action=<refresh|say|restart|train-quality|finding>
```

The server answers 204 for those five words and 400 for any other, through the same Host and Origin checks as the
action itself (Say's and Close's Origin included), and changes nothing. So a proxy passes the probe of each action it passes, and
only those. An action whose probe gets anything but 204 (a 405, a redirect to a sign-in page, no answer), a 5xx
excepted (the hub's server restarting), is switched off: its buttons are disabled, and one line in the header names what is off and why, `Behind this proxy: Say, Restart
and a train's figures are off (HTTP 405); Refresh works. The view updates by itself; the rest work on the machine, or
once the proxy passes POST /d/<id>/<action>.`, or `Read-only here (…)` with every action off. With `train-quality` off
no train's figures are asked, and the train's card says so. The page then sends `GET refused-posts?actions=<the
words>&status=<code>` once, and the server logs, once per run, `the page is served behind a proxy that refuses POST for
<the words> (HTTP 405)`: that line in the server's log, which the hub copies into its own, is the record, since the
refused POST never reaches the server. Each POST reads its answer too: a refused POST is any answer that is not 2xx
with a JSON body, and it always clears the busy state. One the proxy refused after a good probe (a proxy changed, a
sign-in expired: a redirect, a 401, 405 or 407, or any other answer under 500 without the server's own `refused` or
`error` reason) switches that action off the same way; the server's own refusal and a 5xx are said, and leave it on. Reading needs no POST: the server's own timers re-read the snapshot every 3
seconds, the quick reads every 10 minutes and the to-do list every 5 while a page is open, so a proxy that refuses a
POST loses only the person's own ask. A write by `train/todo-list.mjs` wakes the To-do tab at once (#2101): after its
push it writes `todo-written.json` (`{ at, place }`) in the deployment's state folder, and the server's 3-second watch
reads the list again 1.5 seconds after the file changed, a failed write leaving nothing to see. Standalone, the same page asks `POST /can-post?action=<word>`.

**Three contracts, and what the page does under each:**

- **Full**: the above, and every POST under `/d/<id>/`. Every probe answers 204, and nothing is off.

  ```
  factory.example.test {
    # the sign-in goes here (forward_auth to the identity provider)
    reverse_proxy 127.0.0.1:8787 {
      header_up Host 127.0.0.1:8787
      header_up Origin http://127.0.0.1:8787
      flush_interval -1
    }
  }
  ```

- **GET + refresh**: the above, and of the POSTs only `POST /d/<id>/refresh?mode=<word>` and its probe,
  `POST /d/<id>/can-post?action=refresh`, each with `Origin` rewritten. Refresh and Refresh all work; Say, Restart and a
  train's figures are off, and the header's line names them.

  ```
  factory.example.test {
    # the sign-in goes here; every POST but Refresh and its probe is answered 405
    @otherPost {
      method POST
      not path /d/*/refresh
      not {
        path /d/*/can-post
        query action=refresh
      }
    }
    respond @otherPost 405
    reverse_proxy 127.0.0.1:8787 {
      header_up Host 127.0.0.1:8787
      header_up Origin http://127.0.0.1:8787
      flush_interval -1
    }
  }
  ```

- **Read-only**: the above alone, no POST. Every action is off, and the line says `Read-only here`; the view still
  updates from the event stream.

The hub's own list (`hub.html`) reads only `GET /deployments.json` and POSTs nothing, so it works behind any of the three.

### One small answer for a viewer: `/viewer.json` (#2871)

`GET /viewer.json` on the hub is for a program outside the page (an Orca plugin, a status bar, a script): every
deployment of `/deployments.json` in a few lines, about 1 KB for two, where one deployment's `view.json` is about 3 MB
and has its own release's shape. `train/ops/viewer.mjs` makes it from files alone: each deployment's `snapshot.json`
and this machine's record of the fetched release. It starts no project's server, opens no journal and asks no tracker;
the list of deployments is the hub's own, looked for again at most every 30 seconds as for its page (the schedule, git,
and the name of a copy given by `--product`). Once a minute is often enough:
the snapshots are not written more often.

```json
{
  "schema": 1,
  "version": "0.8.14",
  "read_at": "2026-12-29T09:00:00.000Z",
  "ready": "0.8.15",
  "ready_why": null,
  "deployments": [
    {
      "id": "shop",
      "name": "Shop",
      "state": "ready",
      "why": null,
      "url": "/d/shop/",
      "train": { "issue": 120, "name": "Checkout", "version": "0.5.7", "state": "running", "cars": { "done": 2, "of": 5 } },
      "train_why": null,
      "waits": { "count": 1, "first": "#118 waits for your go" },
      "waits_why": null,
      "release": { "runs": "0.8.14", "newer": true },
      "release_why": null,
      "line": "🚅 #120 v0.5.7 ▰▱▱▱▱▱ 2/5",
      "line_why": null,
      "snapshot_at": "2026-12-29T08:58:00.000Z",
      "snapshot_why": null,
      "stale": false
    }
  ]
}
```

| key | what it says |
|---|---|
| `version`, `read_at` | the hub's own release, and when it answered |
| `ready` | the newest release fetched and checked on this machine, null with none |
| `id`, `url` | the deployment's key, and its page under the hub's address; `url` is null where it has no page to open |
| `name` | its display name as its snapshot has it, else its key |
| `state`, `why` | `/deployments.json`'s `state`, and a sentence where something is wrong; the cure, with its folders, is on the hub's list |
| `train` | the running train, so `state` is `running`; null with a null `train_why` is no running train; `cars` null is not read, and `train_why` says it |
| `waits` | how many things wait for a person, and the first of them; a gate's WAIT lifts by itself and is not counted |
| `release` | the release its dispatcher `runs`, so one merged and not activated yet does not count, or its `main`'s where this machine has no dispatcher of it; and whether `ready` is `newer` |
| `line` | the status line's words for it, whatever this machine's setting of that line; `⚠` opens an old reading |
| `snapshot_at`, `stale` | when its snapshot was written, and whether that is too old to be taken for now; `stale` is null with no snapshot |

**The rule of its shape.** Within `schema: 1` keys are only added. A key removed, or changed in meaning, is
`schema: 2`. A reader ignores a key it does not know, and one that meets a `schema` it does not know says so, with
both numbers, and draws nothing from it.

**What it cannot read is null, with its why beside it** (`train_why`, `waits_why`, `release_why`, `line_why`,
`snapshot_why`, `ready_why`), never a zero, and one deployment's trouble never changes another's row. So it is for a
deployment on another release, for a snapshot that is missing or broken, and for one whose own `schema` this hub does
not know. An obsolete deployment's `train`, `waits`, `release` and `line` are null too, whatever its last snapshot holds;
`waits_why` then says how many old waits it had, and the first.

**What it never carries**: a message's text, a path of the machine, an account, a cost. A wait's own words may hold any
of the first three (a refused command, a question, who ticked a box), so `first` says the wait's kind and its numbers in
the hub's words; the whole of it is on the project's page. `ci/test/hub-viewer-2871.test.mjs` holds the keys to the
example above.

**Behind a sign-in**, a program has no browser session, so the proxy lets this one path through on a token of its own
and keeps its sign-in for all else. The hub reads no token: the proxy is the access control, as above. Make the token
with `openssl rand -hex 32`, serve it over TLS only, and keep it out of the repository: whoever has it reads every
deployment's name, train and waits, and nothing more.

Caddy, with `RT_VIEWER_TOKEN` in the environment of Caddy's own service. Check that it is set there: with an empty one
the header `Bearer ` alone could pass.

```
factory.example.test {
  @viewer {
    method GET
    path /viewer.json
    header Authorization "Bearer {$RT_VIEWER_TOKEN}"
  }
  handle @viewer {
    reverse_proxy 127.0.0.1:8787 {
      header_up Host 127.0.0.1:8787
      header_up -Authorization
    }
  }
  handle {
    # the sign-in goes here (forward_auth to the identity provider)
    reverse_proxy 127.0.0.1:8787 {
      header_up Host 127.0.0.1:8787
      header_up Origin http://127.0.0.1:8787
      flush_interval -1
    }
  }
}
```

nginx, the token in the `map`, whose file only nginx's own user reads. The `~` compares it letter for letter, which a
plain string there does not:

```
map "$request_method:$http_authorization" $viewer {
  default 0;
  "~^GET:Bearer <token>$" 1;
}

server {
  listen 443 ssl;
  server_name factory.example.test;
  # ssl_certificate and ssl_certificate_key go here

  location = /viewer.json {
    if ($viewer = 0) { return 401; }
    proxy_set_header Host 127.0.0.1:8787;
    proxy_set_header Authorization "";
    proxy_pass http://127.0.0.1:8787;
  }

  location / {
    # the sign-in goes here (auth_request to the identity provider)
    proxy_set_header Host 127.0.0.1:8787;
    proxy_set_header Origin http://127.0.0.1:8787;
    proxy_buffering off;
    proxy_read_timeout 10m;
    proxy_pass http://127.0.0.1:8787;
  }
}
```

With no token, or a wrong one, `/viewer.json` meets the sign-in like any other path under Caddy, and a 401 under nginx.

### The switcher, its counts, and each project's browser state (#1424)

- **The switcher**: under the hub, the page's header carries `n projects ▾` beside the project's name, a list from
  `/deployments.json` of each project's name (its `RT_SYSTEM_NAME`, or its fallback), its trains running and its red
  health findings; choosing one opens `/d/<deployment>/` on the same tab. A project the hub cannot open is listed
  faint, its why on hover. A server on its own has no switcher. Where `../../deployments.json` cannot be read, the
  switcher reads `projects: not read`, its hover naming the failure (`HTTP 404`, or the network's error) and that a
  proxy in front of the hub must pass `/deployments.json`; the next good read, every minute, brings the list back
  (#2091).
- **The counts** come with each row of `/deployments.json` (`running`, `red`, each null with `running_why` or `red_why`),
  read from the files the project's own processes wrote: no child starts and no MCP is asked. `running` counts the
  snapshot's trains in state `running`; a snapshot missing, unreadable or older than an hour (the dispatcher rewrites
  it every tick) reads unknown. `red` counts the findings of severity red in the project's last complete health answer
  (`ops-center.json`'s `calls.health`, `health_at` its moment), as its health strip shows them: a passed deployment
  check beside another red finding counts that finding. Health not read yet, failed, without its findings, or read over
  30 minutes ago reads unknown, `?` on the page: a project nobody opened has no fresh health, since the journal is read
  only while a page is open. One function holds the rule, `redOf` in `core/model.mjs` (#2093), for the list and the
  page's health strip alike: a failure is aged as a success is ("health could not be read at `<time>` (`<reason>`)",
  with "open the project to read it again" past 30 minutes), the strip says when health was read and "older than 30
  minutes" past them, the list shows each reason beside its `?`, and the picker under its row.
- **Each project's state in the browser**: under the hub every project is one origin, so the page keeps a person's
  triage, notes and open cards under `rt-cockpit-v1:<deployment>`; a server on its own keeps `rt-cockpit-v1`, the key
  of every page before the hub (`core/browser-state.mjs`).
- **The state from before the hub** (`rt-cockpit-v1` on the hub's address) moves into a project only once its source
  is known: the hub saw that project's server on this port (below), or the person claims it on My triage ("Move it into
  this project"). Opening a project first proves nothing. The move joins it with the project's own state (the
  project's own wins, notes joined by id), reads the write back, and removes the original only after.
- **Export and Import** on My triage: a file of this browser's state for the project shown, the live state the page
  holds and not a reread of the storage, so a browser that refused the last write still exports it (#1496), and its import into the
  project the page shows, joined the same way, whatever address it came from: a page on a free port (`--port 0`) is an
  origin of its own, out of the hub's reach. A file that is not an export, one holding a key the page reads in another shape (#1489: a note's or
  a gone item's train is more than a number, a list that is not a list), or a write the browser does not keep, changes nothing.
- **The port already held**: the hub asks what answers there before it gives up. Another hub: it says so and exits 0.
  A Factory Center started on its own (its `/view.json` answers, its `/deployments.json` does not): it names its
  project, keeps that project's key for the port in `<state root>/factory-hub.json` when the repository matches one
  project, and exits 3 with the resolution: stop that server, start the hub again. The next hub on that port, within
  a day, takes the owner from the file (removing it, so a later server on the port is never named by it) and names it
  as `/deployments.json`'s `legacy`; the browser's old state moves there, in the background, on that project's first
  open. A conflict that finds no single owner clears the port's entry; the person's claim always remains.
  Anything else: it says the port is held by a program that is not a Factory Center and exits 1. The hub never stops a
  listener.
- **Its address, for the links** (#1643): once it listens, the hub writes `<state root>/factory-hub-address.json`
  (url, port, pid, start time) and removes it when it stops (Ctrl+C, a signal, a normal exit); a hub killed outright
  leaves it. The first live hub keeps the file: a second one on another port leaves it as it is (the claim is taken
  under `factory-hub-address.json.lock`, so two hubs starting at once never both write it), and only the hub the file
  names removes it. One reader, `train/ops/hub-address.mjs` (plain Node with no `lib/settings.mjs`, as the status
  line's rule asks, #766), gives the address only when the file names a live pid that answers as that hub on its port
  (`/hub.json` gives its pid at once, never waiting on the project list's names). For
  a project (`--deployment <name>`, `RT_DEPLOYMENT` by default; the unnamed first deployment is `first`) it gives the
  link only for a `ready` row of `/deployments.json` with its url, resolved on the hub's address, and otherwise
  `no-hub`, `unknown-project` or `unavailable` with the reason, never a dead link. The `factory` skill reads it first,
  then the old probe of port 8787; the plugin's band, pane and start card read it too
  ([Plugin UI](plugin-ui.md#5-links-to-the-factory-center)). The port stays 8787 (or `--port`): a new port starts the
  browser's state afresh, and `--port 0` stays the fallback.
- **A hub on another machine**: WSL forwards `localhost` to Windows by itself. A separate Ubuntu machine's hub listens
  on `127.0.0.1` only (#1371): run `ssh -L 8787:127.0.0.1:8787 <machine>` from this one and open the tunnel's local
  end, `http://127.0.0.1:8787/d/<deployment>/`.

The page updates by itself: whenever the factory rewrites its snapshot (train-watch, the dispatcher's tick), the server
asks the MCP again over one kept connection and pushes the new views to every open page as server-sent events. The
page patches its DOM in place, so open cards, the scroll, focus and typed text survive, and a train or a car that moved
flashes. **↻ Refresh**, at the right of each tab's freshness line, refreshes that tab's own sources at once; its **⋮**
asks first, then **↻ Refresh all** re-reads every source, the journal's heavy views too (#1537). **Glossary**, first on
that line wider than a phone's, opens the [glossary](../glossary.md) on the system's repository: every word the page uses, with its one
meaning (#1573).

## Where each figure comes from

| what the page shows | from |
|---|---|
| the trains, their cars, stages, heartbeat, critical path, what waits for a person | the MCP's `status` (the snapshot) |
| the manual tails, the close-outs and what holds them | `depot`, `manual_tail` |
| telemetry consent | `telemetry` |
| Train Guard's figures per car, the cost, the findings | `board` |
| lines an hour, the chain GO → PR → ready → merged, lines merged per train | `railgun` |
| each reviewer's verdicts, precision and cost | `review_yield` |
| a train's ride, rung by rung | `ride_check` |
| a train's **cost** line (#2595): `paid`, reviews and tests at API prices, the API-equivalent, each with the cars it covers; `partial: N of M cars complete` while a car has no API-equivalent, with the parts missing | `board` (`To Pay (USD)`, `Cost (USD)`, `API price (USD)`); the parts, the snapshot's `costs.cars` |
| a train's cost by part (reviews, cloud tests, sessions) | `cost_per_car` |
| the usage windows (5-hour, weekly) and their reserves | the snapshot's `status.machine` (#1265): the gate's own cache as the snapshot's writer read it |
| the Dispatcher's health strip | `health` (#1270, #1271): its red findings alone (#1478), each with its since and link; when none, "no errors", what was checked, and how many infos wait in the Inbox; the amber findings and the closed ones behind a link each (#2207) |
| the Inbox tab | `notifications` (#1273), newest first |
| the To-do tab | `todo` (#1298): the list where the deployment's `RT_TODO_LIST` names it, in git or a Discussion, read by the same reader as `train/todo-list.mjs --show` |
| the ⭐ pill beside Refresh | the server's own read through `gh` (#1540, `node/star-source.mjs`), not the MCP's: the system's repository, private or not, starred or not, through the one cache it shares with the train pane, `~/.rational-trains/star.json`, at most once a day (#1654) |

**A deployment without Google Cloud speaks of tests, not cloud tests** (#1638): every MCP answer's `journal.write`
names the store the journal is written to, and where it is `sqlite` (`RT_GCP_PROJECT=none`) Telemetry reads "Tests, by
day", "Tests per car", a `tests` column and legend, and marks the "Not through the MCP yet" billing rows ➖ not this
deployment's. The read store decides nothing: a cloud deployment reading its fresh SQLite copy keeps the cloud words.

The server also watches the snapshot file's time, to know when to ask: it never reads the snapshot's content itself.
A snapshot nobody refreshed for 5 minutes (train-watch closed, no tick) is rebuilt with `train/snapshot.mjs --now`, the
command the status server's own instructions name, once per 5 minutes. **↻ Refresh and Refresh all rebuild it every
time** (#1846: a train moved at 12:29 still read draft after both, on a snapshot of 12:24): the server runs the writer
(`--now --fresh`, the journal read where it is written, never a local copy pulled before the move), waits for it (at most 3 minutes, one at a time), then reads, so a train moved a moment before reads its new state; the
toast says how old the snapshot shown is, and why it was not rebuilt when it was not (a newer release's snapshot, a
copy behind its deployment, an unread journal).

**The journal is read only while a page is open** (#1275; spike #1331 measured the 10-minute heavy read's cost
when it ran with no page open). With no page connected the server keeps the heavy plan due, joined and never
dropped, and runs it when the next page connects; a person's **Refresh all** always runs; the rebuild of a stale snapshot,
which reads the journal too, waits for a page as well.

### The to-do list's place: `RT_TODO_LIST`

An optional deployment setting (`rational-trains.env` or the local settings file): a GitHub Discussion's address,
`https://github.com/<owner>/<repo>/discussions/<number>`, `git <remote> <branch> <path>.md` (the list in git, written
by `train/todo-list.mjs`: [The to-do list in git](todo-list.md)), or `none`. The server asks the status MCP's `todo`
for it (`core/todo.mjs`'s `todoRead` keeps its answer): a place not read, holding no list yet or no list's text is the
tab's error with its reason, never an empty list, and the last good read stays until a new one succeeds. **Unset or `none` is no list**, off on purpose (#1639):
the To-do tab says what the list is (one file, `TODO.md`, on the repository's own branch `rt/todo`, never merged into
`main`, each change a commit) and how to turn it on, `RT_TODO_LIST="git origin rt/todo TODO.md"` in
`rational-trains.env`, then `node rational-trains/train/todo-list.mjs --init` from the product's checkout, with a
Discussion's address named after it; the `to-do` pill and each tab's to-do ages read grey ➖ off, never red, and no
factory Discussion is assumed. Any other value stops the settings read with its reason, never a
default in its place. The page gets both the configured place and the link the read returned, so a failed read still
links where the list lives. rt#531 makes the to-do list a rule of the whole system; this key is where it starts.

## Its layers

| layer | files | runs in | what it does |
|---|---|---|---|
| core | `core/base.mjs`, `core/model.mjs`, `core/cars.mjs`, `core/todo.mjs`, `core/star.mjs`, `core/triage.mjs`, `core/quality.mjs`, `core/refresh.mjs`, `core/diff.mjs`, `core/browser-state.mjs`, `core/messages.mjs` | anywhere: no DOM, no Node API, no HTML | MCP answers → view models, Markdown text, each under 100,000 characters; when to call which tool; what is new and gone |
| sources | `node/mcp-client.mjs` | Node | one stdio connection to the status MCP (`train/status/mcp-server.mjs --product <root>` beside this copy, as `.mcp.json` starts it), restarted if it exits; `node/todo-source.mjs`, a Discussion's read through `gh`, is the MCP's `todo` reader's, not the server's; `node/star-source.mjs`, the ⭐ read through `gh`, is the server's (#1540) |
| server | `server.mjs` | Node | watches the snapshot, refreshes through the core, pushes the views (SSE); keeps its record, `ops-center.json`, in the deployment's state folder, never beside the code; its one write is `POST /say`, the owner's message through `train/say.mjs`'s `say()` (#1940); `node/posts.mjs` holds the work of `POST /finding` (#2207) and of the upgrade screen's `GET /upgrade.json` and `POST /upgrade` (#2209), which the server answers over HTTP (#2402) |
| page | `index.html` | a browser | draws the view models only; keeps a person's own state in `localStorage`, one key per project (#1424) |

The core is reused by the plugin's train pane (`hooks/train-pane.mjs`, #1647, read by its own ticks, #1277, its Telemetry tab #1649's;
`docs/designs/plugin-ui.md`, "3. The train pane"); the tracker's addresses it links (the train's issue, Train Guard) come from
`train/ops/train-links.mjs` beside the core, never from it. A mod draws Markdown, not markup (a test holds that
no view carries HTML); it calls the MCP itself, `callTool = (name, args) => $.mcp.call('trains', name, args)` feeding
the same refresh; a `Client` module takes at most 100,000 characters of props (a test holds every view under it).

### The refresh rule (`core/refresh.mjs`)

- Always: the snapshot's tools (`status`, `waiting`, `manual_tail`, `depot`, `telemetry`), local and fast.
- The journal's heavy reads (`board`, `railgun`, `review_yield`): on **Refresh all** (the server's `full` mode), when missing, every 10 minutes, and for
  a train whose state or cars' states moved, that train's `board` alone. They run in the background, so nobody waits
  for the journal; their patch merges into whatever record is current when they end.
- A failed `status` read moves no train and starts no figures read; the record carries the last good status
  (`status_seen`), and the next good read is compared against it, so a train that moved or closed meanwhile is read then (#2331).
- Ride checks: the running train and the newest arrived one, afresh with the heavy reads or when that train moved.
- `health` and `notifications`: with every heavy read, and on their own when the last read is a minute old.
- A heavy tool asked and not answered yet is **pending** (#1407), a state of its own beside answered and failed: it
  carries no error and no moment, a quick read keeps it pending, and a heavy read that throws turns what it left
  pending into failed, with its reason. `refreshHeavy` counts the kept tools as each answers (`progress`), and the
  server's journal state carries that count (`done`, `total`) as a `journal` event.

### The first screen first (#1408)

The first heavy read on a freshly started Factory Center took about five minutes. Measured on this deployment's journal
(the SQLite copy, 2026-11-21, each tool alone): `health` 1.7 s, `notifications` 0.1 s, `board` 9 s, `tests_trend`,
`coverage`, `flaky_files`, `slowest_files` about 0.1 s each, `static_analysers` 1.3 s, `compute_costs` 8 s, and
`scorecard` 180 s; `railgun` and `review_yield` with no train ran past 240 s. Of the per-train reads, `ride_check`,
`cost_per_car`, `review_yield` and `findings` of one train take under a second, but `train_figures` of the running
train 254 s and the trends' one `railgun` read of ten trains 222 s: past the client's 90 s timeout. The SQLite journal
reads synchronously inside the status MCP, so calls sent side by side only wait there, and the client's timeout runs
while they wait: in the old order (`board`, `railgun`, `review_yield`, then the seven quality tools together) every
tool after `board` timed out.

- **The order**: `health`, `notifications` and `board` first (the Dispatcher's strip, the Inbox, and the board behind
  the Telemetry tab's first chart), then the other quality tools, then the quick per-train reads (ride checks, costs),
  then the slow ones (each figured train's `findings` and `train_figures`), then, once the fresh `board` has answered,
  the trend trains' costs, reviewers and one `railgun` read of their cars, and the three slowest kept tools (`railgun`,
  `review_yield`, `scorecard`) last. The trend trains are the board's last ten finished ones (`arrived` or `closed`,
  `train/train-states.mjs`), as the status carries no closed train (#1517).
- **Each kept tool is handed over as it lands**: `refreshHeavy`'s `onPart` gets a patch of that one answer, and the
  server merges it and publishes the views at once; the per-train maps come with the whole patch at the end. The
  Dispatcher pane calls it without one and draws at the end, as before.
- **Side by side on BigQuery only**: the calls run one at a time until an answer says it read BigQuery
  (`journal.store`), then up to `CALLS_AT_ONCE` (4) at once, still started in that order.
- **The times are logged**: the server prints every call of its first heavy read with its time (`journal: board ok
  9333 ms`), and each later read's line names its three slowest calls.

The target: the health strip and the Telemetry tab's first chart within 30 s of the first page. Measured again after
the change, on the same journal: `health` handed over 4.9 s after the first read began (its quick phase included), `board` at 11.8 s, the other
quality tools by 20 s and the quick per-train reads by 28 s; 9 of the 12 kept tools answered, against 3 before, when
the page also drew nothing of the read until its end. The views behind the slow reads (`v_train_scorecard`, the railgun views, the
reviewers over the newest trains) are past the timeout on SQLite on their own, which the order cannot fix: they fail
last, and no longer take the other tools with them. The status MCP still computes a call whose client gave up on it,
so while they run a quick read waits behind them too.

## The tabs

- **Dispatcher**: at its top, health's strip: each red finding (#1478: amber and info go to the Inbox alone), with its since and its link, or one quiet
  line that names what was checked and what could not be read; under it, "Show N warnings" and "Show N closed" (#2207,
  [closing a finding](#closing-a-health-finding-2207)). Below it, the three newest finished trains above the running one and the next three below it.
  The finished ones, `arrived` and `closed` alike, stand in the order they arrived, the newest next to the running one
  (#2379: the Telemetry table's order, a train with no arrival read before every timed one, by version); the state is a
  chip on the card, never a place, and a closed train's card is drawn from its board row (#1517), a train never listed
  twice, the status's newest closed one too (#1555). The older ones fold behind "Show 3 of N earlier", N what the fold
  holds, the newest of them first; three more a click, nothing kept: on entering the tab it is three and three again, the running train open with its head right under
  the sticky top. A train's own state change is marked on its row ("arrived 17:42"); the tab's dot shows only what
  changed while the person was elsewhere. The manual stage is drawn as `tw` draws it
  (`train/watch/train-bar.mjs` `manualStage`): one step before a close-out, one unknown when it is unread, each
  needed kind otherwise.
  **Send to the conductor** (#1940) is on for the running train and a text that is not blank; the click is the
  confirmation, with no dialog after it. The page posts `{ train, text }` to its own server's `POST /say`, which
  answers only a request whose `Origin` is the page's own (never none) and whose body is JSON, and sends it through
  `train/say.mjs`'s `say()`, the one writer of the
  [owner's message](train-dispatcher.md#the-owners-message-is-the-doorbells-third-ring-1939): its id back, or say's
  refusal as it is (a train not running, an empty text, a secret's shape). Each train's card, running, arrived or
  closed, lists its conversations of the last day, newest first, each message `sent` (in the inbox), `rung` (on the
  doorbell), `read` (printed to the conductor) or `answered` (#2273), from `GET /messages.json?recent`, every train's
  messages through `say.mjs --status`'s reader of `owner_messages_latest`, kept by their last word, the later of
  `sent_at` and `replied_at`: an answer of the day keeps its message, however old, and a train that arrives or closes
  keeps its conversations, which the server finds itself, never from the running train or the browser's memory. A
  finished train with one is never folded, and the button counts only the others. The conductor's answer (#2271: `reply_text`,
  `replied_at`, `reply_url`) is drawn under its message, marked `conductor`, with a link to its comment; a message
  without one, an older conductor's, reads as before. A new answer raises a toast that stays until it is dismissed,
  once: the browser keeps the answers it told, for two days, with the page's own state, so a reload or another tab
  does not raise it again. The page asks again every 20 seconds while a receipt is to come, every 5 minutes
  otherwise. A Send during a read gets a read of its own as soon as that one ends (#2332). A message the card showed
  that a read finds in neither the inbox nor the journal's copy (the station took its file, and the copy, up to 15
  minutes old, has no row yet) stays on the card with its last receipt, asked for every 20 seconds, until a read holds it
  again or its last word is a day old; `GET /messages.json?train=N` still gives one train's messages.
- **My triage**: everything that waits for a person (the MCP's `waiting`, `depot` and `ride_check`, the to-do list's
  "Waits for you", items pulled from the list, the person's notes) as a drag-and-drop board, "new" and "gone" marked.
- **To-do**: the list by its own sections; above the next trains, **Close the tails**: every manual step an arrived
  train still has open, from `depot`, each with the to-do items that name it (by its step id, or its train's tail).
- **Inbox**: the notifications the system gave, newest first (not the [inbox](../glossary.md#inbox) of result files); the tab counts those this browser has not shown yet.
- **Telemetry**: the trends over the last ten finished standard trains by arrival (arrived or closed, a closed one
  named by its board row's version, short name and kind; carts left out, #1864), the models over the trains (each
  model's reviews and real findings counted over the drawn trains alone, the kept yields pruned to them, #1555), every
  train side by side; a train opens into its models, its cars' charts and its cars in numbers. The Trains table
  (#1864, `qualityView`) lists the running and waiting trains first, then the finished ones by their first recorded
  arrival, newest first (the board reader's `arrived_at`, `SNAPSHOT_SQL`'s rule; a train with none comes after every
  timed one, by version), the first five open and the rest behind "Show earlier trains", which this browser keeps; the
  carts, and every kind but a standard train, follow in their own block. A train still `arrived` more than seven days
  after its arrival, its manual tail read and done in `depot`, reads "arrived, not closed since <date>" (#1858 closes
  them). The refresh reads the trend details for the same trains the Trends draw (`trendTrains`). The running train is drawn apart (#1517): one outlined point after
  the finished ones, labelled `<version> · running · <done>/<total>`, its per-car figures over its done cars, its train
  totals (lead time, lines an hour, lines merged) null "still running"; once it arrives it is a normal point. A
  "Current run" strip above the trends gives its cars done and its per-car cost, dev time and review rounds against
  the finished trains' median, with ↑/↓ and the journal's age; with no train running there is none.
  In the Quality tools, above the Scorecard, **Where to act** (#1542, `act` in `train/ops/core/telemetry.mjs`, from
  `static_analysers`, the newest run on `main`): a card per analyser not `off`, its plain name and id, its three
  rules as `count / ratchet` (the ratchet shown when it differs, and only for a rule the ratchet holds), each count's
  tooltip naming its ratchet; the rules shown lead with the state that decides the card (not measured, over, below,
  held, report), then the biggest count (#1690). A
  rule has a ratchet only where the ratchet holds it (an enforced tool, a rule not report-only, a baseline): **over**
  it, **below** it or **held** at it; any other rule is **report**, with no baseline. A tool is over (red edge) if any rule is, else
  below (green: the ratchet can come down and keep the gain), else held (grey) when enforced, else report. A run that
  did not measure (did not run, invalid, not applicable…, or an `ok` run with an enforced rule left uncounted or a
  metric `files` of 0) keeps its status and reason in its own row of cards first,
  amber, and is never counted clean; an `ok` tool whose counts are all zero is **clean**, named in one line under the
  grid ("Nothing found: …"). Within a state, the biggest total first. With `static_analysers` not read, no block.
  Then **Scorecard, by train** (#1538, `scorecard` read by `train/ops/core/telemetry.mjs`): each train's
  figures at its release (the running one's from its newest run, tinted and marked "running"), the code at the
  release, the vulnerable dependencies (`osv_high` + `osv_critical`) and the review precision, the newest ten shown
  and the rest a click away. A column's head says what it measures and which way is better (↓ / ↑), over a line of
  the last ten trains whose last dot is green or red against the train before. Each figure compares with the newest
  older train that has it, **as it is drawn**: a count as it is, a share at whole percents, a `%2` figure at two
  decimals, so 0.23% against 0.24% is better and 0.2% against 0.2% the same. A count that was 20 or more and changed
  3× or more either way is **a new baseline** (◆): most likely the tool's rules or reach, not the code; it is never
  counted worse, nor are its parts (semgrep's severities, OSV's high and critical), and later trains compare with it.
  The last column counts the figures the journal marks worse, delivery figures included, but for one drawn the same as
  the train before, and the table's better ones; a coverage column no train has is named under the table. A train is
  running while it has neither a release version nor a release (`released`).

The header names the snapshot's writer beside its moment, "snapshot of 21 Nov, 10:42 by heartbeat v0.7.35", from the
MCP's `snapshot.writer` (#1414, [the status source](status-source.md#a-newer-writer-wins-1414)), and marks one an older
release wrote, or one that names no writer, **written by an older version**: its name, usage and progress may then
lag what this release reads. A status MCP from before the field names no writer, and the header says nothing more.

The header's sources (#1407, #1537): one pill per source, each green, amber (aged or stale) or red (not read):
`journal`, `inbox`, `session` (the snapshot's `local`: this machine's own files, the conductors' heartbeats, the lanes,
the machine's facts; the station's `inputs` are a part of what it reads, so their failure turns it red, and they are no
pill of their own), `to-do`, and `MCP`, the status MCP's tools as one pill that opens into the list. A pill's age and
detail are its tooltip, MCP's "n of m answered" too. A source off on purpose (`to-do` with `RT_TODO_LIST` none,
#1639) is grey ➖, its tooltip the line and the command that turn it on, never red. A tool not answered yet is grey, "loading", never red; the MCP
pill is red only when a tool failed. The pills sit on one row when they fit, otherwise spread evenly over as few rows
as the widest allows, never one alone on the last. The health strip, the Inbox and the Telemetry tab say "loading" in
their place until their tools answer. A `ready` or `draft` train's card counts its go, `go 5/6`, the unticked boxes
named on hover as the dispatcher's signal reads them, and a `ready` train with a box unticked carries a quiet "held"
beside its state; `go ✓` is every box ticked.

**The lamp** (#1537): a dot with no label, the last box of the header's row, then **Open in browser**, which opens
this page and this tab in a browser tab of its own (from inside a host's pane). The lamp is green while the page is
live and its data under 5 minutes old, amber from 5 to 30 minutes, red past 30 or when not connected; its tooltip
says the connection ("live: updates come by themselves"), the data's age, and the journal read under way. The boxes
are one low height; what used to be a small line under each (the usage windows' resets, the snapshot's moment, a
source's age) is now the tooltip of the thing it is about. There is no theme button: the page follows
`prefers-color-scheme`, which Claude Desktop's browser pane sets from the app's theme, and its scrollbars and form
controls follow it too.

**The usage gauge** (#1848): each window reads `<N>% left` (`week 98% left`), and its bar fills with what is used, so
a fresh window is an empty bar and a spent one a full one; the red mark is the reserve, where the bar must stop. Its
tooltip says both, `98% left, 2% used`. Until then the figure read `week 99%` beside a full bar, and the owner read 99%
left as 99% used.

**The small top panel** (#1537, in place of #1421's pinned tabs): at 1280 px and narrower the title block is hidden
and the top is one small panel, the same on a phone and in a narrow pane: the logo (with the project's name beside it
only when all of it fits; its tooltip names the release and the snapshot's moment), Usage at the right, the lamp and
Open in browser as an icon; then the Sources box on its own row; then the tabs and the freshness line. The whole panel
stays pinned at every scroll position, about 230 px on a 412 px phone (about 170 px at 1280), and `--toph` (the table heads' and anchors'
offset, `scroll-padding-top`) is its height. Inbox is the rightmost tab, an icon with its count at 900 px and narrower;
"My triage" reads "Triage" at 520 px and narrower, and its count is its total, with a dot for what is new since the
person last looked (the number in its tooltip). The tab row never shows a scrollbar; wider than the screen, Inbox
stays pinned at its right edge with a fade before it.

**The freshness line** says "Data for the trains:" ("Data:" at 1280 px and narrower), each of the tab's sources with
its age, and at its right end, fixed (the ages wrap to its left): the ⭐ pill (#1540, below), then a split **↻ Refresh**:
the tab's own sources, as its tooltip says, and **⋮**, a confirmation before **↻ Refresh all**. The Dispatcher's line
names the journal with its age, since its train card's per-car figures come from it. While a journal read runs, every
tab that shows journal figures says **reading the journal** with three dots that move (still under
`prefers-reduced-motion`), its tooltip the reason, the start and the seconds so far, and the train card's per-car
journal columns are drawn faint, their tooltip naming the read they are from; a read that ends with an error says
"journal read failed: …" in red. The conductor box folds to its one line ("Hide ▾" / "Show ▴"), remembered in this
browser. Until the first data lands the page shows no empty box and no zero count: "Loading the factory's data…", and a
thin line moving under the top, the lamp alone in sight; a server that does not answer turns it into "The Factory
Center's server does not answer: retrying…". A 502 or 503 from the hub closes the event stream for good, so the page
opens it again 3 seconds after it closes (#1690).

**The ⭐ pill** (#1540, Discussion #1440: never before a person has seen the page work, never on red, never while
private, never a nag) sits before **↻ Refresh**. Before a star it reads **⭐ Star on GitHub** ("⭐ Star" at 900 px and
narrower), a link that opens the system's repository on GitHub in a new tab, with no Hide. After a star it reads
**⭐ Starred**, quiet, with a ✕ **Hide** on hover that hides it for good in this browser: one key,
`rt-factory-center-star-hidden`, on the hub's one origin for every project it shows, not a project's own state (#1424).
It is hidden while the repository is private, while health has a red finding, and while the star could not be read.
**The read** is the server's (`node/star-source.mjs`, through `gh`, read-only): `gh api repos/omicron-soft/rational-trains`
for its `private` flag, then `gh api /user/starred/omicron-soft/rational-trains` (204 starred, 404 not). Its answer is
kept in one file, `~/.rational-trains/star.json`, which the plugin's train pane reads too (#1654): GitHub is read at most
once a day (an answer that could not be read, an hour later), again on **Refresh all**, and right after a press of the
pane's star button, the only place anything is starred
([Plugin UI](plugin-ui.md#7-the-star)); its answer is the record's `star`, `private`, `none`, `starred` or `unknown`
with its error (`core/star.mjs`'s `starView` and `starPill` turn it and health into the pill). The repository is the
system's own, never the product's, and the page never stars anything: the person stars it on GitHub or from the train
pane, and the pill says Starred at the next read. Tests: `ci/test/ops-star-1540.test.mjs` and
`ci/test/star-cache-1654.test.mjs`, under a temporary HOME. Tests start the server with a stand-in `gh` first on `PATH` (`ci/test/fixtures/no-gh`).

The header keeps its size: a person's own refresh is answered by a toast, automatic refreshes are quiet. The ride
check's verdict and marks are shown as the factory gives them: a telemetry rung off by choice comes as ⚪ (#1419), drawn
faint, and is no triage card.

### Closing a health finding (#2207)

A red or amber finding the owner has read can be closed, so a stale alarm stops teaching the operator to skip the
strip; it comes back on its own when it changes.

- **Close.** Each red finding on the strip, and each amber one behind "Show N warnings", has **Close**. It opens one
  line for a reason (optional, at most 200 characters, nothing hidden, no secret's shape), then **Close it**. The page
  posts `{ action: "close", id, reason }` to its server's `POST /finding`, which answers only its own `Origin`, takes the
  finding as the last health read gave it (an open red or amber one, else 409 with why), and puts one `finding-action`
  result file in the inbox through `train/say.mjs`'s `actOnFinding()`: a new action id, the finding's signal,
  severity and words, its occurrence (when the station first told it, `health-memory.json`), the receiving
  installation (the journal's stamp, `owner/name` or `owner/name@<install>`), the operator's profile id, the time. It
  kicks a tick, and the row reads "Close sent" until health is read again. A paused dispatcher's tick takes the
  inbox's finding actions alone, nothing else of it (`ingest.mjs`'s `ingestLine({ paused })`): a close starts no train,
  and the pause may be the very finding closed.
- **The station applies it.** The station (`quality/ingest-inbox.mjs`) leaves an action for another installation to
  that installation's station, as it leaves another repository's message, appends this one's row to `finding_actions`, then folds it into `closed-findings.json` in the deployment's state
  folder (`train/finding-closes.mjs`), then writes its ledger row and claims the file: a run stopped before the ledger takes the file again, its
  row the same one (its insert id) and its fold a no-op. The journal is the record; the file is its projection: per
  finding the newest action by its time, then its id, wins, so a replayed older close never undoes a later reopen, and
  a missing or broken file is rebuilt from the installation's rows first.
- **Health reads it.** The health tool reads the projection beside the health memory (`machineReads`): a closed
  finding leaves `findings`, so the strip and the red count (the hub's included), and stays in its signal's `checked`,
  which keeps `ok: false` and says `closed: <when>, <reason>` with the closed findings listed. A projection that cannot
  be read closes nothing. The quiet line says "No open errors" and names the signals closed and still failing (⊘ on
  hover), never among those that passed.
- **It comes back when it changes.** A close holds its finding's id, severity and occurrence. The finding shows again
  at once when its id changes, its severity rises (amber to red), the station saw it recover after the close (two
  passing reads, the health memory's `cleared`) or tells a new occurrence of the same id, or the close is 7 days old.
  The station still observes a closed finding, so the close itself and a signal not read are never a recovery; once a
  recovery is confirmed, or its severity rose, `tellHealth` puts a `retire` action, one per close, naming the close it
  ends (`ends`): it ends that close whenever it is folded, and never a newer close of the same finding, so a retirement
  told again on the next read cannot undo the owner's later close.
- **A usage window is one id.** The usage endpoint gives one window's reset with another millisecond on each read, so a
  usage finding's id carries the reset to the nearest 10 minutes, as the gate reads a reset moved (#2415). A close and a
  health memory written under the old millisecond ids are read under the window's one id: its newest action wins, its
  memory keeps the window's first occurrence, and such a close ends only on a recovery, a return after one, a rise or
  its 7 days.
- **Show closed.** "Show N closed" under the strip lists each closed finding with its severity, when it was closed, its
  reason, and **Reopen**, which posts `{ action: "reopen", id }` the same way: the finding shows and counts again.
- **Behind a proxy that refuses POST** (#2091), Close and Reopen are disabled and say why, as Send does.

### The upgrade screen (#2209)

The screen has two forms. Where a release is installed on this machine, it is one button for every deployment here and a
progress line for each (#2677, next). Where none is, it is the hop's own steps for this page's deployment ([below](#with-no-installed-release-the-hops-steps)).

#### One button for the machine (#2677)

The screen a person who writes no code updates from. From the top:

1. **The button.** **Update to `<v>`** starts [`rt upgrade --all`](updating.md#every-deployment-of-this-machine-2675) of that
   release; beside it, the deployments it updates and what each runs. `<v>` is the newest release this machine knows of: `rt check`'s
   record, this deployment's hop, the last run's release and what is installed, whichever is newest. Until it is installed the button
   reads **Fetch `<v>`**: it runs `bin/install.sh --release-only` for that release, which changes no deployment, and says why under
   the button when it could not. With nothing to move and nothing left waiting there is no button.
2. **A line for each deployment**, only once a run was started: Pull request → Checks → Merge → Activation → Finishing. The stage it
   stands at says its state, and what it waits for: `waiting for your merge` with the pull request's link, `waiting for train #N`.
   Under it, why, and what goes on from there. A failed stage has **Hand to a session** where one can start
   ([next](#hand-to-a-session-2678)).
3. **Finish update**: once the run has ended with this deployment updated (or nothing was left to run), and
   only while the checkout or the plugin is still behind. It is the catch-up described below.
4. **What is left for you**, only when there is something: an instruction, its command and **Copy**. A failed activation's own lines; a
   reviewed step of the hop that no run takes, which stays on the screen after the run too, since that is when it is due; each session
   behind, by its name and what it needs, as the catch-up lists them (`/mcp`, or its own checkout's merge of main first); and the hub,
   whose move would end this page's server, so its command is for a terminal.
5. **What's new in `<v>`**, a fold: the hop's few lines and the link to the full changelog. They are never among the steps.

| The record says ([its schema](updating.md#the-record)) | The line says |
|---|---|
| `queued` | `its turn comes next`, at the stage it goes on from |
| `running` | the stage, `running` |
| `waiting`, for `owner`, a merge | `waiting for your merge`, linked; merge, then press the button |
| `waiting`, for `owner`, anything else (a closed pull request) | `waiting for you`, why, and the command |
| `waiting`, for `run` | `waiting for train #N`, or what else runs; it goes on by itself where a person's run left it |
| `waiting`, for `other` | `waiting`, and what for |
| `failed` | the stage `failed`, why, the command and the log's path |
| `stopped` | the stage `stopped`, and `rt upgrade --deployment <name>`, which goes on |
| `updated` | every stage done, with the note where one was left. Hidden once a newer release is out |
| `move`, with `waiting`, `failed` or `stopped` | the same stages, and the move's own command, never the button |

**A move between a pin and a committed copy** ([`--pin`, `--unpin`](updating.md#back-to-a-committed-copy-2828)) is not the button's: `rt upgrade --all`
and the hub leave a begun one as it is. So its line names `rt upgrade --pin --deployment <name>` or `rt upgrade --unpin --deployment <name>` in every
state that a person goes on from: after the merge, once the run it waits for has ended, after a failure, and where it was cut short. A
command the record names besides it, such as the ones that drop a closed pull request's trial, comes first (#2857).

The five stages stand for the record's nine: `trial` and `pull-request` are Pull request; `node-link`, the journal's two and `catch-up`
are Finishing. The updater gives the pull request's number at its end, so a line that still runs has no link yet.

- **The run is not the page's.** The server starts it detached (`startUpgrade()`), with no limit on its time, and reads the record alone
  (`readUpgrade()`), so it goes on, and is read again, when the page's server or the hub restarts, as the run's own end makes them. A run
  the button starts is on record as a person's.
- **One run.** A second press is refused while a run is live, and between the press and the run's first record, which the server knows by
  the process it started (`all` in `upgrade-runs.json`). A start that ended with nothing on record says its last line under the button.
  While a run is live every other button's `POST` is refused too.
- **`GET /upgrade.json`** adds `machine`: `{ to, laid, own, deployments, run, start, failure, owed, sessions, offered }`, or `null` for the other form of the
  screen. It is null too where this page's deployment is not on the machine's schedule, since `rt upgrade --all` leaves it out.
  `owed` holds the steps of the hop the last run made, read by the run's `from` and `to`, since the copy is at that release by then.
  The page reads it every 5 seconds while a run is on its way. `core/upgrade.mjs`'s `screenOf` builds the screen.
- **The parts are read after the run.** A snapshot older than the run's end says nothing about what is behind: the server writes it
  again once a run has ended, and until then the screen says it is reading.

#### Hand to a session (#2678)

On a failed stage, and on no other, **Hand to a session** starts one Claude session that finishes that update
([what it may do, and how its repair is taken](updating.md#a-failed-stage-handed-to-a-session-2678)).

- **When it is drawn.** Only where a session could start now: the update kept its trial, `tmux` is here, a Claude account is signed in and
  trusts the checkout. `offered` names those deployments, asked of the session's own tool (`upgrade-session.mjs --check`) at most once a
  minute. Where none can start, the instruction and its command stand alone, as they do beside the button.
- **What the page sends.** `POST /upgrade` with `{"deployment": "<id>"}`, and nothing else. It is a field of its own, so a deployment named
  `all` is never read as the button for the whole machine. The id has to be one the record holds; the folder, the log, the command and the
  account are the record's and this machine's.
- **While it works** the line says `A session works on it since <time>` with the command that attaches to it, and the page reads on every 5
  seconds. The run the session starts moves the same line. **Update to `<v>`** leaves that deployment alone, and waits where no other is left.
- **When it ends** with the stage still failed, the line shows its last words, and the button is back.

#### With no installed release: the hop's steps

The hop an operator makes, `<installed> → <target>`, on one screen: what to do, what the system does itself, what is new
(#2204, part 1). It opens at `#upgrade`, the address the update notice of a failed activation links to (#2210), from
the header's hop link and from the `⚠ N behind` mark.

- **Its data is the hop, never a second reading of the changelog.** The page's server serves `GET /upgrade.json`:
  `{ hop, unread, catch_up, dir, commands, read_at, runs, running }`, where `hop` is `update-changes.mjs --hop --json --root <its product>`
  (#2208), and `unread` why it could not be read (no copy record, GitHub not answering). While this deployment's
  activation (`activation.json`'s `version`) has not reached the copy's release, the hop starts there (`--from`), as
  the #2210 notice's does; once the primary checkout holds the target, the copy's update is merged and no step. It asks GitHub,
  so the server reads it again at most every 10 minutes, after a step's run, or on **↻ Read again** (`?fresh=1`); the
  page reads it at its load and every 5 minutes, and every 5 seconds while a step's row reads `running…`: an answer that
  failed or timed out keeps the row and the poll, until one shows the step ended (`readAfter`, `pollsOn`, #2541). `core/upgrade.mjs`'s `upgradeOf` builds the screen from it, the
  snapshot's failed activation (`status.deployment.activation`, #2210) and the parts behind.
- **Three sections, in this order.**
  - **What you need to do**: first each ❌ line of a failed activation, `refused` with that line (a hop step whose command
    the line names takes its place, keeping its button); then the hop's own steps; then the parts behind that a person
    moves. A step the hub can run (the hop's `button`: the copy's update, the journal's tables and views) has **Run**;
    any other shows its command with Copy, or its words alone. Every row is an instruction (#2541): what to press or
    run, and when ("After the pull request merges, press Finish update"). Each says its state: `waiting`, `running…`, `done`, or
    `refused` with why.
  - **What the system does itself**: the hop's system steps (the activation, the update's settings and machine steps)
    and the parts the system moves (this page's server, the watchdog, the dispatcher where the hop does not say it).
  - **What's new**: the hop's few lines, a breaking one first and marked **Breaking:** (a breaking line no reviewed
    note classifies is here too, never a step, #2541), then "And N smaller changes" with the full changelog as a link. A `#N` there is
    the system's issue, linked on its source.
- **Every command a person copies runs from any folder** (#2417): `dir` is the primary checkout, and each command of
  the hop and of a failed activation is shown behind `cd <dir> &&`, the folder single-quoted where it holds a space or
  a quote; none is shown where the folder is not read. `commands` gives the parts' own, built on the server
  (`node/posts.mjs`): the checkout's `git -C <dir> pull --ff-only`, and the plugin's refresh (below). A hop step carries
  its words (`argv`) beside its copy text (`command`, `core/components.mjs`'s `copyText`), and nothing splits copy
  text into words.
- **Run.** The button posts `{ id }` alone to `POST /upgrade`, from the page's own address only (as `POST /say`). The
  server reads the hop, takes that id's step only where it has a button and its words (`argv`) are `node` or `bash` with plain
  words, and runs those words, never any from the request, in the primary checkout of its product
  (`primaryCheckout`), as its product (`RT_PRODUCT_ROOT` set to it, not to the dispatcher's worktree the hub serves),
  one step at a time, a journal step for 30 minutes at most (the update has its parts' own limits, #2677), its stdin closed: the update opens its pull request and leaves it for you
  to merge, so its step reads `waiting` with update.mjs's whole "What is left for you" block, the pull request's link
  in it. A journal step is refused, with why, while that checkout's system folder holds
  another release than the hop's target, whose schemas it would lay. The step's state is its run's, for that target:
  else `done`, or `refused`, with its command's last line. The runs live in the server while it runs: its restart reads them
  as `waiting` again, and the activation's own word stays the truth.
- **Shown only while something waits.** The header says `⬆ <installed> → <target>` beside the version mark (at 1280 px
  and narrower, where that line is hidden, beside the logo; at 520 px and narrower the Upgrade icon's dot alone, so the pinned top stays under its bound, and a stale usage reading gives up its bars there, never its age, #2677) while a newer
  release of the source is out, an activation waits or a part runs behind, and nothing when everything is current;
  then the screen says there is nothing to upgrade, or why the newest release could not be read.
- **The parts behind.** The `⚠ N behind` mark ([the Components line](#every-project-at-one-address-the-hub-1416)) links
  to the screen; its hover names each part it counts with what moves it (`core/components.mjs`'s `MOVES`): the primary
  checkout, `git pull --ff-only`; the dispatcher, its next tick with no train on its way; this page's server, the hub's
  restart or Restart on the strip; the hub, its service's own restart, or a restart by hand; the watchdog, the next
  activation; a session's status MCP, a reconnect (`/mcp`, then `plugin:rational-trains:trains`, Reconnect), its
  sessions listed by the catch-up below; the plugin, its refresh in every scope and account it is installed in
  (`node <this copy>/lib/plugin-refresh.mjs --refresh --root <dir>`, with `--to <origin/main's release>` where the
  product pins none: `lib/plugin-refresh.mjs`'s `refreshPlan`, the catch-up's own). A part not read says why instead. The
  strip of a status MCP behind links to this screen (#2211).
- **One way to bring this machine up to date** (#2211). `node <system>/train/catch-up.mjs [--dry-run] [--repo DIR]`
  does in order what the tick does not, each step saying what it did or why not: the primary checkout, fast-forward
  only, with the session hook's own checks (`lib/session-hook.mjs`'s `moveCheckout`: on main, not diverged, nothing
  tracked changed, not in use by `RT_PRIMARY_BUSY_COMMAND`, a target carrying the controller activated by this
  deployment), whether or not the hook's `RT_PRIMARY_FOLLOWS_MAIN` is on; then this project's Factory Center, ended by
  the hub (`POST /d/<id>/restart`) so its next page load starts the moved copy; then the plugin, by the refresh plan
  the screen shows, at the moved checkout's pin, else at `origin/main`'s release, in every scope and account it is
  installed in (#2417; a dry run only checks); then the open sessions whose status MCP
  runs other code than the copy on `origin/main`, each by its name, its transcript's last `/rename` title, where it
  has one, never stopped or restarted, with what it needs by the checkout its server runs in (read
  from the process's folder): a reconnect, which loads that checkout's copy; where that checkout holds another
  release, that a reconnect loads that one until the checkout merges main; a new session where its server never said
  its version. A refused move stops it before the restart, exit 1; `--dry-run` fetches, moves, restarts and removes
  nothing and says what it would do; `--to <release>` says last, with exit 3, that `origin/main` does not hold that
  release yet (its update not merged). After this project's Factory Center, the hub itself, by who launched it
  (#2217): a supervised hub is restarted through its service (`systemctl --user restart`, `launchctl kickstart -k`), or
  by its own restart on new code where `/hub.json` names none, and counts only once it serves on its port, lists its
  checkouts and reports its checkout's version and code (`servedHub`, 60 s); a supervised one that another folder
  supplies now (#2676, "Where it runs from" above), and one a hand-made unit runs, is moved by the hub's install
  (`machine.mjs --hub`'s `hubStep`, under the activation lock), a hand-made unit with that exact unit passed in, never to an
  older release than the hub's; a detached one is handed over to the installed release, or where none is installed to
  the newer of this copy and that dispatcher's worktree, and checked to report its code;
  one whose launch is not read is left running, said. A newer hub is never replaced, and a copy no deployment here runs
  yet is said to be one: the hub moves to it once one does. Under the page, a step that would end the page's server
  says to run the catch-up from a terminal. The screen offers it under
  what you need to do as one button, **Finish update**, whose row says this page restarts (#2541), with its command (`cd <dir> && node <this
  copy>/train/catch-up.mjs --to <target>`, the button's own words) and Copy beside it, after
  the hop's steps while a release is out or while the checkout, this page's server or a session's MCP is behind, where
  it stands for the checkout's own row. `GET /upgrade.json` carries it as `catch_up`; its button runs this server's
  own copy of `catch-up.mjs` in the primary checkout, never the primary's, with `--to <target>`, and `--in-page` under
  a hub, which then restarts this server once the step ends rather than under it. That copy runs as its own product
  (`RT_PRODUCT_ROOT` the server's checkout, a dispatcher's linked worktree under a hub), so it loads wherever the
  primary checkout is (#2399). Its row shows the catch-up's whole
  account, every session line, and reads `waiting` on its exit 3. It runs with no outer time limit, since it runs the
  plugin's refresh, which no kill may cut between its removal and its restore (#2417). Once it ends, the server writes the snapshot again
  (`train/snapshot.mjs --now`) before it reads as free, so the page reads every part again and each part it moved turns
  green with no reload (#2417). Each step's result is kept in the deployment's state
  folder (`upgrade-runs.json`), so the restart a step causes keeps its row; one a restart cut short reads `refused`
  with that reason, never `running` (#2399). A hop step a button runs while the primary checkout
  holds another release says to bring it there first by this button.
- **Behind a proxy** (#2091, #2211): `POST /upgrade` is one of the actions the page probes (`can-post?action=upgrade`,
  from the page's own address only, as Say and Close); refused, its buttons are disabled and the header's line names
  it.

## Tests

`ci/test/ops-core.test.mjs`, on a small made-up record in the MCP's shapes (`ci/test/fixtures/ops/raw.json`): every
test of the local app as it stood at the move, and the server started in a product that holds its own copy.
`ci/test/ops-hub.test.mjs` starts the hub with one stand-in project's settings exported, beside two more on a
non-GitHub origin (one without the Factory Center), and opens each through it (#1416); it checks each project's
counts against its files and its page's health strip, the hub started on a port another hub, a Factory Center of its
own or another program holds, and the browser's state kept apart, moved and imported on a stand-in storage (#1424).
`ci/test/hub-address-1643.test.mjs` starts hubs on free ports in a made-up home: the address file a started hub leaves,
a stopped one removes and a killed one leaves for the reader to read as null, a second hub refused on a busy port or
started beside leaving the first its file, and the link's states on a stand-in hub (#1643).
`ci/test/hub-viewer-2871.test.mjs` asks a hub on a made-up home for `/viewer.json`: a running train, a wait and a release
ready; a missing, broken, older and unknown snapshot beside a whole one; no server started; its keys against the
example on this page, with nothing private in it; and another Host refused (#2871).
`ci/test/hub-restart-1862.test.mjs` serves three stand-in copies through the hub, updates them under their servers, and
checks the restart: never for a copy that matches, held by a request in flight or a busy server, never by an open
event stream, its one log line, and the next load on the new code; the real server's `/code.json` against its copy;
and the handover from a stand-in old hub started with a relative and an absolute `--product` (#1862).
`ci/test/components-1865.test.mjs` holds the Components line: the mark and its lines, a product on another release
judged by its system folders, a component not applicable apart from one whose read fails (the plugin through its
adapter, with no Claude Code and with a manifest missing), the same mark in the snapshot's line, `tw` and the pane, the
strip once per pair of versions, and the restart of one project's server through a hub serving two (#1865).
`ci/test/upgrade-screen.test.mjs` starts the server in a product whose copy is behind a stand-in source and checks
`GET /upgrade.json` against `update-changes.mjs --hop --json`, a step's Run through `POST /upgrade`, the screen's
sections, buttons and Copy, and when it shows (#2209); the catch-up's button runs the server's own copy and says its
refusal (#2211). `ci/test/catch-up.test.mjs` runs `catch-up.mjs` on stand-in repositories: a clean checkout moved, a
dirty, off-main, diverged, busy or unactivated one refused before any restart, the hub's restart and its refusals,
the sessions behind, and `--dry-run` changing nothing (#2211). `ci/test/catch-up-closeout-2399.test.mjs` runs the
button from a server serving a linked worktree, a step's result across the server's restart and its `busy` while it
runs, and the hub guard against a real running hub with an older copy's helper (#2399).
`ci/test/upgrade-commands-2417.test.mjs` pastes every command the screen copies in another folder, against a checkout
whose path holds a space and a quote, and runs a button there; runs the plugin's shown refresh over two accounts and
three scopes, pinned and unpinned, and through a folder's marketplace; runs the catch-up's plugin step by the same plan
and names the sessions behind; and checks the parts read again once the catch-up ends (#2417).
`ci/test/upgrade-words-2541.test.mjs` holds the screen over 0.8.7 to what is left to press, every row to an
instruction, the poll to a running row, `update.mjs`'s summary to the same notes, and a system release to a note for
each breaking line (#2541).
`ci/test/upgrade-one-button-2677.test.mjs` starts the machine's update from a real server, presses twice, kills the server's whole
process group and reads the run again from a new one; it draws every state of the record, the button before and after the fetch,
and when **Finish update** and each instruction show (#2677).
`ci/test/upgrade-session-2678.test.mjs` hands a failed stage over with a stand-in `tmux` and Claude: the permission rules as the command is
given them, against what they have to refuse and allow; an id the record does not hold; one session for two presses; the button for a failed
stage alone, and not without a trial, `tmux` or a login; and the session's end through its own hook. `ci/test/update-repair-2678.test.mjs`
runs the updater over a push that failed, the session's start in the trial it kept, and a repair on to its merge, and every repair it must
not take (#2678).

### The layout check (`ci/ops-layout.mjs`, #1261)

The unit lanes have no browser, so the page's own tests stay DOM-free and its layout is checked in Chromium by the
close-out's sweep: `ci/cloud-sweep.sh --factory`, which is also what the sweep runs where `RT_QA_DIR=none`, so the
factory's own close-out runs it with no app, no QA folder, no accounts and no dev Supabase. Its build step builds
nothing; its sweep step (`ci/sweep-run.sh factory`, in the Playwright image) serves the page on the
same fixture under the hub's `/d/example/` with a list of three projects and 21 days of cloud tests, every tab at
1440, 1280, 1024 and 390 px wide, the upgrade screen with them after a run that left a deployment in each state
(`ci/test/fixtures/ops/upgrade.json`, #2677) (and the top alone at 412 px), and holds these rules, the switcher drawn and its open
list inside the page (#1424):

- no chart card wider inside than itself, none past its grid, the cards of one row one width;
- a table's head above its first row (a head that sticks inside a scrolling frame sticks to the frame's top);
- the x axes of one row of charts level;
- the header's boxes as wide after **↻ Refresh** as before it;
- at 1280 px and narrower and at 412 px (#1537), scrolled down, the **whole** small panel pinned, its header, tabs
  and freshness line in it, at most 260 px tall; a scroll up changes nothing; `--toph` its height both ways;
- the tab row and the triage board's lane tabs show no scrollbar;
- on the Dispatcher, with a journal read pushed as under way (#1537): "reading the journal" in its line, its dots
  moving and still under `prefers-reduced-motion`, the train card's journal columns faint; with the read done, none
  of it;
- with its server down before the first data, the lamp in sight, the line saying the server does not answer, and
  the event stream, closed by a 503, asked for again (#1690);
- nothing wider than the screen, on every tab at every width (#1541): the page no wider than the window, the chart
  grids shrinking to it (`minmax(min(100%, 260px), 1fr)`, `420px` for the model charts), the triage lanes' row
  wrapping rather than scrolling, a `.tableWrap` (a table that cannot fit, scrolling in its own frame, a thin scrollbar
  in the theme's colours) never past its card;
- at 390 px on Telemetry, scrolled into a table that scrolls sideways, a see-through copy of its head row
  (`#stickHead`: fixed under `--toph`, `aria-hidden`, no pointer events, the panel at 70% with no blur) hangs under the
  pinned top, its cells' left edges on the table's as the frame scrolls sideways; at the page's top it is gone, and so
  on another tab. A `.tableWrap` is its head's scroll box whether it scrolls sideways or not, so a table that fits
  its frame gets the copy too (measured at 1440 px, #1690), and a table in another's frame (measured at 390 px, an
  opened train's Findings, #1690) gets its own head, never the outer table's: the innermost frame passing under the top wins;
- at 390 and 1440 px on Telemetry, the labels under a chart's bars whole: when the widest is wider than a bar, every
  k-th shows (k the fewest bars a label needs, 6 px apart, its width its text's by a `Range`), counted from the newest,
  which always shows; the others hidden, their date in the bar's tooltip; a shown label centred under its bar, never
  cut, never touching another, never past its card. The page runs it after each Telemetry redraw and on every resize of
  a label row (a tab shown, the window, the grid's columns);
- at 390 px, the train card's reviews table inside its card, its last head "per real" (on a card under 560 px, the
  reviewer's model in the row's tooltip only; "per real finding" on a wider card, its meaning in the head's tooltip).

It then puts back each bug, by its own CSS or in the page's text (a chart card grown to its one-line label, a sticky
table head 192 px down inside a scrolling frame, #1421's peek, the header gone on a scroll down, a global
`scrollbar-width: thin`, the Dispatcher's line without the journal; #1541's chart grid at its 420 px minimum on a
phone, the triage lanes in one row that scrolls, #2677's stages in one row that never wraps, the ellipsis on every label under a bar, a wide table's head without
its copy, the reviews table's long head on a narrow card), and a run that passes any fails: the check
proves itself on every run. Its `findings.json` is a sweep's, so the launcher's verdict line, report link and journal row are the sweep's;
a fault fails the step and the launcher exits 1. By hand, with a `playwright` package and its Chromium:
`node ci/ops-layout.mjs --out <dir> --playwright <the folder playwright is installed in>`. The fixture lives under
`ci/test/`, which a product's copy does not carry, so the check runs from the system's own repository.
