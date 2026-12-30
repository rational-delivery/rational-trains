# The plugin in Claude Desktop: status line, band, train pane

> **Status:** built · **Issue:** #1637

The owner's design, settled live in Claude Desktop on 2026-11-24 with the spike mod `rt-ui-spike` on mock data (#1637, after
the Linux acceptance of v0.7.37, #1096, where the old panes read as "unreadable, unclear and badly delayed"). Where this page
and the spike's Russian report ([`plugin-ui/spike-report-ru.md`](plugin-ui/spike-report-ru.md)) differ, **this page holds**:
the report kept earlier, rejected variants beside the final ones.

**The reference for the look** is the mod [`plugin-ui/rt-ui-spike/hooks/register.tsx`](plugin-ui/rt-ui-spike/hooks/register.tsx)
and the screenshots in [`plugin-ui/screenshots/`](plugin-ui/screenshots/). The mod is TSX on mock data: it shows the layout and
the behaviour, and it is **not code to copy**. The plugin's hooks are `.mjs` and call the surface's elements as functions
(`E.Box({...})`, as `hooks/train-pane.mjs` does), and `$` may be passed only to functions declared at the top level of a file
(`claude plugin validate` refuses anything else).

## Three layers

1. **The status line** under the prompt (`$.ui.status`): where the trains are, in every session.
2. **The band** above the prompt (`ui.render` `AbovePrompt`): this product's train, what waits for the person, and the ways in.
3. **The train pane** beside the chat (`$.ui.open`, `ui.render` `Pane`): one train in detail, a slice of the Factory Center.

The full **Factory Center** in the browser is one link away from the band and the pane.

Everything lives in the **product's sessions**. Remote Control does not carry a hooks module's status line, band or pane into
the conductor's session opened in Desktop (they draw in the CLI's terminal inside tmux), so no part of this design is planned
for the conductor's session; there the skill `/rational-trains:factory` gives the link. The band is drawn only while the
folder's product has a train formed, riding, or arrived with manual steps open, and disappears once it has none; the idle
pane says both in its tip (#2012).

## What Desktop gives a plugin (checked on Claude Desktop for Windows, CLI 2.1.321)

| Place | API | What it does |
|---|---|---|
| Status line under the prompt | `$.ui.status(text)` | Plain text, no colour, no click. About 33 characters show, shared with the model, effort and mode labels. Desktop shows its own hover card **only when the text is cut**, and it joins line breaks into one paragraph |
| Its prefix | Desktop | The plugin's name in grey, always (`rational-trains`); no icon. A plugin cannot change it |
| Band above the prompt | `ui.render` `AbovePrompt` | Any tree: `Text`, badges, `Button` with `hotkey`, `Link`, `Svg`. Desktop adds its own collapse button |
| Pane beside the chat | `$.ui.open` + `ui.render` `Pane` | `Text` sizes and weights, `Box` with background and border, `Code` (with Desktop's own copy icon), `Svg` with `isInteractive` (hover, CSS and SMIL animation, `<title>` tooltips) |
| A card in the chat | `$.ui.place` + `ui.render` `Placed` | A row in the conversation with buttons and links |
| Toasts | `$.ui.toast` | A few seconds, top right, text only, no buttons |
| `SessionMode`, `PromptHint` | `ui.render` | **Not drawn by Desktop**: not used |

Traps found in the spike:
- An interactive `Svg` without explicit `width` and `height` is drawn 150 px tall: always set both.
- A `hover` reveal inside the pane pushes the rows below it and jams the scroll wheel: **no hover reveal in the pane**.
- After the computer sleeps, the session's process may be restarted: nothing shows until the plugin draws again, and a pane
  that is open but not on screen is `isPlaced: false` and skips its ticks (the mod counted `unplaced 5` after a wake).

## 1. The status line

**Every session, every deployment of the machine, one at a time.** With several deployments the line turns every few seconds,
each with its name first; anything that waits for the person holds the line and stops the turning. The line fits whole:
there is no tail for the hover card.

**The format**: kind, number, version, then a bar of **always six cells**, then one short phrase. No train name (a long name
would cut the bar), no word `cars`, no car numbers (a car's issue number reads as "of 16").

```
🚅 #16 v0.1.3 ▰▰▰▱▱▱ 12/16             riding: cars merged of all
🚅 #16 v0.1.3 ▰▰▰▰▱▱ review            the close-out: the stage's name
🚅 #16 ▰⏥▱▱▱▱ ❌ FAIL #15               a failure (⏳ WAIT #15: the gate waits)
🚅 #16 ▰⏥▱▱▱▱ ❌ #14                    a car a refusal or a block stopped
🚅 #22 ⏥▱▱▱▱▱ 👉 your go               waits for the person
🚅 #16 ▰▰▰▰▰⏥ 🔨 3 · ⛔ #22             arrived, manual steps that hold the next train
🚅 #16 ▰▰▰▰▰▰ 🔨 3 manual              arrived, manual steps that hold nothing
acme 🚅 #2341 ▰▰▰▰▱▱ review            several deployments: the name first
RT 🚅 #16 ▰▱▱▱▱▱ 7/16                  a long name: its initials
RD 🛒 ▰⏥▱▱▱▱ ❌ FAIL #12346             a long number too: the train's number goes, the failed car's stays
⚠ 🚅 #16 v0.1.3 ▰▱▱▱▱▱ 7/16            older than two ticks, a failed journal read or an old copy's: never blinks or holds
```

**The budget** (#1644): Desktop shows about 34 characters after `rt-ui-spike`'s 11 (the ruler, screenshot 09);
`rational-trains` is 4 longer, so a line is at most **30**, an emoji counting 2. Each deployment's line is the first of
these that fits: the whole line; without the version; with the name's initials (`Rational Trains` RT, three at most; one
word over 6 is cut); with the short phrase (`❌ FAIL #15`, `👉 your go`, `🔨 3 · ⛔ #22`, `🔨 3`); without the train's
number; past all of them, cut with `…`. The attention icon and its phrase are dropped last. What a variant leaves out is in
the band and the pane. The owner's check in Desktop says whether 30 clips.

**Which train**: in each deployment the riding train, else one that waits for its go, else the newest arrived with manual
steps open; the rest are the next car's idle states. **What holds the line**: 👉 and ❌ (a riding train's conductor at a
question, `👉 conductor at a question`, first, as it holds every car, and the band's badge reads WAITS FOR YOU, #1857; a
failed gate whose car is still
open, a car that `status.waiting` says was refused or blocked, which comes before a gate's WAIT), which need the person
now, and never from a reading too old to be live; a
manual tail can stay open for days and would stop the turning for good, so it turns. **The read**:
`train/watch/trains-line.mjs --json --folder <the session's folder>`, once a minute, gives each deployment's line and its
blinking twin; the hooks module turns them every 5 s and blinks each second from that read, with no process between reads.

**In a product's folder its own line comes first** (#2012): where the session's folder is a product's checkout whose
snapshot is on the machine (the band's rule: its `productName` among the snapshot's names), the line is that product's
alone, unnamed, and the other deployments' lines that hold (👉, ❌) are one mark with their count at its end,
`🚅 #16 ▰▰▰▱▱▱ 12/16 +1 👉`; the product's line takes the ladder of variants within what the mark leaves of the 30. It is
one row, so nothing turns and another deployment's go never takes the line; with nothing of its own to say it is
`🚅 +1 👉`, with nothing anywhere no line. Outside any product's folder, or with no folder, the line is every deployment's,
as above (`linesAt` in `train/watch/trains-line.mjs`; the test `ci/test/pane-next-step-2012.test.mjs` draws it over ticks).

**The six cells** (4 + 2):
- cells 1–4 are the cars: the go boxes give none; the first cell fills once one car has merged, then
  `max(1, floor(merged / cars × 4))`, all four once every car has merged (a car closed by hand counts, as `tw` counts it);
- cell 5 is the checks, the review and the triage, filled once all three are done; cell 6 the release, the stats, the
  retrospective and the arrival, filled once the train has arrived;
- the bar is never rounded up to full: while anything is undone, at most 5 of 6.

**Where the train stands is one mark, `⏥`**, in the cell it stopped at; the icon and the words beside the bar say what
happened (👉 waits for you, ❌ a failure, ⏳ a window, 🔨 manual steps, ⛔ a block). If `⏥` draws badly in a platform's font,
the fallback is no mark, only `▰▱` and the icon. **Linux takes the fallback** (#1854): DejaVu and Noto draw `⏥` as the
same hollow parallelogram as `▱`, so there `🚅 #22 ⏥▱▱▱▱▱ 👉 your go` reads `🚅 #22 ▱▱▱▱▱▱ 👉 your go`; the band's
READY · BLOCKED badge comes from the train's state, not from the mark.

**The active cell blinks softly** (`▰ ↔ ▱` once a second) only while the train rides; a train that stands never blinks:
"blinks: working; stands with a mark: needs you".

**Kinds** and their icons come from `train/ops/core/base.mjs`: 🚅 standard, 🛒 cart, 🚑💉 ambulance.

**Manual steps are not "riding"**: a train that reached its manual steps has arrived (badge ARRIVED, not RUNNING).

### When no train rides

The line says the first of the signal's conditions (`train/signal.mjs`: `idle`, `green`, `red`, `ambulance`) that does not
hold; the rest are in the Factory Center. It reads the signal from the snapshot, never by running it (#1645): the
dispatcher's tick hands the signal's line to the builder, which keeps it as `status.signal`, its outcome, its candidate,
its first unmet condition with the issue or the window it names, the last tick and the schedule's next
([the contract](status-source.md#the-contract)). The lines below are as the budget draws them, from the builder's own
snapshots (`ci/test/snapshot-signal-1645.test.mjs`).

| State | Line |
|---|---|
| Formed, go boxes unticked | `🚅 #22 ⏥▱▱▱▱▱ 👉 your go` (it holds the line) |
| Ready, green | `🚅 #22 ▱▱▱▱▱▱ starts ~20:24` (the next tick) |
| Ready, red: the window | `🚅 #22 ⏥▱▱▱▱▱ ⏳ window 22:10` (its reset, from the gate's cache; on another day `⏳ window Mon 09:00`, past six days `⏳ window 19 Nov` (#1821); `⏳ window` when the gate asked another account) |
| Ready, red: a manual step holds it | `🚅 #22 ⏥▱▱▱▱▱ 🔨 #16 blocks` (the train whose tail holds it); a migration with no ledger row, `🔨 migrations` |
| Ready, red: an open `blocks-trains` | `🚅 #22 ⏥▱▱▱▱▱ ⛔ #31 blocks` |
| Ready, red: a dependency | `🚅 #22 ⏥▱▱▱▱▱ ⛔ waits for #40` |
| Ready, red: the train ahead | `🚅 #22 ⏥▱▱▱▱▱ ⏳ after #16` |
| Ready, the signal not read | `🚅 #22 ⏥▱▱▱▱▱ ❔ signal unread`: no reading, one the last tick did not take (a pause), one of another train, or a condition whose evidence could not be read; never green |
| The dispatcher does not tick (health) | `⚠ dispatcher silent 18:24`: two scheduled ticks missed, before any train but a riding one, never a hold; in `auto` only while a train waits, is ready or arrived less than a day ago |
| Nothing rides and nothing waits | no line (see the setting) |

**Which state**, when no train rides: a silent dispatcher, then a train that waits for its go, then the newest arrived with
manual steps open (as above), then the ready train the signal named, then the idle line.

**The setting** (the plugin's, machine-wide, `ui-settings.json` in the state root, `~/.rational-trains/`, read and written by
`train/watch/ui-settings.mjs`, which imports no `lib/settings.mjs`, #766; `node train/watch/ui-settings.mjs --status-line
always` sets it). A file that does not read, or a value it does not know, is `auto`:
- `auto`, the default: a line only when something rides, waits for the person, holds a train, or a train arrived less than a
  day ago; otherwise none at all (`$.ui.status(undefined)`). Someone who stopped using trains is never nagged;
- `always`: idle too, `🚅 idle · last #16 v0.1.3`;
- `off`: no line at all, a riding train's neither.

A machine with no deployment shows no line; `hooks/rt-setup-hint.mjs` already gives the install hint.

**In every session** means the plugin enabled at user scope (today it is installed at project scope). The owner decides it
when testing the release; this train does not change the install's scope.

## 2. The band above the prompt

Only in a session opened in the product's folder, and only while that product has a train (formed, riding, or arrived with
manual steps open): with none, the band disappears, and the idle pane's tip says so (#2012). **Always one row**; long text is cut with `…`, never wrapped. Reference: screenshots 12, 15, 16, 26, 27.

Left to right:
- the state badge: RUNNING, WAITS FOR YOU, READY · BLOCKED, GATE FAIL, ARRIVED, …;
- `🚅 #16 Analysers On`, then ` · v0.1.3`, then grey: `7/16` while cars ride, the stage on the close-out, `3 manual` once
  arrived with manual steps;
- marks, only when there is something to say, each with a real tooltip (an interactive `Svg` with `<title>`, explicit size):
  `👉` waits for you, `🔨` manual steps, `⛔` holds the next train, `⏳` waits for a window;
- a tooltip on the train's name with its numbers: the repository, lead time, cars merged (a car closed by hand is not merged), review findings (`?` while a review's real or false count is not known yet, never a zero: #1821), tests, cost.

On the right: **Details** (hotkey `P`) opens the train pane; **Factory Center ↗** opens the project's page.

No progress bar in the band (the status line has it), no repository name, no "no manual steps", no terminal button. Rejected
in the spike: a two-row band (11), a `Trains ▾` menu (04, 05), icon buttons with hover labels (06), an `ⓘ` mark.

**How it is built** (#1646): `hooks/train-band.mjs`, registered from `hooks/trains-status.mjs`, reads
`train/watch/trains-line.mjs --band <the session's folder>` beside the status line's minute read: the same state as the
line, so only 👉 and ❌ need the person and a stale reading never reads green (its badge greys, `⚠ old reading` leads the
grey part), and no band for a silent dispatcher or the idle line, which are the status line's. The product is the one
whose snapshot's names (`system_name`, `deployment`, the repository) hold the folder's `productName`. The link is
`train/ops/hub-address.mjs --deployment <its key>` (#1643), drawn on `localhost`: Desktop makes a link only of `https:`
or `http://localhost` and draws the hub's `127.0.0.1` as plain text. `unknown-project` and `unavailable` show their
reason; `no-hub` the **Start Factory Center** button, which runs `hub-address.mjs --start <the checkout>` (the hub,
detached, its log `factory-hub.log` in the state root) and reads the link again 3 s later. `--start` waits up to 20 s for the
hub's listening line or its exit: a hub that exits (port 8787 held, #1731) is said beside the button with its log's
last line, and no link is read. In a terminal the marks are
plain glyphs, since the terminal's `Svg` draws nothing. **Details** opens the `trains-dispatcher` pane, which "3. The
train pane" rewrites. Render tests: `cloud-reviewer/test/plugin-ui/train-band.test.ts`.

## 3. The train pane

Rewritten from scratch in place of `hooks/ops-pane.mjs`'s Dispatcher, on the same data (`train/ops/core`). Reference:
screenshots 07, 08, 13, 20, 23, 24, 25, 28. **No table aligned with spaces, no `?` for a stage without data, no hover reveal.**

Top to bottom:

1. **The title**: `🚅 #16 Analysers On` with the state badge; under it the version and the roles. A draft or ready train
   says its **next step** under them (#2012), with the train's link: `👉 Next for #22: your go, tick its go boxes (1 of 3
   ticked)`; once the go is given, the signal's reading of it, `⏳ Next for #22: the signal's first red, 6: … (until 14:10)`,
   `🟢 … it starts at the next tick, ~12:24`, or `❔ … signal unread: …`. With no riding or arrived train, the other
   trains' open manual steps follow, a line each with its issue's link, `🔨 #9102 · **9112:7.1** Device check … · #9112 ↗`.
2. **The stage ribbon**, an interactive `Svg`: a segment per step, grouped by stage, a `<title>` per stage, the current one
   pulsing; labels hidden in a narrow column. Under it `56% · 9 of 16 steps · now: release · quiet 2 min`. A running
   train with a hold that explains its quiet reads `waits for your go` (a `release_go` wait) or `waits for you` there,
   never `stalled`, and its badge reads WAITS FOR YOU beside the "Waits for you" card that names the digest, the stop
   and what to tick (#1875). A close-out's open numbered boxes are the conductor's to tick and never such a hold; only
   a journal step the owner clears is (#1949). A train no dispatcher started (`roles` null) adds `run by hand: no conductor window; its
   heartbeat is the liveness signal` in grey.
3. **The links**: Factory Center ↗, the train's issue ↗, Train Guard ↗. Above the cars, so they never move as cards come and go.
4. **The star** (see "The star"), centred, above the terminal block.
5. **The terminal block**, framed: "Watch the conductor in a terminal", the attach command in a `Code` element (Desktop draws
   its own copy icon), and "leave with Ctrl+b, then d · or run: tw" (`tw` takes no train number: it opens every deployment's train-watch).
6. **Waits for you**, framed, only when there is something to do.
7. **The cars flow upward**, from the queue at the bottom through the cards to the merged table at the top:
   1. the summary `Cars 10/16 merged · 3 riding · 3 waiting` and the **train** `Svg`: a segment per car, coloured by state,
      the riding ones pulsing, a `<title>` with number, title and lane;
   2. **Merged**, a purple table, always open, the first merged on top. Its summary
      `Merged (16) · 4 with real findings · $21.40 at API prices`. Columns always: **car** (a link to its issue), **real P1/P2**
      (only those; P1 red, P2 yellow; a backlog link beside it, `1 P2 → #31`), **rnd** (review rounds, `2 ⚠` from two),
      **API $** (the car's API price of development plus review, nothing else). From 56 columns wide: **PR**; from 72:
      **lines** and **RG l/h**. Numeric columns are fixed-width blocks that never shrink; the title is cut with `…` by the
      code to the pane's width (`wrap="truncate-end"` alone let a long title push the cost out). Narrow: car and cost only;
   3. **cards of the riding and failed cars** only (no more than the lanes), the just-merged (MERGED) above those in work
      (WORKING). A card: the badge, the number with its title, `lane · model · ~lines`, and the **car's road**
      `build ● tests ● 12/12 Sonnet ◐ Codex ○ gate ○` (`○` waits, `◐` runs, `●` done, `✗` failed; no merge step: after the gate
      the badge turns MERGED), and under it `files read 4/5 · tests 12/12 passed · cost $0.18`, from the journal
      (`car_events`, `test_runs`, `review_runs`). Every line of a card always shows;
   4. **Next**, one row per queued car, the next to be taken on top;
   5. right-aligned: "Every other figure and the charts: Factory Center ↗".
   A car's number is always a link to its issue.
8. **Health**, two lines, always shown: `✓ all quiet · checked …` and `➖ not this deployment's: …` (never "not read" for a
   check that does not apply here). Amber and info findings add a line of their counts, `🟠 2 amber, 1 info: the Factory
   Center's Inbox lists them`, and the first line then reads `no red · checked …`: "all quiet" is said only with no
   finding at all (#1812).
9. **A new version**, when there is one (see "A new version").
10. **Notifications**: `🔔 Notifications: important / all / off`, always shown (`🔕` when off).
11. **Freshness**: `read 01:13:49 · 3 s ago`; past 90 s a warning, `⚠ stale: last read 01:10:02, 4 min ago`.
12. **The versions line**, as `tw` prints it (`rt-version.mjs`): `RT 0.7.37 · main 0.1.2.0 @4e2a6d3 · dispatcher 0.1.2.0 ✓ · 🚅 #16 0.1.3`.

**How it is built** (#1647, items 1–3, 5, 6, 8, 11 and 12): `hooks/train-pane.mjs` draws the tree from the core's views
(`allViews`), read by the pane's own ticks (#1649, below), and opens for `/trains-dispatcher` and the band's **Details**. The train is the running one, else the next formed, else the newest
by number of every arrived and closed one (#1856: a closed train reads CLOSED and `#N closed · nothing rides`, never an
older arrived one under its name; a train the status drops on its close is read again at the next tick); none is the idle
head. **The next step** (#2012) reads the core's `line.signal.reading`, the snapshot's `status.signal` as the last tick
read it (candidate, outcome, first unmet condition, the reading's and the tick's moments), by the status line's rule: a
condition is named only from a red whose candidate is the train shown and whose reading is the last tick's; anything else
says `signal unread` and why (no tick yet, a tick that did not read it, another train's reading, a condition it could not
read, a dispatcher silent past the reading's `silent_after`, as the status line says it first), never green, and never
green from an old reading either. The go comes first, from the train's go boxes. The other trains' open manual steps are the core's
`line.manual` (each train's `manual.open`, the oldest train first; a step's link is its id's issue), drawn in the head of
a draft, ready or closed train or of none, and then left out of "Waits for you", so a step is said once. The head is
IDLE only with no train and no open step; it then adds the tip: the band shows only while the product has a train
formed, riding, or arrived with manual steps open, and the band, the pane and the status line live in the product's
sessions, not the conductor's, which Remote Control does not carry. A train's findings already read stay read when a later read of them fails, and a car merged after that read says
`not read yet`. The badge is the band's word for the state: ARRIVED, CAR STOPPED (a car's hand-back refused
or blocked), GATE FAIL (the newest gate run a STOP whose car is still open, the core's `gate.open`), RUNNING, WAITS FOR YOU
(go boxes unticked), DRAFT, READY · BLOCKED (go given, but a tail holds it or the train ahead has not arrived; never an Ambulance, which starts past both, #1812),
READY; MANUAL STEPS with no train but another train's open manual step (#2012); UNREAD while the status has not read (#2010, "The light reading" below). The ribbon's `Svg` is 40 px tall with stage labels from 56 columns, 12 px without below;
a stage's `<title>` counts its done steps and says `some not read` for a dot the snapshot could not count, never `?`; a
surface without `Svg` (the terminal's draws an empty box) gets the stages as words. The links come from
`train/ops/train-links.mjs` (the product-scoped adapter, run once per train from the session's folder): the train's issue,
Train Guard's address as GitHub gives it (`gh project view`, an organisation's board and a person's differ), the attach
command (`train/arrival.mjs` `attachLine`) and the deployment's hub key; the core builds no tracker address. A way the
adapter cannot give says why in its place (`no board: RT_BOARD_NUMBER is none or unset`), never a dead link. The Factory
Center link is the band's hub reading, shared (`hooks/ui-kit.mjs`), and the open pane reads it once a minute too, so an idle
pane with no band links the hub, and never one that has stopped. The
terminal block shows for a running train only: before the go and after the arrival no conductor runs to attach to. "Waits for
you" lists every train's items of the core's `triage` but the to-do list's and a gate's WAIT, which lifts by itself, the
go said once. Freshness is redrawn every 5 s while the pane is open; a fresh answer of the status MCP over an old reading,
by the band's rule (a journal read that failed or an old copy, or a snapshot older than 45 minutes), says
`⚠ old reading: read …, the snapshot written 11:15, 50 min ago` and greys a green badge, so the pane never reads live where
the band reads `⚠ old reading`. A train's ways are dropped as soon as the pane shows another train, never drawn under its
name while its own are read. Render tests: `cloud-reviewer/test/plugin-ui/train-pane.test.ts`
(running, waits, fail, arrived and idle, at 40 and 100 columns); the adapter's and the parts' in
`cloud-reviewer/test/train-pane-1647.test.mjs`.

**The cars** (#1648, item 7): `hooks/train-cars.mjs` draws them from the train's detail, between "Waits for you" and the
queue's lines. Each car row of the core (`train/ops/core/cars.mjs`) carries its **road** (`train/ops/core/road.mjs`) and its
**verified real P1/P2**. The road reads what the snapshot already holds of the car: `build` is its PR (◐ while a lane holds
it with none), `tests` the newest run with `passed/total`, ◐ while a `tests_start` has no `tests_end` of its own run (paired by event
id, as `quality/ride.mjs` pairs them; an unended start older than one that ended died), each reviewer the train's reviews
name (Sonnet always) from `review_runs`, ◐ likewise between its `review_start` and `review_landed`, ✗ when every round
failed, and `gate` the car's Ready for Deployment (✗ blocked). A stage with nothing read is `○`. The badge and the merged
table follow the car's recorded state alone: a car past the gate whose newest `queue_stopped` is after its hand-back is
**STOPPED**, never MERGED. The real P1/P2 come from the `findings` answer: verdict `real`, a car's (not the close-out's),
one per `finding_key` (#1584) at its most severe report, a P0 with the P1s; a report with no key counts alone; the known
issue a finding's report went to (`known_issue_filed`, by its head and bare id; by the id alone only for a filing that names
no head) is drawn beside it, `1 P2 →#31`, linked by the address the filing recorded (the snapshot's car events carry
`link`), plain text where it recorded none, never an address built in this repository. Findings not
read are `not read`, never 0. The `findings` tool carries `finding_key`, null on a journal whose table predates the column.
**API $** is #1657's `dev_review_usd`, the summary's price `merged_price`, unknown with its unpriced cars named. The merged
table's cells are fixed widths in character cells (real 12, rnd 4, API $ 7, PR 6, lines 6, RG l/h 6) and the title takes
what is left, cut with `…` by the code; below 40 columns only the car and its price. A card is a riding or stopped car, or
a merged one its lane still holds (MERGED above WORKING). **Next** waits only for a prerequisite of the same train neither
merged nor closed (a car closed by hand is done, as the gate reads it); one outside the train is the gate's to read, never
drawn here (#1812). The **lines** column is the measured bare code lines (`v_pr_size`), `–` where they were not measured,
never railgun's `code_add` in their place (#1812). The car numbers link their issues, built from the train's
issue address, and are plain text where it is not read. Render tests: `cloud-reviewer/test/plugin-ui/train-cars.test.ts`
(1, 6 and 16 cars at 40, 56 and 72 columns); the parts' in `cloud-reviewer/test/train-pane-1647.test.mjs`, the core's in
`ci/test/ops-cars-1648.test.mjs`.

**The pane is the train's view only** (#2422, the owner, 2026-12-13): no tab row and no Telemetry tab. The telemetry (the
trends, the models over the trains, the trains side by side, a train in numbers) is the Factory Center's Telemetry tab, in
a browser, where it is read; the pane's foot keeps its **Factory Center ↗** link, the way there. Its Telemetry tab
(#1649, `hooks/train-telemetry.mjs`) is gone with its reads.

**The pane reads only what it draws** (#2422). The shared refresh scheduler (`train/ops/core/refresh.mjs`) takes a
selection, `reads: { tools, shown }`; left out, every read is made, so the Factory Center reads as before. The pane's
(`PANE_READS` in `hooks/train-pane.mjs`) names the tools it draws, `status`, `depot`, `health` and `board` (whose closed
trains `paneTrain` may show), and `shown`, the train it shows: only that train's figures are read (`findings` and
`train_figures`), and the newest arrived train's ride check, whose failed rungs the **Waits for you** box draws. The
Telemetry-only tools (the aggregate `railgun` and `review_yield`, `scorecard`, `compute_costs`, the tests' and the static
tools' reads, `notifications`, `waiting`, `manual_tail`, `telemetry`), the trend trains' reads and every other train's
figures, costs and running ride checks are left out, but for a train that moved and that the pane still draws something
of: one the status dropped is read again so its board row turns closed (#1856), and the newest arrived one so its ride
check is fresh, both before the next full refresh. The selection holds for the quick reads, the heavy plan
(`heavy_due.reads`), the calls kept from the record before and the pending ones, so a read it leaves out neither runs nor
shows as pending; a change of the shown train reads the new one's figures in the same tick. Its tests:
`ci/test/train-pane-one-view-2422.test.mjs` and `ci/test/ops-refresh-changed.test.mjs`.

### One entry point

The pane opens from the band's **Details** and `/trains-dispatcher`; no command opens a second pane, and nothing needs a
new, empty session. `/trains-telemetry` is no longer registered (#2422).

**How it is built** (#1649, #2422): one pane id, `trains-dispatcher`, one view, read every 30 s while the pane is open
and drawn, nothing while it is closed (#1275). A Telemetry pane an older plugin left open (`trains-telemetry`) closes on
its next draw and opens the Train pane, so no pane is left without a drawer; a close the host refuses is tried once,
leaves that pane unretired and says why in it, pointing to `/trains-dispatcher` (#1812). A pane remembered at its
Telemetry tab (`{ tab: 'telemetry' }` in `$.store`) opens the Train view. The host, from the MCP's answer to the ticks, is
in `hooks/train-pane.mjs`; `hooks/ops-pane.mjs` is gone. Tests on the Factory Center's fixture:
`cloud-reviewer/test/train-pane-1649.test.mjs` and `ci/test/train-pane-one-view-2422.test.mjs`.

### Fresh after a pause or a sleep

- At a session's start the status line and the band are drawn at once from the last snapshot saved on disk, then read fresh.
- The open pane is remembered (`$.store`) and opened again after the session's process restarts.
- A pane that comes back on screen (`isPlaced` again, or drawn after a gap longer than a tick) reads at once, never waits for
  the next tick.
- Built in #1650: `hooks/train-pane.mjs` (`reopenPane`, the draw's read) and `hooks/trains-status.mjs` (the order at
  `session.start`); the pane is remembered per folder the session runs in (`pane:<cwd>`), reopened only in an
  interactive session, and remembered only by one: a `-p` run's `/trains-dispatcher` keeps
nothing (#1812). The person's close forgets it, an unload keeps it. Its tests, on a fake clock and a fake
  `$.ui.panes()`: `cloud-reviewer/test/train-pane-1649.test.mjs` and the render test in `plugin-ui/train-pane.test.ts`.

### The light reading: what the plugin's call carries (#2010)

`$.mcp.call` runs a tool through the model's tool-call path: the pane gets `{ content, isError }` and never
`structuredContent`, and an answer above the CLI's limit comes back as its text `Error: result (N characters) exceeds
maximum allowed tokens…`, the answer itself in a file the pane cannot read. On a real product with several trains, the
status and the board were both above it and cut, and the pane read "IDLE · No train is formed".

- **The pane asks for its light answer.** `status`, `board` and `train_figures` take `light: true`, which only the pane
  passes; every other caller gets the whole answer as before. The light status (`lightStatus` in
  `train/status/board-view.mjs`) keeps each car's events that `train/ops/core/road.mjs` and `cars.mjs` read: the starts,
  the ends that pair with one of the car's own starts, the hand-backs and queue stops, with the fields the road reads, and
  every `known_issue_filed` whole. A car's newest moment stays (the liveness of a train with no heartbeat), its test runs
  and diff go. The light board (`lightBoard`) carries each car's values of the fields the core reads in one order and
  each reason once for the whole answer; the pane widens it back (`widenBoard` in `hooks/train-pane.mjs`), so the pane
  draws the same as from the whole answer, closed journal trains included. `train_figures` passes the argument to its
  board.
- **The light status carries one train's cars** (#2255). On a real product it was still over the call (218,553
  characters on 2026-12-09) because it carried every car of every train. The pane names the train it shows,
  `status { light: true, train }` (`paneTrain`: the running one, else the next formed, else the newest arrived or
  closed), and only that train keeps its car rows and their costs; every other train is a head-only train (below), its
  go check and ride left out, which the pane never reads. With no `train` the light answer carries the running trains'
  cars, so the first read shows the running train at once; where the shown train came back head-only (the first read
  with no train riding, a new train), the pane asks for it again in the same tick, and a failed second read keeps the
  first. A car row keeps only what the core reads of it, and only the road events `road.mjs` draws from: the newest tests
  run while it is open or its wait expired (with the wait's reason, #2230), each reviewer's newest review while open or
  where the car holds no verdict of it, a queue stop newer than every hand-back of an unmerged car, each run under a
  short id; every known issue's filing stays. An ended run decides nothing the road draws, so a train of 40 cars fits.
  Without `light`, `train` changes nothing: the Factory Center and every other reader keep the whole status.
- **A cut or failed answer is never "no trains".** `answerOf` names the CLI's replacement (`too large for the plugin's
  call: N characters`). While `status` has not read, the head says **UNREAD** (a warning badge) with the reason, the last
  good reading kept and drawn as the heavy parts keep theirs (`the reading of 12:00:30 is shown`); with none, the head is
  the system's name and UNREAD, never a board's closed train. IDLE shows only when `status` read and holds no train.
- **The heavy parts show as they arrive**: the pane's heavy read passes `onPart`, as `train/ops/server.mjs` does, so
  health and the board are drawn before the shown train's figures end.
- **A head-only train is never a train of no cars** (#2264). A train in the status may carry
  `head_only: { done, total, last_at, change }` in place of its `cars` (the light answer's other trains, #2255): the
  core (`rosterOf` in `train/ops/core/base.mjs`) never reads its roster, and a train with no `cars` at all is unread, never
  empty. Its summary takes the totals and the last activity and says `cars_unread`; its car table (`cars.mjs`) has
  `cars: null` and no totals, backlog or price; its quality table says the same, a gate's STOP is never read as past
  (the badge stays GATE FAIL), the running train's backlog per car counts its done cars alone, and the pane's cars block
  reads `Cars 1/3 merged · not read in this answer`. `change` is the roster's own identity (`carsChange`), so a refresh
  (`changedTrains`) compares a train read with its cars and then without them, the page's flashes (`movedKeys`) compare
  two head-only reads by it, and a full status renders as before.

The test is `ci/test/train-pane-size-2010.test.mjs`: a fixture of a real product's size through a fake `$.mcp.call` that
behaves as the CLI does.

## 4. Events

- **Toasts** at the milestones: a car merged, the release on `main`, the train arrived ("arrived: 3 manual steps are yours"),
  the gate failed, a person needed.
- **A start card in the chat** (`$.ui.place`) when this product's train starts: the train, its lanes, and every way to watch
  it: Details, Factory Center ↗, the train's issue ↗, Train Guard ↗, `tw`, the attach command.

**How it is built** (#1652): `hooks/train-events.mjs`, in interactive sessions only. Each minute it reads the session's
folder's product (`node train/watch/trains-line.mjs --events <folder>`: the product's trains not closed, each with its
merged cars, whether `main`'s version is its own, a gate's STOP, its open manual steps and lanes, the snapshot's waits but
the gate's, and the severities the level lets through, `LETS_THROUGH` of `ui-settings.mjs`; `null` outside a product or
with a status that did not read). Every milestone has an id (`merged:<train>:<car>`, `released:<train>`,
`arrived:<train>`, `gate:<train>:<car>:<at>`, `wait:<train>:<kind>:<what>`, `started:<train>`); the folder's ids are kept in
`$.store` (`events:<folder>`) before anything is said, and only an id the last reading lacked is said. The store has no
compare-and-set, so a session claims each new milestone (`said:<folder>:<id>`) and says only those whose claim is still
its own two seconds later, then clears it: two sessions of the folder reading the same change say it once, and a session
with nothing new claims nothing. No kept reading, or one older than 45 minutes, is a new start,
said by nobody. Severities: a merge, the release and an arrival with no manual
step are `info`; an arrival with manual steps, the gate and a wait are `action`. `started` places the card
(`$.ui.place({ id: 'start-<train>' })`, drawn at `ui.render` `Placed`), whatever the level: its links are the pane's
(`readLinks`, `wayOf`), kept per card and read when the card is drawn (so after a reload too), and its Factory Center
link the band's hub. Tests: `cloud-reviewer/test/train-events-1652.test.mjs`
and the render test `cloud-reviewer/test/plugin-ui/train-events.test.ts`.

### Notifications: the important ones by default

`train/notify.mjs` already gives each notification a severity: `action` (report, question, waits, billing, health), `warn`
(stall, refused, pause, unreadable), `info` (the rest). Nothing filters on it today. One setting, machine-wide in
`~/.rational-trains/`, for Desktop's toasts and the phone push alike:
- `important`, the default: `action` only (manual steps, waits for a person, failures, health, blocks);
- `all`: `warn` and `info` too (a car merged, a release, …);
- `off`.

Toasts have no buttons, so the switch lives at the foot of the pane, always visible (also when off), and every notification
ends with "notifications: the train panel".

**How it is built** (#1651): the setting is `notifications` in `ui-settings.json` beside `status_line`
(`node train/watch/ui-settings.mjs --notifications all`; a file that does not read, or a value it does not know, is
`important`), and `LETS_THROUGH` there is the one rule: `important` lets `action` through, `all` every severity, `off`
none. Every gate applies it to the push alone, never to the journal:
- `train/notify.mjs`'s `notify()` reads the level from the HOME the push runs under and writes the notice's row
  whatever it says; a held push is that row with `pushed` NULL and `push_error` `held: notifications are <level>`, and
  answers `null`, as no channel does, so no caller retries it. The push it lets through gets the notice's severity,
  which `commandPush` hands the command as `RT_NOTICE_SEVERITY`.
- `train/notify.sh`, which conductors and the probe call directly, holds what the level holds by `RT_NOTICE_SEVERITY`
  (`--urgent` is `action`; none given is `action`, so an untagged caller is never silenced under `important`) with
  exit 2, never 1, and leaves `--test` alone. It reads the file in bash, with the same root (`~/.gstack` while a
  legacy mark holds it). It replaces #1545's drop of a health line by its words.
- The watchdog's installed copy, which imports nothing, carries copies of the file's name and `LETS_THROUGH`
  (`notify-level-1651.test.mjs` holds them equal, and runs notify.sh's rule against the same matrix): its notice,
  a conductor gone silent, is `action`; held, it counts as said and is not tried again on the next run. The issue
  comment goes whatever the level.
- The signal's stall of a released train with no conductor alive (`train/signal-post.mjs`) says `action`, as
  lane-watch's and lane-stop's stalls do: every train behind it waits for the owner. `stall` with no severity of its
  writer's stays `warn`.
- Health notices (`train/health-told.mjs`) push through the configured command with their own severity (red `action`,
  amber `warn`, info findings and clearings `info`).
- The pane's foot (`hooks/train-pane.mjs`, `bellRow`): `🔔 Notifications:` with a button per level, the current one
  primary, `🔕` when off. It reads the level once a minute while drawn (`ui-settings.mjs --json`), a failed read too,
  and a press writes it through the same command. Presses write one at a time in their order, so the file keeps the
  last; a read begun before a press is dropped; a write that fails says `not written: <level>` and keeps the level shown.
- The dispatcher's push after a refusal's third ring (#1569) is `action`; held, it is said once and not tried again.
- notify.sh adds the closing line `notifications: the train panel` once.

Tests: `ci/test/notify-level-1651.test.mjs` (each severity under each level through `notifyCmd`, notify.sh and the
installed watchdog, with stand-in transports; the switch writes the setting and the next push reads it),
`cloud-reviewer/test/health-told.test.mjs` (the health producer under each level), and the render test
`cloud-reviewer/test/plugin-ui/train-pane.test.ts` (the switch in every state).

## 5. Links to the Factory Center

Today the hub's live address is printed to its log only (`factory-hub.json` records who held the port in a conflict, not the
address). So:
1. **The hub writes its address** (url, port, pid, start time) into `~/.rational-trains/` when it starts and removes it when it
   stops.
2. **The plugin reads it** at each draw: the link is the hub's address plus `/d/<RT_DEPLOYMENT>/`.
3. The port stays fixed (8787, or a setting): a new port starts the browser's own state (triage marks) afresh; `--port 0`
   stays the fallback.
4. **No hub running**: a **Start Factory Center** button in place of the link; never a dead link.
5. A hub on another machine: WSL forwards `localhost` to Windows by itself; a separate Ubuntu machine's hub listens on
   `127.0.0.1` only (#1371) and needs `ssh -L 8787:127.0.0.1:8787 <machine>`, said in the instructions.

## 6. A new version

`lib/plugin-version.mjs` compares the plugin with the product's copy only; nothing says a newer release is out.
- **The check**: once a day, the marketplace's newest tag (`git ls-remote --tags`), cached in `~/.rational-trains/`.
- **Shown in the pane**, above the versions line, never in the status line: `⬆ Rational Trains 0.7.38 is available · you run
  0.7.37`, one line on what is in it, "Trains keep running; update between trains", What's new ↗ and how to update.
- **Once `rt check` has installed it on this machine** (#2674), and while the deployment's copy is older, the pane says
  `⬆ Rational Trains 0.8.10 ready · this deployment runs 0.8.9` in its place, with **Open the upgrade screen ↗**, and the
  status line in the product's folder has a row of its own, `⬆ 0.8.10 ready`: it turns with the train's and yields to any
  deployment that waits for you. A deployment that is on it shows neither
  ([the record](binary-install.md#the-next-release-fetched-before-anyone-asks-2674)).
- **One notification per new version**, unless notifications are off.

**How it is built** (#1653): `train/watch/release-check.mjs` finds the marketplace the plugin came from in Claude Code's
`plugins/known_marketplaces.json` (the name `.claude-plugin/marketplace.json` gives; `CLAUDE_CONFIG_DIR` or `~/.claude`),
lists its tags (`git ls-remote --tags`, 5 s at most, no prompt) and takes the newest `v<x.y.z>` or `v<x.y.z.w>`
(`train/version-words.mjs`), beside the plugin's own `plugin.json` version. The newest release's one line is a separate
read: its `CHANGELOG.md` entry at the tag (GitHub sources only), its first change's bold words and how many more; one that
cannot be read is null, and the pane says "what is in it could not be read". Both are cached in
`~/.rational-trains/release-check-<hash>.json`, one file per marketplace source so two installs never evict each other's
(#1821; mode 0600 in a folder held at 0700, chmodded so where it was looser; its source kept as a SHA-256 hash, never the URL, which may carry a
token: #1766), read again a day later (or when the source changes); an offline or refused read
keeps the cache, says nothing and is tried again an hour later. A plugin added from no marketplace (the system's own
repository) reads nothing. The pane runs it once a minute while drawn (`readRelease`) and shows `releaseBox` under health,
above the switch and the versions line: the line, "Trains keep running; update between trains", What's new ↗ (the
changelog at the tag) and the update command (`claude plugin marketplace update … && claude plugin update …`, then a
restart). Where the plugin's version is outside the newest release's supported range (#1982, kept in the cache as the
range the tag list gives), the box adds that line and the reinstall that keeps the journal, and the toast says to
reinstall ([Updating](updating.md#which-releases-an-update-reaches-1982)). The notification is a milestone of #1652's events module, `version:<v>`, severity `action` so that
`important` lets it through and `off` holds it (`LETS_THROUGH`). A release is the account's, not a folder's: the versions
said are kept under one key of the plugin's store (`events:releases`, the last 20), never dropped by a reading, and
claimed by the events' own claim without the folder (`said:version:<v>`), so another folder, a long gap, a check that
did not read or a session already updated says it no more. **Ownership beside the copy offer**: a marketplace
pinned at a ref (a product's `extraKnownMarketplaces` at its copy's release) moves with the product's copy refresh, so
`train/copy-offer.mjs` pushes that offer and the pane says the pin, never the update command, and toasts nothing; an
unpinned marketplace's release is the release check's to say. Tests: `ci/test/release-check-1653.test.mjs` (a fake tag
list: newer, equal, offline, a cache younger than a day, an unreadable summary, a fourth-part release), the toast in
`cloud-reviewer/test/train-events-1652.test.mjs`, the pane in `cloud-reviewer/test/train-pane-1649.test.mjs` and the
render test `cloud-reviewer/test/plugin-ui/train-pane.test.ts`.

## 7. The star

- **A button**, `⭐ Star Rational Trains on GitHub`, at the top of the pane, centred, dark (`secondary`), **no frame** (a frame
  read as begging, screenshot 29); under it, quietly, "everything runs without it, though".
- **A press stars the repository** with `gh api -X PUT user/starred/<owner>/<repo>`, on the person's press only, when `gh` is
  signed in; without `gh`, the button is a link to the repository.
- Then `⭐ Thank you!` for a few seconds, and the block is gone. No "hide without a star".
- **One source with the Factory Center's star (#1540)**: GitHub itself (`gh api user/starred/<owner>/<repo>`, 204 or 404),
  cached in `~/.rational-trains/` once a day and right after a press. Starred: no button in the pane or the Factory Center.
- While the repository is private, only its members can star it.

**How it is built** (#1654): the one source is `train/ops/node/star-source.mjs`, the Factory Center's since #1540. It
reads the repository's `private` flag, then the star (`gh api /user/starred/<owner>/<repo>`, 204 or 404), and answers
`private`, `none`, `starred` or `unknown`, with `gh: false` where `gh` is missing or signed out (exit 4). The answer is
kept in `~/.rational-trains/star.json`, read again a day later (an `unknown`, an hour later), on the Factory Center's
Refresh all, and right after a press (`--now`); no reader keeps its own. Each answer carries the time its read
started, and a read that started before the file's answer never writes over it, so a slow read cannot undo a press. The pane runs `star-source.mjs --json` once a
minute while drawn (it reads the file, GitHub only when the day is up) and draws `starBox` after the links and above the
terminal block, only where the Factory Center would show its Star pill (`core/star.mjs`'s `starView` and `starPill`):
never while private, on a red health finding, or while the star is `unknown`, but for a missing or signed-out `gh`,
where the button is a link to the repository. Starred, the pane draws nothing; the Factory Center keeps its quiet ⭐ Starred pill, with its Hide. A press (`pressStar`) runs
`gh api -X PUT user/starred/<owner>/<repo>` once through `$.process`, then `⭐ Thank you!` for 4 seconds, and the block
is gone; a PUT gh refuses keeps the button and says why. Nothing else ever runs the PUT: every test uses a fake
`$.process`. Tests: `ci/test/star-cache-1654.test.mjs` (the press, the shared file, the period, the hiding) and the render
test `cloud-reviewer/test/plugin-ui/train-pane.test.ts`.

## 8. Shared bugs fixed on the way

- `Then #x: waits for #null` in "Signal and queue" (`train/ops/core`, the web and the pane, #1641): with nothing ahead,
  "next"; a draft, or a ready train with a go box open, "waits for its go boxes" (#1834); a train with no version, whose
  previous train is unknown, "its previous train is not known" (#1834); nothing waiting, "nothing waits".
- "not read" for a check that does not apply to this deployment reads `➖ not this deployment's`.

## Checking it

A lane in tmux sees none of this: only Claude Desktop draws it. **The real Claude Code checks the plugin in every cloud run of
this repository** (#2547): `ci/plugin-check.mjs`, the lane `plugin` of `ci/factory-lanes.json`, which this repository's own
`RT_TEST_LANES` names, so no product has it and a red one fails the run. `ci/cloud-test.sh` exports the plugin with
`git archive` before the upload and packs it beside the source, as the run has no `.git`; the check runs
`claude plugin validate --strict` on that export, then the render tests (`claude plugin test`, surface `desktop`) on the whole
tree, once every exported file is the tree's, then the install tests (#2866, `plugin-skills.test.mjs` beside them): the export
installed from its marketplace, by a repository's address and from an unpacked folder, lists the pointers alone and starts its hooks
and its status server. The CLI is the one `package.json` pins, with an empty HOME and no login. What
could not run (no CLI, no export, no hooks module, no test file of either kind, no test run, a timeout) is a failure with its reason, never a
skip: 0.8.7 shipped an interface no session drew, as nothing ran either command. The check's head
comment has the two commands that run it here. `lib/plugin-interface.mjs` is the verdict alone, on any plugin folder by any
Claude Code. A car that draws also passes `tsc` on the types its machine writes (`.claude-plugin/types`). The render tests hold
the tree, not the look. The look is the owner's: after the release, in Desktop, against the screenshots.

Claude Code follows `$` past an import only into a function declaration: a helper another module gives `$` is
`export function`, never an arrow.

The smoke (#1655, `cloud-reviewer/test/plugin-ui-smoke-1655.test.mjs`) walks one product end to end on a fake mod host
(`register` with a fake `$`, its host in `plugin-ui-smoke-host.mjs`): a formed train (`👉 your go`, WAITS FOR YOU), its
start card, two merges, a gate FAIL (`❌`, `⏥`), the arrival with a blocking tail (`🔨 3 · ⛔ #22`) and idle past a day
under `auto` (no line, no band). The line, band and events scripts run for real against a temporary HOME. The hub, the
release check and the star are read in-process, with `fetch` answering only the fake hub's port. It also checks: the
Factory Center link following the hub's address file, `important` letting only `action` toasts through, the pane's
one view (#2422), a read at once after ten minutes unplaced, the pane reopened in the next process, and
no star `PUT` until the press, then exactly one. The hub's address file being written and removed is tested in
`ci/test/hub-address-1643.test.mjs`, and the push's level filter in `ci/test/notify-level-1651.test.mjs`.

## Limits a plugin cannot get round (asks for Anthropic)

1. A click on the status line opens nothing.
2. The status line's prefix is always the plugin's name, without an icon (`rational-trains` takes ~15 of ~33 characters).
3. `SessionMode` and `PromptHint` are not drawn in Desktop.
4. The status line's hover card joins line breaks.
5. Remote Control does not carry a hooks module's status line, band or panes into the conductor's session.

## Decisions

- The plugin keeps its name, `rational-trains` (a rename breaks the skills' names, the status MCP's, the install line and
  every `enabledPlugins`; a marketplace takes kebab-case only).
- The panes are rewritten, not patched.
- Borrowed from Orca ([stablyai/orca](https://github.com/stablyai/orca)): "needs you" first, in the line, the band and the pane.

## The screenshots

| # | What |
|---|---|
| 07, 08 | the pane, narrow and wide, with a toast |
| 09, 10 | the status line's hover card (a ruler; line breaks joined) |
| 12 | **the band, variant C, one row** |
| 13 | the terminal block, `Code` with Desktop's copy icon |
| 14 | the status line with a tail: rejected, it repeats itself |
| 15, 16, 17 | the band with a long name; the band and the status line; uneven bar (fixed by 4 + 2) |
| 18, 19 | the status line: the word `cars` (dropped); blocking manual steps |
| 20 | the pane: terminal block and car cards |
| 21, 22 | the merged list on hover (jams the scroll) and a broken table: rejected |
| **23, 25** | **the cars' flow: Next, cards, Merged; MERGED above WORKING** |
| 24 | the pane's Factory Center line |
| **26, 27** | **the band and the status line after a wake; the band's manual marks** |
| 28 | the pane's foot: versions line and timer |
| 29 | the star in a frame: rejected |
| 01–06, 11 | early tries and rejected band variants |
