# Hand and Foot — agent working notes

Online real-time multiplayer Hand and Foot (family card game). The platform is a finished family
game; a **self-play reinforcement-learning agent** that beats human opponents is a stretch goal
built on it. Read `DESIGN.md` for the full design rationale — it is the source of truth for
architecture decisions and trade-offs, and it is written as a portfolio document (careful prose, no
hype). Keep it that way when you edit it.

Repo: `~/dev/hand-and-foot`, remote `git@github.com:jcj59/hand-and-foot.git`.

## Layout

pnpm + Turborepo monorepo, TypeScript everywhere, seven workspace packages:

| Package | Name | State |
| --- | --- | --- |
| `packages/shared` | `@hf/shared` | Domain types, rules config, presets, client/server contract. Done for M1. |
| `packages/engine` | `@hf/engine` | Pure rules engine `(state, action) => newState`. **Complete (M1).** |
| `packages/server` | `@hf/server` | Authoritative table logic (`Room`, `TableChannel`, `RoomStore`) exported host-agnostically from `@hf/server/core`, plus a Node host for it (`ws` sockets, Postgres persistence, restore-on-boot). **Complete (M2, M4, M5).** |
| `packages/client` | `@hf/client` | React + Vite + Tailwind + Zustand app: the app shell (Play, History, Learn, Rules, Profile), join and new-table sheets, lobby, table, lessons, replay player, SVG cards, meld staging. **Complete (M3); redesigned November 2026.** |
| `packages/transport` | `@hf/transport` | The client's connection: HTTP to sit down, one WebSocket per table, reconnect with back-off, 25s keep-alive. Keeps Socket.io's `emit`/`on` surface. **M5.** |
| `packages/scenarios` | `@hf/scenarios` | The scenario library: hand-arranged tables, scripts resolved to actions, an autopilot for filler play. Pure; consumed by the client's dev-only viewer. **Roadmap item 1.** |
| `packages/worker` | `@hf/worker` | The production host: a Cloudflare Worker serving the client and a `TableObject` Durable Object per table code, hibernatable sockets, storage in the object's own SQLite KV. **M5.** |

The **libraries** are consumed **from source** — each `package.json` points
`main`/`types`/`exports` at `./src/index.ts`, and none of them has a build step;
`tsconfig.base.json` sets `noEmit: true`. `@hf/client` is an application, not a library, so it has
no `exports` at all and `pnpm build` runs Vite for it; `@hf/worker` is bundled by Wrangler, never
imported. Keep the libraries buildless — nothing imports them as bundles.

Running the server from source therefore needs a TypeScript runtime: `@hf/server` carries `tsx` as a
**runtime dependency** (production runs it too) and its `start`/`dev` scripts go through it. Node's
own `--experimental-strip-types` will not do — `moduleResolution: "Bundler"` means imports are
extensionless, which Node's ESM resolver does not accept.

## Commands

Run from the repo root. These are exactly what CI runs, in this order:

```bash
pnpm install --frozen-lockfile
pnpm typecheck        # turbo run typecheck -> tsc --noEmit per package, then scripts/bot-eval
pnpm lint             # eslint . (flat config, typescript-eslint recommended)
pnpm test             # turbo run test -> vitest run per package
pnpm format:check     # prettier --check .
pnpm format           # prettier --write . (use this rather than hand-formatting)
```

The heuristic bot's headless measurement (not part of CI; about a minute at the default 500
matches per row) is `pnpm bot:measure`, with `--matches N`, `--seed S` and `--preset east|west`.
`--levels` instead plays the computer levels (Easy/Standard/Hard) head to head, which is how
`STANDARD_PILE_SHARE` was checked.
It runs `scripts/bot-eval/measure.ts` through `tsx`, which is why the root carries `tsx` and
`@types/node`; the script has its own `tsconfig.json`, typechecked by the root `typecheck`.

The server's database tests (store contract, migrations, restart over real sockets, the real
opener in `main.ts`) run only when `HF_TEST_DATABASE_URL` is set, and skip otherwise. Each such
test file makes **its own database** beside that one (`testDatabase.ts`), because vitest runs files
in parallel and two files wiping one database fail in ways that look like the store's fault. A
local Postgres needs no root: `conda create -n pg -c conda-forge postgresql`, `initdb`, `pg_ctl
start` — this machine has one in `~/.local/share/hf-pg` on port 54329:
`HF_TEST_DATABASE_URL=postgres://postgres@localhost:54329/hf_test`. **Turbo drops environment
variables it has not been told about**, so `HF_TEST_DATABASE_URL` is declared on the `test` task in
`turbo.json` — without that, CI would skip every database test and still report green. Server
coverage is 100% only with the database tests running.

Turbo caches aggressively — a second `pnpm test` prints `FULL TURBO` and runs nothing. To force a
real re-run use `pnpm exec turbo run test --force`; `pnpm test -- --force` does **not** forward the
flag and exits non-zero. To run one engine test file:
`pnpm --filter @hf/engine exec vitest run src/<file>.test.ts`. Engine coverage:
`pnpm --filter @hf/engine test:coverage`.

To actually run a table locally:

```bash
pnpm --filter @hf/server start     # tsx src/main.ts
pnpm --filter @hf/server dev       # same, restarting on change
```

`PORT` (default 3000), the `HF_`-prefixed operational settings — `HF_CORS_ORIGINS`,
`HF_RECONNECT_GRACE_MS`, `HF_ABANDONED_ROOM_MS` — and `DATABASE_URL` configure it; see `env.ts`. A
value it cannot parse stops the process with a message rather than falling back to a default.

And the client, which needs the server running to be useful:

```bash
pnpm --filter @hf/client dev       # vite on :5173
pnpm --filter @hf/client build     # vite build -> dist/
```

The client is **always same-origin**: in production the Worker serves the page, and in development
Vite proxies `/api` (HTTP and WebSockets) to `HF_API_TARGET`, default `http://localhost:3000` (the
Node server); point it at `http://localhost:8787` for `wrangler dev`. `VITE_SERVER_URL` still
overrides the origin outright.

The production host, locally (builds the client first, serves both on :8787):

```bash
pnpm --filter @hf/worker dev       # wrangler dev
pnpm --filter @hf/worker run deploy  # client build + wrangler deploy (needs `wrangler login`)
```

`@hf/worker`'s tests run **inside workerd** via `@cloudflare/vitest-pool-workers`, which requires
**vitest 4**, so that one package pins vitest ^4.1 while the rest are on vitest 5. Its `test` task
depends on `@hf/client#build` in `turbo.json`, because Wrangler's assets directory is
`packages/client/dist`. CI also runs `wrangler deploy --dry-run` — the bundle is where a Node-only
import in `@hf/server/core` would first fail.

`tsconfig.base.json` sets `lib: ["ES2022"]` with no DOM lib, so runtime globals Node provides but
ES2022 does not type — `structuredClone`, `fetch`, timers on `window` — compile-fail even though
vitest runs them fine. Tests pass, `pnpm typecheck` doesn't. Run both. `@hf/client` adds
`DOM`/`DOM.Iterable` and `jsx: "react-jsx"` back in its **own** tsconfig rather than widening the base,
because the engine and server must keep failing on a stray browser global.

Note `.prettierignore` excludes `**/*.md`, so markdown is not format-checked — wrap prose in
`DESIGN.md` by hand at ~100 columns to match the existing style.

## Engine conventions (follow these — the engine is the most load-bearing code)

- **Purity is absolute.** No I/O, no networking, no `Date.now()`, no `Math.random()`. The engine must
  stay headlessly simulatable, because the RL agent depends on it.
- **Randomness is injected.** `prng(seed)` from `rng.ts` (mulberry32) returns an `Rng = () => number`.
  Any new shuffle derives its seed deterministically from `state.seed` (see the stock-reshuffle in
  `draw.ts`, which uses `seed + roundNumber + 1`) so replay stays exact.
- **One concern per file.** Action handlers are `applyX` in `x.ts` (`draw.ts`, `discard.ts`,
  `playMelds.ts`, `takePile.ts`), dispatched from `reducer.ts`. Predicates and helpers live in their
  own modules (`meld.ts`, `scoring.ts`, `goout.ts`, `feasibility.ts`, `legal.ts`, `view.ts`).
- **Return `ApplyResult`, never throw** for rule violations: `{ ok: true, state }` or
  `{ ok: false, error }`, built with `ok()` / `fail()` from `core.ts`. Error strings are lowercase,
  addressed to the player, and explain the rule ("you must play at least one card taken from the pile
  before discarding"). They surface in the UI, so write them for a human.
- **Validate against a working copy before mutating anything.** `applyPlayMelds` is the model: it
  builds up a candidate zone and meld map, and any failure returns `fail()` with the original state
  untouched. A partially-applied action is a bug.
- **Immutability helpers live in `core.ts`**: `activeCards(p)`, `setActiveCards(p, cards)`,
  `updatePlayer(state, seat, fn)`. Use them instead of hand-spreading players; the hand/foot
  distinction (`inFoot`) is easy to get wrong.
- **Types are `readonly` throughout** and live in `@hf/shared` — never redefine a domain type locally.
  Enums are string-literal unions, structs are `interface`.
- **Every new engine module must be re-exported** from `packages/engine/src/index.ts`.
- **Doc comments explain the rule and the *why*.** Existing JSDoc states the game rule being encoded
  and the design reason (e.g. why the pile obligation exists). Match that density; don't add comments
  that restate the code.

## Testing conventions

Tests are colocated as `*.test.ts` beside the source. Naming in `packages/engine/src`:

- `<module>.test.ts` — unit tests for that module (`meld.test.ts`, `scoring.test.ts`).
- `reducer.<feature>.test.ts` — end-to-end-through-the-reducer tests for one rule area
  (`reducer.takepile.test.ts`, `reducer.goout.test.ts`, `reducer.marva.test.ts`, …).
- `*.property.test.ts` — fast-check invariants (`invariants.property.test.ts`: card conservation,
  well-formedness after every accepted action).
- `replay.test.ts` — golden games as `(seed, actions)` asserted to a fixed final state.
- `view.test.ts` — the anti-cheat guarantee: a view sent to one player must not contain another
  player's hidden cards. **Any change to `view.ts` or `PlayerView` needs a test here.**

### Coverage status and how it was established (as of 2026-08-04)

`@hf/engine` is at **100% statements / branches / functions / lines** across all 20 modules (245
tests); `@hf/shared` has 25. Line coverage is treated as a floor, not the goal — the suite was then
validated by **mutation testing**: 98 deliberate single-edit bugs across the engine and 20 across
shared, each applied, tested, and reverted. Current state: **92/98 engine mutants killed with the
other 6 proven equivalent**, and **20/20 shared**.

If you add engine behavior, validate it the same way rather than trusting coverage: break the new
guard, confirm the intended test fails, restore, and confirm `git diff` is empty.

The 6 surviving engine mutants are *equivalent* (a seventh came with roadmap item 7a; see the
last row). Five are unreachable because a second guard shields them, each proven by removing that
guard too and watching the suite fail; the sixth is an arithmetic no-op. Don't "fix" these with a
test; the state they need cannot be reached through `applyAction`:

| Mutation | Why it is unobservable |
| --- | --- |
| `advanceTurn`: `finalLap >= 0` instead of `> 0` | Reaching 0 sets `roundEnded`, and `applyAction` refuses every action after that, so `advanceTurn` never sees a 0. |
| `plan`: form a new meld from a natural **pair** | The `validateMeld(naturals)` line (the one marked `/* v8 ignore */`) rejects a 2-card meld first. That line is load-bearing despite being unreachable on its own — keep it. |
| `plan`: treat wilds as naturals | Same guard: an all-wild group fails `validateMeld`, so it is skipped. |
| `plan`: credit a book bonus the player already had | `value` is only *used* when `!isDown`, and a not-down player holds no melds, so `existing` is empty. |
| `policy`: drop `c.id !== card.id` from the companion count | Not a shielded branch but an arithmetic no-op: it adds exactly 1 to *every* candidate's `keepScore`, so the ranking — and the card chosen — is unchanged. Keep the clause anyway; "companions" means the *other* cards, and removing it would make the name a lie. |
| `policy`: `heuristicAction` discards with `discardFrom(zone, [], …)` instead of its melds | By the time the heuristic discards, every natural of a melded rank has already been played onto its meld (a natural never breaks the wild ratio), so no card left in the zone has a meld to join and `hasMeld` is false either way. Keep the melds: they are `discardFrom`'s contract, and passing `[]` would be correct only by accident. |

The `plan` book-bonus row rests on a premise: **a not-down player never holds melds.**
`assertWellFormed` in `invariants.property.test.ts` checks it over thousands of random games. Since
roadmap item 2, `playMelds` leans on it openly: the minimum is checked with `layDownValue` (in
`marva.ts`) over the melds *after* the play, which equal the lay-down only because there were none
before — and the Marva check (`gotDownByMarva`) uses the same function, so the two cannot disagree.
(This removed the old `playMelds` "drop `before < 7`" equivalent mutant: the line is gone.) If the
premise ever breaks, `layDownValue` would count melds laid on earlier turns and `plan.ts` would add
`cleanBookBonus` (500) where `classifyBook` says dirty (300). Fix them together.

These three moved from `feasibility.ts` to `plan.ts` in M2a, when the lay-down search was extracted
so `canTakePile` and the default policy could not drift apart. The extraction was behaviour-preserving
— the whole M1 suite passed unchanged through it — but the mutants were re-run against the new home
rather than assumed to have travelled.

### Server testing (M2b, M2c, M2d)

`@hf/server` is also at **100%** (266 tests, with the database tests running; M4b's 20 mutants
were all killed). The load-bearing tests are the ones in
`socket.integration.test.ts` that drive *real* clients (Socket.io then, `@hf/transport` since M5) against a real server on an
ephemeral port: `project()` being clean says nothing about whether the transport routes the right
payload to the right socket, and that is what actually leaks a hand. Mutation tested the same way as
the engine — **14/14 killed**. Two only died after new tests were added, and both were security
holes the suite could not see:

- **the seat on `resumeSeat` came from the payload, not the token** — a player with their own valid
  token could name someone else's seat. Pinned now by a forged-seat test.
- **the room filter in `broadcastViews`** — the cross-room test asserted too early, so a stray view
  delivered a tick later slipped past. It now drains the loop before asserting.

M2c added 17 more mutants, all killed. Three only died after the tests were sharpened, and one of
those was a real defect rather than a test gap:

- **an absent player held the table for a full turn clock**, because `rearm` only ran on events so
  nothing woke up when the reconnect grace elapsed. Fixed by arming at whichever deadline comes
  first.
- **a fully abandoned table span at zero delay forever** — every seat absent means each forced turn
  re-arms immediately, and the default policy never ends a round to stop it. `rearm` now goes quiet
  on an abandoned room and leaves it to the reaper. Found because the mutation runner *hung*, which
  is worth remembering: a hanging suite is a killed mutant, so bound each run and treat a timeout as
  a failure.
- **pausing mid-grace** was only asserted as "still their turn", which cannot see a grace deadline
  left in the past, because the timer that fires on it is scheduled rather than immediate. Pin the
  deadline value, not just the seat.

M2d added 27 mutants over `env.ts` and `main.ts`, all killed. One only died after a test was added,
and it is worth keeping in mind as a shape of gap rather than a one-off: every port assertion compared
against the `DEFAULT_PORT` constant, so **changing the constant moved both sides of the comparison and
nothing failed.** A default that some other package will hard-code against is pinned to a literal
(`expect(DEFAULT_PORT).toBe(3000)`) for exactly that reason. Watch for the same trap wherever a test
imports the constant it is checking.

When mutation-testing the server, **check `git diff` afterwards**: a runner killed mid-mutation
leaves the edit on disk. It happened once here and was caught that way. Note that `git diff` says
nothing about a file that is still untracked — when the mutated module is new, compare against a copy
instead.

Socket tests must attach listeners **before** the call that triggers the broadcast. The server emits
immediately after the ack, so a listener attached afterwards misses it and hangs; use `waitFor` with
a predicate rather than a bare `once`, since an earlier broadcast can otherwise satisfy it.

### Client testing (M3a)

The bar is **split by kind**, deliberately, rather than one number for the package:

- **Pure modules get engine treatment** — 100% coverage *and* mutation testing. That is
  `serverTime.ts`, `credentials.ts`, `socket.ts` and `session.ts`: the logic where a bug is silent and
  costly. M3a ran 30 mutants over them, **29 killed with 1 proven equivalent** (removing the
  `raw === null` fast path in `loadCredentials` changes nothing, because `JSON.parse(null)` yields
  `null`, which then fails validation anyway — keep the guard, it is clearer than relying on that).
- **Components get behavioural tests** — React Testing Library, asserting what a player sees, with no
  coverage mandate. They happen to be at 100% too, but don't chase that through markup.

`main.tsx` is **not** instrumented at all: nothing imports it, so it never appears in the coverage
report rather than showing as 0%. It is the browser entry, the counterpart of the server's process
entry, and it is verified by actually running the app.

Client layering, which later parts should keep to: **components render state and call `actions.ts`;
they never touch the socket.** `actions.ts` owns the sequencing — send, await the ack, keep the seat
only if it was granted, put a refusal on the store as a notice — because that is the part worth
asserting without rendering anything. `socket.ts` below it is only the typed transport.

Three things that will bite:

- **A broadcast has to be wrapped in `act`.** Server events land in the zustand store from outside
  React, so without `act` the re-render is not flushed and the assertion reads stale DOM. The fake
  socket in `App.test.tsx` wraps `fire` for this reason. The symptom is a passing store and an
  unchanged screen.
- **The store's `clock` is a mutable singleton.** `useSession` is module state and the clock carries an
  offset, so a `beforeEach` that resets the store must *replace* the clock too — otherwise a test that
  anchored it leaks an anchored clock into the next one. This was a real failure while writing M3a.
- **jsdom provides no clipboard and its `localStorage` never throws.** Both are replaced with
  `Object.defineProperty` and restored in a `finally`; see `withClipboard` in `Lobby.test.tsx` and the
  blocked-storage test in `credentials.test.ts`. Testing those paths matters because both fail in
  ordinary situations — an insecure origin, a declined permission, a browser blocking site data — and
  neither is allowed to break the screen.

### The constant-on-both-sides trap (it has now happened twice)

A test that asserts against the very constant it is checking cannot fail when that constant changes,
because both sides of the comparison move together. It survived mutation testing twice:
`DEFAULT_PORT` in M2d and `RESYNC_THRESHOLD_MS` in M3a. Both are now pinned to a **literal**
(`expect(DEFAULT_PORT).toBe(3000)`). Any constant another package or a human decision depends on wants
one literal assertion alongside the symbolic ones.

### Vitest 5 (as of M3a)

The repo was on vitest 2.1.9, which resolves **Vite 5** internally, while the client app needs Vite 8
— vitest would have loaded `vite.config.ts` through the wrong major. All four packages moved to
**vitest 5**; the 434 existing tests passed unchanged, so nothing was adapted for it. Note that its v8
provider counts branches slightly differently and it **found a real gap** the old one missed: the room
filter on the `roundEnded` broadcast had no cross-room test, so scores could have leaked to another
table unnoticed. `vite.config.ts` imports `defineConfig` from `vitest/config`, not `vite`, or the
`test` block is a type error.

Rules tests go **through `applyAction`**, not through the internal handler, so the phase and dispatch
checks are exercised too. Fixtures are built inline per file with local `card()` / `cards()` /
`stateWith()` helpers — there is deliberately no shared fixture module, so each test reads
standalone. Copy the pattern from `reducer.getdown.test.ts`.

When fixing a rules bug: reproduce it as a seed + action sequence in `replay.test.ts` (a game that
once broke becomes a permanent regression test) or as a focused `reducer.*.test.ts` case, then fix.

## Git and PR workflow

- Branch off `main`, open a PR, squash merge. CI (`.github/workflows/ci.yml`) runs on every PR and on
  pushes to `main`.
- PR titles are lowercase milestone-scoped, e.g. `m1 rules engine`, `ci: remove pnpm version
  conflict in action-setup`.
- Work is tracked as `[M<n>] <task>` bullets in the PR body, not as GitHub issues (the repo has
  none). Merged so far: `m0 monorepo scaffold` (#1), `m1 rules engine` (#3).
- Use `npx -y gh-axi ...` for GitHub operations (a hook redirects plain `gh`).
- **Every PR that changes what players see carries before/after screenshots** (frames for an
  animation) in a `## Screenshots` section of its description — the user asked for this. The
  harness and upload scripts are in `scripts/pr-media/` (see its README); images live on the
  `pr-media` branch, uploaded through the GitHub API.

## Milestones

- **M0 — monorepo scaffold.** Done.
- **M1 — rules engine.** Done: deck/shoe, seeded shuffle, deal, view projection, meld validation,
  scoring + book classification, reducer (draw / takePile / playMelds / discard), lay-down minimum
  with book bonuses, foot transition (with and without a discard), Marva rule, red/black threes,
  take-pile feasibility solver, go-out conditions, round scoring, stock exhaustion, legal-move hints,
  property tests, golden-game replay.
- **M2 — server.** Done, split into four PRs so each was independently green:
  - **M2a — contract + default policy.** Done. `TurnTimers` replaces the old per-stage `StageTimers`, the
    socket contract lands in `@hf/shared/protocol.ts`, and `defaultAction` / `chooseDiscard` land in
    `@hf/engine/policy.ts` with the lay-down search extracted to `plan.ts`.
  - **M2b — rooms and transport.** Done. `RoomManager` (collision-free codes from a no-look-alike
    alphabet, case-insensitive lookup), `Room` (seats, seat tokens, host, pause, log, projection),
    `socket.ts` (ack callbacks, per-seat broadcast), `InMemoryActionLog` behind an `ActionLog`
    interface, and `clock.ts` with an injectable `Clock` + `FakeClock`.
  - **M2c — clock, pause, disconnect.** Done. Per-room turn clock (base -> increment per action ->
    hard cap, discard-only grace stacked on top), pause that credits back exactly the frozen time,
    reconnect grace, absent-player fast-forward, and abandoned-room reaping in `RoomManager`. Every
    timer test runs on `FakeClock` — nothing sleeps. Restart-from-log is deferred with the rest of
    persistence to M4.
  - **M2d — runnable entrypoint.** Done. `env.ts` parses `PORT` and the `HF_`-prefixed operational
    settings, `main.ts` binds the port and closes the rooms down on SIGTERM/SIGINT, and `tsx` runs it
    from source. Before this, `createServer` existed but nothing called it: the server was a library
    with no way to start one.
- **Reaping abandoned rooms is M2c work, and it is not optional.** A table where every seat is on the
  default *never ends the round*: `defaultAction` never melds voluntarily, so nobody gets down and the
  stock reshuffles out of the discard pile forever. Pinned by a property test in
  `invariants.property.test.ts`.
- **M3 — client.** Done, split into four PRs on the M2 pattern; the game is playable end to end.

  - **M3a — scaffold and the session layer.** Done. Vite + React 19 + Tailwind 4 + Zustand + React
    Router, jsdom/Testing Library set up, the typed socket wrapper with promise-shaped acks,
    `SeatCredentials` persisted for reload recovery, the zustand session store, and server-time
    anchoring. Also the protocol change below: `LegalHints` now rides in every `ViewUpdate`.
  - **M3b — lobby.** Done. `Home` (name, join by code, or open a table with a preset and mode),
    `Lobby` (shareable link, seat list with connection dots, host-only deal, leave), `actions.ts` as
    the one place that sequences a request against the store, `roomCode.ts` for normalizing what a
    person types, and auto-`resumeSeat` on load. Also moved `ROOM_CODE_ALPHABET`/`ROOM_CODE_LENGTH`
    and `MIN_PLAYERS`/`MAX_PLAYERS` into `@hf/shared` (re-exported from the server) so the client can
    validate a code and count seats without a second copy of either.
    Leave is a real `leaveRoom` request, not just forgetting the seat locally — otherwise the
    departed player's still-open socket held the seat (and the host) forever. In the lobby the seat
    is removed and the rest close up, so the server's socket sessions are keyed by **token, not
    seat number**, `resumeSeat` acks the resolved `SeatCredentials`, and a per-socket `seat` event
    tells a moved client its new number. Once dealt, the seat stays and is marked `left`, which
    `seatIsAbsent` treats as grace already expired. Only the seat's current owner socket may leave.
  - **M3c — table.** Done. `PlayingCard` (SVG, so a card scales with no assets and its rank and suit
    are real text), `Melds`, `Seats`, `TurnClock`, and the `Table` route. Hand ordering
    (`handOrder.ts`) groups cards by how they play rather than by rank: naturals ascending, then black
    threes, then wilds, then red threes, because a rank-only sort scatters the wilds to both ends and
    drops both kinds of three among the naturals. Draw and take-pile are wired; both are driven by
    `hints`, never by a local guess. Accessible names are load-bearing, not decoration — they are how
    the tests find one card among fourteen.
  - **M3d — staging and commit.** Done. `staging.ts` holds a lay-down as a plain value with pure
    transitions, and `previewLayDown` **mirrors `applyPlayMelds` step for step** — the same
    `validateMeld` / `naturalRank` / `cardValue` / `classifyBook`, the book bonuses that count toward
    the minimum, and the Marva waiver. It is a preview, never an authority; the point of reusing the
    engine's predicates is that it cannot quietly disagree with the answer. `StagingPanel` shows the
    running total, `Hand` rings the cards owed to the pile, and the discard is gated on the play phase
    plus a settled obligation. Also added `pickedUp` to `PlayerView` (see below).

- **`PlayerView.pickedUp` carries the viewer's own take-pile obligation.** Added in M3d because
  without it the client cannot say why a discard is about to be refused, or which cards would settle
  it. It is the viewer's own information — those cards are in the hand they can already see — and it
  is projected only for the receiving seat; `OpponentView` has no such field, so another seat's is
  unrepresentable rather than merely omitted. `view.test.ts` pins all of that, per the rule that any
  change to `view.ts` or `PlayerView` needs an assertion there.

- **A wild needs a target before it can be staged.** A wild has no rank of its own, so `stageCard`
  attaches it to the *focused* group and refuses to guess otherwise — guessing would be guessing at
  the only decision a wild involves. A natural takes focus as it is staged, and the "Add to Ks"
  buttons focus a rank whose book is already down, which is the only way to aim a wild at a book when
  no natural of that rank is left in hand.

- **Legality hints cross the socket; the client does not compute them.** `LegalHints` moved from
  `@hf/engine/legal.ts` to `@hf/shared` (re-exported from the engine, so existing importers are
  unaffected) and `Room.viewFor` now fills it in per seat. The reason is structural: `canTakePile`,
  `canGoOut` and `meldableRanks` are decided by predicates that read the whole `GameState`, and a
  client only ever holds its own `PlayerView` — so the alternative was a second copy of the legality
  rules in the UI, free to drift from the reducer. It leaks nothing (booleans, a seat, and ranks, all
  about the seat's own cards and the face-up pile), and the wrong-seat bug is the one that matters:
  computing them for `currentSeat` instead of the recipient both misleads that client and tells it
  something about another hand. Pinned in `room.test.ts` and over the wire in
  `socket.integration.test.ts`, and both wrong-seat mutants were confirmed killed.
- **M4 — deploy.** Server on Fly.io, client on Vercel, Postgres on Neon. **Superseded by M5**: the
  Fly/Vercel/Docker files were removed when hosting moved to Cloudflare (the M4b persistence and
  Node host remain, for local play and self-hosting).
  - **M4a — keeping a seat across a reconnect (PR #12).** A new transport connection is a new
    socket to the server, and a seat belongs to a socket only once it has presented the token — but
    the client used to reclaim its seat only on page load. So any network blip, and *every server deploy*,
    left the tab showing a connected table whose moves were all refused as "not seated" while the
    server played the seat after the grace. `reclaimOnReconnect` (in `actions.ts`, wired in `App`)
    re-sends `resumeSeat` on every reconnect while the store holds a seat. `reclaimSeat` tells
    **gone** (refused: discard the credentials, go home with a notice) from **unreachable** (no
    ack: keep them, the next reconnect retries) via `NO_RESPONSE` — before this, a slow server on
    load also threw the stored seat away. `reconnect.integration.test.ts` is the client's first
    test against a real server (`@hf/server` is a client devDependency for it), because only a real
    server can say whether the new socket is actually seated.
  - **M4b — persistence and deployment.** `store.ts` defines `RoomStore` (a `RoomRecord` per room —
    seating, dealt, paused — plus its `LoggedAction` log) with `InMemoryRoomStore` for tests and
    `PostgresRoomStore` (`postgres.ts`) for production: versioned `MIGRATIONS` under an advisory
    lock, and `WriteBehind`, an ordered queue that retries then logs and drops. `Room.restore`
    replays the log over a fresh deal and **refuses** a room that does not add up rather than
    rebuilding a different game; `RoomManager.restore` closes and reports those. Rooms are keyed by
    `uid`, not code (codes recur). `remove`/`sweep` close a room in the store; `disposeAll` (a
    shutdown) deliberately does not. `startFromEnv` opens `DATABASE_URL`, restores before
    listening, and **refuses to boot** if a configured database is unreachable or its rooms cannot
    be loaded. Shutdown is bounded: `WriteBehind.close` stops retrying, waits at most
    `DEFAULT_SHUTDOWN_DEADLINE_MS` (20s, pinned as a literal — it must stay under `kill_timeout`
    30s in `fly.toml`), then abandons the rest with one log line naming every abandoned write, so a
    DB outage mid-deploy rolls those rooms back a few moves on record. `/healthz` for Fly.
    Deploy files: `Dockerfile` (prod-only install; `node --import tsx src/main.ts` so the server
    itself gets SIGTERM), `fly.toml` (one machine, `rolling`, never bluegreen — two servers would
    write the same rooms), `vercel.json`, `.github/workflows/deploy.yml` (Fly on green `main`, a
    no-op until `FLY_API_TOKEN` exists; the `workflow_run` path also requires a `push` event from
    this repository, because `branches: [main]` matches a fork PR's branch named `main` too). CI
    gained a Postgres service, the client build, and an image job that smoke-tests `/healthz` and a
    clean SIGTERM exit. No Docker on this machine, so the image was verified by replaying its steps
    in a scratch dir and running that tree as a real process through a SIGTERM restart against
    Postgres.
  - **A pending foot is picked up automatically** when the turn reaches that player (in
    `openTurn`, which `advanceTurn` and the go-out without a discard both use), replacing their
    draw; `applyDraw` no longer handles `footPending`. So an action log recorded before that change which contains a foot-pickup `draw` **no longer replays**: the
    logged `draw` meets a turn already in the play phase and is refused, and `Room.restore` closes
    such a room rather than rebuilding a different game. That is by design — nothing had been
    deployed, only local test tables were affected — so there is no compatibility code for it.
  - `pnpm start` does not forward SIGTERM (exit 143, no graceful shutdown) — never use it as a
    container command.
- **M5 — free hosting on Cloudflare.** The requirement was literally $0/month for a family game,
  always on. One Worker + one Durable Object per table code (`getByName(code)`); see DESIGN.md
  "Hosting: a Durable Object per table".
  - **M5a — one wire protocol.** Socket.io replaced by `@hf/shared/wire.ts`: `POST /api/rooms`,
    `POST /api/rooms/:code/join`, WS `/api/rooms/:code/socket`, JSON frames `{id,event,payload}` →
    `{ack,result}` or `{event,payload}`. `TableChannel` (server `table.ts`) is the per-table
    protocol both hosts drive; `lobby.ts` has the Node host's open/join. Seats taken over HTTP are
    disconnected until a socket presents the token.
  - **M5b — the Worker.** `TableObject` restores from storage in its constructor, accepts sockets
    with `ctx.acceptWebSocket` (hibernation), stores `{connection, token}` in each socket's
    attachment, and on wake re-seats them via `TableChannel.adoptSeat` — silently. `RoomRecord`
    gained `nextRoundReady`, `wentOn`, `nextRoomId` (Postgres column `waiting`, migration 3) so a
    wake does not forget them. The client pings `"ping"` every 25s (Cloudflare drops idle sockets
    at ~100s); the object answers via `setWebSocketAutoResponse` without waking.
  - **A running turn clock keeps the object awake** (a pending `setTimeout` blocks hibernation), so
    tables sleep only in the lobby, between rounds and while paused. Fine on the free plan (~450
    GB-s per hour of play vs 13,000/day). Moving the clock to alarms would need persisted deadlines.
  - **Testing gotchas:** `evictDurableObject` *waits* for pending timers ("still has active
    references") where a real restart would not — tests cancel the room's timer first
    (`stopClock`). Eviction with `webSockets: "close"` only affects hibernatable sockets.
    `compatibility_date` cannot be newer than the local workerd supports (2026-08-15 now).
- **A link to a closed table (2026-11-25).** `GET /api/rooms/<code>` (`tablePath`, `parseRoomPath`
  `what: "look"`) answers `Ack<TableLook {started}>` or `NO_ROOM` ("no room with that code", now a
  shared constant) on both hosts (Node `socket.ts` route, Worker `TableObject.look`, one DO request,
  none for a malformed code, which the Worker refuses as `NO_ROOM` itself); it seats nobody. Home,
  opened at `/room/<code>` without a seat, asks it once (`join/lookUp.ts` `lookUpTable`: `open` /
  `gone` / `unknown`; anything unreadable, or no answer within `LOOK_TIMEOUT_MS` 3000, pinned, is
  `unknown`) before opening the join card; `gone` forgets a stored seat and saved game for that code, sets `tableGone(code)` as the
  notice and goes to `/`. An unseated `/room/<code>` is Home inside `AppShell` (which now takes
  `children`), so the navigation stays. `clearCredentials(store, gone)` also removes the copy kept
  for every tab when it is that refused seat (`CredentialStore.removeShared`, same room and token):
  before, a seat only `localStorage` held survived its refusal and Home offered a Rejoin that led
  back to the same screen. `reclaimSeat` passes the refused seat.
- **Table lifetime (post-M5).** `Room.closing(abandonedMs)` is the one rule both hosts close tables
  by (Node `RoomManager.sweep`, the Durable Object's alarm via the `TableHooks.changed` hook):
  paused → `PAUSED_TABLE_MS` (30 min) after `pausedSince`; saved for later (family only, while
  paused) → `SAVED_TABLE_MS` (7 days); else abandoned → `abandonedMs` after the last seat left. A
  full lap of clock-played turns with no player move pauses the table itself (`idlePaused`, any
  mode, anyone may resume). **Saved games:** `saveForLater` pauses an unpaused table itself (works
  mid-turn and between rounds; refused once the match is over) and clears next-round readiness;
  while saved, `leave` only disconnects (never `left`, so the seat gets reconnect grace on resume),
  `readyForNextRound` is refused, and only the host may resume — or anyone if the host is not
  connected (`mayResumeSaved`). Client: a started room with `savedUntil` routes to
  `routes/SavedGame.tsx` (who is back, host's Resume, "Leave for now"); `savedGames.ts` keeps each
  saved game's own seat in `localStorage` (`hf.savedGames`), updated from every room/view via
  `noteRoom`, shown as Home's "Saved games" (the Rejoin banner hides a saved table), resumed with
  `resumeSavedGame` (a refusal forgets only that entry, never the stored seat). Real-server flow in
  `savedgame.integration.test.ts`. The pause bar sits under the header, above the players.
  Clock tests that let the server play many turns opt out with
  `RoomDeps.pauseWhenIdle: false`. Closing sends `tableClosed {reason}`; the client goes home with
  a notice. Reloading the home screen no longer auto-rejoins a stored seat — only the table's own
  URL does; Home's Rejoin reads the saved credentials.
- **Staying inside the free plan's Durable Object quota (2026-11-11).** The Workers free plan
  allows **100,000 Durable Object requests a day** for everything (and 100,000 Worker requests).
  On 2026-11-11 a Home render loop (#63) spent it in under two hours and every table went down
  until the reset, so three guards now stand between one bug and the quota:
  - **Tables close on time across sleeps.** `SeatRecord.disconnectedAt` is stored (null while at
    the table; absent from older records, and for bots). Before, `Room.restore` set every seat's
    `disconnectedAt` to now, so each alarm wake pushed an empty table's close half an hour on and
    set the next alarm: an abandoned table woke twice an hour forever (48 requests a day each).
    Now a person who had left keeps their time (unless the table is paused: then grace starts at
    the restore, as before, since the pause would give it back), `Room.setConnected` saves only
    when a seat's away-or-not differs from what the store holds (`storedAway`, so a hibernation
    wake that re-seats every socket writes nothing), and `TableObject`'s constructor calls
    `saveWhoIsAway()` after `rewire`, so sockets a restart took are recorded as gone from then. A
    record without the field (stored before this change) sets `leftAtUnknown`: if nobody comes
    back, `abandonedSince` is `createdAt`, so tables abandoned before the deploy close on their next
    alarm; the first `setConnected` clears it. Tests: `worker.test.ts` "closes a table everyone has
    left once its half hour is up, however often it slept" and the three after it;
    `room.restore.test.ts`.
  - **The client keeps the history a minute.** `historyCache.ts`: `loadHistory(post, user)` answers
    Home, History and Profile from a kept answer for `HISTORY_FRESH_MS` (60s, pinned), in memory and
    in `sessionStorage` (`hf.history:<userId>`, survives a reload), shares an ask in flight, and
    keeps a failure (a 429 included) for the minute too, so nothing retries in a loop. Even a
    screen re-rendered with a new `post` every time costs one request a minute (pinned in
    `serverPost.test.tsx`). `forgetHistory()` runs on sign in and out (`identity.ts`), on joining
    another table, leaving one, and a match ending (`session.ts`), and in `test-setup.ts`.
  - **The Worker caps reads per identity.** `limits.ts`: `READ_LIMIT` 30 history and replay reads
    (together) per user id per `READ_WINDOW_MS` 60s, fixed window, counted in the isolate's memory
    (at most `MAX_COUNTED` 10,000 ids, ended windows dropped first, then the oldest), checked in
    `index.ts` **before** the `UserObject` is addressed, so a refused read costs no Durable Object
    request. Answer: 429, `Retry-After`, `{ok: false, error: "too many requests; try again in a
    minute"}`. Per isolate, so not exact across Cloudflare's many isolates; a loop in one tab keeps
    hitting the same one. Cloudflare's rate limiting binding was not used: it is per location and
    eventually consistent too, and needs a namespace set up by hand. The client's `httpPost` turns
    any 429 into that refusal (even a non-JSON one); History and Home show nothing, Replay shows
    the sentence. Only these two routes (and bug reports since PR 18a, below) are capped: the others write (sit down, register, sign in)
    or are sockets, where the table's own rules apply. The Worker's entry module (`index.ts`) must
    export only classes and the handler: workerd refuses to start on a plain exported value, which
    is why `TOO_MANY_READS` lives in `limits.ts` (a test guards the entry's exports).
- **Phone layout (post-M5).** `usePhone` (`matchMedia("(max-width: 767px)")`) switches the table to
  a stacked layout: `OpponentStrip` chips with a modal melds sheet, the player's own melds in
  `MeldsPanel` (collapsible, `hf.compactMelds`), and the hand in even, non-overlapping rows of
  46px `medium` cards sized to the measured width (`evenRows`/`perRow` in `Hand.tsx`). The footer
  holding the hand is capped at `46dvh` and scrolls, so a small phone keeps the piles in view; for
  that reason a card's menu opens as a bottom sheet portalled to `document.body`, not above the
  card, where the scrolling footer would clip it. On a computer the other players are `Seats`
  boxes (melds as chips, Expand for cards; see redesign 5). jsdom has no `matchMedia`, so tests get
  the desktop layout by default; phone tests define `window.matchMedia` matching `PHONE_QUERY` and
  delete it afterwards.
- **Take-back and the latest move (post-M5).** `takeBack` (engine `takeBack.ts`) restores
  `GameState.turnBase`, the seat before the turn's first play; `withTurnBase` keeps the *first*
  base, and `withoutTurnBase` (in `core.ts`) clears it at turn end, at go-out, and when a play
  empties the hand into the foot (foot cards seen ⇒ earlier plays final). `PlayerView.playedThisTurn`
  is own-seat only (pinned in `view.test.ts`). Mutation-tested: all killed except one equivalent —
  `playedThisTurn`'s `state.currentSeat !== seat` guard, since a base only ever exists for the seat
  on turn. The server's `Room.noteMove` sets `ViewUpdate.lastMove`; the drawn card is stripped for
  every other seat (pinned in `room.lastmove.test.ts` and over the wire). The client's
  `useMoveNews` marks the player's own draw; others' moves show in the latest-move pill (`moveLine`).
- **Card animations.** FLIP, no library: `table/motion.ts` plans (pure, unit-tested) and
  `table/cardMotion.ts` plays them with the Web Animations API. Cards carry `data-motion` (their
  ids; a collapsed book or chip lists all of its cards), places carry `data-anchor` (`stock`,
  `discard`, `seat-N`), and zones carry `data-zone` (`hand`, `melds`, `pile`, `seat`). Only a card
  that changed zone slides — plus the hand closing up — because a meld that grew shifts the rest by
  layout alone; and a card scrolled out of view (clipped by a scrolling ancestor) is never flown,
  or its copy is drawn over the hand. The discard pile (`DiscardPile`, P2) always shows its top
  card with the real second card peeking out beneath and up to `PILE_EDGES_MAX` (4) edges behind,
  one per `PILE_EDGE_EVERY` (6) cards (`pileEdges`; its `count <= 2` guard is an equivalent mutant,
  the arithmetic gives 0 anyway). Its box is `discardLayout`, measured from the **rotated** corners
  of every card drawn (`cardCorners`): a box cut to the unrotated cards clipped the tilted card
  beneath on its left edge. Only the **top card's own element** carries `data-motion`, so a
  discard flies to that card, not to a copy of the whole drawing. Movement runs only when a new
  `lastMove.seq` arrives; jsdom has no `animate` and reduced-motion users get none, so tests see a
  static table. Verify visually with Playwright frames captured right after a change (headless
  Chromium needs `LD_LIBRARY_PATH` at the `pwlibs` conda env for nss/nspr/alsa on this machine).
  Since redesign 2 the faces, backs and piles in `cards/PlayingCard.tsx` follow the canvas's card
  kit: a `small` card shows only its corner index, larger ones the full face; the stock stacks one
  back per 14 cards up to 5 (`stockLayers`); `CountPill` writes the exact "Stock 58" / "Pile 11"
  under each pile. Motion attributes and accessible names are unchanged.
- **Sounds.** `table/sounds.ts`. Card sounds are recordings from Kenney's Casino Audio (CC0) in
  `client/public/sounds` (licence file beside them), loaded after the first gesture, with a
  synthesized flick standing in until they arrive; the round and match phrases and the turn's ding are synthesized with Web Audio.
  `soundsFor` (pure, tested) maps a change in `{moveSeq, moveKind, myTurn, result}` to sounds:
  **one** recording per move, by kind, however many cards it moves, a ding when the turn comes to
  this player, phrases for round and match end. Mute is per device (`hf.muted`). Since the
  2026-11-19 change list (item 22) `soundsFor` returns `Cue {sound, delayMs}` and the turn's
  sound is `ding` (`DING_PARTIALS`: five sines at a bell's inharmonic ratios over E6, 4ms attack,
  exponential decay of 1.2s for the strike note, the higher partials sooner; several times
  the reaction blip's peak), started `TURN_AFTER_CARD_MS` (250, pinned) after a card sound in the
  same moment, on the audio clock (`play(ctx, sound, recordings, delay)`), never a timer. Checked
  with Playwright under `--autoplay-policy=user-gesture-required` (pass
  `ignoreDefaultArgs: ["--autoplay-policy=no-user-gesture-required"]` too, or Playwright's own
  default wins): the discard's recording at `currentTime + 0.01`, the ding's five partials at
  `+ 0.26`, also with the tab staged hidden. Note that Playwright's `page.evaluate` counts as a
  user gesture and that its Chromium runs an `AudioContext` before any activation even under that
  flag, so the blocked path is covered by the jsdom tests, not by the browser.
  **The `AudioContext` is page-level, in `table/audio.ts`**, not per table. It used to be made on
  the first gesture *after the table mounted* and closed on unmount, and nothing resumed it once
  the browser suspended it (background tab, sleep, a call, an output switch). So a game dealt from
  the lobby was silent until the player tapped the table, and audio taken away mid-game stayed
  gone — sounds kept being scheduled into the dead context — until a tap (the mute toggle "fixed"
  it by being one). Now: `installAudio` (from `App` and `useTableSounds`) listens to gestures in
  the **capture** phase, makes the context at once if `navigator.userActivation.hasBeenActive`,
  resumes on `visibilitychange`/`pageshow`/`focus`/`statechange`, replaces a closed context or one
  a gesture could not resume within `STUCK_MS` (Safari's `interrupted`), and `withAudio` waits at
  most `LATE_MS` for a resume rather than queueing a burst. `useAudioBlocked` drives the speaker
  button's amber "Tap to let sound play" state; a tap that only unblocks does not mute. Verified
  end to end with Playwright under `--autoplay-policy=user-gesture-required`, instrumenting
  `AudioContext` to count sources started while not `running`.
- **Grabby Pants.** `engine/src/grabby.ts` (moved from the server in roadmap item 1, so replay and
  the scenario viewer derive the same holder) works out, from the action log, who last took the
  pile three times running **this round** (P1): 3 in a row (`GRABBY_STREAK`, pinned) earns the
  title, from nobody or from its holder, with no longer streak needed; the holder going on keeps
  it (`streak` counts up); another player drawing does not break a streak, only someone else
  taking the pile. The `nextRound` action resets it — nobody holds it and no streak carries over —
  so it stays a pure function of the log. Stats (items 5, 11) count each *earning* (a holder
  appearing or changing), not the holder at match end. The client's announcement keys on
  `seat:from`, so a lapse (null) is silent and a re-earning in a later round, even by the same
  player, is announced (pinned in `Table.test.tsx`). Sent as `RoomInfo.grabbyPants {seat, streak, from?}`. The
  client renames the holder "Grabby Pants" with a drawn icon (`table/grabby.tsx`), announces a
  new holder on every screen (through the shared `table/Celebration.tsx` overlay since item 2), and
  says "Grabby Pants" with the device's speech synthesis at its lowest pitch (unless muted; speech
  is unlocked on the first tap, like audio).
- **Marva Rule celebration (roadmap item 2).** `table/marva.tsx`: `useMarvaCelebration` shows
  `MarvaCelebration` (big "Marva Rule", drawn party horns, 80 pieces of deterministic CSS confetti
  from `Celebration`) when a *new* `lastMove` with `marva` arrives — never for the move the page
  opened on, nor on a `quiet` replay jump. Unless muted, `sayDeep("Marva Rule")` (the Grabby voice,
  generalized in `grabby.tsx`, with a give-up timer because some browsers never fire `onend`) is
  followed by the `airhorn` sound, which is **synthesized** in `sounds.ts` (detuned saws, soft
  clipper, band-pass, three stabs and a long blast): no scripted download of a DJ sample was
  available, and synthesis needs no asset. `useTableSounds` now returns `playSound` for one-offs.
  Reduced motion hides the confetti and the pop; the announcement stays. `Celebration` takes its
  duration as `--celebration-ms`, which the CSS animation reads.
- **Putting a celebration away (2026-11-19 change list, item 21).** `Celebration`'s `onDismiss`:
  after `CELEBRATION_DISMISS_AFTER_MS` (800, pinned) a click or tap anywhere on the overlay, or
  Escape, calls it; before then (and always without one) the overlay is `pointer-events-none` and
  Escape does nothing, so a tap meant for a card is never eaten. The three hooks
  (`useGrabbyAnnouncement`, `useMarvaCelebration`, `useAwardsCelebration`) return
  `Shown<T> {shown, dismiss}` (`Shown` in `grabby.tsx`); `dismiss` clears the hook's timer and
  stops the line being said: `sayDeep` returns a `stop` that cancels speech only if its own line
  started (it may still be waiting for voices) and makes sure `after` (the Marva horn) never
  runs. Tests: `Table.test.tsx` (Grabby, end to end through the table), `marva.test.tsx`,
  `recap.test.tsx`. Harness: `CLICK_AT` in `scene.mjs`. Mutation-tested with items 22 and 23's
  guards: 26/29 killed, 3 equivalent: `clearTimeout` in each hook's `dismiss` (the next
  announcement clears the stale timer itself, and a stale one only sets null over null) and, in
  `stop`, the voices fallback's (`speak` checks `finished` first).
- **Identity (roadmap item 4a).** `@hf/shared/identity.ts`: `UserCredentials {userId, secret}`
  (ids 16–64 and secrets 32–128 URL-safe chars, `isUserCredentials`), `normalizeName`
  (`MAX_NAME_LENGTH` 24), transfer codes `hf1.<id>.<secret>`. Server `users.ts` (host-agnostic):
  `UserStore` (`InMemoryUserStore`, `PostgresUserStore` from migration 4, reached through the
  optional `RoomStore.users()`), only a SHA-256 of the secret is kept, `registerUser` creates or
  confirms-and-renames (`existing: true` refuses an unknown id — used for transfers so a typo
  never mints an identity), `verifyUser`. `POST /api/users` on both hosts; create/join bodies may
  carry `user`, verified before the table sees it, and a failed check **seats the player
  anyway, anonymously**. `RoomPlayer.userId` / `SeatRecord.userId` persist with the seat (JSON
  column, no migration), travel to the next game, and are **not** in `RoomInfo`. On Cloudflare
  each identity is its own `UserObject` Durable Object (`USERS` binding, migration tag `v2`) —
  chosen over D1 because it needs no resource created by hand and fits the free plan; the Worker
  checks the id's shape before addressing an object by it. Client `identity.ts`: identity made
  on first need (`hf.identity`), name remembered (`hf.name`, pre-filled on Home),
  `prepareIdentity` registers on sit-down (replacing an identity the server says is someone
  else's, giving up after `REGISTER_TIMEOUT_MS` 4s rather than blocking), and the "Use your
  profile on another device" panel shows/accepts transfer codes (since item 15 inside
  `AccountPanel`, which lives on the Profile page, under "Add a device"). Seat tokens remain
  the only authority to act. Server DB tests now drop `users` too when they wipe.
  `UserStore.put` resolves whether it wrote and refuses, in the same step, to overwrite a record
  that changed since it was read (a version compare-and-set since item 15; Postgres `insert ... on
  conflict do nothing` / `update ... where version = $prev returning`), so a race is never lost
  quietly.
  A store that fails never costs a seat: `verifyUser` (and the Worker's `verified`) answer null,
  and the Node `route` catches any rejection and answers 500 instead of letting an unhandled
  rejection kill the process. The Profile page's account panel registers the profile (see redesign 8) and shows the code
  only once the server knows it.
- **Signing in (roadmap item 15, accounts).** Design in DESIGN.md "Signing in". `@hf/shared/identity.ts`:
  `CLAIM_PATH`/`SIGN_IN_PATH`/`PASSWORD_PATH`/`SIGN_OUT_PATH` (`/api/account/*`), `SignedIn`,
  `parseUsername` (3–24 of `[A-Za-z0-9._-]`, trimmed, case kept), `usernameKey` (lower case),
  `isPassword` (8–128, never trimmed), `isUserId`, and the refusal strings (`WRONG_PASSWORD` is one
  answer for a wrong password and an unknown username). Server: `UserRecord` is now `{devices`
  (SHA-256 of each device's secret, oldest first, capped at `MAX_DEVICES` 20)`, username,
  version}`; **every write is a compare-and-set on `version`** (`put` writes only if the stored
  version is one less, none for version 1; `follows`), and `changeUser` reads, decides, writes and
  retries up to 3 times, else `TRY_AGAIN`. `upgradeUserRecord` reads a pre-15 record
  (`secretHash`) as one device at version 1 — Postgres migration 7 backfills the same, and the
  version **must** be 1 for those rows, since `put` treats version 1 as an insert (version 0
  was a real bug, caught by the migration test). `provenUser`. `accounts.ts`: `LoginStore`
  (`InMemoryLoginStore`, `PostgresLoginStore` — table `logins` — via `RoomStore.logins?()`, same
  versioning), `claimUsername` (claims the login, then records it on the identity, giving it back
  if the identity took another meanwhile), `signIn` (mints a fresh device secret with
  `newSecret`), `changePassword` (needs the current password; keeps only this device),
  `signOut`. PBKDF2-SHA256 `PASSWORD_ROUNDS` 50,000 (free-plan CPU), `pbkdf2-sha256$rounds$salt$hash`;
  lock after `FREE_TRIES` 5 for `FIRST_LOCK_MS` 60s doubling to `MAX_LOCK_MS` 1h (`lockFor`, all
  pinned as literals); every wrong guess counts even concurrently (CAS retry in `unlock`).
  `registerUser` answers `username` too, so a device learns whether it is still signed in.
  Worker: `LoginObject` per username key (`LOGINS`, migration tag `v3`), `UserObject.load/save`
  (RPC used by the Worker's `accountStores`; only well-formed ids/keys address an object).
  Client: `identity.ts` `hf.account` (`loadAccount`), `claimAccount`, `signIn`, `changePassword`,
  `signOut` (forgets locally even if the server cannot be told); `prepareIdentity` refreshes
  `hf.account` and clears it on `IDENTITY_TAKEN`. `profile/AccountPanel.tsx` replaces Home's
  transfer-code panel (code kept, under "Add a device", for profiles without a username); signing
  in fills the Profile card's name with the profile's name. Tests: `accounts.test.ts` (contract in memory and
  Postgres), `account.integration.test.ts` (client, two devices' storage against a real server),
  Worker `signing in`. **Worker test storage outlives a test**, so each test there needs
  identities and usernames of its own. Mutation-tested: 41 mutants over `accounts.ts`, `users.ts`
  and the Postgres stores; all killed but 2 equivalent — `claimUsername`'s early
  `ALREADY_CLAIMED` check (the later one on the identity refuses and gives the username back, so
  the outcome is the same) and the decoy hash for an unknown username (timing only). Three died
  only after tests were added, one a real gap: **registering must not replace the device list**
  (it would sign out every other device on each sit-down).
- **Avatars (roadmap item 4b; fifteen parts since the avatar sheet, December 2026).**
  `@hf/shared/avatar.ts`: `AVATAR_PARTS` (faceShape, skin, nose, eyes, eyeColor, brows, glasses,
  mouth, hair, hairColor, facialHair, headwear, outfit, outfitColor, background, in the sheet's
  order; **only ever add** ids, the whole table is pinned in `avatar.test.ts`), `isAvatar`
  (exactly the fifteen known parts, nothing else, not an array), `parseAvatar` (copies part by
  part, **or upgrades a first-version picture**, null otherwise), `defaultAvatar(seed)` (FNV-1a +
  per-part mix of a name; the first five picks are made exactly as before, then the new parts).
  **The first version's five parts stay readable:** `LEGACY_AVATAR_PARTS` (background, skin, eyes,
  mouth, top; frozen), `LegacyAvatar`, `StoredAvatar = Avatar | LegacyAvatar` (what seat and match
  records hold: nothing stored is rewritten), `fromLegacyAvatar` (old glasses/shades eyes become
  the `glasses` part, moustache/beard mouths `facialHair`, a hat `headwear` over cropped hair, the
  mohawk pink, shirt colored after the old background) and `currentAvatar(stored)`, called by
  `Room.restore`, `faceOf`, `AvatarFace` and `EmoteFace`. Every avatar made here lists its parts in
  `AVATAR_PARTS` order (`data-avatar` strings rely on it). Create/join
  bodies may carry `avatar`; both hosts `parseAvatar` it and an invalid one seats the player
  without, never refuses. The server threads `SeatProfile {userId?, avatar?}` through
  `Room.join` / `RoomManager.join` / `openTable` / `sitAt` / the Worker's `open`/`sit`/`sitNext`
  (replacing the bare `userId` argument). `RoomPlayer.avatar` / `SeatRecord.avatar` persist with the
  seat (players JSON column — no migration), travel to the next game, and **are** in
  `RoomPlayerInfo` (public; absent rather than undefined when none). Client: `profile/avatarStore.ts`
  (`hf.avatar` per device, `faceOf(player)` = chosen or `defaultAvatar(name)`; named apart from
  `Avatar.tsx` because the two differ only by case), `profile/Avatar.tsx` (`AvatarFace`, SVG,
  `useId` ids per face, `data-avatar` lists the part ids for tests), drawn by
  `profile/avatarArt.ts`, a port of the approved "Soft Avatar Sheet" artifact (the soft style
  only): pure functions building an `SvgNode` tree (`profile/svgNode.ts`: `el`, `grp`, `Bld`,
  `n` rounding as the sheet's `+v.toFixed(2)`, `toMarkup`, `renderSvg` to React), a head and
  shoulders on a 100-unit tile, `TILE_RADIUS` 26, the sheet's color tables, lighting and shadow
  defs; anything ringing a face is a rounded square to match; the favicon and PWA icons are the
  shell charcoal with a green back card. `profile/AvatarEditor.tsx` (preview, "Change picture"
  opens the parts under four tabs, Face, Eyes, Hair, Style, as the sheet groups them, a row per
  part drawn as whole faces, Shuffle, "Use the one from my name"). Shown in the lobby, seat boxes, phone strip chips, and reaction bubbles (own
  too). `withGrabbyName` sets `avatar: faceOf(p)` so the renamed holder keeps the face of their real
  name. **Per device, not on the identity** (like `hf.rules`): storing it on the identity needed a
  users migration and a transfer that carries it, which waits for accounts (item 15).
- **Quick reactions (roadmap item 3).** A fixed list, `REACTIONS` in `@hf/shared/protocol.ts`
  (**only ever add**: an id may be in flight to an older client; pinned in `protocol.test.ts`; the picker tells a phrase from an
  emoji by `text === label`, so a phrase's label must be its text); only an id crosses the wire
  (`isReactionId` is the server's check), so there is nothing to moderate. `react {id}` →
  `Room.react` (seat valid, id valid, and a per-seat token bucket in `server/src/reactions.ts`: burst `REACTION_BURST` 3, one more per
  `REACTION_REFILL_MS` 2s, on the injected clock) → `TableChannel` acks and sends `reaction
  {seq, seat, id}` to every seated connection, the sender too. Never logged, never in the record:
  the bucket lives in memory and a wake simply refills it. Client: `session.reactions` keeps the
  last `KEPT_REACTIONS` (16), reset with the table, and drops an id `isReactionId` does not know
  (a tab loaded before a deploy that added one; `ReactionBubble` draws nothing for one too); `table/reactions.tsx` has the picker (menu on a
  computer, opening towards the side with room; bottom sheet portalled to `body` on a phone),
  `REACTION_COOLDOWN_MS` (1.5s) rest after sending, and `useReactionBubbles`, which shows each
  seat's latest for `REACTION_SHOW_MS` (5s since P2, pinned as a literal; the bubble's CSS fade
  reads it through `--reaction-ms`, so the two cannot disagree; the phone sheet is capped at
  `70dvh` and scrolls) inside its seat box (the seat lists scroll, so a bubble outside the box
  would be clipped; on a computer it sits inside the box's top, `inset`) and by the player's own
  hand. Since PR 12b the hook is `useSeatBubbles`, shared with chat. Reactions already in the store
  when the table mounts are not replayed. "Mute other players' reactions" is per device
  (`hf.muteReactions`) and hides theirs and their blip sound, never your own. A watched table
  (`controls` null) has no picker. Emoji need a colour emoji font: real devices have one, headless
  Chromium does not (see `scripts/pr-media/README.md`, `EMOJI_FONT`).
  **Emotes and the picker (2026-11, Clash-style; redrawn from the avatar sheet, 2026-12).** The
  picker offers `PICKER_EMOTES` (12: laugh, cry, angry, thumbs-up, wow, party, grimace, cool,
  kiss, pick, shrug, yell, labels as the sheet: Laughing ... Smug, Kiss, Nose pick, Shrug, Yell;
  grimace is "Chattering") and `PICKER_PHRASES` (14, the user's order), both in `protocol.ts` and
  pinned in `protocol.test.ts` with the whole `REACTIONS` id list (38 ids; cap 40). Old ids stay valid and are still drawn (an emoji bubble or
  a phrase) when an older page sends them. New phrase ids: `good-game`, `thanks`, `hewf`,
  `wow-phrase`, `bruh`, `marva`, `you-stink`, `crud`; `i-hate-you` kept its id, text now "I hate
  you!". An emote is the sender's own avatar with an expression: `table/emotes.ts` (pure: `EMOTES`,
  the sheet's eyes, mouth, extras, motion and brow/jaw overrides per emote, `isEmote`,
  `emoteFace` takes glasses off only for the emote that brings sunglasses), `table/emoteArt.ts`
  (the sheet's hands, props, confetti and composition, `EMOTE_VIEW_BOX` "-16 -24 132 130"),
  `table/EmoteFace.tsx` (`data-still` draws it with no motion classes: the picker's pictures).
  CSS in `index.css`: the sheet's keyframes and timings under an `emote-` prefix (`.emote-m` and
  `.emote-m-<motion>` move the whole face about 50px 55px, `.emote-p` and `.emote-p-<part>` move
  a part about its own box), so Tailwind's `bounce` and `p-*` never collide. Reduced motion stops
  `.emote-m` and `.emote-p` exactly as the sheet does (the tears' dash flow, `.emote-p-stream`,
  keeps running there too). **Fidelity is checked against the artifact itself**, not by eye: the
  PR that ported it bundled `AvatarFace`/`EmoteFace` and loaded them beside the artifact's own
  `svgFor`/`emoteSvg` in one Chromium page, compared canonical markup (ids renumbered, empty
  groups unwrapped, the class prefix stripped) for every part option and every emote on five faces,
  then pixel frames paused at fixed times with the Web Animations API. A gotcha found doing it: the
  sheet's general `.p` rule comes after `.p-horn`, so the approved horn unrolls from its middle. `ReactionBubble` takes `at`
  (`box`/`chip`/`hand`, replacing `inset`); an emote renders a marker span with the status in the
  seat and the face portalled to `body` (`fixed`, placed every frame from the marker, hidden while
  the marker is scrolled out of a clipping ancestor), so neither a chip nor a short seat box clips
  it. `EMOTE_SHOW_MS` 3000 (pinned, `--emote-ms`), phrases keep `REACTION_SHOW_MS`; `shownFor(id)`.
  Sound: `reactionSound(id, own, now, playing)` in `sounds.ts` is the one decision (emote: its
  recording `EMOTE_RECORDING[id]`, own too, one file per emote; at most `EMOTE_SOUNDS_AT_ONCE` 2
  overlapping for `EMOTE_SOUND_MS` 1800 each; another player's phrase or old emoji: the blip; own phrase or unknown
  id: none). Recordings `public/sounds/emote-*.mp3`, one per emote (sources in `LICENSE.txt`), loaded
  with the card sounds, the blip standing in until loaded, gain `EMOTE_GAIN`. Harness: `EMOTE=<id>`
  with mode `react` (Cyrus and the viewer), `REDUCED_MOTION=1`.
- **Chat at the table, server half (change list item 5, PR 12a).** Shared: `CHAT_MAX_LENGTH` 200
  (code points, `chatLength`), `normalizeChat(value)` (whitespace to single spaces, control
  characters and bidi overrides/isolates stripped, trimmed; null when not text or empty, which is
  also the client's "anything to send?" check), `ChatMessage {seq, seat, name, text, at}` (`name`
  because lobby seats close up), request `chat {text}`, events `chat` (to `audience()`, sender and
  watchers included) and `chatBacklog` (per socket, the kept history oldest first, possibly empty,
  meant to replace what the screen holds; sent on `resumeSeat`, so on every join too, and on
  `watchRoom`; not on `adoptSeat`/`adoptWatcher` after a wake). Server: `chat.ts` (`CHAT_BURST` 5,
  `CHAT_REFILL_MS` 2s, `CHAT_KEPT` 50, all pinned as literals; `ChatLimiter`), the token bucket is
  now `SeatLimiter` in `reactions.ts` (`ReactionLimiter` extends it). `Room.chat(seat, text)`:
  seat, empty, length, then budget (refusals cost no token); seq `max(last + 1, now)`; keeps the
  last 50 (`chatHistory()`) and calls the optional `RoomStore.saveChat(uid, messages)`;
  `Room.restore` takes `StoredRoom.chat`. Watchers are refused as `NOT_SEATED`. Never in the
  record, the log, a match record or a replay (pinned in `room.chat.test.ts`). Node: memory only
  (neither `InMemoryRoomStore` nor Postgres implements `saveChat`, so a restart forgets it).
  Worker: `DurableRoomStore` key `chat:<uid>` (rewritten per message, read by `current()`, deleted
  by `closeRoom`). Cost (DESIGN.md "Chat at the table"): one incoming WebSocket message (1/20 of a
  DO request) and one written row per message. Tests: `room.chat.test.ts`, `protocol.test.ts`,
  `socket.integration.test.ts` "chat over the wire", `worker.test.ts` "chat at a table" (sleep and
  `webSockets: "close"` eviction, closing). Mutation-tested: 33/33 killed (shared, server, Worker).
- **Chat at the table, client half (change list item 5, PR 12b).** Store (`session.ts`): `chat`
  (last `KEPT_CHAT` 50, pinned; `applyChat` keeps seq order and drops a seq already held, so the
  sender's echo and a history overlap are shown once; `applyChatBacklog` replaces the list) and
  `chatHistoryThrough` (newest seq that came as history, only ever raised: history is never news,
  so a reload neither bubbles nor counts it; a line said while disconnected arrives with the
  history and is only listed). `seat()` on another table does **not** clear chat: the new table's
  `chatBacklog` arrives before `createRoom`/`joinRoom` resolve (pinned by
  `chat.integration.test.ts`), so the backlog replaces it; `leave()` and `Watch`'s cleanup clear
  it. `attachSession` routes `chat`/`chatBacklog`. `actions.sendChat(socket, text)` sends
  `normalizeChat(text)` and resolves null or the refusal string (never the table's notice);
  `NOTHING_TO_SAY` without a round trip. `TableControls.chat`; `TableView` props `chat` and
  `chatOldThrough` (Table and Watch pass them; a lesson or replay has none). Chat exists only when
  `chat` is given and at least two seats are people (`chatOn`). `table/chat.tsx`: `ChatPanel`
  (list `Messages`, input `Message`, Enter submits the form, Send, "n of 200" from 181, refusal as
  `role="alert"` kept until the text is edited, "Mute chat" `hf.muteChat`, watchers get "Watching:
  only the players at the table can chat."), pure `unreadCount`/`unreadBadge` ("9+")/`latestSeq`.
  Computer: `SidePanel` gets tabs Scores and Chat (`hf.sideTab`, tab names "Chat, n unread"),
  and on the rail "Show chat, n unread" opens the Chat tab; labels "Hide/Show scores and moves"
  kept. Phone: header button "Chat" / "Chat, n unread" (dot `data-unread`) opens `Sheet` "Chat".
  Read = Chat tab open and panel shown, or the sheet open; messages in the store when the table
  mounts count as read. Bubbles: `useSeatBubbles` (replaces `useReactionBubbles`) merges each
  seat's latest reaction and others' chat by arrival order; `ReactionBubble` takes a `SeatSaying`
  (a chat line is one line, truncated, `data-chat`) and `inset` (computer seat boxes: inside the
  box's top, since the seats part scrolls and clipped a bubble over its edge, reactions included).
  Chat blips with the reaction sound unless chat is muted. Tests: `session.test.ts`,
  `actions.test.ts`, `Table.test.tsx` "chat at the table" and "sound", `Watch.test.tsx`,
  `chat.integration.test.ts` (real server: both ways, refusals and the budget, watcher, reconnect).
  Harness: `CHAT=1`, mode `chat`, action `chat`.
- **Bug reports, server half (change list item 31, PR 18a; full context since the follow-up to
  #84).** Shared `reports.ts`: `REPORTS_PATH` (`/api/reports`), `REPORT_TEXT_MAX` 2000,
  `MAX_REPORT_BODY_BYTES` 256 KB (what a client may send, `{at, text, context}` as UTF-8 JSON),
  `MAX_REPORT_BYTES` 512 KB (a kept report with the table attached; a Durable Object value may be
  2 MB), `ReportBody {text, room?, context?}`, `BugReport {id, at, text, context, table?,
  truncated?}`, `ReportTable` (`{code, attached: true, record}` or `{code, attached: false,
  reason}`), `ReportTableRecord` (code, uid, config, seed, firstSeat, seats without tokens and with
  `connected`/`host`, pause/saved fields, `nextRoundReady`/`wentOn` as seats, every
  `LoggedAction`, the full `GameState`, chat), `ReportsPage {reports, more}`, `jsonBytes`,
  **`scrubSecrets(value, known?)`** (values under `SECRET_KEY` /token|secret|password|passwd|
  authorization|cookie/i become `REMOVED`, then those values and `known` ones of 8+ characters
  are cut out of every other string and key), `secretsIn`, and **`fitToBytes(value, max, plan)`**
  (largest section first; a list drops its oldest entries until no larger than the next section or
  the whole fits; anything else becomes `TRUNCATED`; `plan.last` cut after everything, a list there
  keeping its start; the cuts listed as `truncated` at the root). Server `reports.ts`:
  `parseReport` (text, context object, body cap, context scrubbed, `room` via `reportRoomCode`, a
  well-formed code or null), `tableForReport(room)` (`{record, tokens}`), `reportEntry(draft,
  table, tokens)` (scrubs the room's tokens from the whole report, fits to 512 KB with the table's
  `actions`, `state`, `players`, `config` cut last in that order; null if it cannot fit),
  `NO_TABLE`/`TABLE_UNREACHABLE`, `REPORTS_KEPT` 200, `REPORTS_PER_READ` 16, `ReportStore.since(at,
  after?)`, `parseSince`/`parseAfter`, `bearerMatches`, `reportMarkdown`/`reportsMarkdown`
  (summary list first, each section in a `<details>` block with its size), `reportReplay(report)`
  (an engine `GameLog`: config, `{seed, playerCount, firstSeat}`, actions, names); limits pinned as
  literals. Node: `POST /api/reports` (body read up to twice the cap) attaches the table from
  `manager.get(code)` and logs one line (id, bytes, table, text); no GET. Worker: `ReportsObject`
  (`REPORTS` binding, migration tag `v4`, one object `REPORTS_OBJECT`; key `report:<12-digit id>`,
  `next` counter, deletes `id - 200` on each add). `add(draft)` asks
  `TABLES.getByName(code).reportRecord()` (a `TableObject` RPC) when the draft names a table,
  **fail soft** (a missing table or a thrown call is kept as `attached: false` with the reason),
  fits in the object (its CPU allowance, not the free-plan Worker's), answers the id or null
  (`REPORT_TOO_LARGE`). `POST /api/reports` validates, then `limits.ts` `REPORT_LIMIT` 5 per
  `REPORT_WINDOW_MS` 1h keyed by `reportKey` (`cf-connecting-ip`, else a well-formed
  `context.userId`, else `anonymous`) before any object is addressed, 429 `TOO_MANY_REPORTS`.
  **Cost: two DO requests for a report naming a table (the reports object and the table's), one
  otherwise, none for a refused one; one per page of 16 read.** `GET
  /api/reports?since=<ms>&after=<id>` answers a `ReportsPage` and needs `Authorization: Bearer
  <REPORTS_TOKEN>`; 404 while the secret is unset, 401 for a wrong token. **Set the secret:** `pnpm
  --filter @hf/worker exec wrangler secret put REPORTS_TOKEN` (paste a long random value, e.g.
  from `openssl rand -hex 32`, and keep it). **Pull:** `REPORTS_TOKEN=<token> pnpm reports:pull
  --url https://<host> [--since 2026-11-20]` prints Markdown; `--out <dir>` writes
  `report-<id>.md`, `.json` and `.replay.json`; `--replay <id> [--out file]` prints that report's
  `GameLog`, which `buildTimeline`/`replay` play in a test, or paste it at the scenario viewer's
  `/scenarios/report` (dev only). (`scripts/reports/pull.ts`, typechecked by the root `typecheck`,
  tested end to end in `server/src/reports.pull.test.ts`; `HF_REPORTS_URL` instead of `--url`.)
  Locally: `wrangler dev --var REPORTS_TOKEN:<token>`. Worker tests set the token through
  `miniflare.bindings` in `vitest.config.ts`, and test the unset case by calling the handler with
  another `env`. Tests: shared `reports.test.ts`, `server/src/reports.test.ts`,
  `worker/test/reports.test.ts` (a real table attached with no token anywhere, a gone table, a
  table whose RPC throws, cap, paging).
- **Bug reports, client half (change list item 31, PR 18b; full context since the follow-up).**
  "Report a bug" is in the table menu (`TableHeader`, beside "Go to the main menu"; watchers too)
  and on Profile (a settings row on a phone, a Help card on a computer). `report/ReportSheet.tsx`:
  a required text box with a "what were you doing" hint and one disclosure line
  (`TABLE_DISCLOSURE` at a table, `PAGE_DISCLOSURE` elsewhere); no list, no checkbox, no JSON
  view (the user's decision: everything goes, the player need not see it). Sent once through
  `actions.sendReport(post, body)` (never throws). The facts are read as the sheet opens
  (`report/page.ts` `pageFacts`: build, route and history state, viewport, device facts, profile,
  logs, session store without functions, `storageDump` of every `hf.*` key in both stores, JSON
  parsed, and the known secrets), and cleared and fitted as it sends. `report/context.ts`:
  `TableReport {update, moveLines, lastMoves, roundOver, screen}` (`screen` is `TableView`'s own
  state: staging, chosen card, melding, busy, meld order, folded panels), `tableDetails` (room,
  the whole update, `own` hand/foot/melds with ids, hints, screen, lines, moves with a draw's
  card), `reportContext(page, table)` (`summary` first, then `page`, `user`, `table`, `logs`,
  `session`, `storage`), `reportBody(text, context, secrets)` (scrubs, names `room`, fits to 256 KB
  with `table.update` and `summary` last). `MOVE_RECORDS_KEPT` 200. `report/recorder.ts`: rings
  of `FRAMES_KEPT` 200 socket frames (scrubbed as kept; the secrets they carried remembered apart
  for the report's search), `CONSOLE_KEPT` 200 console lines of every level (`CONSOLE_LINE_MAX`
  2000), `NOTICES_KEPT` 50; `installConsoleLog(console)`, `installNoticeLog(useSession)` and
  `installErrorLog(window)` run first in `main.tsx`, and the socket is made with
  `connect(url, {onFrame: noteFrame})` (`@hf/transport`'s `onFrame` option, which never lets a
  recorder's throw reach the connection). `report/errors.ts` unchanged (`ERRORS_KEPT` 20).
  `table/audio.ts` `audioState()`. **Build id:** `vite.config.ts` defines `__BUILD_ID__` as `git
  rev-parse --short HEAD`. Tests: `report/context.test.ts` (every card is carried; no seat token,
  identity secret, saved game token, password or auth header anywhere), `report/recorder.test.ts`,
  `report/ReportSheet.test.tsx` (real storage and store holding secrets), `report.integration
  .test.ts` (a real Node server: a dealt table, the reporting seat's real frames recorded, the
  kept report has the record, replays to the table's state, and holds no secret). Mutation-tested
  over scrubbing, fitting, the caps, the attachment and the recorder (see the PR). Harness actions
  `report`, `profile-report`, `profile` (`REPORT_SEND=1`, `REPORT_SCROLL=1`).
- **"Report a bug" in the corner of every screen (2026-11-25).** `report/ReportButton.tsx`, rendered
  once in `App` (outside the routes): a small round bug button, `fixed` bottom-right, opening
  `ReportSheet`. At a table it attaches the table's details through `report/reportSource.ts`
  (`useTableReportSource`, called by `TableHeader` with its `report` prop; the newest mounted table
  wins and an unmount clears only its own; `currentTableReport()` is read as the button is pressed).
  A bar along the bottom edge lifts it by its height (and any gap below it) through the callback
  ref `useReportLift()` returns (CSS var `--report-lift`, the highest bar wins): the phone's
  `TabBar`, the `Player`'s playback bar, and `RoundResult`'s hidden round-over bar (after "Look at
  the table"), following its size. The phone round-result sheet does **not** lift it: the sheet is
  nearly full screen, and lifted by it the button landed on the header's trophy button. The sheet
  instead has 64px of bottom padding so its last row scrolls clear. On a phone table the foot sits
  by the hand's first row (`self-start`) and the footer has 3.5rem of bottom padding, so neither
  the foot nor the last card row is under the button; the phone replay's narration card has right
  padding so its text wraps clear of it. The table menu's and Profile's "Report a bug" entries
  stay. Tests: `ReportButton.test.tsx`, `ReportSheet.test.tsx` "from the corner button".
- **Scenario library and autoplay viewer (roadmap item 1).** Three layers, kept apart on purpose:
  - **Engine, `playback.ts`:** `buildTimeline(GameLog)` takes any `{ config, setup: {seed,
    playerCount} | {state}, actions, names?, moments? }` — a scenario, a golden game, a recorded
    match — replays it once (throwing `TimelineError` naming the step on a refused action), keeps a
    checkpoint every `CHECKPOINT_EVERY` (32) steps plus the last state asked for, and finds turn and
    round spans and the automatic moments (`pileTaken`, `gotDown`, `footPickedUp`, `grabbyPants`,
    `wentOut`, `roundEnded`, `matchOver`) for any input. Step `k` is the state after `k` actions.
    `describeMove`/`moveSeenBy`/`roundResult` (`lastMove.ts`) and `grabbyPants`/`grabbyHistory`
    (`grabby.ts`) moved here from the server so live tables and replays say the same thing; the
    server's `Room` now calls them. Golden-game recorders are exported as `@hf/engine/testing`
    (excluded from engine coverage: test support, not engine).
  - **`@hf/scenarios`:** `arrange(TableSpec, config)` builds a position from card shorthand (`KH`,
    `10S`, `JK`; suits required, so a three is never ambiguous) — named cards are claimed from a real
    shoe and the rest dealt from the seed, so every card exists exactly once. Scripts
    (`draw()`, `meld({ K: "KC KD KH" })`, `discard("9S")`, `moment(id, label)`, `autoTurns(n)`,
    `autoUntil("round" | "match")`) resolve against the active zone of the seat on turn. The
    autopilot is filler play only (not item 7's bot) and some seeds never finish a round once the
    shoe is melded out, so `autoUntil` gives up at `AUTO_ACTION_LIMIT` — pick seeds that end.
  - **Client:** `table/TableView.tsx` is the whole table, driven by props and an optional
    `TableControls` (null = watching: nothing clickable, no clock, the seat named instead of "your");
    `routes/Table.tsx` is now only the session/socket wrapper. `playback/` is the reusable player
    (pure `frameAt`, `playbackReducer`, `navigate.ts`, and `Player.tsx`) with no scenario knowledge;
    item 5's replay should only need a new data source. A frame goes through `project`,
    `legalHints` and `moveSeenBy`, and `frame.test.ts` checks no hidden card leaks at any step. A jump
    (seek, step back, instant speed) carries no `lastMove` and sets `quiet`, so nothing animates,
    sounds or announces; playing forward numbers each step afresh (`playedAs`). `scenarios/` is the
    dev route: mounted by `main.tsx` **instead of** the app at `/scenarios` (no socket), only in
    development or a build with `VITE_SCENARIOS=1` (the screenshot harness; declared on turbo's
    `build` env). The condition is written inline in `main.tsx` on purpose: imported as a flag from
    another module, Vite still emitted the viewer's chunk in production. Links: `/scenarios/<id>#moment=<id>`
    or `#step=n&seat=n&all=1`; `/scenarios/all` (`?moments=1` for windows around named moments).
  - **Adding a scenario** is one entry in `SCENARIOS` (`packages/scenarios/src/library.ts`): an id,
    title, description, config, a `TableSpec` or seed, names, a script, and optionally `watch`.
    `library.test.ts` replays every entry; add an assertion there that the scenario shows what it
    claims (it is easy to write a script that is legal but demonstrates nothing).
  - Mutation-tested: all new engine guards killed but one equivalent — the checkpoint cache's
    `cached.step >= base` bound, which only chooses the shorter of two replays to the same state.
- **Bot milestone — the RL agent.** A stretch goal, built on the finished game. Design not yet
  written; the section in `DESIGN.md` is a placeholder. Observation = `PlayerView` (by construction
  the agent cannot see more than a human), reward is end-of-round. The evaluation baseline is
  **not** `defaultAction`: that is a safe timeout default that never melds, so it never scores and
  never ends a round. The baseline is `heuristicAction` (roadmap item 7a, below).
  `LoggedAction.source` marks which moves were forced, so timeouts can be filtered out of any
  imitation-learning corpus.
- **Heuristic bot policy (roadmap item 7a).** `heuristicAction(view, config)` in `policy.ts`, beside
  `defaultAction`, plays to win: take the pile when `greedyLayDown` says the reducer would allow it
  and it holds at most `MAX_PILE_RED_THREES` (2, pinned) red threes; get down as soon as the
  lay-down reaches the minimum, or melds the whole hand under the Marva rule; once down, lay every
  natural that joins or opens a meld; spend wilds by `placeWilds`; otherwise discard by
  `discardFrom` (`chooseDiscard`'s judgement over a zone and melds rather than a `GameState` seat —
  the refactor that let the heuristic share it). It takes a **`PlayerView`**, not a `GameState`, so
  it cannot read a hidden card by construction; the property test also re-deals every card the seat
  cannot see and checks the move does not change (a peeking mutant was confirmed caught).
  Deterministic, no rng. Wilds: never on a clean book or on the clean meld nearest a book while a
  clean book is still owed; spent from the hand only to complete a book; from the foot also onto a
  *spare* clean book this play completes (more clean books than going out needs, too few dirty),
  then the unfinished meld nearest seven, then a dirty book (since the dirty-book rule below, one
  already down too). The spare-clean rule exists because without it a seat
  melded seven clean books, ran out of cards for a dirty one, and drew and discarded threes forever.
  **A wild is played, not thrown (2026-11-20, change list item 20):** `discardFrom` picks a wild only
  when the zone is all wilds; then `rescueWilds` plays every wild it can (highest value first, id
  tie-break) within the ratio: onto unfinished melds, nearest seven first, then onto dirty books,
  rank tie-break; never a clean book and never the guarded clean prospect (`guardedProspect`,
  shared with `placeWilds`). A wild is discarded only when no other meld takes one.
  **The rescue guards the prospect only from `PROSPECT_GUARD_SIZE` (4, pinned) cards**
  (2026-11-21, with the dirty-book rule); `placeWilds` passes 0 and guards it at any size.
  Measured with the scratch scripts of item 20 (wild discards: 300 heuristic-only matches at 2 to
  4 seats; stalls: matches that never end, over 40,000 = 8 batches of 1,500 level pairs and 1,000
  self-play matches at 2 and 3 seats, East Coast):

  | Policy | Wild discards East / West | Stalls (per 40,000) |
  | --- | --- | --- |
  | #77 (finished books closed, guard always) | 526 / 288 | 116 |
  | dirty books open, guard always | 259 / 67 | 109 |
  | rescue guard from 4 cards (shipped) | 210 / 55 | 127 |
  | rescue guard from 5 | 136 / 38 | 170 |
  | rescue guard from 6 (20,000 matches) | 88 / 29 | 95 per 20,000 |
  | no rescue guard (20,000) | 49 / 9 | 99 per 20,000 |
  | both guards from 4 | 206 / 54 | 148 |
  | both from 5 / 6 / never (20,000) | 92 / 52 / 44 East | 126 / 304 / 1,503 per 20,000 |

  So 4, in the rescue only, is the one that cut wild discards without stalls rising beyond noise.
  Before item 20 the count was 1,879. `heuristic.property.test.ts` asserts no wild is thrown while
  a meld other than the guarded one would take it. `defaultAction` is unchanged. Mutation (item
  20): 16 mutants, 15 killed, 1 equivalent (`break` vs `continue` when a wild finds no meld: every
  wild counts alike against the ratio, so none of the rest would either); the dirty-book rule and
  the threshold added 19, all killed.
  `arena.ts` has `playMatch(policies, config, seed, roundActionLimit)` (a seat per policy,
  `nextRound` dealt as the table would, **throws** on a refused or missing move, calls a round
  stalled after `ROUND_ACTION_LIMIT` 5,000 actions), `winners`, and
  `heuristicPolicy`/`defaultPolicy`. Tests: `reducer.heuristic.test.ts` (through `applyAction`),
  `arena.test.ts`, `heuristic.property.test.ts` (~650 random matches at 2–6 seats on both presets,
  plus mixed tables, plus 300 fixed-seed matches asserting >99% of rounds end, all by going out).
  Mutation: 68 mutants over the heuristic, `discardFrom` and the arena, 67 killed, 1 equivalent
  (table above). Measured (`pnpm bot:measure`, 500 matches per row, East Coast, as of the
  dirty-book rule): beats `defaultAction` in 99.0% / 96.8% / 88.3% of 2- / 3- / 4-player matches
  (West 99.0 / 96.9 / 88.5); against itself the seats split about evenly; every round of bot-only
  play ends but 1 in some 6,000. Levels: Hard beats Standard 58.8%, Standard beats Easy 94.8%,
  Hard beats Easy 90.3%. Tuning was done head to
  head (two copies, seats swapped): a red-three limit of 2 beat 1, 3 and 4; the clean-book guard is
  worth about ten points of win rate; spending wilds from the hand too, and avoiding discards an
  opponent's meld could use, made no measurable difference, so neither is in.
- **Rules editor (roadmap item 6).** `@hf/shared/rules.ts` now holds `EAST_COAST`/`WEST_COAST`
  (moved from `index.ts`, re-exported, so importers are unaffected; a value import of them from
  `index.ts` would be a cycle), `PRESETS`, `RulesPreset`, `RoomOptions {preset?, mode?, rules?}`,
  `RulesOverrides` (any subset of the rules; `scoring`/`timers` one value at a time; never `mode`
  or `preset`), `RULE_LIMITS` (every range, **pinned whole as a literal** in `rules.test.ts`),
  `baseRules(preset)`, and **`resolveRules(options: unknown): Ack<RulesConfig>`** — the one
  check. It refuses rather than coerces: unknown option/rule/score/timer names (so `__proto__` and
  misspellings are refused, and only known keys are copied into the result), out-of-range or
  non-integer values (timers in whole seconds), and inconsistent sets (`layDownMinimums.length !==
  rounds`, no books to go out, `capMs < baseMs`). Error strings are
  lowercase and name the rule, like the engine's. `configFor` is gone: `openTable` (Node) and the
  Worker's `POST /api/rooms` call `resolveRules` and answer a refusal before any table or code
  exists. `RulesConfig.preset?` records the starting preset (both presets carry it); records
  stored before it lack it, and `presetOf` falls back to the wild ratio. `changedRules(config)`
  names what differs from `baseRules(presetOf(config), config.mode)` (`rounds`, `scoring.joker`),
  `rulesOverrides(config, base)` is the minimal partial. The config was already stored whole in
  the record (Postgres `config` jsonb, the Durable Object's KV), so **no migration** was needed.
  Client: `rules/customRules.ts` (the choice as `{preset, mode, rules}`; `hf.rules` per device —
  moves to the identity later; a stored choice the server would refuse is dropped on load),
  `rules/ruleText.ts` (every rule in words, `was` = the preset's value when changed),
  `rules/RulesEditor.tsx` (folded "Change the rules" in Home's New table sheet; runs `resolveRules` per keystroke and
  disables "Open a new table" with the reason shown), `rules/RulesSummary.tsx` (lobby: changed rules
  up front beside the preset's value, all rules in a fold). Real-wire tests in
  `rules.integration.test.ts` (raw HTTP and the client transport), Worker tests in `worker.test.ts`,
  restore of custom and pre-editor records in `room.restore.test.ts`, `store.test.ts` and
  `restart.integration.test.ts` (in-memory and Postgres). Mutation-tested: 69 mutants over
  `rules.ts`, `customRules.ts` and `ruleText.ts`, 66 killed, 3 equivalent — `seconds`' integer
  check (a number that is a multiple of 1000 is already whole), `ruleLines` comparing the two
  texts instead of asking `changedRules` (each rule's words are one-to-one with its value), and
  `ruleLines` dropping the mode from its base (the mode was removed in December 2026, with the
  Competitive table mode: every table is a family table). The Marva celebration is keyed to
  `LastMove.marva`, decided from the table's own config: `marva.test.ts` checks it under custom
  minimums and card values.

- **Your-turn attention (roadmap item 10).** Client only. `table/attention.ts` is the pure
  decision: `signalFor({myTurn, away, reducedMotion})` → `none`/`steady`/`flash`, `frameFor(signal,
  base, beat)` → `{title, alert}` (flash starts on "Your turn!" and alternates with the page title
  every `FLASH_MS` 1000; reduced motion is a static `STEADY_PREFIX` and the alert icon, with no
  timer at all), `shouldNotify` (enabled, the turn has *just* become theirs, away, and never for the
  turn the page opened on), `notificationSpent`, `notifyState(permission, enabled)`. Pinned to
  literals and mutation-tested together with the hook: 47/47 killed. `table/turnAttention.ts`
  (`useTurnAttention(myTurn, label, muted)`) is the glue: away = `visibilityState === "hidden" ||
  !document.hasFocus()`, swaps `/favicon.svg` ↔ `/favicon-turn.svg` and puts back whatever href was
  there. `TableView` builds the ding's `Moment` once and passes `moment.myTurn` to both hooks, so a
  watched table (`controls` null) never flashes. Notifications: off by default, `hf.notifyTurn`,
  permission requested only from the bell's tap (callback-form `requestPermission` handled too),
  `silent` when muted, closed when spent or on unmount, and a constructor that throws (Android
  Chrome) is swallowed. The bell is hidden when `Notification` is missing and on the phone layout,
  and disabled when permission is `denied`. **jsdom's `document.hasFocus()` is always false**, so
  every table test counts as "away" and flashes the title; tests that care stub it with
  `vi.spyOn(document, "hasFocus")`. PWA: `public/manifest.webmanifest`, icons in `public/icons`
  (rendered from the SVGs by `packages/client/icons/render.mjs`), theme colour (and manifest background) the shell charcoal `#0f1215`,
  **no service worker** (Chromium 141 fires `beforeinstallprompt` without one — see DESIGN.md
  "Calling a player back to the table"). The Worker serves them as plain assets; `worker.test.ts`
  checks every icon the manifest names comes back as an image, not the SPA fallback page. For
  screenshots of the tab strip, Playwright pins every page as focused and visible even in a headed
  background tab, so focus has to be staged in the page, and its `reducedMotion` context option
  overrides Chrome's `--force-prefers-reduced-motion`.

- **Carrying on without a player (P3).** Engine: `removePlayer {seat}` (`removePlayer.ts`),
  accepted only between rounds, at a `family` table, for a seat still in, and never below
  `MIN_PLAYERS`; it appends `{seat, afterRound}` to `GameState.departed` and changes nothing else
  (the leaver is scored for that round when `nextRound` scores it). **Seats keep their numbers**
  (decision and trade-off in DESIGN.md "Carrying on without a player"): `seats.ts` has
  `isSeated`/`seatedCount`/`nextSeated`/`sitsOut`, and everything that walks the table uses them —
  `advanceTurn`, the go-out final lap (`seatedCount - 1` turns), and `deal(..., firstSeat,
  departed)`, which builds the shoe for the players still in, deals the departed nothing, and starts
  each round one seat on from **the last round's starter** (walked round by round, skipping the
  departed; `firstSeat + round - 1` would give the seat after a leaver two starts running).
  `PlayerView.departed` is public and departed seats are not in `opponents`; `RoundEnded.departed`
  and `RoomPlayerInfo.departed` are absent when nobody has left. Timeline moment `playerLeft`;
  scenario `player-leaves` (script step `removePlayer(seat)`). Server: `Room.leave` between rounds
  removes at once; a `left` player is removed when the round ends (`removeLeavers`, from
  `afterAction`); `Room.removePlayer(bySeat, seat)` / `removePlayer {seat}` request is host-only,
  for a seat **not connected**, never the host. Removal is logged as the table's action at
  `currentSeat` (like `nextRound`), hands hosting to the next seat still in, lets the leaver's pause
  go (not a saved game's), and the token then gets `CARRIED_ON_WITHOUT_YOU` from `resume`, which the
  client turns into that notice (`reclaimSeat` → `"removed"`). Two-player
  tables and saved games keep the old leave. The idle pause counts a lap by `seatedCount`. Client:
  the scoreboard ranks departed players last, shows "Left after round n" for rounds they sat out,
  excludes them from the win and from "n of N", and offers the host "Carry on without <name>" for
  each absent player; SavedGame lists only players still in. Mutation-tested: 27/27 engine
  mutants killed (two only after tests were added: a starter who leaves right after starting a
  round, and a go-out whose left-hand neighbour has gone), and 20 of 21 server mutants killed,
  with 1 equivalent — choosing the next host with `p.seat >= seat` rather than `>`, since the
  departing seat is not seated and so never chosen.

- **Computer players (roadmap item 7b).** `RoomPlayer.bot` / `SeatRecord.bot` /
  `RoomPlayerInfo.bot` (players JSON column, no migration). `Room.addBot(bySeat)` (host, before the
  deal, a free seat; names from `BOT_NAMES`, picture `defaultAvatar(name)`) and
  `Room.removeBot(bySeat, seat)` (host, before the deal, through the lobby `leave`, so seats close up
  and the channel sends `seat` to anyone moved); requests `addBot` / `removeBot {seat}`. A bot is
  always `connected` (restore brings it back connected), never waited on for the next round, never
  host (`setHost` refuses; a departing host passes to a person, `people()`), and `abandoned` /
  `abandonedSince` count people only — so the reaper still closes a table of bots. `rearm` gives a
  bot seat a `BOT_MOVE_MS` (1200, pinned) timer per action → `playBotMove` →
  `botMove` = `heuristicPolicy(state, seat) ?? defaultAction(state)`, applied through `apply` with
  `ActionSource` **`"bot"`**; a bot's finished turn counts toward the idle pause
  (`afterForcedTurn`). **Absent people are now played by `botMove` too** (`forceTurn("disconnect")`),
  while a timeout keeps `defaultAction`; `MAX_FORCED_MOVES_PER_TURN` went to 40 since a heuristic
  turn can take more moves. The host may `removePlayer` a bot between rounds although it is
  connected. Client: Lobby "Add a computer player" / "Remove" (host), a "computer" label and a sky
  dot instead of the connection dot in the lobby, seat boxes and phone chips; ready counts and the
  saved-game list leave bots out. `room.idle.test.ts`'s round-end fixture now times both players
  out rather than disconnecting one, because the heuristic may take the pile instead of drawing the
  last card. Item 5's records should mark bot seats and keep them out of people's stats (the user's
  decision, 2026-10-02). **Levels (redesign 1a):** `@hf/shared/bots.ts` has `BotLevel` (`easy` /
  `standard` / `hard`, `BOT_LEVELS` in picker order, only ever appended), `DEFAULT_BOT_LEVEL`
  Standard for a new computer, `LEGACY_BOT_LEVEL` Hard for one stored without a level, and
  `MAX_BOT_NAME_LENGTH` 16. The level is a sibling field `botLevel` beside `bot: true`, never
  `bot: {level}`, so older records and clients keep working; `addBot {level?, name?}` and
  `updateBot` set it, a rematch keeps it, and absent people are played at Hard. The levels differ
  only in taking the pile (`STANDARD_PILE_SHARE`); `pnpm bot:measure --levels` measures them. Mutation-tested: 24/24 server mutants killed; one only after the idle
  test was sharpened to pause after exactly one lap (a bot turn not counting still paused, a lap
  later).

- **Match history and stats (roadmap item 5a).** `@hf/shared/matches.ts`: `MatchRecord {id (the
  room uid), roomId, startedAt, endedAt, config, seed, firstSeat, seats: MatchSeat[] (userId, bot),
  log: MatchMove[] (seat, action, source), summary}`, `MatchSummary` (rounds, totals, finished,
  winners among those who finished, departed, per-seat `SeatTally`), `listingFor` (no identities in
  it; carries `preset` via `presetOf` and `awards`, from `awardsWon`: the table's own `awards()`
  over the stored tallies, finished matches only, skipping departed seats), `statsFor` (finished
  matches count as played/won/average; unfinished and left ones count only rounds, best round and
  tallies; `awards` counts matches per award id), `historyFor` (newest first, `RECENT_MATCHES` 100,
  derived at request time so older records get the new fields with no migration),
  `MATCHES_PATH` (`POST /api/users/matches {user}`). Engine `summarizeMatch` replays through
  `buildTimeline` and counts its moments, so stats match the replay by construction. Server:
  `Room.matchRecord()`, `RoomDeps.recordMatch` (called when the last round ends, and by
  `recordUnfinished()` from `RoomManager.remove` / the Durable Object's closing alarm; only if a
  person with an identity played), `matches.ts` (`MatchStore`, `InMemoryMatchStore`, `keptFor`,
  `matchHistory`), `PostgresMatchStore` (migration 6: `matches`, `match_players`; upsert by id), and
  `RoomStore.matches?()`. Worker: `TableObject.keepMatch` sends a copy to each player's `UserObject`
  (`recordMatch`, KV `match:<id>`, `ctx.waitUntil`), and `UserObject.history` answers the route.
  Client: `pages/HistoryPage.tsx` (see redesign 7), `history/describe.ts` words a listing. DB tests now drop `match_players, matches`
  too. Mutation-tested: 29/29 killed across shared, engine and server (with the database
  tests running), three only after tests were added — placing past a player who left ahead, a share
  of a tied win, and a match that did not start at seat 0.

- **Replay of a past match (roadmap item 5b).** `MATCH_PATH` (`POST /api/users/match {user, id}`)
  → `ReplayMatch` (the record with every `userId` stripped, plus the asker's `seat`; `replayFor`),
  refused with `NO_SUCH_MATCH` for a match the identity was not in. `MatchStore.get(userId, id)`
  (in memory, Postgres join on `match_players`), `matchReplay` on Node, `UserObject.replay` on the
  Worker. Client: `routes/Replay.tsx` at `/replay/:matchId` (production route, in `App`), `timelineOf`
  turns the record into the player's `GameLog` (bots named "(computer)"), opening on the player's
  own seat and following `#step=n&seat=n&all=1` links; Home's history rows link "Watch again". The
  link helpers moved from `scenarios/link.ts` to `playback/link.ts` (`PlaybackLink`), since the
  replay route uses them too. Mutation-tested: 8/9 killed, 1 equivalent — dropping `matchReplay`'s id type
  check still refuses, since no store finds a non-string id; it is kept so a malformed id never
  reaches a SQL query.

- **Watching the match back as it ends (change list item 28, PR 15).** `RoundEnded.matchId?` on
  the last round's result only, and only when the match is kept: `Room.result()` sets it beside
  `tallies` from the same one-time `matchRecord()`, by `Room.keeps(record)` (a `recordMatch` dep,
  and a person with an identity played; `keepMatch` uses the same predicate), derived rather than
  remembered so a table restored after its last round still sends it. Client:
  `TableControls.watchBack?(matchId)` (given by `routes/Table.tsx` only when the device has an identity; watchers
  have no controls), `RoundResultActions.onWatchBack?`, a "Watch it back" ghost button on the final
  scoreboard navigating to `/replay/<id>` with router state `ReplayFrom {table}`; `Replay`'s Back
  (and its error screen's button, "Back to the table") goes to `/room/<table>` while
  `credentials.roomId` is that table, else `/`. `loadReplay(post, user, id, wait)` asks again once
  after `REPLAY_RETRY_MS` 1500 (pinned) on `NO_SUCH_MATCH` only, since the record is written in the
  background (the Worker's `waitUntil`); leaving the page during the wait cancels the second ask.
  Tests: `matches.test.ts` "the id to watch a finished match back by", `Replay.test.tsx`,
  `Table.test.tsx`, `Watch.test.tsx`, and `watchback.integration.test.ts` (real server, a match
  store that saves late, match end to a loaded replay, asked exactly twice). Harness: `KEPT=1`
  with `MATCH_OVER=1`, actions `watchbutton` and `watchback` (`REPLAY_JSON`). Mutation-tested:
  15/16 killed, 1 equivalent (dropping `first.ok ||` in `loadReplay`: an accepted answer has no
  `error`, so it still returns at once).

- **In-game hints (roadmap item 9a).** Engine: `canTakePile` returns `why` (`empty` /
  `unplayable` / `short {value, minimum}`) and `takePileWhy(state, seat)` words it, null unless it
  is that seat's draw phase and the pile cannot be taken; `legalHints` adds
  `LegalHints.takePileWhy` (optional, protocol) only then — so it reaches only the seat on turn
  (pinned in `feasibility.test.ts` and `room.test.ts`). **The client's in-game hints were removed
  in the redesign (1c):** no Hints toggle, no Suggest a move, no "why not the pile" line at a real
  table (`table/hints.ts` is gone; `Table.test.tsx` "hints" pins their absence). Hints live only in
  the lessons and the demo, which use their own step hints; `takePileWhy` is kept on the wire but
  no client code reads it now, so the lessons' coach can use it later. **What a real table
  says, as the family settled it (2026-11-19 change list, items 16 to 18, then revised
  2026-11-21):** the how-to lines are gone (the staging panel's intro; `guidanceLine` says only
  "Your turn.", "Waiting for X.", "The table is paused.", or a rule: the pile debt, the discard
  grace), and so is the go-out tracker's "Your Ks need two more cards" (`goOutProgress` returns
  only the goals, no `nearest`). Kept or brought back: "Add N to my melds" (`layOffs`,
  `layOffAll`, naturals of a melded rank, offered in the play phase while not building); the
  foot's "To go out" group (`MeldsPanel` `inFoot`, `goOutProgress`: "Clean books 1/1", "Dirty
  books 0/2", the counts always, green when done); the "You have the books to go out" banner
  (`hints.canGoOut`, own turn); the pile a button and glowing (`pile-prompt`, `pilePulse` in
  phase with the stock) only when `hints.canTakePile` on the player's turn and not busy; the
  discard warning only for a card that fits the player's own meld (`discardWarning(card,
  fitsOwnMeld)`, "You have 9s down; it could go on them.", button "Discard anyway"; nothing for a
  wild or a rank another player has down); the melded-rank underline, the points bar and refusal
  reasons, the pile-debt ring and banner, dimmed red threes, the last-lap banner, the one-card
  "Add to Ks meld". `Table.test.tsx` "hints" pins each kept and each gone. **One aid by name (same
  change list, item 19): "Lay down for me"**, in the action bar only when `canMeld`, the player is not
  down and `layDownForMe` finds a plan (with nothing in `pickedUp` it never does). `layDownForMe` (`table/staging.ts`) runs
  `greedyLayDown(zone, [], new Set(pickedUp), config, { minimum, inFoot })`, the search that let
  the server allow the take, and returns `stagingFrom(plays, zone)` (each play staged as a player
  would: its rank focused, then its cards through `stageCard`, so wilds land on their group and red
  threes stay out), or null when the plan misses a pile card or the minimum, and then there is no
  button. Pressing it stages (opens the builder, cards lifted and ringed in place; the hand's own
  order is untouched), never plays; while its own lay-down is what is staged (`sameStaging`) the button
  steps aside, and comes back to reset it once the player changes it. No glow, no banner. Tests: `staging.test.ts`, `Table.test.tsx`
  "lay down for me", and `laydown.integration.test.tsx`, which renders the real `Table` against a
  real server (a node-environment test with its own `JSDOM`, DOM globals only, so Node's `Event`
  stays for the socket; `jsdom.d.ts` types the bit it uses) and plays take, Lay down for me, Play
  melds. Harness: `TOOK_PILE=1`, action `laydown`.

- **Redesign shell (redesign PR 0).** Theme tokens live in `client/src/index.css` (charcoal
  surfaces, green accent, gold); Inter, Space Grotesk and JetBrains Mono are self-hosted variable
  fonts in `client/public/fonts` (license in `OFL.txt`, no npm dependency). Shared components are in
  `client/src/ui/` (`Button`, `Segmented`, `Sheet` = bottom sheet on phone / dialog on desktop,
  `Chip`, `IconBox`, `PageHeader`, `icons`), and `ui/AppShell.tsx` is a sidebar on desktop and a
  tab bar on phone. DESIGN.md "Visual design" describes the look as a whole. **Routes** (`App.tsx`):
  inside `AppShell` are `/` (Home), `/practice` (Home with the Practice sheet open), `/history`,
  `/learn` (lesson list), `/rules` and `/profile`; inside `BareFrame` (full screen, no navigation,
  the one remaining felt token `felt-900` behind it) are `/room/:roomId` (lobby or table; without a seat it is
  Home with the join card, inside `AppShell`), `/watch/:roomId`, `/learn/:lessonId` (a lesson, or `demo`) and `/replay/:matchId`;
  `/join/:roomId` redirects to `/room/:roomId`, and anything else to `/`. `/scenarios` is the
  dev-only viewer that `main.tsx` mounts instead of the app. Below `md` (`PHONE_QUERY`, 767px)
  `usePhone()` switches markup, not just spacing: tab bar instead of sidebar, sheets from the
  bottom instead of dialogs, the table's opponent chips and even-row hand. **Home (redesign 3a)** is the greeting with stats (from the match-history request,
  `PlayerStats.awards` for the awards total), the Play banner, "Your games" (the held seat as "In
  progress" and saved games as "Saved"), and the Practice / Learn / Demo tiles; the account panel
  lives only on Profile. "New table" and "Join with code" open the `Sheet`s in `home/sheets.tsx`,
  and the Practice tile opens the Practice sheet (redesign 4, below). **Join (redesign 3b):** the Join sheet's first step is
  `join/CodeBoxes.tsx` (six boxes drawn over **one real input**, so paste, autofill and screen
  readers work; accessible name "Table code") and `join/Scanner.tsx` (camera via the browser's
  `BarcodeDetector` where it exists, else nothing to start); `codeFromScan` (`roomCode.ts`, pure,
  mutation-tested) takes the table link on any origin (`/room` or `/join`) or a bare code and
  ignores any other QR. Continue/a scan leads to the name step; a `/room/:code` or `/join/:code`
  link (the latter redirects to the former) skips straight to it. `ui/QrCode.tsx` draws the share
  link (`roomLink`) with `qrcode-generator`, the client's one QR dependency, in the lobby beside
  the link. There is no table preview before sitting down (it would need a lookup endpoint), and
  no flash button. **Player card and New table (redesign 3c, 3d):** `profile/PlayerCard.tsx` ends
  both flows (Take a seat / Open table): the avatar's background part as the colour swatches,
  Shuffle, the name, and "Choose each part" for the full `AvatarEditor` so no existing choice is
  lost; a device with `hf.account` starts on the finished card ("Sit down as <name>", "Not you?
  Switch account" links to Profile). `NewTableSheet` has the table preview, Variant, Mode, a
  rounds stepper (the editor's `withRounds`, so minimums follow the count), the existing
  `RulesEditor` on a sub-view with a "N changed" chip, and computer players: chips with a name
  (16 max) and Easy/Standard/Hard editor, "Suggest a name" from `BOT_NAME_IDEAS`. After
  `createRoom` succeeds the client sends `addBot {level, name?}` per computer in order (a blank
  name lets the server pick). Not built: a "n waiting" table preview on the join card.
  **Waiting room (redesign 3e):** `routes/Lobby.tsx` has a host view (oval table, Share link with
  QR, computer editor, House rules row, Deal gated on the minimum) and a guest view (waiting for
  the host, the changed rules listed, "Change my card", Leave). House rules cannot be changed once
  a table is open (no server support), so the House rules row opens a read-only `RulesSummary`.
  A computer's name and level change through `updateBot`; removing one stays "Take <name> away"
  in its editor. A dropped player shows "reconnecting" instead of a dot; the host's "make host"
  link sits under each person. Phone Back goes home **keeping the seat** (Home's Your games offers
  Rejoin); the host also gets a small "Leave table" link. **`changeCard {name?, avatar?}`**
  (`TableChannel` → `Room`, so both hosts): your own seat, before the deal; the name goes through
  `normalizeName` and is never blank, a picture that is not one is no change (never a refusal, as
  at sitting down), `null` puts back the drawn picture; the device keeps the new name and picture.
  The page behind the join flow at `/room/<code>` is the charcoal page, not felt. Harness:
  `LOBBY_GUEST=1`. Mutation-tested: 8/8 server guards killed.
  **The table (redesign 5, all of 5a to 5d in one PR):** `TableView` lays out the canvas's
  rows 4 to 6. `TableHeader` is the bar: "Round n of N" over "<min> to get down", the turn
  clock as a pill (`TurnClock`, only for the player's own turn or a pause; another player's
  time is on their seat via `useRemaining`), React, and on a phone a trophy (`ScoresPanel` in a
  `Sheet`) and the menu, which holds Pause, How to play, Sound (phone), turn notifications
  (computer) and "Go to the main menu" (aria "Main menu" is the menu button now). Other players
  are `OpponentStrip` chips on a phone (sheet of their melds on felt) and `Seats` boxes on a
  computer (chips, Expand for cards); both use `seatLine` ("Playing · 0:41", "In the foot",
  "Waiting", "Reconnecting"; never the count) and `BookMarkers`, and show nobody playing once a
  result is up. **Hands as backs (2026-11-19 change list, items 11 to 13):** a seat box shows
  `HeldCards` (in `OpponentStrip.tsx`): `CardFan` (`PlayingCard.tsx`), one back per card up to
  `FAN_BACKS_MAX` 14 (`fanBacks`), the exact count beside it (`data-held`), and while not in the
  foot a `BackStack` of fixed depth labeled "Foot" (`data-foot`); in the foot the fan is the
  foot. It sits in the header's text column under the status line, with the book markers after the foot pile (cards 24px tall), so `BIG_OPP=1` still
  scrolls only the melds. A phone chip shows `HeldGlyphs` (a mini fan with the count and a mini
  stack for the foot) beside the book markers, and the sheet the full `HeldCards`. Backs carry no
  ids and no `data-motion`; `data-anchor="seat-N"` stays on the box or chip. Harness:
  `PLAYERS=<n>` seats only the first n, `BIG_HAND=1` gives Ben 22 cards. The felt holds
  the piles, the latest move as a pill (`moveLine`; the side panel keeps the last
  `MOVES_KEPT` 3 via `withMove`, and on a live or watched table can be put away to a rail,
  "Hide scores and moves", per device `hf.hideScores`, `SidePanel` in `TableView.tsx`; a
  lesson or player's `aside` keeps it fixed). **Resizable parts (2026-11-19 change list, items 1
  to 3):** on a computer three `ui/Splitter.tsx` dividers (ARIA window splitters: pointer capture,
  arrows move 16px, Shift 64, Home or double-click resets; no library) size the side panel
  (`#table-side`, also a lesson's or player's `aside`; none while folded to the rail), the footer
  (`#table-footer`; the hand scrolls in `[data-hand-scroll]` under the buttons) and the seats part
  (`#table-seats`; `Seats` `boxHeight` lets the boxes fill it, else `BOX_MAX_HEIGHT` 256). Sizes are
  `table/layout.ts` (pure: `TableLayout {sideWidth, footerHeight, seatsHeight}`, `null` = natural
  size, so the default table is unchanged; `clampLayout` against the window: side 220 to 520 and
  the felt keeps 440, footer from 240 (one row of cards) up to the window less 420, seats from 92
  (`SEATS_MIN`, the box header with the backs and count, the PR 6 budget) up to the window less
  420; `readLayout`/`writeLayout` per device `hf.tableLayout`, field by field) through
  `useTableLayout` (keeps on drag end or key press, follows window resizes). A drag sets
  `body[data-resizing]` (no transitions or text selection, `index.css`). The app's sidebar
  (`AppShell`) folds to a 72px icon rail, "Fold the menu"/"Show the menu", per device
  `hf.navFolded`. Phone untouched. Harness: `LAYOUT=<json>`, `NAV_FOLDED=1`, action `drag`
  (`DRAG_LABEL`, `DRAG_BY=dx,dy`, frames `out-0..5.png`). **Your own name and face (same change
  list, item 4):** the hand's heading is `Hand`'s `owner` (the region keeps `title`, "Your hand",
  as its name): `PlayerFace` (28px, 20 on a phone) of the seat on view in `realRoom`, its name,
  " · hand" or " · foot", then the count ("ana · hand · 14 cards"); the Grabby holder gets
  `GrabbyIcon`, "Grabby Pants" and the real name in parentheses, as `Seats` does. Watched, it is
  the watched seat's (`watched`). The heading's row is `sticky top-0` with `bg-nav`, so a hand scrolled
  in a short footer keeps the name row in view (the "NEW" tag is `z-[4]`, under it; a reaction
  bubble, z-10, stays over it). A lesson's learner is named "You". Harness: `GRABBY_ME=1`. **Your own order (same change list, item 15):** `arrange(cards, order)`
  (`cards/handOrder.ts`; ids in `order` keep it, new cards go right in display order, gone ids
  drop; `moveTo`/`moveBy` are the drop and Alt+arrow) over `useHandOrder` (`table/handArrangement.ts`:
  `hf.handOrder:<roomId>:<seat>` in session storage, `{round, zone, ids}`, so a new round or the
  foot reads as none; each change to the cards writes the shown order back so arrivals keep
  arrival order; null scope, i.e. no `controls` or `onFelt`, has none). `Hand` takes `order` and
  `onArrange` (ignored on a `fan`): pointer events on each card's `data-slot` wrapper, a drag past
  `DRAG_START_PX` (6, pinned) captures the pointer, measures every slot relative to the section
  and drops by `dropAt` (rows first, then before the first card whose middle is right of the
  pointer); the click ending a drag is swallowed; the card follows the pointer as a portalled copy
  (`data-dragging`, no `data-motion`) while its slot fades, so motion measurements never see a
  dragged card; `touch-pan-y` lets a vertical swipe scroll a phone's hand. Out of turn a card is a
  focusable `img` (`PlayingCard` `focusable`, `keyShortcuts`); Alt+Left/Right is announced in a
  polite live region and keeps focus. Sort sits beside the `h2` in the sticky row (not in its
  name), only when the order differs from `sortForDisplay`. A reorder sends no `lastMove`, so
  `useCardMotion` flies nothing. Harness: action `arrange` (`ARRANGE_CARD`, `ARRANGE_BEFORE`,
  frames `out-0..6.png`). Mutation-tested: 45/45 killed over `arrange`, `moveTo`/`moveBy`,
  `handArrangement.ts` and `Hand`'s drag and keys (a `moveBy` guard found equivalent was removed).
  Banners (last lap, pile debt, books to go out), the
  `StagingPanel` (points bar, gold ring where wilds go, scrolls itself into view) and
  `MeldsPanel` (sort Rank/Newest, per device `hf.meldOrder`; Collapse `hf.compactMelds`; the
  go-out status `goOutProgress` in the foot). `Melds` fans small cards with a note
  (`meldView`: `sortMelds`, `meldNote`, `meldChip`, `booksOf`); the note is the pre-redesign
  caption, size, kind and the cards' `meldPoints` ("5 cards · 70", "7 cards · clean · 120",
  the user's choice over the mockups' "3 more for a book"). A finished book is one squared-up
  `BookCard` (edges by `bookEdges`), topped by `bookTop`: a red natural on a clean book, a black
  one on a dirty book, and inked in that color whatever its suit; its image is named
  "<card> on top", the meld's `li` keeps the book's name. **Books are red and black everywhere,
  and a folded meld shows its size and wilds (2026-11-19 change list, items 7, 9, 10):** a chip
  (`Melds` with `chips`: other seats' boxes, the player's own melds collapsed) is the structured
  `meldChip` value `{rank, count, tone, wilds}` (count = every card; wilds `"2"`/`"JK"`, twos
  first) drawn as `K 6 [2][JK]` with gold-faced glyphs (`data-wild`); a clean book's chip is
  `bg-suit-red`, a dirty one's `bg-suit-black` with a light inset outline; `BookMarkers` are tiny
  cards in the same two colors (`data-book`); a clean book's note is `text-book-red` (a lighter
  red token, readable on the felt). `meldLabel` (now in `meldView`) adds the wilds: "Meld of Ks, 6
  cards, 2 wild". Nothing marks a book as locked: a finished book takes naturals, and a dirty one wilds too
  (only a clean one refuses a wild).
  Harness: `BIG_OPP=1` melds hold twos and jokers, `COMPACT_MELDS=1`, `SEAT=<name>` for
  `expand`/`chip`. "Newest first" is `PlayerState.melds` reversed, which the engine keeps in laid
  order (pinned in `reducer.meldorder.test.ts`). The card's choices (`CardMenu`) are a sheet on
  a phone and a popover on a computer (`CardPopover` in `Hand.tsx`, portalled to `body`,
  `position: fixed`, placed by the pure `placeMenu` in `menuPlacement.ts`: above the card, from
  its left edge or else its right, below when there is no room above, clamped inside the
  window; it used to open by the card's index in the hand, which ran off the left for the
  first card of a wrapped row); a discard that fits the player's own meld (`discardWarning`) is
  said up front and the button reads "Discard anyway" (no second confirmation; a wild or a rank
  another player has down is not warned about). `RoundResult` is a bottom sheet between rounds
  (ranked rows with counts per column on a computer, the recap, `readiness` sentence, "I'm ready
  for round n" with aria "Next round", Save for later, Leave with aria "Back to the main screen",
  Look at the table) and a centered card at match end (winner, awards with `AwardIcon`); the old
  drag handle is gone. Celebrations use `CelebrationCard`. Faces of computers are `BotFace` via
  `PlayerFace`. **The computer's felt keeps the piles whole** (2026-11-19, item 6 of that day's
  change list): the seats and the melds/felt hand are each a `FELT_PART` (own scroller,
  `data-felt-part`), the piles row is `shrink-0` between them, and the `StagingPanel` keeps its
  full size outside both (it scrolls the felt into view as before); the melds part (`min-h-12`,
  `shrink-[1000]`) gives way first, then the seats (`min-h-[92px]`, so the held row is never cut, `shrink`), and the felt scrolls
  only past both minimums. The felt used to scroll as one, so at 1366 by 768 with five opponents
  the pile was cut at its bottom edge. A tall window renders pixel for pixel as before. Pinned in
  `Table.test.tsx` ("keeps the piles whole"); jsdom lays nothing out, so check it in a browser
  (`scene.mjs` at 1366 768). The same day's item 14 (a card's menu cut off) did not reproduce
  over hands of 1 to 4 and 15 cards, the foot, 768 to 1920 wide, 125% and 150% zoom, side panel
  shown and hidden. Mutation-tested: 12/12 over `meldView`, `moveLine` and the old
  `discardWarning`; the 2026-11-21 restore (`discardWarning` with only the own-meld case,
  `goOutProgress` without `nearest`, the pile's gating and glow, the bulk add, the go-out banner)
  is 28/29 killed (one needed the "no discard on offer" test) with 1 equivalent: dropping
  `view.isDown` from `layOffs`, since a player not down holds no melds; kept, as on `layOffTo`.
  **Practice (redesign 4):** `home/PracticeSheet.tsx`, also at `/practice` (closing goes home).
  New table without Mode (always family) and without empty seats: a computer stepper
  (`PRACTICE_BOTS` 1 to 7) and a chip per computer opening `BotEditor` (no Remove: the stepper
  takes the last away). "Deal me in" sends `createRoom`, `addBot` per computer and `startGame`,
  then goes to the table; a computer that cannot sit down stops there without dealing, and it or
  a refused deal leaves the notice in the waiting room for the host to deal by hand. Your card is a
  step only when the device has no name. `home/practiceStore.ts` keeps its own setup
  (`hf.practice`), never touching `hf.rules`; until one exists it starts from `hf.rules` as the
  family game with three Standard computers. History tags a game "Practice" when everyone else
  was a computer (`isPractice`, derived, so older games are tagged too). The New table sheet's
  parts (`VariantPicker`, `RoundsRow`, `HouseRulesRow`, `HouseRulesStep`, `RulesRefused`,
  `Stepper`, `BotEditor`, `TablePreview` with `exact`/`you`) are exported from `home/sheets.tsx`
  for it. Home's tests' `Landing` now reads `useLocation`: it read `window.location`, which a
  `MemoryRouter` never changes, so no navigation assertion there could fail.
  **Learn and the demo (redesign 6):** `/learn` is the "Up next" card (the first lesson not
  finished, by `courseOf` in `learn/lessonMeta.ts`, which also holds each lesson's icon, color and
  one-line blurb) over the lessons, a list on a phone and a grid of cards on a computer, then the
  Watch a demo game tile (and Practice on a computer). On a phone Learn has its own Back and no
  tab bar (`AppShell` drops the bar on a destination that is not a tab). A lesson's coach is a
  card under the table header on a phone and at the top of the side panel on a computer
  (`TableView`'s `belowHeader` and `aside`). `Player` is redesigned for every caller: its own
  header (Back, title, "Round n · move s of N" with aria "Position", the Watch select), the table
  with `TableView`'s `onFelt` (opponents and the watched hand on the felt, the hand a `fan` of
  corner cards sized by `fanMargin`, no turn bar or foot), and a playback bar (step back, play,
  step forward, the timeline, Speed). With `narrate` it adds the narration: "What's happening"
  (the last three steps) in the side panel on a computer, a card under the table on a phone with
  CC to put it away. The jumps, moments and Every hand are behind `tools` (on by default; the
  demo turns them off), folded under More on a phone. A player (demo, replay, scenario) has no
  `TableHeader`, so no sound toggle or rules button: it plays by the device's mute setting.
  **History (redesign 7):** `pages/HistoryPage.tsx` replaces `profile/MatchHistory.tsx`: stat
  tiles, the fun counts as chips, filters (Place, Played with, When, Sort by) and a card per game
  colored by result (won, 2nd, 3rd or lower, unfinished; a game the player left counts as
  unfinished) with a score bar per player and the award chips. The page asks for the history once
  (`serverPost()`, pinned in `serverPost.test.tsx`), through `loadHistory` (kept a minute; see
  "Staying inside the free plan's Durable Object quota"), and filters what came back. Pure logic is in
  `history/describe.ts` (result, title, badge, meta line, rows) and `history/filters.ts`
  (`filterGames`, `companions`: other people by name, most played with first, `since`: calendar
  month or three months back, `summary`); 60 mutants, 59 killed, 1 equivalent (`place <= 2` for
  second, since place 1 is always a win). Resume shows on an unfinished game only while this
  device holds a live saved seat at that table (`resumeSavedGame`, as Home); since a match is
  recorded only once its table closes, that is rare today. **In progress (change plan PR 16):** above Recent
  games, a card per game this device is still in, in the unfinished color: the held seat ("In
  progress", Rejoin goes to `/room/<code>`; players named only when this tab's session room is that
  table) and each live saved game ("Saved for later", who was at the table, the round, Resume via
  `resumeSavedGame`; a refusal forgets only that entry, never the held seat). Local data only, no
  request: `history/inProgress.ts` (pure: `inProgressGames`, `keepsInProgress` for the Place and
  Played with filters, the words), with `heldSeat` and `liveSavedGames` in `savedGames.ts` shared
  with Home. A saved game already on record as unfinished is left to its recorded card. The group
  waits for the history to answer (or fail), so that move never makes a card jump. Harness action
  `history`. Mutation-tested: 17/18 killed, 1 equivalent (pushing the held seat with `unshift`, as
  the list is empty then).
  **People (change plan PR 17):** each face under "Played with" has its first name under it
  (`firstName`), the row shows the first 6 (5 on a phone) plus anyone chosen beyond them, and
  "+N More" opens a `Sheet` listing everyone (`companions(recent, Infinity)`). A face, a row in
  More, or a person's name on a game card opens their card (`history/People.tsx`: `PeopleRow`,
  `MoreSheet`, `PersonSheet`): games together, last played, and them beside "You" over wins,
  average and best score, from `history/together.ts` (pure: `together(recent, name)`, counting only
  games played to the end that the side did not leave; a win is the top total among those who
  stayed, ties included), worded "From your games together", never their record. Its button "Show
  our N games" / "Stop showing only games with X" toggles the existing `with` filter, so a face no
  longer toggles the filter itself. Computers and "You" have no card. No request. Harness:
  `PEOPLE=1`, `MORE=1`, `PERSON=<name>`, `FILTERS=1`. Mutation-tested: 27/27 killed.
  **Profile (redesign 8):** `pages/ProfilePage.tsx` is the player card (`profile/ProfileCard.tsx`:
  a row of face and name on a phone, stacked and centered with corner indices on a computer;
  Shuffle, the background colors, "Choose each part" for `AvatarEditor`; name and picture are kept
  on every change, `rememberName` / `saveAvatar`), the award grid (`profile/AwardGrid.tsx`: every
  award in `AWARDS` order with "×n" from `PlayerStats.awards`, else "Not yet" and a gray
  `AwardIcon` (`earned={false}`); the page asks for the history once, only for a browser that has
  an identity), the account and Sounds. `AccountPanel` is a card on a computer (username or "Not
  signed in", Change password or Sign in, Add a device, Sign out of this browser) and rows on a
  phone ("Signed in as" / "Account", "Other devices", plus Sounds passed in as `rows`), each
  opening a `Sheet` (Your account, Sign in, Change password, Other devices); the transfer code is
  the signed-out Other devices sheet. It registers the profile on mount when the device has an
  identity (so a device signed out elsewhere learns it as the page opens), otherwise when a sheet
  first opens. Sounds is `hf.muted` (`readMuted` / `writeMuted` exported from `table/sounds.ts`).
  Not built: the mockup's per-device list with "Sign out" per device, which needs the server to
  list and name a profile's devices; the sign-in redesign is a later PR.

- **Rules page (roadmap item 8, redesign 9).** `rules/howToPlay.ts`: `howToPlay(config)` gives a
  table's sections (`RulesSection`: id, title, paragraphs), every number from the config: deal,
  decks, minimums per round, wild ratio, Marva, going-out books, scoring; `generalRules()` gives the
  same sections for no table in particular, stating what every preset shares, with the one rule the
  presets differ on, the wild ratio, as a `coasts` call-out (`CoastRule`, East Coast and West Coast
  side by side on a computer and stacked on a phone, gold-tinted, `gold-ink` text). Pinned in `howToPlay.test.tsx`.
  `rules/HowToPlay.tsx`: `HowToPlayPage` at `/rules` is one set of rules (no preset picker, no Main
  menu button: the shell is the way out), a card per section with its icon and color (`LOOKS`) and a
  link to the lesson that teaches it, plus a contents list (a column beside the cards on a computer
  that follows the section in view, a grid of tiles on a phone). `RulesDialog` is a `Sheet` from the
  table header's "How to play" (in the menu on a phone, a button in the bar on a computer), for the
  table's own config, house rules and all, without lesson links. Harness action `rules`.

- **Round recap and match awards (roadmap item 11).** `ScoreBreakdown.redThreesHeld` (from
  `scoreRound`). Engine `seatTallies(timeline, rounds?)` (moments + round breakdowns; now what
  `summarizeMatch` uses), with `SeatTally.redThreesEaten` (optional — absent from records kept
  before) and `PlayerStats.pilesTaken`/`redThreesEaten` (two more Home tiles). `@hf/shared/awards.ts`:
  `AWARDS` (grabby, marva, clean, out, pile, red-threes), `awards(tallies, skip)`. Server
  `Room.result()` adds `RoundEnded.tallies` at match end only (from `matchRecord()`, once, guarded);
  replay frames add `seatTallies(timeline)` the same way. Client: `table/recap.ts`
  (`roundRecap(result, nameOf)`, on every scoreboard), `table/awards.tsx` (`awardsOf` skips
  departed, `winnersOf`, `useAwardsCelebration` — only on a transition to match over, never the
  result the page opened on nor a quiet jump, hidden after `AWARDS_MS` 6000 by its own timer so a
  re-sent result cannot keep it up — and `AwardsCelebration` on `Celebration`), an Awards list on
  the final scoreboard. Harness: `MATCH_OVER=1` with `ROUND_OVER=1`. Mutation-tested: 8/8 killed, one only after the
  recap test put a departed player's nought among losing scores.

- **Every hand face up at the end of a round (change list item 26, data half).**
  `RoundEnded.held?: HeldCards[]` (`{seat, hand, foot, footUntouched}`, `footUntouched` =
  `!inFoot`), made by engine `roundResult` (`lastMove.ts`), so `Room.result()` and replay frames
  both carry it. Seats that sat the round out (`sitsOut`) are left out; a seat that leaves after
  playing it keeps its cards on that board. The one place another seat's cards leave the server:
  safe only because the result is null while a round is played and `PlayerView` never carries it
  (see DESIGN.md, "Authoritative server"). Pinned in `lastMove.test.ts`, `view.test.ts`,
  `room.rounds.test.ts` (every view at every move), `room.remove.test.ts`,
  `socket.integration.test.ts` (every view and result a seat and a watcher receive) and
  `frame.test.ts` (every step of the `match` scenario). Not in `ScoreBreakdown`, so
  `pastRounds` and golden replays are untouched.
  **Shown since change list items 25 to 27:** `RoundResult` rows open ("Show cards",
  `aria-expanded`) to `table/HeldDetail.tsx`: hand, foot ("never reached" when `footUntouched`)
  and red threes as groups (`table/heldBreakdown.ts`: each card's cost is `-|cardValue|`, red
  threes pulled out of their zone so the sums add up to `heldPenalty`), then the score's parts.
  A "Red 3s" column on a computer (`redThreePenalty`), and the recap says "Kate was caught with a
  red three, -500." (`roundRecap` now takes the config). `RoundResult.test.tsx` plays real rounds
  (two heuristic seats and a default one) and checks the shown sums equal every seat's
  `heldPenalty`. On a computer both boards drag by their heading (`table/drag.ts`:
  `useDraggable`, pointer capture, `clampOffset` keeps it `EDGE_MARGIN` 8 inside the window,
  arrows on the "Move the scores" grip move `ARROW_STEP` 24 or 96 with Shift; reset per result,
  not kept); once moved the backdrop lightens. Phone unchanged. Harness: `ROUND_OVER=1` now sends
  every seat's held cards; action `expandrows` opens rows, `dragboard` drags the board aside. Mutation-tested: 28 of 29 killed, 1 equivalent (the arrow handler's `enabled` guard: the
  grip is not rendered when dragging is off).

- **Rematch (roadmap item 12a).** `Room.rematchPlayers(bySeat)` (host, match over, nobody gone on
  yet — `nextRoomId` null; brings every seated player not gone on and not walked away, bots
  included, in seat order; at least `MIN_PLAYERS`). `TableHooks.rematch(room, players)` →
  token → new `SeatCredentials`: Node `rematchFor` (`lobby.ts`: create, join in order, `addBot` for
  bots, `setHost` to the old host's new seat, `start`), Worker `TableObject.openRematch` over RPC
  (queued with `nextTable`). The channel's `rematch` request acks the host's seat, sends every other
  holder `rematch {seat}`, lets go of and `moveOn`s each moved token. Client: transport treats
  `rematch` like `playAgain` (claims the new seat), `actions.rematch`, `followRematch` (App: takes the
  sent seat with `resumeSeat`, then goes to `/room/<id>`), and a host-only "Rematch" on the final
  scoreboard (Play again becomes the outlined button beside it). Harness: `MATCH_OVER=1`. Mutation-tested: 9/9 server mutants killed.

- **Spectators (roadmap item 12b).** `SPECTATOR_SEAT` (-1) and engine `spectate(state)` (no hand,
  no foot, every seated player an opponent; `opponentsOf` now shared with `project`), pinned in
  `view.test.ts` and in `invariants.property.test.ts`'s `assertNoLeak`. Server: `Room.spectatorView()`
  (lastMove via `moveSeenBy(…, SPECTATOR_SEAT)`, hints that open nothing), `Room.watching` →
  `RoomInfo.watching` (absent at 0). `TableChannel`: `watchRoom {roomId}` (refused to a seated
  connection; acks `RoomInfo`, sends the current spectator view and result), `watchers` set,
  `audience()` = seated + watchers for room/result/reaction/close broadcasts, watchers get the
  spectator view in `broadcastViews`, `claim` ends watching, `adoptWatcher` + `Peer.watching` for
  hibernation (Worker attachment `watching`). `refusal("watchRoom")` is "no room with that code".
  Transport: `watchRoom` goes to the table's socket. Client: `routes/Watch.tsx` at `/watch/:roomId`
  (re-watches after a reconnect, clears what it showed on leaving without touching a stored seat),
  `TableView` hides its own melds and hand for `SPECTATOR_SEAT`, "N watching" in the table header and
  the lobby, which also shows the watch link (`watchLink`). Harness: `WATCHING=1`. Mutation-tested: 9/9 killed
  (engine, server, Worker).

- **Tutorial and demo game (roadmap item 9b).** `@hf/scenarios/tutorial.ts`: `LESSONS` (turn,
  getting-down, melds, pile, wilds, threes, foot, going-out), each `{table: TableSpec, steps:
  [{ask, done(before, action, after), hint}], intro, outro}`, `lessonStart`, `LEARNER` (0),
  `TUTOR_NAMES`; `tutorial.test.ts` plays each through by a solution, the heuristic taking the
  opponent's turns, and checks wrong moves do not count. Client `learn/`: `lessonRun.ts` (pure:
  `learnerMove` plays a move only if the engine accepts it **and** the step's `done` holds, else
  feedback; `computerMove`; `updateFor` = the learner's `project` view, room with pausing off),
  `progress.ts` (`hf.tutorial`, per device), `narrate.ts` (the demo's words), `Learn.tsx`
  (`/learn`, `/learn/:id` with a Coach panel and the computer moving every `TUTOR_MOVE_MS` 900,
  `/learn/demo` in `Player` with its new optional `narrate` prop). Home's Learn and Demo tiles link to `/learn` and `/learn/demo`.
  Gotcha found writing the tests: build the `ViewUpdate` once per position (`useMemo`) — a fresh
  object every render resets the table's chosen card, so its menu never opens; and a test must let
  the table's play promise settle (`await act(async () => {})`) before the next click, or the
  table is still busy.

## Known wrinkles and open questions

### Settled rules decisions (2026-08-04) — don't relitigate these

- **`Phase` is `"draw" | "play"`.** The unused `"discard"` member was dropped. The discard *ends* the
  play phase rather than being one; a player who has shed every card ends the turn without one. The
  M3 client derives "you must discard now" from the play phase plus a settled take-pile obligation.
- **`initialDiscardFlip` is `true`** and confirmed as the house rule — no longer an assumption.
  Turning it off is still supported and tested.
- **Scoring is individual, not partnership.** Melds belong to a player, and the solver, minimum,
  go-out check and round scoring all assume that. Partnership play would move melds to a team and
  touch all of them; see the rationale in `DESIGN.md`. Don't add team logic without that being an
  explicit new decision.
- **A match is `config.rounds` rounds (4 in both presets), minimums 60 / 90 / 120 / 150.** Moving
  to the next round is an ordinary action, `{ type: "nextRound" }`, accepted only once a round has
  ended and it was not the last (`isMatchOver`). It deals round r from `roundSeed(seed, r)` — round
  1 is the match seed itself, so every game recorded before rounds existed replays unchanged — with
  the first turn rotating one seat per round from `GameState.firstSeat`, and appends the finished round's `scoreRound` to
  `GameState.pastRounds`; `matchTotals` adds them up. Because it is an action, the server logs it
  and a restart replays a match across rounds. The server deals it once everyone still at the table
  has said ready (`Room.readyForNextRound`, `RoomInfo.nextRoundReady`); a player who leaves is not
  waited for. `RoundEnded` carries `roundNumber`, `totals` and `matchOver`; `PlayerView.scoresSoFar`
  carries the finished rounds' totals. Play again (a new game) is offered only once the match is
  over.
- **`canTakePile` spends wilds, but only as needed, and stays sound.** It used to meld naturals
  only, which refused plainly legal takes (two queens and a joker could not take a queen) — found in
  a real game. `greedyLayDown` now melds naturals, then spends wilds highest-value first only while
  the goal is unmet: a pile card's pair made a meld with a wild, then the single best-gain move
  under the table's wild ratio. It is still sound rather than optimal: every group passes
  `validateMeld` with the meld it joins. It takes the round `minimum` (`layDownMinimum`) and sorts
  its input, because the policy discharging a take must find the plan that authorized it — the
  property test now checks that after every take. Exotic lay-downs can still be missed; smarter
  search is bot-milestone work.
- **There is no Competitive mode (2026-12-06, the user's call).** `GameMode` and `RulesConfig.mode`
  are gone, along with ranked play and matchmaking on the roadmap: this is a family game. Pausing is
  still a rule (`pauseEnabled`), so a table can keep a hard clock by turning it off. `resolveRules`
  still accepts and ignores a top-level `mode` (a page opened before this, or a stored `hf.rules`),
  and records stored with `config.mode` restore unchanged. Don't reintroduce modes without a new
  decision.
- **The first turn of a match goes to a random seat (P1, 2026-10-01).** `firstSeatFor(seed,
  playerCount)` (in `deal.ts`, salted so it is not the shuffle's own first draw) picks it when
  `Room.start` deals; `deal(..., roundNumber, firstSeat)` starts there and records
  `GameState.firstSeat` (left out at 0, so an old-style deal is the same value), and `nextRound`
  rotates from it. **The seat is stored, never recomputed**: `RoomRecord.firstSeat` (Postgres
  `first_seat`, migration 5; the Durable Object stores the record whole), set once dealt. A record
  without it is a match from before, which started at seat 0 whatever its seed, and restores from
  0 (pinned in `room.restore.test.ts` by a log played from seat 0). `Room.restore` refuses a first
  seat that is not a seat. `GameSetup` and `replay` take an optional `firstSeat`; golden games and
  scenarios keep seat 0. Server tests that assume seat 0 starts either use a fixture seed that
  picks 0 (`room.clock.test.ts` seed 5, `table.test.ts` seed 1) or, over the wire with random
  seeds, `turnTo`/`byTurn` in `socket.integration.test.ts`.
- **A black three on the pile can be taken when it can be melded at once (P1, 2026-10-01).**
  Found in a real game: six black threes in the foot, a seventh discarded, pile refused, because
  `greedyLayDown` skipped black threes. The rule is the one `applyPlayMelds` already enforced:
  black threes meld **only from the foot**, as a book of **seven or more**, and **never with a
  wild** (changed 2026-11-24: `validateMeld` rejects a black three beside a wild, so a book is
  black threes only). This one **tightens** the rules, where earlier changes only loosened them:
  a stored log that put a wild with black threes no longer replays, so `Room.restore` closes such
  a table and `buildTimeline` refuses such a kept match's replay. Deliberate, as with the foot
  pickup: such a play needs seven black threes in one foot, so few if any logs hold one, and
  version-gating the rule by the record's config was judged not worth carrying. So the pile's
  black three is takeable when the player is in the foot and either has a black-three book down,
  or with it holds seven; never from the hand. Considered and rejected: the variant where a black
  three *blocks* the pile for the next player — the family expected to take it, and the engine
  already let them meld it. `greedyLayDown` takes `{ minimum, inFoot }` (inFoot
  required, so no caller can forget it); black threes form a free group at seven or onto a book,
  and a *required* black three short of seven cannot be made up. The client's `isUnplayable`
  follows the same rule, and dims a card with a brightness filter, never `opacity` (a see-through
  card shows its neighbor in the fanned hand). `blackthrees.property.test.ts` generates such positions
  directly (random games almost never reach one) and asserts both exact legality and that the
  policy and the heuristic settle every allowed take. Note: a 2-player shoe holds only six black
  threes, so these need three seats.
- **The Marva rule is on in both presets (roadmap item 2, 2026-10-01).** `EAST_COAST.marvaRule` is
  `true` and West Coast inherits it. Tables persisted earlier keep the config stored in their record
  (`marvaRule: false`) and restore unchanged; their logs also replay under the new preset, since the
  rule only loosens the minimum — both pinned in `room.restore.test.ts`. A lay-down that got its
  player down *only* through the waiver is decided by `gotDownByMarva` and carried to every seat as
  `LastMove.marva`; the timeline marks it as a `marva` moment.
- **A player can leave a match between rounds (P3, 2026-10-02).** The match goes on as a
  smaller table from the next deal; the seat keeps its number, its scores stay on the board marked
  as having left, and it does not count for the win. Don't renumber seats to close the gap — see DESIGN.md.
- **A wild may go on a dirty book, never on a clean one (2026-11-21, the user's rule; replaces
  #64's "a finished book takes no wild").** `applyPlayMelds` refuses any wild onto a meld that was
  a **clean** book before the play ("a finished book cannot take a wild card", the text kept from
  #64), because a wild would dirty it and turn its 500 into 300. A dirty book may take more wilds,
  within the wild ratio (`validateMeld` refuses one past it with the ratio's own reason), since its
  kind cannot change. A book of black threes is the exception: it takes no wild at all (since
  2026-11-24, `validateMeld` refuses a black three beside a wild).
  Naturals go on any book, and a play that completes a book may use wilds within the ratio. #64
  closed every book; the user asked for dirty books to stay open, as the family plays. The
  predicate is `isCleanBook(cards)` in `scoring.ts` (`classifyBook` is built on it, so the two
  cannot disagree); `isFinishedBook`/`BOOK_SIZE` stay in `meld.ts` for size only. Every place #64
  touched follows it: `plan.ts`'s `accepts` (so `greedyLayDown`, `canTakePile` and the pile's own
  wild), the heuristic's `placeWilds` (`closed` = clean books down) and `rescueWilds`, the
  client's `previewLayDown`, the rules page and the wilds lesson's outro. It only loosens, so every
  stored log and golden replay still plays as recorded. Tests in `reducer.bookwild.test.ts` (play
  and take-pile, ratio refusal, black threes), `staging.test.ts`, `reducer.heuristic.test.ts`;
  mutation: 19/19 killed over the guards in `playMelds.ts`, `scoring.ts`, `plan.ts`, `policy.ts`
  and `staging.ts`.
- **Shedding every card is not going out.** A player may legally play or discard their last foot card
  without the go-out books; they keep no cards, the round continues, and they draw one card per turn
  until the books are complete. So `player.hand.length + player.foot.length === 0` does **not** mean
  that player went out — `state.wentOutSeat` does, and only that seat earns `goOutBonus`. A turn that
  ends with an empty foot ends without a discard (the reducer advances the turn itself; there is no
  `endTurn` action). Keep this in mind for the M3 client UI and for the agent's action space.
- **A cardless player is still an active player.** They take normal turns: `draw` appends to their
  empty foot (`activeCards` is the foot once `inFoot`), and `takePile` is available whenever the pile
  extends one of their melds or forms a natural triple — the lay-down minimum does not apply because
  reaching zero cards requires being down. That is their route back into contention, so don't add
  short-circuits that skip a cardless seat's turn. `reducer.cardless.test.ts` covers it, including
  digging out of nothing via the pile to complete the last book and go out.
- **Exactly one player goes out per round.** Use `claimsGoOut(state, player)` from `goout.ts`, never
  bare `canGoOut`, at the two points where a zone empties (`discard.ts`, `playMelds.ts`) — it also
  requires that `wentOutSeat` is still unset. Otherwise a player who sheds their last card during the
  final lap while holding the books steals the go-out (and, via `playMelds`, restarts the final lap).
  `reducer.shedall.test.ts` covers this.
- **A round can deadlock, with any players.** Under `stockExhaustion: "reshuffle"` nothing ends a
  round but someone going out, and going out can become impossible: every card that could finish a
  seat's missing book is already melded or held for good, the stock is reshuffled from discarded
  threes forever, and the round never ends. Heuristic tables hit it about once in 3,000 rounds. A
  heuristic among defaults hits it far more (about one round in six at four seats), as defaults
  never meld or throw a wild, so the stock drains to threes and the bot's hand of unmeldable threes
  cannot shrink. So the heuristic taking over absent seats (item 7b, now done) makes an abandoned
  table end *most* rounds, not all: keep the reaper. A rules answer (end the round after N reshuffles, say)
  would be a new decision for `DESIGN.md`, not a bot fix.
- **Local pnpm drift — resolved, but stay alert (as of 2026-09-26).** The local pnpm is 9.15.9 and
  matches `packageManager`, so `pnpm install` is currently safe and leaves the lockfile alone. The
  hazard that caused the earlier drift has not gone away: a globally installed pnpm 12 self-pins on
  `pnpm install`, rewriting `packageManager` plus `pnpm-lock.yaml` / `pnpm-workspace.yaml`, and CI's
  `pnpm/action-setup@v4` reads `packageManager` — so that would put a prerelease pnpm in CI, which PR
  #2 already existed once to fix. After any `pnpm install`, check `git status` for those three files
  and `git checkout --` them unless the upgrade is deliberate.
