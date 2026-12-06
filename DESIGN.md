# Hand and Foot

An online, real-time, multiplayer implementation of Hand and Foot, a family card game.

## Overview

I designed and implemented this project end to end: a custom rules engine, an authoritative
real-time server, a web client, and a deployment pipeline. The game platform is the foundation for
the project's primary technical objective, which is a reinforcement-learning agent, trained by
self-play, that plays the game more effectively than human opponents.

This document records the architecture, the design decisions and their trade-offs, the testing and
deployment approach, and the direction for the agent.

## Motivation

I learned Hand and Foot when I was three years old, before I was old enough to hold all 14 cards in
my hands. I have played it with my extended family ever since, and it remains the thing we consistently
do together whenever we see each other. My family is spread across the country, so those
occasions are rare, and I wanted a polished online version so that we could keep playing when we are
apart.

The game is also a deliberate choice of problem. It is a game of imperfect information (each
player's hand, foot, and the deck order are hidden), it is multiplayer and not strictly zero-sum
(two to eight players, with no fixed opponent), and it has a large, structured action space with
rewards that are realized only at the end of a round. These properties make it a demanding
environment for a learning agent, and they are the reason I built the game as a reusable platform
rather than a one-off application.

I built it to the standard I would apply to a feature or service at work, in order to demonstrate
that I can own a project end to end, from technical design through deployment.

## Architecture

```
                         +------------------------------------------+
   React client          |  Home > Create/Join > Lobby > Table       |
   <<  PlayerView only <<  |  local staging, SVG cards, timers/overlays|
        ^                 +------------------------------------------+
        | ViewUpdate (per-player filtered)      | HTTP to sit down, then
        |                                        v one WebSocket per table
   +----+------------------------------------------------------------+
   | Cloudflare Worker: serves the client, routes /api by table code   |
   +----+------------------------------------------------------------+
        |  one Durable Object per table code
   +----v------------------------------------------------------------+
   | Table (Room + TableChannel, shared with the Node server)          |
   |  +---------------+   validate / apply  +-----------------------+  |
   |  | Room: seats,  |------------------->|  Rules engine (pure)  |  |
   |  |  pacing,      |<-------------------| (state,action)=>state |  |
   |  |  timers/pause |   new state         +-----------------------+  |
   |  +-------+-------+        |  project a per-player PlayerView       |
   |          | write-through  v  append the action to the log          |
   +----------+---------- action log ---------------------------------+
              v
        the table's own storage: record + append-only log; replay to recover
```

The system has three components joined by a single shared contract.

**Rules engine.** A pure, deterministic function of the form `(state, action) => newState`, with no
I/O and no networking. All game rules live here, which makes the core logic fully unit-testable in
isolation and allows the game to be simulated headlessly, a prerequisite for training an agent.

**Server.** Runs the authoritative engine for each room, validates incoming actions, projects a
filtered view for each player, broadcasts it, and owns room lifecycle, pacing, and reconnection.
The table logic — `Room` for the game around the engine and `TableChannel` for a table's
connections — knows nothing about how it is hosted. In production each table is its own Cloudflare
Durable Object; the same code also runs in a single Node process, with Postgres, for local play and
for self-hosting.

**Client.** A React application that renders only the filtered `PlayerView` it receives and submits
validated actions. It never has access to another player's hidden cards.

**Shared types package.** The game state, actions, rule configuration, and the client/server
message contract are defined once in TypeScript and imported by both sides, so a change to the
contract surfaces as a compile error on whichever side is inconsistent.

## Design decisions

### Custom rules engine rather than a game framework

Frameworks such as boardgame.io and Colyseus provide turn and phase management and
hidden-information views, and are the fastest route to a playable game. I chose to implement the
engine directly. The two central concerns, turn and phase state and leak-free synchronization of
hidden information, are exactly what such a framework abstracts away, and implementing them was
consistent with the goal of owning the system end to end. The cost is additional code. The benefit
is full control over the engine, which the agent later depends on for deterministic, headless
simulation.

### Deterministic reducer with an append-only action log

The engine is a pure reducer, and shuffling draws from a seeded, injected random source rather than
a global generator, so any game is exactly reproducible from its seed and its sequence of actions.
The server maintains the live game state on the hot path and, alongside it, an append-only log of
every accepted action. The log is inexpensive, because actions are already serialized for transport,
and it supports several capabilities at once: replaying a game to reproduce a defect, capturing
reference games as regression tests, low-cost durable persistence, and a corpus of recorded games
for the agent.

A log reproduces a game only if everything that shaped the deal is recorded beside it, and the seat
that takes the first turn proved to be one such input. It used to be implied: seat 0, whoever opened
the table. Choosing it at random could not be done by deriving it from the seed inside the deal,
because every match already recorded assumes seat 0 whatever its seed, and would stop replaying. So
the seat is chosen from the seed when a match is dealt, which keeps the engine free of any outside
source of randomness, and is then stored with the room as a fact of its own; a record written before
it existed has none, and is read as seat 0. The rule this follows is that a new input to the deal is
recorded rather than recomputed, so changing how it is chosen never rewrites a game already played.

### Authoritative server with per-player view filtering

The server never trusts client-submitted state, only validated actions. Before broadcasting, it
projects a separate `PlayerView` for each player in which every hidden zone (other players' hands,
all feet, and the deck order) is reduced to a count rather than a list of cards. The seed and deck
order never leave the server. This is the anti-cheat mechanism, and it is enforced by tests that
assert a view sent to one player cannot contain another player's hidden cards. The same projection
defines the observation available to the agent, which by construction cannot see more than a human
player can.

There is one deliberate exception, and it comes after the hiding stops mattering. When a round
ends, its result (`RoundEnded.held`) turns every seat's remaining hand and foot face up, split so
a foot that was never reached shows as such. By then those cards decide nothing: no move is left
in the round, and the next round is a fresh deal from its own seed, so knowing what someone held
says nothing about what they will hold. It is also what a real table does: the penalty cards are
counted face up, and a scoreboard that only says "-180" invites the question of what it was made
of. The boundary is that the round has ended, not that the client is trusted: the result does not
exist while a round is played, the cards never ride a `PlayerView`, and tests check every view and
result a seat or watcher receives over a whole round, live and in a replay, for a card that
arrives early. The agent's observation is the view, so this changes nothing it can see while
playing.

### Phase-grained actions with client-side staging

A turn is represented as a short sequence of atomic, server-validated actions (draw, play melds,
discard) rather than a single whole-turn submission or a per-card stream. Only draw and play melds
correspond to a game phase; the discard ends the play phase rather than being one, and a player who
has shed every card ends the turn without it. The rules require this action-grained shape
regardless: the per-round minimum must be validated across an entire lay-down at once, and a drawn
card is concealed until the server reveals it, so a turn cannot be planned in advance in a single
message. The client stages a player's melds locally, with a running total against the minimum, and
submits only committed actions. This keeps the server the sole authority while the interface remains
responsive. The staged lay-down is also mirrored to the server as a draft, which is not checked
against the rules or logged as a move; its only use is that a player whose clock runs out, or whose
turn the server takes over after a disconnect, has the largest part of it the rules accept played
for them rather than lost.

Nothing played during a turn is final until the turn ends, as at a real table, where a player who
put a wild on the wrong meld picks it back up before discarding. The engine keeps the seat as it
was before the turn's first play (`GameState.turnBase`), and a `takeBack` action restores it: the
cards return to the hand, the melds are as they were, a go-down made this turn is undone, and a
take-pile obligation the plays had settled is owed again. The client then puts the same cards
straight back into the lay-down being built, so moving a wild is a correction rather than a rebuild.
Two things are never undone: the draw or pickup, and a foot picked up mid-turn by melding the hand
away — picking it up clears the base, because undoing past it would let a player replan with cards
they have now seen. Because it is an ordinary action, it is logged and replays like any other.

What a player just did is sent with every view (`ViewUpdate.lastMove`), so the table can show
another player's discard or pickup instead of leaving players to notice a changed card. A drawn
card is included only in the drawer's own update; everyone else learns that a card was drawn, not
which, and that is pinned over the wire as well as in the projection.

### Legality decided once, on the server

The interface has to know which moves are available in order to be usable: an enabled button that the
server then refuses is a worse experience than one that was never offered. The obvious way to supply
that is to work it out in the client from the state it already has, and it does not work here. Whether
a player may take the discard pile is decided by a solver that reads the whole game state, and whether
they may go out depends on their books and the rest of the round; a client holds only its own filtered
view, by design. Answering those questions client-side would mean a second implementation of the rules
living in the interface, free to disagree with the reducer — and the version that disagrees is the one
the player sees.

So the server, which already holds the authoritative state and already computes these predicates for
its own validation, sends the answer alongside each filtered view. There is one implementation of
legality and the interface renders it. This discloses nothing: the summary is a handful of booleans, a
seat number and a list of ranks, every one of them a fact about the receiving player's own cards and
the face-up discard pile — what a human at the table can see. The subtle failure is computing the
summary for the wrong seat, which would both mislead that player and tell them something about another
hand, so it is asserted per seat both in isolation and across the transport.

The client still owns one derived quantity, because only it can: the offset between its clock and the
server's. Deadlines cross the wire as absolute server times rather than as a remaining duration, since
a duration is already stale when it is sent and would drift further on every update. The client
measures the difference once and reads deadlines through it, re-measuring only when the estimate is
provably wrong rather than on every message, which would make a countdown stutter with the network.

### Individual scoring rather than partnerships

Hand and Foot is often played in partnerships, where partners build shared books and going out is a
team condition. This implementation scores every player individually, which is how the game is
played in the family this was built for. The choice is structural rather than cosmetic: melds belong
to a `PlayerState`, and the take-pile solver, the lay-down minimum, the go-out check and round
scoring all read melds from the player taking the action. Partnership play would move melds to a
team and change each of those, so it is a deliberate decision recorded here rather than an
assumption to be discovered later.

### The Marva rule, and celebrating it

The Marva rule waives the round minimum for a lay-down that empties the hand: a player down to a
few cards may meld them all and go to the foot, whatever they are worth. It is played in both
presets. Since the rule only loosens what is legal, a table saved under the old setting replays its
log unchanged — and it keeps its own setting anyway, because a table's rules are stored with it.

The family celebrates the rule being used, so the table does too: a full-screen announcement,
confetti, a deep voice and an air horn on every screen. The one thing the celebration must not do
is guess. Whether the waiver was actually needed — the lay-down worth less than the minimum, not
merely one that happened to empty the hand — is decided in the engine by the same arithmetic the
reducer applied, and the answer travels with the move every seat is already sent. That makes it
public by construction (the meld is on the table for all to see), keeps it out of the client's
hands, and lets a replay show it at exactly the moment the live table did. The announcement itself
is a shared overlay that Grabby Pants and the match awards also use, so each new announcement has
one place to build on.

An announcement covers the whole table for four to six seconds, which is a long time to wait when it
is your move. So once its entrance has played (800 milliseconds, the pop and the settle) a click,
a tap or Escape puts it away, and the voice with it: a line cut off never brings on what was to
follow it, so a dismissed Marva Rule does not sound its horn a moment later. Before then the overlay
lets every click through to the table, so a tap meant for a card as an announcement appears is not
swallowed by it.

### Grabby Pants

Grabby Pants is the table's title for a player who takes the discard pile three times running, with
nobody else taking it in between. It started as a title for the match, which a longer streak was
needed to take away; in play that meant one early run of luck settled it for an hour. It now lasts a
round, and anyone else's three in a row takes it: the joke is about who is grabbing now, not a record
to beat. The title is a pure function of the action log, with the next-round action as the reset, so
nothing about it is stored and the live table, a restart and a replay always name the same holder.
That also made the rule change cheap: no saved game stopped replaying, because what changed was only
what the table says about a game, never the game. Statistics that count it count each earning of the
title, not who held it when a match ended.

### Identity without accounts

Stats, match history and remembered names all need to know that the player at today's table is
the one from last week, and none of that justifies passwords for a family game. So each browser
makes up an identity the first time it is needed — a random user id and a random secret, kept in
its own storage — and registers it with the server, which keeps only a hash of the secret.
Presenting both again proves it is the same browser. Clearing storage simply makes a new one, and
a short code moves an identity to another device, and a username and password can be attached
to it later (below) without migrating anything.

An identity says who someone is, never what they may do. Sitting down with one records it against
the seat, but the seat token remains the only thing that lets a connection act at a table, and
credentials that do not check out still get a seat, just an anonymous one: a table is never
refused over who someone claims to be. The identity is not broadcast with the room, since nothing
a player sees needs it yet.

On Cloudflare each identity is a Durable Object of its own, addressed by its id. Nothing ever
reads across identities, so a single database would add a resource to create and bind without
answering any question an object per identity cannot; on the Node host the same records sit in
a table beside the rooms.

### Signing in

The transfer code moves a profile only between two devices that are both at hand. Playing on a
phone and a laptop as one person needs a way back to a profile from a device that never held it,
so an identity can be given a username and password. Signing in does not create a second kind of
account: it leads to the same identity, so a player's history and stats stay where they are, and
an identity that never takes a username works exactly as before.

Each device holds a secret of its own. An identity keeps the hash of every device's secret — the
one that made it, and one more for each device signed in since — rather than handing each new
device a copy of the first. The difference shows when something goes wrong: changing the password
keeps only the device that changed it, so a lost phone stops being its owner, and signing out
forgets one device without touching the others. A device signed out elsewhere finds out the next
time it registers, which it does before every sit-down, and quietly starts a fresh anonymous
profile, as it would after clearing its storage.

There is no password recovery. Recovery means a channel the server can reach the player through,
and a family game has no email addresses to send to. The cost is bounded: a device still signed in
can change the password, so a forgotten one matters only once every device is signed out, and the
place a password is chosen says so and asks for it twice.

Passwords are hashed with PBKDF2-SHA256, salted, at 50,000 rounds, which is fewer than the usual
advice on purpose. A Worker on the free plan has about 10ms of CPU per request, and 50,000 rounds
take about 5ms. The rounds only protect a password from someone who has read the store; guessing
over the network is held back instead by locking a username after five wrong passwords, for a
minute that doubles with each further wrong one, up to an hour. The count is stored with each hash,
so it can be raised later without breaking anyone's password. A wrong password and an unknown
username get the same answer, and an unknown one is checked against a decoy hash so it takes as
long to refuse.

A username is the one lookup that is not by user id, so it is kept apart: on Cloudflare as a
Durable Object per username, addressed by its lower-case form, and on the Node host as a table.
That puts the username and the identity in two places that cannot be written in one step, so every
record carries a version, each write is refused unless the version it was made from is still the one
stored, and a change that loses a race reads again and retries. A username is claimed before the
identity records it; if the identity took another username in the meantime, the claim is given
back. A single database would have made this a transaction, at the price of a resource to create
and bind that nothing else needs.

### Pictures made from parts

Each player has a small picture: a face put together from a fixed set of parts — a background, a
face colour, eyes, a mouth, and hair or a hat — drawn as SVG by the client. Choosing from parts
rather than uploading an image means there is nothing to store, scale or moderate, and a picture
is five short ids, small enough to travel with every seat in the room's public information. As
with reactions, the lists only grow: a picture chosen once must stay a picture, so the server
accepts exactly the known ids and drops anything else, and a seat is never refused over one. A
player who has not chosen gets a face derived from their name, so everyone has one and looks the
same on every screen without anything being stored.

For now the picture is kept by the device, like the name and the rules last played, and sent when
the player sits down; it goes with them to the next game. It belongs to the identity in the end,
which is where it will move when accounts arrive — keeping it on the device until then avoids a
second copy of the profile that a transfer code would have to keep in step.

### Quick reactions

Players at a real table talk, and an online one is quiet without a way to say "nice" or "hurry
up". Reactions are a fixed set of emoji and short phrases, sent by id, so a quick word needs no
typing and has nothing to moderate; anything longer goes through the table's chat (below). They are
deliberately outside the game: the table relays one to everyone and forgets it, so nothing is
logged, stored or replayed, and a table that sleeps and wakes has nothing to restore. The server
limits each seat to a short burst and then one every couple of seconds, which the client's own
pause after sending keeps anyone from meeting by accident, and each device can mute other players'
reactions without affecting anyone else.

The list only ever grows. An id can be in flight to a client loaded before a change, so removing
or renaming one would break a table mid-game, while adding one costs an older client nothing worse
than a reaction it cannot name. A reaction the page cannot name is simply not shown: a tab opened
before a new phrase was added drops it when it arrives rather than draw an empty bubble or fail.

What the picker offers is a separate, ordered list (`PICKER_EMOTES`, `PICKER_PHRASES`): the wire
list keeps every id ever sent, and an entry the picker drops is still drawn when an older page
sends it. Since November 2026 the picker holds the user's emotes (eight, then twelve with the
avatar sheet of December 2026: kiss, nose pick, shrug and yell) and fourteen phrases.
**Emotes are the sender's own face**, as Clash Royale's are its characters: the avatar drawn large
with an expression (eyes, mouth, brows, and extras such as tears, a sweat drop, hands, sunglasses
or confetti) over the parts the player chose, keeping what they wear (glasses, a beard, a hat),
moved by CSS animations and stilled by reduced motion, each with a short sound. Drawing the
expression over the face, rather than adding parts, leaves the avatar's own part list alone, and
an emote then looks like the person who sent it, which an emoji cannot. The faces and emotes are
ported from an approved design sheet as data and geometry, and a harness renders both side by side
and compares their markup and pixels frame by frame, so the drawing in the app is the one approved,
not an approximation of it.

The avatar grew from five parts to fifteen with that sheet (face shape, nose, eye color, brows and
glasses, hair and its color, facial hair, headwear and an outfit). A picture already kept in the
five parts is never rewritten: seat and match records hold whichever form they were written in, and
one function reads the old form as the nearest new picture (old glasses and shades become the
glasses part, a beard the facial hair part, a hat the headwear part over cropped hair) wherever a
face is drawn or a table restored. A face drawn from a name keeps the picks the name gave before,
so nobody's default face changed beyond gaining the new parts. The emotes took over the
old emoji ids they replace (`laugh`, `cry`, `party` and the rest), so an older page shows its
emoji for the same feeling. A face is too big for a phone's chip and the seat lists scroll, so an
emote is drawn in a layer over the page, following a marker in the seat. It is up for three
seconds, a phrase for five: a big face is read at a glance and covers what is under it.

The emote sounds are short recordings (Mixkit's free sound effects: a cartoon laugh, a sob, a
growl, a pop, a gasp, a party horn, a slide whistle and a chime), cut to under two seconds and
evened out in loudness. The four later emotes borrow the nearest of these rather than add files:
a kiss chimes, a nose pick pops, a shrug whistles down, a yell growls. Recorded rather than synthesized like the turn's ding, because a laugh or
a sob synthesized sounds like neither. Every reaction makes one sound, decided by one pure
function: an emote its own (the sender hears theirs too, as the game answering the tap), another
player's phrase the soft blip, and at most two emote sounds overlap, so a table all laughing at
once is not a din; the face still shows.

### Chat at the table

Reactions cover the quick word, but a family at a table also just talks, so the players can type
to one another. Only seated players send; watchers read along, since a stranger with a watch link
should not be able to speak at someone else's table. A message is plain text, at most 200
characters (counted in code points, so an emoji is one), tidied the same way on every host before
anyone sees it: trimmed, every run of whitespace a single space, and control characters and the
bidirectional overrides taken out, so a message cannot run into the name beside it or read
backwards. The rules for that live in the shared package, so the client can tell whether there is
anything to send without asking. Each seat has its own budget, apart from its reactions: five at
once, then one every two seconds. Each message carries the sender's name as well as their seat,
because seats close up when someone leaves the lobby and a number alone could later name someone
else. Nothing is moderated: the game is played among people who know each other, and a screen
shows the text as text, never as markup or links.

Unlike a reaction, a message is worth reading after the moment has passed, so the table remembers
the last 50, oldest first, and sends them to whoever sits down, takes a seat back after a reload,
or starts watching. They are kept beside the game, never in it: not in the room's record, not in
the action log, and so not in a match's record or a replay, because the log is the corpus the
reinforcement-learning agent learns from and what players say is not part of the game. On
Cloudflare the history has a key of its own in the table object's storage, rewritten with each
message, so a table that sleeps or is restarted keeps it; the key goes when the table is closed,
and a rematch or a next game is a new table that starts with none. The Node server keeps it in
memory only, so a restart there forgets it: a database column for chat would buy little for a host
that is not the one in production.

Chat costs the free plan little. A message is one WebSocket message into the table's object, which
Cloudflare bills at a twentieth of a request, and one row written to its storage; what goes out to
the players costs nothing. A message to a sleeping table wakes it, as any request does. The budget
bounds a seat at 30 messages a minute after its burst, so even a client stuck sending in a loop
spends at most about 1.5 requests and 30 written rows a minute, and a refused message writes
nothing.

On screen, chat sits beside the scores rather than over the table. On a computer the side panel
that holds the scores and latest moves has two tabs, Scores and Chat, with a count of unread
messages on the Chat tab, and on the panel's rail when it is put away (that badge opens the chat);
on a phone, where the scores are already behind a button in the header, Chat is a button beside it
with a dot for unread, opening a sheet. A message from someone else also shows for a moment as a
bubble at their seat, one line like a quick reaction's phrase, with the reaction's blip; whichever
of a reaction or a message came last is the one shown. Your own message is not bubbled: you just
typed it, and it is in the chat. Enter sends. A refusal (too long, too many too quickly) is shown
under the box with the text left in it, not as the table's notice, and an over-long message is
refused rather than cut, so nothing is lost without the player seeing it; a count appears near the
limit. "Mute chat" is per device, like muting reactions, and hides other players' messages, their
bubbles and their sound, never your own. A table where everyone else is a computer has no chat,
since nobody could answer.

Unread means said by someone else since the chat was last on screen. History is never news: what
the table hands over when a seat is taken or taken back is old, so a reload neither counts it nor
pops it up at the seats. The cost of that rule is that a line said while the player's connection
was down arrives with the history after the reconnect and is shown only in the list. Telling the
two apart would mean remembering per table what each tab had seen; message numbers come from the
server's clock, so the client keeps only one mark, the newest message that came as history, and a
mark left at one table is older than anything said later at the next. The client does not clear
chat when it takes a new seat, because the new table's history can arrive before the request that
took the seat answers; the history replaces what was held instead, and leaving the table clears it.

### Rules chosen when a room is opened

A table's rules are settled before anyone sits down, so the creator picks them at room creation and
they do not change mid-game. The engine was config-driven from the start; what the creator could
reach of it began as a small set of named options — which preset, and family versus competitive.
Every option was a union, so anything that arrived over the wire could be coerced to a known value
with no validator to get wrong. That was the right trade while the options were two switches, and
the wrong one once a family wanted shorter turns or a smaller foot.

The creator now starts from a preset and a mode and may change any rule the engine reads: the turn
clock, the minimum for each round and the number of rounds, the wild ratio, the Marva rule, the
books needed to go out, hand and foot size, extra decks, the first discard, what happens when the
stock runs out, every score, and whether the table may be paused. What travels is a partial
config — only the changes — and the server checks every field of it before a table exists. That
gives up "valid by construction" for a validator, which is a real cost: it is code that can be
wrong, and whatever it lets through is a game the engine has to play. So it is kept strict rather
than forgiving. Each value has a range wide enough for any house variant and narrow enough that a
table cannot be opened into one that never ends or never starts: no turn of a few seconds, no
minimum nobody could make, no deal larger than the decks. Values that are each in range but do not
make a game together are refused too — a minimum missing for one of the rounds, a turn whose ceiling
sits below where it starts, going out with no books at all, a competitive table that can be paused.
An unknown rule is refused rather than ignored, because a misspelt rule dropped in silence is a
table playing rules nobody chose, and only known fields are copied into the result, so nothing else
a request carries can reach the stored config. Every refusal names the rule in words a player can
act on.

The check lives in the shared package rather than the server, and the editor runs it on every
keystroke, so the reason a table would be refused is on screen before it is asked for. That is the
same argument as for legality hints: one implementation, asked in two places, cannot disagree with
itself. The server's answer is still the only one that counts, since a form is a convenience and
the endpoint takes whatever is posted to it.

The mode still carries pausing with it as a default — a competitive table is precisely one where
the clock cannot be stopped — and a family table may now turn pausing off, but a competitive one
may not turn it on. The resolved config records which preset it started from, so every player in
the lobby sees the table's rules with whatever was changed marked against the preset's own value;
a table stored before that was recorded is read by its wild ratio, which was all that ever told the
presets apart. The full config was already stored with each room, so a restored table replays
under exactly the rules it was opened with, and nothing about storage changed. The creator's last
choice is remembered on the device for now; it belongs with the player's identity and moves there
once identities carry settings.

### Transport

The first transport was Socket.io, which provides rooms, acknowledgement callbacks (a natural fit
for submit-then-accept-or-reject), reconnection and liveness detection. It was replaced when the
hosting moved to Cloudflare, because it assumes one server process holding every connection, and a
Durable Object per table is the opposite shape.

The replacement is small and keeps the same contract. Opening or joining a table is an HTTP
request, because there is not yet a table to hold a socket to. Once seated, a client holds one
plain WebSocket to that table, and each request is a JSON frame with an id that the reply echoes,
which is all an acknowledgement callback ever was. Server pushes are frames with an event name. The
client-side wrapper keeps Socket.io's surface — `emit` with a callback, `on`/`off`, `connect` and
`disconnect` events — so nothing above it changed; underneath it reconnects with back-off and moves
its socket when a player moves to another table. A dropped socket reconnects as a new connection
that holds no seat until it presents its token again, exactly as before.

Liveness is the client's job now, because a browser cannot send a WebSocket protocol ping. It sends
a plain-text `ping` every 25 seconds, which keeps Cloudflare from closing an idle socket (it does so
after roughly 100 seconds) and doubles as the client's own check: an interval with nothing heard
back means the connection is dead, however open the browser believes it is, and the client drops
and reopens it. The Node server additionally pings from its side, so that a seat whose client
vanished is marked empty promptly.

### Pacing and disconnection

The turn, not the phase, is the unit of time. A turn starts with a base clock and earns a
chess-clock increment for each action taken, so active play is not penalized while stalling is, but
a hard per-turn cap bounds the total no matter how much increment is accrued. The cap is what
actually solves the problem the clock exists for — an unbounded turn — and it has the useful side
effect of making the increment impossible to farm, so it needs no policing of its own. When the
clock expires before a discard, a short discard-only grace opens on top of the cap: melding is
closed, but the player still chooses their own card rather than having one chosen for them.

A Family mode permits any player to pause, including the player currently on the clock; a
Competitive mode disables pausing. This makes the cap a hard ceiling in Competitive play and a soft
one at a family table, which is the intended trade rather than an oversight.

Disconnections use the same mechanism: a disconnected player times out and the server plays a safe
default move on their behalf. That default is a pure function in the engine, so a forced move
replays exactly like a chosen one. It is deliberately conservative — it draws, settles a take-pile
obligation if one is open, and otherwise discards by heuristic, but it never melds voluntarily,
because laying a player's cards down while they are away commits them to a position they never
chose. (A player who has *gone* — past the reconnect grace, or left — is the exception, played by
the heuristic; see "Computer players".) (A lay-down the player had staged themselves is different: they did choose it, so it is
played before the default takes over.) One consequence matters for the server: a table of nothing
but defaults never ends a round, so an abandoned room is reaped rather than left to finish. The
heuristic that plays to win, and serves as the agent's evaluation baseline, is a separate function
that shares the default's discard judgement; see "A heuristic opponent" below.

Leaving on purpose is a separate `leaveRoom` request rather than a closed socket, because the tab
usually stays open and the connection outlives the player's interest in the table. Before the deal
the seat is removed and the seats behind it close up, since `deal` seats exactly as many players as
there are and a gap would be dealt a hand nobody holds. Whoever opens the table hosts it, and may
hand hosting to another player before the deal; the host is recorded by token rather than by seat,
so handing it on moves nobody, and a departing host passes it to whoever is then first in line.
Closing the gap renumbers other players, so the server keys each socket's seat by token rather than
by number, answers a `resumeSeat` with the seat it resolved, and tells any socket that moved its new
number. After the deal the seat stays and is treated as a disconnect whose grace has already run
out: the server plays it at once instead of stalling the table for a player who has said they are
not coming back. At a family table that lasts only until the round is over, when the player is taken
out of the match; see "Carrying on without a player".

A dropped connection is recovered by the client rather than the transport. The transport reconnects
on its own, but to the server the result is a new socket carrying no seat, so the client presents
its seat token again on every reconnect, not only when the page loads. This matters more than it first
appears: every deploy of the server restarts it, which reconnects every open tab at once, and a tab
that did not reclaim its seat would show a live table whose every move is refused while the server,
seeing the seat empty, plays it on the player's behalf. The client distinguishes a refused reclaim,
which means the table is gone and sends the player home, from an unanswered one, which says only
that the network is poor and keeps the seat for the next attempt.

Pacing timers are part of the rule configuration, since they change how the game plays. The
reconnect grace and the abandoned-room threshold are not: they are operational settings on the
server, because how long to wait for a dropped socket is not a rule of Hand and Foot. That division
decides where each setting is configured. Rules are chosen by whoever opens the room; operational
settings are read from the process environment at startup, where the person deploying the server sets
them and no player can reach them.

Environment values are validated rather than coerced, which is the opposite of how the server treats
a room's options arriving over a socket. An untrusted payload is normalized to a safe default, since
refusing to seat a player over a malformed field would be the worse outcome. An environment variable
is set deliberately by whoever deploys the server, so silently substituting a default would leave
them believing they had configured something they had not; the process stops at boot with a message
naming the variable instead. Shutdown is the same concern from the other end: the server closes its
rooms on SIGTERM so that every turn clock is released, because a process torn down with timers still
armed is the same runaway that the abandoned-room reaper exists to prevent, with no reaper left
running to catch it.

A table where every seat has dropped is reaped rather than left running. That is not housekeeping:
the safe default never melds, so such a table never ends its round, and left alone it would keep
playing forever.

### Persistence

Whatever hosts a table holds its game in memory, which means a restart would otherwise drop
in-progress games — and every deploy is a restart. Because the action log already exists,
persistence is inexpensive: the log is written to storage and replayed to reconstruct active games
on restart, rather than serializing the full game-state graph. Storage is a durability backstop,
not a coordinator; authoritative state remains in memory with the table. The store is an interface
with two implementations: Postgres for the Node server, and a Durable Object's own storage.

The log cannot carry what happens around the game rather than in it — who is seated, who hosts,
whether the table has dealt, who paused it, who has said they are ready for the next round, who has
gone on to play again and where — so each room also keeps a small record of those, rewritten when
they change. Rooms are keyed in storage by an identifier of their own rather than by
their code, because six-character codes are short enough to come round again, and a new table must
never inherit an old one's history. Nothing is deleted: a room that is reaped is only marked closed,
since a finished game reproduces a defect exactly, can become a regression test, and is a training
example for the agent.

Writes are issued behind the game in the order they happened and are never awaited by it, so a slow
database costs recoverability rather than a player's turn. A write that fails is retried through a
short outage and then abandoned with a log line. An abandoned write leaves a gap, and restoring
checks for exactly that: a room whose record and log do not add up — a missing or misordered entry,
a move out of turn, a move the current engine refuses — is closed and reported rather than rebuilt,
because dealing players back into a game that differs from the one they left is worse than telling
them it is gone.

What a restart cannot restore is a connection. Every seat comes back disconnected. A player who
had already left keeps the time they left, so their reconnect grace and the table's abandonment are
measured from when it really happened; a player who was still at the table when it was last saved
gets their grace from the restart. The turn on the clock restarts, since how much of it had been
used died with the process. A paused table stays paused. Until a player
returns, a restored room is abandoned and runs no clock, so a restart never has the server playing
turns for tables nobody has come back to.

The Node server's deployment follows from holding rooms in one process. It runs as exactly one machine,
because a second would be a second, disjoint set of tables. Deploys stop the old process before
starting the new one: the old one hears SIGTERM, stops its clocks and writes out what it still owes
the database, and the new one restores every open room before it accepts a connection. Running the
two side by side, as a blue-green deploy would, would have both writing the same rooms.

Writing out what it owes is bounded in time. A host kills a process that has not exited within its
kill timeout (commonly 30 seconds), and a flush against a database that has stopped answering would
otherwise retry each write for most of a minute. So once shutdown begins, a failing write is not
retried, and the queue gets twenty seconds to drain; whatever remains is abandoned under a single
log line naming each write, and the process exits on its own. The cost of a database outage during
a deploy is therefore that the affected rooms come back a few moves behind or, where the gap falls
mid-log, are refused on restore — and that it is on record which ones, rather than lost to a kill
signal that says nothing.

### Hosting: a Durable Object per table

The game is played by one family, so the hosting had to cost nothing — not a few dollars a month,
nothing — while still being an always-on server that anyone can reach by link. An always-on
virtual machine fails the first requirement on every provider that does not eventually charge, and
a serverless function fails the second, because a table is a set of long-lived connections around
shared in-memory state with timers. Cloudflare's Durable Objects fit both: an object is a
single-threaded actor addressed by name, with its own storage, that can hold WebSockets, and the
free plan covers far more than this game uses.

Each table is one object, addressed by its code. That is a better fit than the single process it
replaced, not just a cheaper one. A table was always the unit of consistency — nothing in the game
reads across tables — and an object gives exactly that unit a home: its requests are serialized,
so there is no locking; its storage is transactional and local, so writes are synchronous and never
queued behind the game; and it cannot be run twice at once, which is the invariant the Node
deployment had to protect by hand. The one operation that crosses tables, moving players to the next
game, is a call from one object to another. Codes are drawn at random and an object refuses to open
a second table under a code it is already running, so a collision is retried rather than detected
by a registry.

The free plan bills an object for the time it spends in memory, and a table with players waiting
at it is mostly idle. So sockets are accepted through the hibernation API: when nothing is
happening, the runtime may evict the object from memory while its sockets stay open, and an
evicted object is not billed. The next message wakes it, and waking is a restart — the constructor
rebuilds the game from storage by replaying the log — followed by re-seating each still-open socket
from the seat token it carries in its own attachment, so its player notices nothing. The keep-alive
is answered by the runtime itself without waking the object. A running turn clock holds a timer,
which keeps the object awake, so a table actually in play stays resident; it can sleep between
rounds, while paused, and in the lobby. At about 450 GB-seconds per hour of play against a free
allowance of 13,000 a day, that is ample. Moving the turn clock onto the object's alarm would let it
sleep mid-round too, but only by persisting the clock's deadlines so that a wake does not restart
the turn — complexity with no saving that matters at this scale.

A table is closed by an alarm rather than by a sweep over every room, since there is no longer a
process that holds them all: whenever anything about the table changes it sets an alarm for when it
would close, and the alarm checks again when it fires.

### How long a table is kept

Closing a table only once everyone had disconnected turned out not to be enough, because a tab left
open counts as someone there: the client's keep-alive keeps it connected indefinitely. A table
paused one morning was still open that evening. So a table's lifetime is now decided by one rule,
`Room.closing`, which both hosts act on — the Node server's sweep and the Durable Object's alarm:

- A paused table is closed half an hour after it was paused, whoever is still connected. A pause is
  for a break; a tab left open on a paused table is not somebody playing.
- A family table can be saved for later, mid-turn or between rounds, which pauses it if it was not
  paused and keeps it for a week instead. It is not closed for being empty in the meantime, since
  everyone leaving is the point; see "Finishing a game another day" below.
- A table nobody is playing pauses itself, once a whole lap of turns has been played by the clock
  with nobody at the table moving; then the pause's half hour applies. Without this a forgotten,
  unpaused table would be played by the server forever, since the default policy never melds and so
  never ends a round — and on Cloudflare it would hold its object awake all the while. This applies
  to competitive tables too, where players cannot pause: nobody chose this pause, so anyone may
  resume it.
- Otherwise, as before, a table everyone has left is closed half an hour after the last one went.

When the pause began is saved with the table, so neither a restart nor a Durable Object waking gives
a paused table a fresh half hour. The same goes for when each person left. That was learned the hard
way: a restored table once counted everyone as having left at the moment it woke, so the alarm that
woke an empty table to close it found it empty for no time at all, set itself for half an hour on,
and an abandoned table woke twice an hour forever, each wake a Durable Object request against the
free plan's daily allowance. Players still at a table when it closes are told why and sent
home, rather than finding out on their next click.

### Finishing a game another day

A pause is for a break; a saved game is for a group that wants to stop tonight and finish the match
another evening. Three things make that different from leaving a paused table open.

Leaving a saved game does not give up the seat. After the deal, leaving normally marks a seat as
gone for good, so that the server plays it at once rather than stalling the table; for a saved game
that would have every player who went home played the moment it resumed. The seat is only left
empty, so a player who has not come back gets the ordinary reconnect grace from the resume.

Coming back leads to a waiting room rather than straight to the cards. Everyone at a saved table
sees who has returned, and the host picks the game back up once they are satisfied the table is
there — or anyone may, if the host is the one who has not come back, so that one absence cannot
hold the game. Until then nothing can be played, and nobody can be dealt the next round: whoever
said they were ready before the game was put away says so again after it resumes, having seen the
scores a second time.

The way back is kept on the device rather than in the seat the browser remembers. That seat is
replaced by whichever table the player sits at next, which in a week of other games is almost
certain, so each saved game keeps its own seat in a list the home screen shows apart from the
ordinary Rejoin. The list follows what the server says — a table is remembered while it is saved
and forgotten when it resumes or closes — and is never the authority on whether a game still
exists: the seat token is, and a refused one simply drops the entry. The list is per device; moving
a saved game to another device would mean finding a player's seats by their identity, which the
server already records with each seat but does not yet offer as a lookup.

### Carrying on without a player

A family game often loses someone part way through the evening. Before this, a player who left
after the deal was played by the safe default for the rest of the match, which kept the table going
but filled every later round with a seat that drew, discarded and never scored. Now, at a family
table, a player can leave between rounds and the rest carry on as a smaller table.

It has to be an engine concern rather than a flag on the seat, because the table's size is part of
the deal: the shoe is built from one deck per player, and the first turn rotates by seat. So leaving
is an action, `removePlayer`, accepted only between rounds, only at a family table and never below
two players, and logged by the server like `nextRound`; the next deal is for the players still in
the match, from a shoe that size, and a restart replays the smaller table from the log. A
competitive match keeps the old behaviour, since its result should not depend on who stayed.

The main decision was what happens to the departed player's seat number. Renumbering the seats so
they stay `0..n-1` would make the next round look exactly like a fresh table of that size, which is
tidy for the engine and for an agent's observation. But almost everything outside the round is keyed
by seat: every finished round's scores are a list in seat order, which is what match totals are
added up from; the action log names the seat each action was applied to, which is what Grabby Pants
and the replay timeline are worked out from; and every client holds its seat number in its
credentials. Renumbering would make the scores already on the board refer to a different seating
and send every client a new number in the middle of a match. So the seat keeps its number, and the
state records the departure — the seat and the last round they played. The cost is that "a seat" no
longer means "a player in the round", and everything that walks round the table asks whether a seat
is still in it: the turn passes to the next seat still playing, the final lap after a go-out counts
the players still in, and the first turn of each round passes on from whoever started the last one,
skipping anyone gone. (Counting rounds from the first seat instead, as before, would hand the player
after a departed one two first turns running.) A departed player is not among anyone's opponents in
a view, so an agent's observation of the round is that of a table of the remaining size, with the
departures public beside it.

The player is scored for the round they leave after, as it was played — their cards are still where
that round left them when the next deal scores it — and for nothing after. Their total stays on the
scoreboard, marked as having left, but the win is decided among the players who finished: someone
who led the table and then went home has not won the match. The cards they ended that round with
were turned face up with everyone else's when it ended, and stay on that round's board; none of
the next round's are ever theirs, since it is a fresh deal, and between the departure and that
deal the view simply leaves their seat out.

Who may do it follows who knows the player has gone. A player leaving the table between rounds is
taken out at once; one who leaves mid-round is played for until the round ends and taken out then,
since taking their cards out mid-round would change a round everyone else is halfway through. The
host can carry on without a player who is no longer at the table, but not without one who is still
connected — that player leaves for themselves. Leaving a saved game still only empties the seat, as
everyone leaving is the point of saving it. A departed player's seat token stops resuming the seat,
with a refusal the client recognizes, so the player is told the game went on without them rather
than that the table has gone.

### Playing the same table again

Play again sends each player, one click at a time, to a waiting room for a new game with the same
rules, which suits a table that is changing. A rematch is the other case — the same people want to
go again at once — so the host can deal the same table again in one tap: everyone still at it, in
the same seats' order, computer players included, the same host, at a new table dealt
immediately. The host's ack carries their seat there, and every other player's connection is sent
its own, which their client takes up as it would a reclaim. A new table rather than the same one
again, because a table is one match — its log, its record and its history entry — and a rematch is
a new match. Once anyone has gone on with play again, the rematch is no longer offered: the next
game's table already exists, and the rest join it the ordinary way.

### Watching without a seat

Anyone with a table's watch link can follow its game live without playing. A spectator is the
anti-cheat boundary's hardest case — a person at the table with no hand of their own — so they get
a projection of their own rather than a seat's view with parts removed: every player still in the
match is an opponent, reduced to card counts and the melds on the table, and there is no hand and
no foot in it at all, so nothing hidden at a real table can be sent to them. The latest move is
shown as it would be to a player who drew nothing — a drawn card is never named — and the hints
open nothing. The engine's property tests check, on every state of random games, that no hand, foot
or stock card is ever in it, and the server's tests check the same over the wire for a whole stretch
of play.

A watcher is a connection at the table holding no seat: it hears what the table hears (the room,
the results, the reactions, the chat, the table closing), and every request it makes is refused as
not seated. Taking a seat on the same connection ends watching. On Cloudflare, a watcher survives
the table's object sleeping as a seat does, by a mark on its socket. The table shows how many are
watching; it changes nothing else.

### Watching a game back

Every later piece of work changes something a player sees, and most of the situations worth
checking — the Marva waiver, a black-three book going out, the stock running dry, a cardless player
taking the pile back — are ones a random deal will practically never produce. So the client has a
player that runs any game on the real table from the engine alone, with no server: play, pause,
step either way, scrub, change speed, watch any seat, and jump by turn, by round, or to a moment.

The player takes one input, whatever the game's origin: the rules, a starting position (a seed or
a state built by hand) and the actions applied to it. A scripted scenario, a golden game from the
tests and a match the server recorded all reduce to that, which is why replaying stored matches
later should need a new data source and nothing more. The engine turns the input into a timeline:
it replays the actions once to check them and records what the player needs — where each turn and
round begins and ends, and the moments worth stopping at, which are found in any game rather than
only in the ones someone annotated. Seeking costs little because the engine is a pure reducer: the
state at any step is the setup with that many actions folded over it, so the timeline keeps a state
every few dozen steps and replays forward from the nearest.

A watched step is rendered through the same projection a seat is sent, so the player shows a seat
exactly what it saw and nothing more; showing every hand is an extra panel drawn on top, not a
looser view. A move played forward is shown as a move, with its animation, sound and
announcement, while a jump lands silently, because nothing happened at the table — only the
position changed. For the same reason the facts the server used to derive on its own, such as who
holds Grabby Pants and what a move announced, moved into the engine as pure functions of the log,
so the live table and a replay cannot disagree about them.

Scenarios themselves are data in their own package: a table arranged from card shorthand, with
everything not named dealt from a real shoe so that every card exists exactly once, and a script of
intentions — "meld these kings", "discard the nine of clubs", "play on until the round ends" —
resolved into actions by playing it. Every scenario is replayed in continuous integration, so a
rules change that breaks one fails the build by name. The viewer is a development tool and is left
out of production builds; the player it uses is not tied to it.

### Keeping a record of every match

When a match ends — or its table closes before the last round, reaped for being left or paused too
long — the server keeps a record of it: the rules, the seed and the first seat, who sat where (with
the identity each person sat down under, and which seats were computers), the action log, and a
summary. The log is kept whole because it is small, a few kilobytes, and because everything else
can be worked out from it again: the replay plays it, and a statistic nobody has thought of yet can
be computed from it later without having had to be recorded at the time. The summary — each round's
scores, the totals, who won, who left, and what each seat did that stats count — exists only so the
home screen need not replay every game to draw a list. It is worked out by replaying the log
through the replay player's own timeline, so a count of Grabby Pants on the home screen is by
construction the number of times the replay announces it.

A record is kept per identity rather than per table. On Cloudflare each identity is already its own
Durable Object, so the table sends a copy of the record to each of its players' objects, and a
player's history is read from one place without ever reading across identities; on the Node host
it is one Postgres table of records and one of which identities played which. A match nobody played
under an identity is not kept, since nobody could ever ask for it. Saving a record again under the
same id replaces it, which is what lets a match first recorded unfinished, or recorded twice, end
up kept once.

Everything is kept. At the scale of a family there is no storage reason to throw a game away, and
every recorded game is a training example for the agent — with its moves marked by source, so a
computer's or a timeout's can be left out. An unfinished match shows in the list as unfinished,
with the rounds it reached; it counts towards a player's rounds and best round, but not towards
games played, wins or average, which would otherwise reward walking away from a losing game. A
player who left a match counts it the same way, as far as they played it. Computer players appear
in the records and the lists, marked as such, but have no identity and so no stats; a game played
against them counts for the person who played it.

Any of a player's matches can be watched again from their list, in the same player the scenarios
use: loading a record into it is the whole of the work, since the record is exactly the player's
input — the rules, the seed and first seat it was dealt from, and the moves in order. The match is
over, so the replay may follow any seat or show every hand; it opens on the player's own. Only a
player who was in the match can open it, on a browser holding their identity — an id on its own
opens nothing — and what is sent is the record without anyone's identity in it.

A finished match can also be watched back straight from the final scoreboard. The last round's
result names the match it was kept under, and only when one was kept, so the scoreboard never offers
a replay that could not open; the id is the table's own unique id, which is not a secret, since the
replay is still refused to anyone who was not in the match. Whether a match is kept is worked out
from the record (somewhere keeps matches, and a person played under an identity) rather than
remembered from having sent it, so a table restored after its last round still names it. The button
is not shown to someone watching the table, nor to a player whose browser has no identity, as
neither could open it. The record is written in the background as the match ends (on Cloudflare
under the table's `waitUntil`), so a player quick to press it can ask before it has landed: the
replay asks once more after a second and a half, and never again, because every read counts against
the per-identity read limit and the daily quota, and a loop is what that limit exists to prevent.
The table it was opened from rides along in the router's state, so Back from the replay returns to
the table while the browser still holds a seat there, and to the main screen otherwise.

What a player is sent about a match is a listing built for them: the names, pictures and totals at
the table, where they came, and whether they won — never another player's identity, which a listing
has no use for.

A game is recorded only once its table closes, so the games a player is still in the middle of are
not in that list. History shows them anyway, above the recorded games, as an "In progress" group:
the seat the browser still holds at a table, and each game it saved for later. They come from what
the browser already keeps (the seat, and the saved games' own seats with who was playing and which
round), not from a new request, because the server has nothing more to say about them until they
end and every request counts against the free plan's daily quota. Rejoin and Resume do exactly what
they do on Home. Having no place yet, these games count as unfinished for the Place filter, and
"Played with" keeps one only when the browser knows the chosen people are at that table. A saved
game whose match is already on record as unfinished is left to that card, which offers the same
Resume beside its scores.

Each person a player has played with has a card on History, opened from their face under "Played
with" (where each face carries a first name, and "More" lists everyone beyond the first few) or from
their name on a game. It is built only from the player's own list: games together, when the last
was, and the two of them side by side over those games (wins, average and best score, counting
games played to the end that each did not leave). That is deliberately not the other person's
record. A listing names people and nothing more, so the card cannot tell two people with the same
name apart, and it says "from your games together" rather than claim more. A real public profile
would need a public id for each player, a new route, and a decision about who may see whose stats;
none of that was wanted for a family game. Choosing to see only the games with someone is the
card's button, so a face always leads to the person, and the filter it sets is the same one as
before (a chosen face stays in the row, ringed, even when it is not among the first few). Computers
have no card: they are never a person here.

### Recaps and awards

At the end of each round the scoreboard adds a few lines — the books made, the best and worst round,
who was caught holding red threes — worked out from the round's result alone, which every seat is
sent, so it tells nobody anything the scores do not. At the end of a match the table announces the
awards on the same celebration overlay as Grabby Pants and the Marva Rule: the most Grabby Pants
earned, Marva Rules, clean books, go-outs, piles taken and red threes eaten, shared on a tie and
left out when nobody earned one, and never to a player who left before the end. The counts are
the same per-seat tallies a player's stats are made of, worked out once from the match's log when
it ends and sent with the final result, so an award and the stats cannot disagree; a replay
derives them from its own timeline the same way.

The scoreboard also shows how each score was made. A "Red 3s" column says what red threes cost
each player, and each row opens ("Show cards") to the cards left in hand and foot, face up, with
each card's cost and a sum for the hand, the foot (marked "never reached" when the player never
picked it up) and the red threes, then the round's score as its parts: books, cards melded, going
out and cards left. The red threes are pulled out of the zone they sat in, so the three sums add up
to the penalty rather than counting a red three twice. Each card's cost comes from the engine's own
`cardValue`, and a test plays real rounds and checks that what the board shows adds up to the
penalty `scoreRound` charged, for every seat, so the two cannot drift apart unnoticed.

On a computer the board can be dragged by its heading (or moved with the arrow keys on its grip),
kept inside the window, so the table behind it shows beside the scores; the backdrop lightens once
it is moved. The place is not kept: each result opens where results always do. A phone keeps its
bottom sheet, where there is no room beside it, and "Look at the table" hides the board instead.

### A heuristic opponent

The safe default above never melds, so it cannot serve as an opponent: it never scores and never
ends a round. The agent needs a baseline that plays to win, and a person playing alone will need
opponents, so the engine has a second policy beside the default, a hand-written heuristic. Its
moves are ordinary: it takes the pile when the rules allow and the pile is worth having, gets down
as soon as a lay-down reaches the minimum (or melds the whole hand under the Marva rule), lays every
natural it can once down, and goes out as soon as it holds the books.

It is given the seat's filtered view and the rules, never the game state. That is the same
observation a human has and the agent will have, so a comparison between them is fair, and it is
enforced by the type rather than by care: a function handed a view has no other hand, foot or stock
order to look at. A property test checks it anyway, by dealing every card the seat cannot see
differently and requiring the same move. The heuristic also reuses the engine's own pieces rather
than holding copies: the lay-down search that decides whether the pile may be taken is the one it
plays with, so it never takes a pile it cannot then settle, and its discards use the default's
judgement of which card is least useful. It does not randomize. The same view always gets the same
move, which keeps every game it plays replayable from its seed, and variety can come later from
the agent rather than from noise in the baseline.

Most of its judgement is about wild cards, which are scarce and decide books. It never puts a wild
on a clean book, nor on the clean meld closest to becoming one while a clean book is still needed
to go out. In the hand it spends a wild only to complete a book, because a natural pair and a wild
is how a player takes the pile; from the foot, when a held wild is only a penalty in waiting, it
spends them all. One exception was found by watching it fail: a seat that had built more clean books
than going out needs, and could no longer find the cards for a dirty one, drew and discarded threes
indefinitely. So a spare clean book is given a wild when a dirty book is missing, trading 200 points
of bonus for the ability to go out. Since the rules close a clean book to wilds, that wild can only
go on a spare clean book the same play completes; a clean book already down stays clean.

The rules draw that line at clean books on purpose. The engine first closed every finished book to
wilds, on the idea that a book's kind is settled at seven cards. The family plays otherwise: a
dirty book is already dirty, so another wild on it changes nothing but its points, while a wild on
a clean book would quietly turn 500 into 300. So a dirty book takes wilds within the usual ratio,
a clean one never does, and naturals go on either. Being a loosening, it leaves every recorded game
replaying as it was played.

Holding wilds back has a cost the first version did not count. Its discard judgement ranks a wild
above every other card, so a wild is thrown only when nothing else is left, and that happened often:
a down seat whose hand had shrunk to wilds, or whose foot held only the wild it was saving for the
clean prospect, threw one away. Counting over 300 arena matches found some 1,900 wild discards, and
in all but about a hundred of them a meld of the seat's own would have taken the card. A wild on the
pile is the scarcest card in the game given away for nothing, so the heuristic now plays one rather
than throw it whenever a meld will take it within the ratio: an unfinished one first, nearest a
book, then a dirty book. A wild is still discarded when no meld will take one (every meld a clean
book, or the ratio full), which the rules force, since the turn must end with a discard. The one
deliberate exception is the guarded clean prospect: letting a wild dirty it as a last resort cut
wild discards to a twelfth, but made rounds that can never end more than four times as common over
10,000 matches, because both seats could lose their last route to a clean book. Holding the guard
there still cut wild discards by more than two thirds, and left the rate of rounds that never end
within noise of before. Opening dirty books to wilds halved the discards again (526 to 259 over 300
matches). The guard was then narrowed to a prospect of four cards or more: a clean meld of three is
far from a book, and dirtying it beats throwing the wild away. That took discards to 210 with
stalls within noise (127 against 109 over 40,000 matches); a threshold of five or six cut discards
further but made stalls half again to twice as common, and so did narrowing the guard on the
seat's ordinary wild spending too, which keeps guarding the prospect at any size.

The choices were settled by measurement, not intuition. A small arena plays whole matches
headlessly with a policy per seat, and a script reports the heuristic's results against the
default, against itself, and whether rounds end. Variants were played head to head with seats
swapped: declining a pile with three or more red threes beat both a stricter and a looser limit,
and guarding the clean prospect was worth about ten points of win rate, while two ideas that
sounded right, spending wilds from the hand and avoiding discards an opponent's meld could use,
changed nothing measurable and were left out. Against the default it wins about 99% of two-player
matches and 88% at four seats; against copies of itself the seats split evenly, and all but a
handful of thousands of rounds end with someone going out.

That handful is a property of the rules rather than the heuristic. With the stock reshuffled from
the discards whenever it runs out, only going out ends a round, and a round can reach a position
where nobody can: every card that could finish a missing book is already melded or held for good.
Among heuristic players it is rare. Beside defaults, which hoard their wilds and pairs, it is
common enough to matter, since the stock drains to threes no one can meld. A bot standing in for
absent players would therefore end most abandoned rounds, but not all of them, so the reaper
stays.

### Computer players

The heuristic also sits at the table. The host can add computer players in the lobby, so one
person can play alone or a short table can be filled. Each is an ordinary seat with a token that
never leaves the server, a name (from a short list unless the host types one, tidied like a
person's and capped at 16 characters), and the picture drawn from that name. It is
always connected and always ready for the next round, and it never hosts: a table is kept open for
the people at it, so it counts as abandoned once every person has gone, whatever computers are left,
and a computer cannot carry on without anyone or deal.

A computer has a level, Easy, Standard or Hard, which the host can change, like its name, until the
deal. The three are the same heuristic and differ only in how often they take the pile, the move
that most separates a strong player from a weak one and the one a person can see being declined.
Hard is the computer as it always played: it takes the pile whenever the engine allows. Easy never
does and always draws. Standard takes it on about half the turns it could (`STANDARD_PILE_SHARE`),
the choice made by a coin seeded from the game, the round, the seat and the sizes of the stock and
pile, so a replay makes the same choices. Measured head to head, two players, seats swapped: Hard
beats Standard in about 60% of matches, Standard beats Easy in about 96%, and rounds still end
(`pnpm bot:measure --levels`). The level is stored beside `bot` as `botLevel` rather than inside it,
so every record and client that only knows `bot: true` keeps working; a computer with no level
reads as Hard, which is how those played. A rematch keeps each computer's name and level. Players
who have gone are played at Hard.

A computer plays through exactly the path a timed-out move takes: the server asks the heuristic,
given only that seat's view, and applies the action through the reducer and the log, where its
source is recorded as `bot` so that imitation learning can leave it out. It moves at a person's pace,
one action every 1.2 seconds, because a whole turn applied at once would leave the table nothing to
watch but a changed position. Its turns count towards the table pausing itself, so a lap of
computers and played-for seats with nobody moving is still a table nobody is playing.

The same heuristic now plays for a person who has gone — past the reconnect grace, or left
mid-round — where the safe default did before. That is a deliberate change to how an absent seat is
treated. The default was chosen so that a player's cards were never committed to a lay-down they did
not choose; but a player who has gone is not coming back to object, and a seat that only draws and
discards spoils the round for everyone still playing it, and with several such seats a round never
ends. A player who is present but out of time still gets the default, after their own staged
lay-down, since they are there to see what is done with their cards. As above, this ends most
abandoned rounds but not all, so the reaper stays.

### Hints for a learner

Hints were first built as teaching aids for someone learning the game at the table, and came in two
kinds. The first was a reason for a move that is not open. Most of those the table already gave: the
lay-down being built shows its value against the minimum and names what is wrong with each group.
The one it could not was the pile, because whether it can be taken is decided by the same solver the
reducer uses, over cards the client does not hold together. So the server works the reason out for
the seat on turn (the pile is empty, none of its cards can be played with the player's own, or the
best lay-down with it falls short of the minimum, by how much) and sends it in that seat's hints
alone. It is worked out from the player's own cards and the face-up pile, which is everything they
could work it out from at a real table, so it gives nothing away.

The second was a suggested move: the computer player's choice, asked of it in the browser. The
heuristic takes only a seat's view, so it ran on the client from exactly what the player was shown,
and a suggestion could not know a card the player cannot see. The move was put into words, its cards
were ringed in the hand, and it was forgotten the moment the table changed.

Hints were first a per-device choice at every table, on by default at a family one. The November
2026 redesign took them out of real games altogether: a hint is a teaching aid, and a family playing
together would rather work out a move than be shown one, so hints now belong only where someone is
learning, in the lessons and the narrated demo game. The table's Hints button, the suggested move
(and with it the browser-side heuristic run) and the "why not the pile" line are gone. The server
still works out why the pile cannot be taken (`LegalHints.takePileWhy`) and sends it, but nothing in
the client reads it today; it is kept on the wire so the lessons' coach can use it later.

A later pass (November 2026, at the family's request) drew the line at a real table between words
that coach a player and aids that show the state, a rule, or what the server already knows can be
done. A first cut took out nearly everything that spoke; the family then put back the aids they
missed, and the line now sits here. Gone: the how-to lines ("Click the stock to draw, or the pile to
take it", the lay-down panel's "Click cards in your hand to add them"), so the line by the hand says
only whose turn it is or the rule holding the player (a card owed to the pile, a clock that has run
out); the foot's "Your Ks need two more cards", which picked out a meld to work on; and the warnings
on discarding a wild or a rank another player has down, which judge what a card is worth to someone
else. Kept: the foot's count of clean and dirty books against the books going out needs ("Clean
books 1/1, Dirty books 0/2"), a count of what is on the table against a rule, like the lay-down's
points bar; the "You have the books to go out" banner; the "Add N to my melds" button and the
one-card "Add to Ks meld"; the warning on discarding a card that fits one of the player's own
melds, with its "Discard anyway"; the pile's glow, and the pile being a button only when the server
says it can be taken (the server's solver decides it either way, and a pile that answers every
click with a refusal helped nobody); and the underline under cards of a rank already down, the
points bar and its refusal reasons, the ring and banner for a card owed to the pile, the dimmed red
threes, the last-lap banner and the stock's glow.

One new aid was added by name, at the family's request: "Lay down for me", for a player who took the
pile before getting down. Taking it is the one moment the game asks for a lay-down it has already
decided exists, since the server allowed the take only because its lay-down search found one over
the hand and the pile. Pressing the button runs that same search (`greedyLayDown`, with the cards
taken from the pile as the ones it must play and the round's minimum to reach) over the same cards,
now in the hand, and stages what it finds in the lay-down builder rather than playing it. The cards
are lifted and ringed where they lie, in the order the player arranged them, so they see which
cards it needs, can add or take any back, and still press Play melds themselves (the button steps
aside while its own lay-down is the one staged, and comes back to put it back). It is offered only
in that state (the play phase, a card owed to the pile, not yet down), it carries no glow and no
words beyond its name, and if the search ever came up short it would not be offered at all rather
than stage a lay-down certain to be refused. Anywhere else the line above still holds.

### How to play, for this table

The rules page is written from a table's own rules rather than as a general description of the
game: every number a player could get wrong — the hand and foot sizes, the decks, each round's
minimum, the wild ratio, the books going out takes, each card's value — is read from the config,
and the Marva rule is said to be on or off. So the page opened from a table describes that table,
custom rules and all. The Rules page away from a table describes no table in particular: it states
what both presets share and gives the one rule they differ on, the wild ratio, as an East Coast and
West Coast call-out, rather than asking the reader to pick a preset first. It is a pure function
of the config, so the words are pinned by tests rather than drifting from the rules they describe.

### Learning to play

The tutorial is eight short lessons, one idea each — a turn, getting down, adding to melds, taking
the pile, wilds, threes, the foot, going out — played at the real table against a computer player,
from a local engine with no server. Each lesson is an arranged position from the scenario library
and a few steps. A step asks for one move and is satisfied by what the move does — the position it
produces — rather than by particular cards, so any move that does what was asked counts. A move that
does something else is not played: the coach says why and asks again, because the point of a lesson
is the move it teaches, and letting a learner wander off it would leave them in a position the
lesson was not written for. The computer player takes its turns between, by the heuristic, at a
person's pace. Every lesson is played through by its own solution in continuous integration, so a
rules change that breaks one fails the build by name.

Progress is kept per device rather than per identity, as the chosen picture is, and for the same
reason: keeping it on the identity needs the identity to carry more than a name and to travel with
a transfer code, which waits for accounts.

The demo game is a round of computer players in the replay player, with each move put into words
beneath the position: what it did, and, where the table can tell, why — that nothing in the pile
could be melded, what a lay-down was worth against the minimum, that a red three can never be
melded. The narration is an optional part of the shared player rather than a copy of it.

### Calling a player back to the table

A family game is mostly waiting. Between turns a player reads something else in another tab, and
the turn's ding is easy to miss: the sound may be muted, the browser may be holding it back until the
page is tapped, or the speakers may simply be off. So the tab itself says when the turn has come.
While it is the player's turn and the page is hidden or another window has focus, the title
alternates with "Your turn!" once a second and the favicon gains an amber mark; both are put back
the moment the turn passes or the player returns. A player who has asked their system for reduced
motion gets the same news standing still: the marked icon and a prefix on the title, with nothing
blinking. Whether it is the player's turn is not worked out a second time for this. It is the very
flag the ding is played from, so the tab and the table cannot disagree.

The sound itself is a bell, struck: five partials at a bell's uneven ratios over an E6, a few
milliseconds' attack and a ring that dies away over about a second, the high partials first. It
replaced a soft two-note chime that was easy to lose, most of all because the move that hands a
player the turn, the previous player's discard, arrives in the same instant and its recorded card
sound covered the chime. The ding now waits a quarter of a second after any card sound in the same
moment. The wait is scheduled on the audio clock rather than with a timer, so a background tab,
whose timers the browser slows, still hears it on time.

A browser notification can go up as well, but only for a player who has turned it on at the table.
The browser's permission is asked for from that tap and never on page load, because a prompt nobody
asked for is usually refused, and a refusal cannot be asked again; once refused, the button says so
and leaves the browser's settings to undo it. A notification is raised once per turn, never for the
turn the page opened on, never while the player is looking, and is closed when the turn passes or
they return, so the notification centre does not fill with stale turns. It is silent when the table
is muted. The button is not offered on phones: Chrome on Android refuses a notification made by a
page rather than a service worker, and iOS has notifications only through web push, so the button
would promise something that never arrives.

The game can also be installed as an app — a manifest, icons, and a theme colour — which on a phone
puts it on the home screen without the browser's chrome. It ships no service worker. Current
Chromium offers installation without one (checked directly: Chromium 141 raises its install prompt
for this manifest with no worker registered, and not for a broken one), and Safari's Add to Home
Screen never needed one. A worker would earn nothing for a game that cannot be played offline, and
it would be one more thing able to serve a stale page or come between the page and its socket. The
files are ordinary client assets, which the Worker serves as it serves the rest of the build; a
Worker test checks each icon the manifest names is a real file rather than the page the
single-page fallback would answer with. Telling a player it is their turn while the page is closed
would need web push and a service worker after all; that is left as a follow-up, to be taken up only
if it fits the free plan.

### Bug reports from players

A player who finds a bug can report it from the game, and the game keeps the report for whoever
fixes bugs to read. Reports are not filed as GitHub issues, although that would have needed no
storage at all: the repository is public, and a report carries names, a room code and every card at
a table, which are the family's business and not the internet's. They are kept instead in one
Durable Object for the whole game, since reports are read all together and there are few of them.
Each report is its own key, numbered in order, so keeping one is a single write and the newest 200
are kept by deleting the one that falls past the cap: a flood of reports pushes out old ones rather
than growing storage without end.

**A report carries everything, automatically (November 2026).** The first version carried only
counts of cards and a short allowlist, and the player could read and trim it. That made reports
safe to show anyone but too thin to act on: a developer could rarely recreate the bug. Reports are
read only with a secret token, so the decision was reversed: a report now carries all the
information the game has, and the player is told so in one line ("Your report includes your
table's details so we can reproduce the problem") rather than shown a list. The client attaches
the whole update its seat was sent (the view with the player's hand, foot and melds by card id,
other players' melds, the legal hints, the clock), the room, what the player has staged and not
played, every move the seat was sent (its own drawn card included), the last 200 socket frames each
way, the last 200 console lines of every level, the page's errors and notices, the session store,
every `hf.*` key of the browser's storage, the route, and the device: viewport, pixel ratio,
orientation, layout, motion and color preferences, language, time zone, connection, the state of
its audio, the server clock's offset and the page's timings. The server attaches the table's own
record beside it, asking that table's object over RPC: rules, seed, first seat, every seat (names,
levels, who is connected), every move with its source, the full game state, the pause and saved
state, and the chat. That is what lets a developer replay the exact game; the pull script exports
it as an engine `GameLog`, which a test or the scenario viewer plays from the deal. If the table is
gone, or its object does not answer, the report is kept anyway and says why the record is missing.

**Secrets never travel.** Seat tokens, identity secrets, passwords and anything under an
authorization header would let a reader act as a player, which no bug report needs. `scrubSecrets`
(in `@hf/shared`) removes every value under a key that names a secret, then searches every other
string and key for those values and for the secrets the page knows by itself (its identity's
secret, its seat tokens, its saved games' tokens, any token a socket frame carried), so a token
quoted in a console line goes too. The client scrubs each socket frame as it records it and the
whole report before sending; the server scrubs the attachment again by key and strips every token
of the attached table from the whole report, and the record it builds names who is ready or went
on by seat, never by token.

**Size.** A Durable Object stores up to 2 MB a value. A client may send 256 KB (its text and
attachment) and a kept report may be 512 KB, which leaves room beside the client's part for the
table's record: a full six-seat match's moves come to about 200 KB and its state to 30 KB. Even if
the storage keeps a string at two bytes a character, 512 KB of JSON stays under the limit, and 200
reports at most is 100 MB, in practice a few. Both ends fit a report by the same rule
(`fitToBytes`): the largest section goes first, a list losing its oldest entries until it is no
larger than the next section or the whole fits, anything else replaced by a `truncated` marker,
and every cut is listed in the report. The table's update, on the client, and the table's moves,
state, seats and rules, on the server, are cut only after everything else, and the moves keep
their start, which still replays. Fitting runs in the reports object rather than the Worker,
because an object's CPU allowance is far larger than a free-plan request's.

**Cost.** The Worker counts reports by the address they came from, five an hour, in the isolate's
memory like the history reads, and the count is asked before any object is, so a refused report
costs no Durable Object request. A report from a table costs two (the reports object, and the table
object it asks for the record); one from anywhere else costs one. Reading them back is a GET with a
bearer token, a Wrangler secret, 16 reports to a request, and a host with no token set does not
offer the route at all. The Node server keeps reports in memory, attaches the table from its own
rooms, and writes one line per report to its log.

## Visual design

The client was redesigned in November 2026, screen by screen, against a set of mockups drawn for
both a phone and a computer. The aim was a calm, dark app around a table that still looks like a
card table: the game is played by families in the evening, often on a phone on the sofa, and the
cards and the one thing to press next should be the brightest things on the screen.

**Color.** The page is charcoal (`#0F1215`), and everything on it is a step lighter: the navigation,
then a card, a sheet and a raised control, each a few points brighter than the one beneath, with
thin white borders at a few percent opacity rather than shadows. Text comes in a handful of greys
from near white down to a faint label. One green (`#4ADE9B`) is the accent: the primary button, the
current tab, a ring around what can be played now. Gold (`#F2C14E`) is kept for highlights that
mean something in the game: wilds, awards, and the East and West Coast call-out on the rules page.
A small set of softer colors (coral, blue, violet, teal, orange, lime, salmon) is shared by player
faces, computer levels, chips and icon tiles, so a color says the same thing everywhere it appears.
Red is reserved for danger, suits and clean books. The palette lives once, as Tailwind theme variables
in `client/src/index.css`, and components refer to it by name.

**Type.** Three self-hosted variable fonts, with no font service at run time: Space Grotesk for
titles, buttons and numbers that are read at a glance (scores, the clock, stats), Inter for
everything else, and JetBrains Mono for table codes, where a zero and an O must not be confused.

**Shared components.** A short list in `client/src/ui/` carries most of the look, so a size, radius
or focus ring is decided once: `Button` (primary green, an outlined secondary beside it, a text-weight
ghost, and danger), `Segmented` for a choice among two to four options (a radio group underneath),
`Sheet` for anything that needs room over a screen, `Chip` for a status or a count, `IconBox` for an
icon on a tinted square (tiles, lessons, rules sections, awards), `PageHeader`, and the icon set: a
few dozen single-path stroke icons kept as data rather than an icon library.

**The shell.** The app's own pages (Play, History, Learn, Rules, Profile) sit in a frame: a sidebar
on a computer, with the player's face and name at its foot, and a tab bar along the bottom of a
phone. Learn is in the sidebar only; a phone has room for four tabs, and Home's Learn tile is the way
in there. The table, a lesson, a replay and a watched game are places a player goes to and comes
back from, so they leave the frame and take the whole screen, each with its own way out. The
sidebar folds to a rail of icons (remembered per device) for a player who wants the page's room;
each icon keeps its page's name as a tooltip and for a screen reader.

**Cards.** Cards are drawn as SVG on a warm white face with real text for rank and suit, so they
scale to any size with no image assets and a screen reader can name each one. A wild is a little
warmer still, with a gold inner line, so the cards that play anywhere stand out in a hand. Small
cards show only the corner index; larger ones the full face. The table itself is a green felt with a
wooden rim, the one place the old look survives, because a card table is what the game is.

**Books in red and black.** At a real table a finished book is squared into one pile with a red
card on top when it is clean and a black one when it is dirty, so which bonus it earned shows from
across the room. The app does the same everywhere a book appears: the book's top card, a folded
book's chip (solid red, or near-black with a light outline so it reads on the dark felt), the tiny
card marker per book under a player's name, and the note under a clean book, in a red light enough
to read as text. The first redesign used gold for clean and silver for dirty; the family plays
with red and black, so the app does too. Nothing about a book's look says it is closed: a finished
book still takes naturals, and a dirty one wilds too (only a clean one refuses a wild), so it is
drawn as finished, not locked.

**Folded melds.** A meld folded to a chip (another player's box on a computer, or the player's own
melds collapsed) shows its rank, the number of cards in it, and each wild as a small gold-faced card
labeled by its own rank: `K 6 [2][JK]`. The count is the meld's whole size, the same number written
under a meld laid out as cards, rather than how many more a book needs; and a wild is shown as what
it is, a two or a joker, rather than as a star, because which wilds are gone matters to the players
still holding theirs. Its accessible name says the same in words ("Meld of Ks, 6 cards, 2 wild").

**Other players' hands.** Another player's hand is drawn the way it looks across a real table: a
small overlapped fan of card backs, one per card, with the exact count written beside it, and
their foot as a small face-down pile labeled "Foot" until they pick it up, when the fan becomes
the foot and the pile is gone. The fan stops growing at 14 backs, a dealt hand, so a hand swollen
by the pile keeps a seat's width; past that only the number grows. The count used to be the line
under the player's name, which their turn clock replaced, so the one moment everyone watches a
player was the one moment their count was hidden; the line now says only what they are doing
("Playing · 0:41", "In the foot", "Waiting"). A phone's chip has no room for a fan: it shows a mini
fan with the count and a mini stack for the foot, and its sheet the full fan. The backs are only a
picture of a count: the server sends counts, never cards, and the backs carry no card ids, so a
card drawn by that player still flies to the seat, not to a back. The fan sits outside the melds'
scroller and takes a fixed slice of the box, so a box full of melds still scrolls only the melds.

**Phone and computer.** The two layouts share their content but not their markup. Below 768 pixels
(`usePhone`, read from `matchMedia` so a narrow desktop window gets the phone layout too) a sheet
rises from the bottom edge instead of opening as a centered dialog, page content is a single
column, and the table stacks vertically: opponents as a strip of chips, the scores behind a trophy
button, the hand in even rows sized to the screen. On a computer pages widen into grids of cards
(Home's tiles and games, the lessons, History's games), the rules page gains a contents column that
follows the reader, and the table gains a side panel with the scores and the latest moves, which a
player can put away to a narrow rail to give the table the room (remembered per device). Each
screen was checked against its mockup at both sizes as it was built.

**The piles stay whole.** On a computer the felt holds the other players, the piles and the
player's own melds, which is more than a laptop's window has room for once five or six sit down.
It used to scroll as one, and at 1366 by 768 the discard pile sat at its bottom edge, cut through
the card beneath. The piles are what every player watches, so now they never shrink or scroll:
the melds below give way first, then the other players above, each scrolling in its own part
down to a minimum (the melds' heading, a strip of the players' names), and only past that does
the felt scroll as a whole. A window tall enough for everything looks exactly as before.

**A table the player arranges.** No one division of a computer's screen suits every window and
every player: a laptop wants the felt, a big monitor has room for a wide scores panel, and someone
holding twenty cards wants to see them all. So on a computer the dividers between the felt and the
side panel, the felt and the hand, and the other players and the piles can be dragged, or moved
with the arrow keys (they are ARIA window splitters), and Home or a double-click puts one back.
Until a divider is moved, its part keeps its natural size: the hand as tall as its rows, the
players as tall as their boxes, so the default table is the one there was before. A hand made
shorter than its rows scrolls under the buttons; the players' row never goes below the height of a
box's header, so the backs and the count stay in view and only the melds scroll; the side panel
never squeezes the felt below a usable width. The sizes are kept per device and drawn inside the
window as it is now, so a window made smaller squeezes the parts and a larger one gives the
player's sizes back. A phone's layout is its own and has no dividers.

**Your own name at the table.** Everyone else at the table is a face and a name, but the player's
own hand was headed "Your hand", so nothing on the screen said who they were or showed the picture
they chose. The hand's heading is now the player's face and name, then "hand" or "foot" and the
count ("Jack · hand · 14 cards"), compact on a phone, in the footer line where their reactions
already appear. The Grabby Pants holder reads as the other players' boxes read: the icon, the
title, and their name after it in parentheses. A watched seat shows the watched player's name. The
heading stays at the top of the hand when a short footer scrolls it, so the name row is always in
view.

**Cards in the player's own order.** The hand is sorted by how cards play (naturals by rank, then
black threes, wilds and red threes), which is a good start and nobody's finished plan: a player
holding cards for a meld, or keeping the ones to throw at one end, wants them where they put them,
as they would in their own hand of paper cards. A card can be dragged to any place, across a
phone's rows too, or moved one place with Alt and an arrow key, which is announced. A drag starts
only once the pointer has moved six pixels, so a click that shook still opens the card's menu; on a
touchscreen a drag starts sideways, and a swipe up or down still scrolls the hand. A card that
arrives later goes at the right end, where the "NEW" mark already points, and a card played simply
leaves; Sort, beside the heading once the cards are moved, puts the usual order back. The order is
the player's alone: the server never hears of it, it is kept in the tab (so a reload keeps it) per
table and seat, and it starts over with each deal and when the foot is picked up, a new set of
cards. Moving a card is not a move in the game, so nothing flies: only a card that changes zone is
animated. A hand being watched or replayed keeps the usual order.

## Testing

The rules engine is the component where correctness matters most, and it receives the majority of
the test effort.

- Unit tests cover each rule in isolation: melds, wild-card ratios, the special threes, the foot
  transition, go-out conditions, per-round minimums, taking the discard pile, and scoring.
- Some positions are too rare for random games to reach. A black three on the pile in front of a
  player with six more in their foot — found in a real game, where the pile was wrongly refused — is
  one; so those positions are generated directly, and the guarantee that a pile the rules allow can
  always be settled is asserted over them as well as over random play.
- Property-based tests assert invariants across large numbers of randomized game sequences, for
  example that cards are conserved and that any legal action applied to a legal state yields a legal
  state.
- Golden-game replay tests record a game as a seed and an action sequence and assert its exact final
  state and scores. A game that once exposed a defect becomes a permanent regression test.
- Integration tests drive multiple clients through a complete multiplayer game, exercising turn
  order, reconnection, disconnection, and pause and resume.
- View-security tests encode the anti-cheat guarantee so that it cannot regress unnoticed.

## Tooling, continuous integration, and deployment

- TypeScript across the stack, with a shared types package so the client and server contract is
  checked at compile time.
- A pnpm and Turborepo monorepo: shared types, engine, server (the table logic, and a Node host for
  it), client, the client's transport, and the Cloudflare Worker.
- React with Vite, Tailwind CSS, Zustand, and React Router on the client; the authoritative engine
  in a Durable Object per table in production, or in a Node process.
- Vitest and fast-check for tests, and ESLint and Prettier for consistency.
- GitHub Actions runs type-checking, linting, tests, and formatting checks on every push and pull
  request.
- The whole game deploys as one Cloudflare Worker on the free plan: the Worker serves the built
  client and routes each table's requests to its Durable Object. The Worker's tests run inside the
  Workers runtime (workerd) and drive it with the real client transport, including eviction and
  hibernation. CI bundles the Worker exactly as a deploy would, and a passing build on `main`
  deploys it.

## Reinforcement-learning agent (design in progress)

The project's primary technical objective is a reinforcement-learning agent that learns, through
self-play, to play Hand and Foot more effectively than human opponents. The setting is deliberately
difficult: imperfect information, a multiplayer and non-zero-sum structure with a variable number of
opponents, a large and partly compound action space, and sparse rewards that arrive only at the end
of a round. The platform described above was built to support this work. The engine simulates games
deterministically and headlessly, the per-player view defines the agent's observation (its
information set), and the action log provides a corpus of recorded games.

A full design of the agent will be documented here, covering the state and action representation,
the treatment of imperfect information, the self-play training regime, reward design, and the
evaluation methodology against random, heuristic, and human baselines.

## Roadmap

The reinforcement-learning agent is the primary planned work and is described above. The first
release of the platform is a single round played over a shareable room link. Additional platform
work, in order:

1. ~~Multi-round matches with escalating minimums and cumulative scoring.~~ Done: four rounds at
   60, 90, 120 and 150, the first turn rotating each round, and the next round dealt once every
   player still at the table is ready. Moving to the next round is an action like any other, so a
   match replays from its log across all its rounds.
2. ~~A configurable rules editor, since the engine is already fully config-driven.~~ Done: start
   from a preset and change any rule; the server checks the changes, and the lobby shows every
   player what was changed. See "Rules chosen when a room is opened".
3. ~~An interactive tutorial that teaches the game through guided scenarios.~~ Done: eight
   short lessons and a narrated demo round; see "Learning to play".
4. ~~Support for large tables on mobile.~~ Done: below 768px the table stacks vertically, with
   opponents as a strip of summary chips (tap one for its melds), the player's own melds as cards
   that can be collapsed to compact chips, and the hand in even rows sized to the screen, so no
   card ever overlaps another.
5. ~~A visual redesign of every screen, for phone and computer.~~ Done: see "Visual design".
6. A competitive layer with accounts, matchmaking, and ranked play. Accounts exist (see "Signing
   in"); matchmaking and ranked play do not.
