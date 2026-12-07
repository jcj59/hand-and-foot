import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  defaultAvatar,
  EAST_COAST,
  type Ack,
  type Card,
  type ChatMessage,
  type LegalHints,
  type PlayerView,
  type Rank,
  type ReactionId,
  type RoomInfo,
  type RoundEnded,
  type Suit,
  type ViewUpdate,
} from "@hf/shared";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { IDENTITY_KEY, saveIdentity } from "../identity";
import { createServerClock } from "../serverTime";
import { useSession } from "../session";
import type { HfClientSocket } from "../socket";
import { STUCK_MS } from "../table/audio";
import { evenRows, Hand, perRow } from "../table/Hand";
import {
  EMOTE_SHOW_MS,
  REACTION_COOLDOWN_MS,
  REACTION_SHOW_MS,
  ReactionBubble,
} from "../table/reactions";
import { CELEBRATION_DISMISS_AFTER_MS } from "../table/Celebration";
import { GRABBY_MS } from "../table/grabby";
import { PHONE_QUERY } from "../usePhone";
import { Table } from "./Table";

const card = (rank: Rank, suit: Suit | null): Card => ({ id: `${rank}-${suit}`, rank, suit });

/**
 * A socket that records what was sent and answers with a queued ack. The drafts the
 * table syncs in the background while melds are staged are kept apart in `drafts`,
 * so `sent` holds only what the player actually asked for.
 */
function fakeSocket(answers: Ack<unknown>[] = []): {
  socket: HfClientSocket;
  readonly sent: { event: string; args: unknown[] }[];
  readonly drafts: unknown[];
} {
  const sent: { event: string; args: unknown[] }[] = [];
  const drafts: unknown[] = [];
  const queue = [...answers];
  const socket = {
    emit: (event: string, ...args: unknown[]) => {
      const ack = args[args.length - 1] as (result: Ack<unknown>) => void;
      if (event === "stageMelds") {
        drafts.push((args[0] as { melds: unknown }).melds);
        ack({ ok: true, data: undefined });
        return socket;
      }
      sent.push({ event, args: args.slice(0, -1) });
      ack(queue.shift() ?? { ok: true, data: undefined });
      return socket;
    },
  } as unknown as HfClientSocket;
  return { socket, sent, drafts };
}

/** The hand's own copy of a card, not the one lifted into the lay-down panel. */
function handCard(name: string): HTMLElement {
  return within(screen.getByRole("region", { name: /^your (hand|foot)$/i })).getByRole("button", {
    name,
  });
}

/** Click a card, then an entry on the menu it opens. */
function choose(name: string, item: RegExp): void {
  fireEvent.click(handCard(name));
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}

/**
 * Stage a card into a meld, the way a player does: the first through the card's
 * menu, and every one after with a plain click, once a lay-down is under way.
 */
function meld(name: string): void {
  if (screen.queryByLabelText(/lay-down being built/i)) fireEvent.click(handCard(name));
  else choose(name, /^(meld|add to .*)$/i);
}

/**
 * A round result with a breakdown whose parts add up to each score. The match is
 * over unless said otherwise, and the totals are the round's scores.
 */
function scored(
  scores: [number, number][],
  wentOutSeat?: number,
  match: { matchOver?: boolean; roundNumber?: number; totals?: number[] } = {},
): RoundEnded {
  return {
    scores: scores.map(([seat, score]) => ({
      seat,
      score,
      breakdown: {
        cleanBooks: 0,
        dirtyBooks: 0,
        bookBonus: 0,
        meldedCards: score,
        goOutBonus: 0,
        heldCount: 0,
        heldPenalty: 0,
        redThreesHeld: 0,
      },
    })),
    wentOutSeat,
    roundNumber: match.roundNumber ?? 4,
    totals: match.totals ?? scores.map(([, score]) => score),
    matchOver: match.matchOver ?? true,
  };
}

function roomInfo(overrides: Partial<RoomInfo> = {}): RoomInfo {
  return {
    roomId: "ABC234",
    players: [
      { seat: 0, name: "ana", connected: true },
      { seat: 1, name: "ben", connected: true },
    ],
    hostSeat: 0,
    playAgain: [],
    nextRoundReady: [],
    started: true,
    config: EAST_COAST,
    ...overrides,
  };
}

function update(
  overrides: {
    view?: Partial<PlayerView>;
    hints?: Partial<LegalHints>;
    room?: Partial<RoomInfo>;
    clock?: Partial<ViewUpdate["clock"]>;
    lastMove?: ViewUpdate["lastMove"];
  } = {},
): ViewUpdate {
  const view: PlayerView = {
    seat: 0,
    hand: [card("A", "spades"), card("4", "hearts")],
    foot: null,
    footCount: 14,
    melds: [],
    isDown: false,
    inFoot: false,
    opponents: [{ seat: 1, handCount: 11, footCount: 14, melds: [], isDown: false, inFoot: false }],
    discard: [card("9", "clubs")],
    stockCount: 40,
    currentSeat: 0,
    phase: "draw",
    roundNumber: 1,
    pickedUp: [],
    playedThisTurn: [],
    wentOutSeat: null,
    finalLapRemaining: null,
    scoresSoFar: [],
    departed: [],
    ...overrides.view,
  };
  return {
    view,
    ...(overrides.lastMove ? { lastMove: overrides.lastMove } : {}),
    room: roomInfo(overrides.room),
    clock: {
      serverNow: 1_000,
      deadlineAt: 61_000,
      inDiscardGrace: false,
      paused: false,
      ...overrides.clock,
    },
    hints: {
      seatToAct: 0,
      phase: view.phase,
      canDraw: true,
      canTakePile: false,
      meldableRanks: [],
      canGoOut: false,
      ...overrides.hints,
    },
  };
}

function mount(socket: HfClientSocket, payload: ViewUpdate | null = update()): void {
  if (payload) useSession.getState().applyUpdate(payload);
  render(
    <MemoryRouter initialEntries={["/room/ABC234"]}>
      <Routes>
        <Route path="/room/:roomId" element={<Table socket={socket} />} />
        <Route path="/" element={<p>main screen</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // A hand's arrangement is kept in the tab's session storage, per table and seat.
  window.sessionStorage.clear();
  useSession.setState({
    status: "connected",
    credentials: { roomId: "ABC234", seat: 0, token: "t0" },
    room: null,
    update: null,
    result: null,
    notice: null,
    reactions: [],
    chat: [],
    chatHistoryThrough: 0,
    clock: createServerClock(),
  });
});

describe("before the first view", () => {
  it("says it is dealing rather than drawing an empty table", () => {
    mount(fakeSocket().socket, null);
    expect(screen.getByText(/dealing/i)).toBeInTheDocument();
  });
});

describe("your own cards", () => {
  it("shows the hand, each card named", () => {
    mount(fakeSocket().socket);
    expect(screen.getByRole("img", { name: "Ace of spades" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Four of hearts" })).toBeInTheDocument();
  });

  it("counts the hand and its wilds", () => {
    mount(
      fakeSocket().socket,
      update({ view: { hand: [card("2", "clubs"), card("JOKER", null), card("A", "spades")] } }),
    );
    expect(
      screen.getByRole("heading", { name: /^ana\s*·\s*hand\s*·\s*3 cards, 2 wild$/i }),
    ).toBeInTheDocument();
  });

  it("heads the hand with the player's own face and name", () => {
    mount(fakeSocket().socket);
    const hand = screen.getByRole("region", { name: "Your hand" });
    const heading = within(hand).getByRole("heading");
    expect(heading.textContent).toMatch(/^ana · hand · \d+ cards/);
    const face = heading.querySelector("svg[data-avatar]")!;
    expect(face).toHaveAttribute("data-avatar", Object.values(defaultAvatar("ana")).join(" "));
    expect(face).toHaveAttribute("width", "28");
  });

  it("draws the picture the player chose, not the one from their name", () => {
    const drawn = defaultAvatar("ana");
    const avatar = { ...drawn, headwear: drawn.headwear === "crown" ? "cap" : "crown" } as const;
    mount(
      fakeSocket().socket,
      update({
        room: {
          players: [
            { seat: 0, name: "ana", connected: true, avatar },
            { seat: 1, name: "ben", connected: true },
          ],
        },
      }),
    );
    const heading = within(screen.getByRole("region", { name: "Your hand" })).getByRole("heading");
    expect(heading.querySelector("[data-avatar]")).toHaveAttribute(
      "data-avatar",
      Object.values(avatar).join(" "),
    );
  });

  it("still says whose it is with no cards left", () => {
    mount(fakeSocket().socket, update({ view: { hand: [], inFoot: true, foot: [] } }));
    const heading = within(screen.getByRole("region", { name: "Your foot" })).getByRole("heading");
    expect(heading.textContent).toBe("ana · foot");
    expect(heading.querySelector("[data-avatar]")).not.toBeNull();
  });

  it("shows the foot face down until it is picked up", () => {
    // The server sends a count and no cards before then, so a back is all there is.
    mount(fakeSocket().socket);
    expect(screen.getByRole("img", { name: "Your foot: 14" })).toBeInTheDocument();
  });

  it("shows the foot's cards once in it, and stops showing a back", () => {
    mount(
      fakeSocket().socket,
      update({ view: { inFoot: true, foot: [card("K", "diamonds")], hand: [] } }),
    );
    expect(
      screen.getByRole("heading", { name: /^ana\s*·\s*foot\s*·\s*1 card$/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "King of diamonds" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /your foot: / })).toBeNull();
  });

  it("explains that a cardless player still takes a turn", () => {
    // Shedding every card is not going out; they keep drawing one a turn. Saying
    // nothing here would look like a broken screen.
    mount(fakeSocket().socket, update({ view: { hand: [], inFoot: true, foot: [] } }));
    expect(screen.getByText(/you still take a turn/i)).toBeInTheDocument();
  });
});

describe("the piles", () => {
  it("shows the stock as a count, never as cards", () => {
    // Deck order never leaves the server; there is nothing here to draw.
    mount(fakeSocket().socket, update({ hints: { canDraw: false } }));
    expect(screen.getByRole("img", { name: "Stock: 40" })).toBeInTheDocument();
  });

  /** What a whole card face says, in drawing order: the corner, the middle suit, the corner upside down. */
  const face = (rank: string, suit: string): string[] => [rank, suit, suit, rank, suit];

  it("draws one discard as one card", () => {
    mount(fakeSocket().socket, update({ view: { discard: [card("9", "clubs")] } }));
    const pile = screen.getByRole("img", { name: "Discard pile, 1 card, Nine of clubs on top" });
    // One face (the corner, the middle suit and the corner again), and no edges behind it.
    expect([...pile.querySelectorAll("text")].map((t) => t.textContent)).toEqual(face("9", "♣"));
    expect(pile.querySelectorAll("[data-pile-edge]")).toHaveLength(0);
  });

  it("draws two discards as two cards, the one beneath peeking out", () => {
    mount(
      fakeSocket().socket,
      update({ view: { discard: [card("5", "spades"), card("9", "clubs")] } }),
    );
    // The exact count, under the pile.
    expect(screen.getByText("Pile").nextSibling).toHaveTextContent("2");
    const pile = screen.getByRole("img", {
      name: "Discard pile, 2 cards, Nine of clubs on top, Five of spades beneath",
    });
    expect([...pile.querySelectorAll("text")].map((t) => t.textContent)).toEqual([
      ...face("5", "♠"),
      ...face("9", "♣"),
    ]);
    expect(pile.querySelectorAll("[data-pile-edge]")).toHaveLength(0);
  });

  it("always shows the real second card beneath the top, with edges behind a bigger pile", () => {
    mount(
      fakeSocket().socket,
      update({
        view: { discard: [card("5", "spades"), card("7", "hearts"), card("9", "clubs")] },
      }),
    );
    const pile = screen.getByRole("img", {
      name: "Discard pile, 3 cards, Nine of clubs on top, Seven of hearts beneath",
    });
    // The top two faces, beneath first, and nothing of the third but its edge.
    expect([...pile.querySelectorAll("text")].map((t) => t.textContent)).toEqual([
      ...face("7", "♥"),
      ...face("9", "♣"),
    ]);
    expect(pile.textContent).not.toMatch(/5/);
    expect(pile.querySelectorAll("[data-pile-edge]")).toHaveLength(1);
  });

  it("draws a large pile deeper than a small one, up to a limit", () => {
    const pileOf = (n: number) =>
      Array.from({ length: n }, (_, i) => card(i % 2 ? "8" : "6", i % 2 ? "hearts" : "spades"));
    mount(fakeSocket().socket, update({ view: { discard: pileOf(30) } }));
    const pile = screen.getByRole("img", { name: /^Discard pile, 30 cards/ });
    expect(pile.querySelectorAll("[data-pile-edge]")).toHaveLength(4);
  });

  it("marks only the top card to move, so a discard flies to that card and no further", () => {
    const top = card("9", "clubs");
    mount(fakeSocket().socket, update({ view: { discard: [card("5", "spades"), top] } }));
    const pile = screen.getByRole("img", { name: /^Discard pile, 2 cards/ });
    const moving = pile.closest("[data-zone='pile']")!.querySelectorAll("[data-motion]");
    expect([...moving].map((el) => el.getAttribute("data-motion"))).toEqual([top.id]);
    // The marked element is one card's face, not the whole drawing.
    expect([...moving[0]!.querySelectorAll("text")].map((t) => t.textContent)).toEqual(
      face("9", "♣"),
    );
  });

  it("keeps the piles whole on a short computer window: the melds give way, then the players", () => {
    // jsdom lays nothing out, so this pins the structure that does it in a browser.
    // On a 1366 by 768 window with five other players the felt scrolled as one, and
    // the pile sat cut off at its bottom edge, the card beneath missing its corner.
    mount(
      fakeSocket().socket,
      update({ view: { discard: [card("5", "spades"), card("9", "clubs")] } }),
    );
    const felt = screen.getByRole("region", { name: "Table" });
    const scrollerOf = (el: HTMLElement) =>
      el.parentElement!.closest<HTMLElement>(".overflow-y-auto");
    // Nothing between the piles and the felt scrolls or shrinks.
    const piles = screen.getByRole("region", { name: "Piles" });
    expect(scrollerOf(piles)).toBe(felt);
    const pilesRow = [...felt.children].find((child) => child.contains(piles))!;
    expect(pilesRow.className).toMatch(/\bshrink-0\b/);
    // The other players scroll in a part of their own, which shrinks down to a strip.
    const seats = scrollerOf(screen.getByRole("list", { name: "Other players" }))!;
    expect(seats.parentElement).toBe(felt);
    expect(seats.className).toMatch(/\bshrink\b/);
    expect(seats.className).toMatch(/\bmin-h-\[92px\]/);
    // So do the melds, and they shrink far faster, so they give way first.
    const melds = scrollerOf(screen.getByRole("region", { name: "Your melds" }))!;
    expect(melds.parentElement).toBe(felt);
    expect(melds.className).toMatch(/\bshrink-\[1000\]/);
    expect(melds.className).toMatch(/\bmin-h-12\b/);
    // In that order: players, piles, melds.
    expect([...felt.children].indexOf(seats)).toBeLessThan([...felt.children].indexOf(pilesRow));
    expect([...felt.children].indexOf(pilesRow)).toBeLessThan([...felt.children].indexOf(melds));
  });

  it("says when the pile is empty", () => {
    mount(fakeSocket().socket, update({ view: { discard: [] } }));
    expect(screen.getByRole("img", { name: "Discard pile, empty" })).toBeInTheDocument();
  });
});

describe("collapsing the other seats on a computer", () => {
  afterEach(() => window.localStorage.removeItem("hf.compactSeats"));

  it("shows each player's melds as chips, and their cards once expanded", () => {
    const kings = [
      card("JOKER", null),
      card("K", "clubs"),
      card("K", "hearts"),
      card("K", "spades"),
      card("2", "clubs"),
      card("K", "diamonds"),
    ];
    mount(
      fakeSocket().socket,
      update({
        view: {
          opponents: [
            {
              seat: 1,
              handCount: 11,
              footCount: 14,
              melds: [{ rank: "K", cards: kings }],
              isDown: true,
              inFoot: false,
            },
          ],
        },
      }),
    );
    const seat = screen.getByLabelText(/ben, 11 in hand, 14 in foot, down/i);
    expect(seat.tagName).toBe("LI");
    // Folded: the rank, every card in the meld, and each wild by its own rank.
    const chip = within(seat).getByRole("listitem", { name: "Meld of Ks, 6 cards, 2 wild" });
    expect(chip.textContent).toBe("K62JK");
    expect([...chip.querySelectorAll("[data-wild]")].map((w) => w.textContent)).toEqual([
      "2",
      "JK",
    ]);
    expect(within(seat).queryByRole("img", { name: "King of clubs" })).toBeNull();
    fireEvent.click(within(seat).getByRole("button", { name: "Expand ben's melds" }));
    expect(within(seat).getByRole("img", { name: "King of clubs" })).toBeInTheDocument();
    // Its size and the points its cards are worth: four kings at 10, a two at 20, a joker at 50.
    expect(seat).toHaveTextContent("6 cards · 110");
    // The same name for the meld laid out as cards.
    expect(
      within(seat).getByRole("listitem", { name: "Meld of Ks, 6 cards, 2 wild" }),
    ).toBeInTheDocument();
  });

  it("folds a clean book to red and a dirty one to black, with a marker of each color", () => {
    const clubs = (rank: Rank, i: number): Card => ({ id: `${rank}c${i}`, rank, suit: "clubs" });
    const clean = Array.from({ length: 7 }, (_, i) => clubs("9", i));
    const dirty = [...Array.from({ length: 6 }, (_, i) => clubs("Q", i)), card("2", "hearts")];
    mount(
      fakeSocket().socket,
      update({
        view: {
          opponents: [
            {
              seat: 1,
              handCount: 4,
              footCount: 14,
              melds: [
                { rank: "9", cards: clean },
                { rank: "Q", cards: dirty },
              ],
              isDown: true,
              inFoot: false,
            },
          ],
        },
      }),
    );
    const seat = screen.getByLabelText(/ben, 4 in hand/i);
    const red = within(seat).getByRole("listitem", { name: "clean book of 9s, 7 cards" });
    const black = within(seat).getByRole("listitem", {
      name: "dirty book of Qs, 7 cards, 1 wild",
    });
    expect(red.textContent).toBe("97");
    expect(red.firstElementChild!.className).toMatch(/bg-suit-red/);
    expect(black.textContent).toBe("Q72");
    expect(black.firstElementChild!.className).toMatch(/bg-suit-black/);
    expect(
      [...seat.querySelectorAll("[data-book]")].map((m) => [
        m.getAttribute("data-book"),
        /bg-suit-red/.test(m.className) ? "red" : /bg-suit-black/.test(m.className) ? "black" : "",
      ]),
    ).toEqual([
      ["clean", "red"],
      ["dirty", "black"],
    ]);
  });
});

describe("the other seats", () => {
  it("shows counts and never an opponent's cards", () => {
    mount(fakeSocket().socket);
    const seat = screen.getByLabelText(/ben, 11 in hand, 14 in foot, not down/i);
    expect(seat).toBeInTheDocument();
  });

  it("marks who is on turn", () => {
    mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
    expect(screen.getByLabelText(/ben,.*to play/i)).toBeInTheDocument();
  });

  it("marks a seat that has dropped", () => {
    // It explains why moves are happening: the server plays an absent seat's turns.
    mount(
      fakeSocket().socket,
      update({
        room: {
          players: [
            { seat: 0, name: "ana", connected: true },
            { seat: 1, name: "ben", connected: false },
          ],
        },
      }),
    );
    expect(screen.getByLabelText(/ben, 11 in hand/i)).toBeInTheDocument();
  });

  it("says when an opponent is playing from their foot", () => {
    // It is the point of no return in the game: they have no hand left to come back
    // from, so it belongs on screen rather than being inferred from a count.
    mount(
      fakeSocket().socket,
      update({
        view: {
          opponents: [
            { seat: 1, handCount: 0, footCount: 9, melds: [], isDown: true, inFoot: true },
          ],
        },
      }),
    );
    const seat = screen.getByLabelText(/playing from the foot/i);
    expect(seat).toHaveTextContent("In the foot");
    // The fan is the foot now, and the face-down foot beside it is gone.
    expect(seat.querySelector("[data-fan]")).toHaveAttribute("data-fan", "9");
    expect(seat.querySelector("[data-held]")).toHaveTextContent("9");
    expect(seat.querySelector("[data-foot]")).toBeNull();
  });

  it("falls back to a seat number for a player the room does not name", () => {
    // Defensive: the view and the room arrive in separate payloads, so a seat could
    // in principle appear in one before the other.
    mount(
      fakeSocket().socket,
      update({ room: { players: [{ seat: 0, name: "ana", connected: true }] } }),
    );
    expect(screen.getByLabelText(/^Seat 1, 11 in hand/i)).toBeInTheDocument();
  });

  it("shows an opponent's melds", () => {
    mount(
      fakeSocket().socket,
      update({
        view: {
          opponents: [
            {
              seat: 1,
              handCount: 5,
              footCount: 14,
              melds: [
                {
                  rank: "K",
                  cards: [card("K", "clubs"), card("K", "hearts"), card("K", "spades")],
                },
              ],
              isDown: true,
              inFoot: false,
            },
          ],
        },
      }),
    );
    expect(screen.getByLabelText(/meld of Ks, 3 cards/i)).toBeInTheDocument();
  });
});

describe("your melds", () => {
  it("says so when you are not down", () => {
    // Scoped to your own section: the opponent panel says the same of them, and an
    // unscoped query cannot tell the two apart.
    mount(fakeSocket().socket);
    const mine = screen.getByLabelText(/your melds/i);
    expect(
      within(mine).getByText(/nothing down yet\. you need 60 to get down/i),
    ).toBeInTheDocument();
  });

  it("labels a clean book and its points", () => {
    // The kind comes from the engine's classifyBook, so the label cannot disagree
    // with what scoring will award.
    const sevenAces = Array.from({ length: 7 }, (_, i) => ({
      id: `a${i}`,
      rank: "A" as Rank,
      suit: "spades" as Suit,
    }));
    mount(
      fakeSocket().socket,
      update({ view: { isDown: true, melds: [{ rank: "A", cards: sevenAces }] } }),
    );
    const mine = screen.getByLabelText(/your melds/i);
    // Seven aces at 15 each, the cards' own value: the book's bonus is the round's to score.
    expect(within(mine).getByLabelText(/clean book of As, 7 cards/i)).toHaveTextContent(
      "7 cards · clean · 105",
    );
  });

  it("squares a finished book into one stack: a red card on top when clean, a black one when dirty", () => {
    const clubs = (rank: Rank, i: number): Card => ({ id: `${rank}c${i}`, rank, suit: "clubs" });
    const spades = (rank: Rank, i: number): Card => ({ id: `${rank}s${i}`, rank, suit: "spades" });
    const clean = [...Array.from({ length: 6 }, (_, i) => clubs("9", i)), card("9", "hearts")];
    const dirty = [
      card("K", "hearts"),
      ...Array.from({ length: 5 }, (_, i) => clubs("K", i)),
      card("JOKER", null),
    ];
    // Clean, but with no red card in it: the top card is still drawn red.
    const blackClean = Array.from({ length: 9 }, (_, i) => spades("A", i));
    // Dirty, with black cards only among the wilds: a natural still goes on top, drawn black.
    const redDirty = [
      ...Array.from({ length: 5 }, (_, i): Card => ({ id: `Qh${i}`, rank: "Q", suit: "hearts" })),
      spades("2", 0),
      clubs("2", 0),
    ];
    mount(
      fakeSocket().socket,
      update({
        view: {
          isDown: true,
          melds: [
            { rank: "9", cards: clean },
            { rank: "K", cards: dirty },
            { rank: "A", cards: blackClean },
            { rank: "Q", cards: redDirty },
          ],
        },
      }),
    );
    const book = (name: RegExp) => {
      const meld = screen.getByLabelText(name);
      const images = within(meld).getAllByRole("img");
      // One card face up, not seven fanned.
      expect(images).toHaveLength(1);
      const ink = new Set(
        [...images[0]!.querySelectorAll("text")].map((t) => t.getAttribute("fill")),
      );
      return { name: images[0]!.getAttribute("aria-label"), ink: [...ink], meld };
    };
    const red = "#C2353A";
    const black = "#15181B";
    expect(book(/clean book of 9s/)).toMatchObject({ name: "Nine of hearts on top", ink: [red] });
    expect(book(/dirty book of Ks/)).toMatchObject({ name: "King of clubs on top", ink: [black] });
    expect(book(/clean book of As/)).toMatchObject({ name: "Ace of spades on top", ink: [red] });
    expect(book(/dirty book of Qs/)).toMatchObject({
      name: "Queen of hearts on top",
      ink: [black],
    });
    // The cards beneath show as edges, more of them under a bigger book.
    expect(book(/clean book of 9s/).meld.querySelectorAll("[data-book-edge]")).toHaveLength(2);
    expect(book(/clean book of As/).meld.querySelectorAll("[data-book-edge]")).toHaveLength(2);
    // The whole book answers for every card in it, so a card laid on it flies to it.
    expect(
      book(/dirty book of Ks/)
        .meld.querySelector("[data-motion]")!
        .getAttribute("data-motion"),
    ).toBe(dirty.map((c) => c.id).join(" "));
  });

  it("keeps a meld still being built fanned out, card by card", () => {
    mount(
      fakeSocket().socket,
      update({
        view: {
          isDown: true,
          melds: [
            { rank: "9", cards: [card("9", "clubs"), card("9", "hearts"), card("9", "spades")] },
          ],
        },
      }),
    );
    expect(screen.getByRole("img", { name: "Nine of hearts" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /book of 9s/i })).toBeNull();
  });

  it("shows the round's minimum and whether you are down", () => {
    mount(fakeSocket().socket, update({ view: { isDown: true } }));
    expect(
      screen.getByText(new RegExp(`^${EAST_COAST.layDownMinimums[0]} to get down$`)),
    ).toBeInTheDocument();
    cleanup();
    mount(fakeSocket().socket, update({ view: { isDown: false } }));
    expect(screen.getByText(/to get down · you are not down yet/)).toBeInTheDocument();
  });
});

describe("taking a turn", () => {
  it("offers a draw when the server says one is open", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.click(screen.getByRole("button", { name: /^draw a card/i }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ event: "submitAction", args: [{ type: "draw" }] });
  });

  it("refuses a draw the server has closed", () => {
    // After drawing, canDraw goes false; an enabled button would only bounce.
    // The stock is only a button while a draw is open; otherwise it is a picture.
    mount(fakeSocket().socket, update({ hints: { canDraw: false, phase: "play" } }));
    expect(screen.queryByRole("button", { name: /^draw a card/i })).toBeNull();
    expect(screen.getByRole("img", { name: "Stock: 40" })).toBeInTheDocument();
  });

  it("offers the pile only when the server says it can be taken", () => {
    // Whether the pile is takeable is decided by a solver over the whole state, so
    // the client cannot second-guess it: a draw open is not enough.
    mount(fakeSocket().socket, update({ hints: { canTakePile: false } }));
    expect(screen.queryByRole("button", { name: /take the pile/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^draw a card/i })).toBeInTheDocument();

    // Through act, because a store write from outside React is not flushed otherwise.
    act(() => {
      useSession.setState({ update: update({ hints: { canTakePile: true } }) });
    });
    expect(screen.getByRole("button", { name: /take the pile \(1 cards\)/i })).toBeInTheDocument();
  });

  it("offers the pile to nobody but the seat on turn, and not while a move is out", async () => {
    // Someone else's turn: the server's yes is about them, not this player.
    mount(fakeSocket().socket, update({ hints: { canTakePile: true, seatToAct: 1 } }));
    expect(screen.queryByRole("button", { name: /take the pile/i })).toBeNull();
    cleanup();
    // A draw on its way, never answered: the pile is no longer a button meanwhile.
    const sent: string[] = [];
    const silent = {
      emit: (event: string) => {
        sent.push(event);
        return silent;
      },
    } as unknown as HfClientSocket;
    mount(silent, update({ hints: { canTakePile: true } }));
    fireEvent.click(screen.getByRole("button", { name: /^draw a card/i }));
    await waitFor(() => expect(sent).toEqual(["submitAction"]));
    expect(screen.queryByRole("button", { name: /take the pile/i })).toBeNull();
  });

  it("sends takePile", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, update({ hints: { canTakePile: true } }));
    fireEvent.click(screen.getByRole("button", { name: /take the pile/i }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args).toEqual([{ type: "takePile" }]);
  });

  it("offers nothing on someone else's turn, and says whose it is", () => {
    mount(fakeSocket().socket, update({ hints: { seatToAct: 1 } }));
    expect(screen.queryByRole("button", { name: /^draw a card/i })).toBeNull();
    expect(screen.getByText(/waiting for ben/i)).toBeInTheDocument();
  });

  it("surfaces a refused move verbatim", async () => {
    // Engine errors are written for a player to read.
    const { socket } = fakeSocket([{ ok: false, error: "you have already drawn this turn" }]);
    mount(socket);
    fireEvent.click(screen.getByRole("button", { name: /^draw a card/i }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/already drawn this turn/i),
    );
  });
});

describe("the round result", () => {
  it("shows the scores and who went out", () => {
    mount(fakeSocket().socket);
    act(() => {
      useSession.setState({
        result: scored(
          [
            [0, 415],
            [1, -20],
          ],
          0,
        ),
      });
    });
    const panel = screen.getByLabelText(/round result/i);
    expect(within(panel).getByRole("listitem", { name: "ana: 415" })).toBeInTheDocument();
    expect(within(panel).getByRole("listitem", { name: "ben: -20" })).toBeInTheDocument();
  });

  it("breaks each score into books, cards melded, going out, and cards left", () => {
    mount(fakeSocket().socket);
    const { cleanBookBonus, dirtyBookBonus, goOutBonus } = EAST_COAST.scoring;
    act(() => {
      useSession.setState({
        result: {
          wentOutSeat: 0,
          roundNumber: 1,
          totals: [2 * cleanBookBonus + dirtyBookBonus + 185 + goOutBonus, 40 - 520],
          matchOver: false,
          scores: [
            {
              seat: 0,
              score: 2 * cleanBookBonus + dirtyBookBonus + 185 + goOutBonus,
              breakdown: {
                cleanBooks: 2,
                dirtyBooks: 1,
                bookBonus: 2 * cleanBookBonus + dirtyBookBonus,
                meldedCards: 185,
                goOutBonus,
                heldCount: 0,
                heldPenalty: 0,
                redThreesHeld: 0,
              },
            },
            {
              seat: 1,
              score: 40 - 520,
              breakdown: {
                cleanBooks: 0,
                dirtyBooks: 0,
                bookBonus: 0,
                meldedCards: 40,
                goOutBonus: 0,
                heldCount: 3,
                heldPenalty: -520,
                redThreesHeld: 0,
              },
            },
          ],
        },
      });
    });
    const ana = screen.getByRole("listitem", { name: /^ana:/ });
    // The parts as counts, as the design's columns give them: clean books, dirty
    // books, card points, cards left, what red threes cost; then the round and the
    // total.
    expect(ana.textContent).toMatch(/You\s*Went out\s*2\s*1\s*185\s*0\s*0/);
    const ben = screen.getByRole("listitem", { name: /^ben:/ });
    expect(ben.textContent).toMatch(/ben\s*\d+\s*\d+\s*\d+\s*3\s*0\s*-480/);
    // Highest score first.
    const rows = within(screen.getByLabelText(/round result/i))
      .getAllByRole("listitem")
      .filter((li) => li.getAttribute("aria-label")?.includes(":"));
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      `ana: ${2 * cleanBookBonus + dirtyBookBonus + 185 + goOutBonus}`,
      "ben: -480",
    ]);
  });

  it("stops the clock and the turn once the round is over, even if a deadline arrives", () => {
    // The update still names a seat to act and carries a live deadline; the result
    // alone has to end the turn on screen.
    mount(fakeSocket().socket, update({ hints: { seatToAct: 1 } }));
    // Another player's clock runs on their seat.
    const others = screen.getByRole("list", { name: "Other players" });
    expect(others).toHaveTextContent(/playing · \d:\d\d/i);
    expect(screen.getByText(/waiting for ben/i)).toBeInTheDocument();
    act(() => {
      useSession.getState().applyResult(
        scored(
          [
            [0, 415],
            [1, -20],
          ],
          0,
        ),
      );
    });
    expect(screen.getByLabelText(/round result/i)).toBeInTheDocument();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(others).not.toHaveTextContent(/playing/i);
    expect(screen.queryByText(/waiting for/i)).toBeNull();
    expect(screen.queryByLabelText(/your turn/i)).toBeNull();
  });

  it("offers no draw to the seat on turn once the round is over", () => {
    mount(fakeSocket().socket);
    expect(screen.getByRole("button", { name: /^draw a card/i })).toBeInTheDocument();
    act(() => {
      useSession.getState().applyResult(scored([[0, 0]]));
    });
    expect(screen.queryByRole("button", { name: /^draw a card/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /take the pile/i })).toBeNull();
  });
});

describe("the clock", () => {
  it("counts down from the server's deadline, not the browser's clock", () => {
    // The browser reads 0 in jsdom while the server said 1_000, so the offset is
    // what makes 61_000 read as a minute rather than as a minute past the epoch.
    mount(fakeSocket().socket);
    expect(screen.getByRole("timer").textContent).toMatch(/1:00/);
  });

  it("says when the table is paused", () => {
    mount(fakeSocket().socket, update({ clock: { deadlineAt: null, paused: true } }));
    expect(screen.getByRole("timer").textContent).toMatch(/—/);
    expect(screen.getByRole("timer")).toHaveAccessibleName(/paused/i);
  });

  it("says when only a discard will be accepted", () => {
    mount(fakeSocket().socket, update({ clock: { inDiscardGrace: true } }));
    expect(screen.getByText(/discard only/i)).toBeInTheDocument();
  });
});

describe("staging a lay-down", () => {
  /** Ten cards that can make a real lay-down: three kings, four aces, spares. */
  function meldable(): Card[] {
    return [
      card("K", "clubs"),
      card("K", "hearts"),
      card("K", "spades"),
      card("A", "clubs"),
      card("A", "hearts"),
      card("A", "spades"),
      card("A", "diamonds"),
      card("2", "clubs"),
      card("9", "clubs"),
      card("3", "hearts"),
    ];
  }

  function inPlay(hand: Card[], over: Parameters<typeof update>[0] = {}): ViewUpdate {
    return update({
      ...over,
      view: { hand, phase: "play", ...over.view },
      hints: { phase: "play", canDraw: false, ...over.hints },
    });
  }

  it("shows nothing until a card is staged", () => {
    mount(fakeSocket().socket, inPlay(meldable()));
    expect(screen.queryByLabelText(/lay-down being built/i)).toBeNull();
  });

  it("opens a group, selected, when a natural is melded", () => {
    mount(fakeSocket().socket, inPlay(meldable()));
    meld("King of clubs");
    const panel = screen.getByLabelText(/lay-down being built/i);
    expect(within(panel).getByRole("button", { name: "Select the Ks meld" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The ringed box is where wilds will go, and says so.
    expect(panel.textContent).toMatch(/Ks· wilds go here/i);
  });

  it("keeps a card's menu inside the window, outside any box that could clip it", () => {
    // A card at the far right of the window (jsdom's is 1024 by 768), and a menu
    // 280 by 250: opening from the card's left edge would run off the right.
    const box = { left: 1000, top: 600, right: 1056, bottom: 686, width: 56, height: 86 };
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ ...box, x: box.left, y: box.top, toJSON: () => box } as DOMRect);
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(280);
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(250);
    try {
      mount(fakeSocket().socket, inPlay(meldable()));
      fireEvent.click(handCard("King of clubs"));
      const popover = screen.getByRole("dialog", { name: "Actions for King of clubs" });
      // Fixed to the window, in the page's body rather than the hand.
      expect(popover).toHaveClass("fixed");
      expect(popover.parentElement).toBe(document.body);
      expect(popover.closest("[data-zone='hand']")).toBeNull();
      // Its right edge on the card's, pulled inside the window's margin; above the card.
      expect(popover.style.left).toBe(`${1024 - 8 - 280}px`);
      expect(popover.style.top).toBe(`${600 - 8 - 250}px`);
      expect(popover).toHaveAttribute("data-side", "above");
      expect(within(popover).getByRole("menu", { name: "Card actions" })).toBeInTheDocument();
    } finally {
      rect.mockRestore();
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("offers a card's choices in a menu rather than acting on the first click", () => {
    const { socket, sent } = fakeSocket();
    mount(socket, inPlay(meldable()));
    fireEvent.click(handCard("King of clubs"));
    const menu = screen.getByRole("menu", { name: /card actions/i });
    expect(within(menu).getByRole("menuitem", { name: "Meld" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Discard" })).toBeInTheDocument();
    expect(sent).toEqual([]);
    expect(screen.queryByLabelText(/lay-down being built/i)).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Cancel" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("adds further cards with a plain click once a lay-down is under way", () => {
    // The player has already chosen to meld; a menu for every card would be noise.
    mount(fakeSocket().socket, inPlay(meldable()));
    meld("King of clubs");
    fireEvent.click(handCard("King of hearts"));
    fireEvent.click(handCard("Two of clubs, wild"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByLabelText(/worth 40 of 60 needed/i)).toBeInTheDocument();
    // And a plain click on a staged card takes it back.
    fireEvent.click(handCard("King of hearts"));
    expect(screen.getByLabelText(/worth 30 of 60 needed/i)).toBeInTheDocument();
    // A red three can never be melded, so clicking one changes nothing.
    fireEvent.click(handCard("Three of hearts, penalty"));
    expect(screen.getByLabelText(/worth 30 of 60 needed/i)).toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps the server's copy of the lay-down current as it is built", () => {
    // So the server can play it if the clock runs out before the player does.
    const { socket, drafts } = fakeSocket();
    mount(socket, inPlay(meldable()));
    meld("King of clubs");
    meld("King of hearts");
    expect(drafts.at(-1)).toEqual([{ rank: "K", cardIds: ["K-clubs", "K-hearts"] }]);
    fireEvent.click(screen.getByRole("button", { name: /stop melding/i }));
    expect(drafts.at(-1)).toEqual([]);
  });

  it("sends no draft outside the play phase", () => {
    const { socket, drafts } = fakeSocket();
    mount(socket);
    expect(drafts).toEqual([]);
  });

  it("runs a total against the round minimum as cards go in", () => {
    // The whole reason the panel exists: the minimum is checked across the lay-down
    // at once, so the total has to be visible before committing.
    mount(fakeSocket().socket, inPlay(meldable()));
    meld("King of clubs");
    expect(screen.getByLabelText(/worth 10 of 60 needed/i)).toBeInTheDocument();
    meld("King of hearts");
    expect(screen.getByLabelText(/worth 20 of 60 needed/i)).toBeInTheDocument();
  });

  it("will not commit a lay-down below the minimum, and says why", () => {
    mount(fakeSocket().socket, inPlay(meldable()));
    for (const name of ["King of clubs", "King of hearts", "King of spades"]) meld(name);
    expect(screen.getByRole("button", { name: "Play melds" })).toBeDisabled();
    expect(screen.getByText(/below the round minimum of 60/i)).toBeInTheDocument();
  });

  it("commits a lay-down that clears the minimum", async () => {
    // Three kings and four aces: 30 + 60 = 90, over the 60 minimum.
    const { socket, sent } = fakeSocket();
    const hand = meldable();
    mount(socket, inPlay(hand));
    for (const name of [
      "King of clubs",
      "King of hearts",
      "King of spades",
      "Ace of clubs",
      "Ace of hearts",
      "Ace of spades",
      "Ace of diamonds",
    ]) {
      meld(name);
    }
    const commit = screen.getByRole("button", { name: "Play melds" });
    expect(commit).not.toBeDisabled();
    fireEvent.click(commit);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].event).toBe("submitAction");
    const action = sent[0].args[0] as {
      type: string;
      melds: { rank: string; cardIds: string[] }[];
    };
    expect(action.type).toBe("playMelds");
    expect(action.melds.map((m) => m.rank)).toEqual(["K", "A"]);
    expect(action.melds[0].cardIds).toHaveLength(3);
    expect(action.melds[1].cardIds).toHaveLength(4);
  });

  it("sends a wild to the selected group, and names that group before it goes", () => {
    // A wild has no rank of its own, so the selected group is what decides.
    mount(fakeSocket().socket, inPlay(meldable()));
    meld("King of clubs");
    meld("King of hearts");
    meld("Two of clubs, wild");
    const panel = screen.getByLabelText(/lay-down being built/i);
    expect(within(panel).getByRole("button", { name: "Two of clubs, wild" })).toBeInTheDocument();
    // 10 + 10 + 20 for the two.
    expect(screen.getByLabelText(/worth 40 of 60 needed/i)).toBeInTheDocument();
  });

  it("asks for a meld to be selected before a wild can join one", () => {
    mount(fakeSocket().socket, inPlay(meldable()));
    fireEvent.click(handCard("Two of clubs, wild"));
    expect(screen.getByRole("menuitem", { name: /select a meld for it first/i })).toBeDisabled();
  });

  it("never offers to meld a red three", () => {
    // It can never be melded; it can still be thrown away.
    mount(fakeSocket().socket, inPlay(meldable()));
    fireEvent.click(handCard("Three of hearts, penalty"));
    expect(screen.queryByRole("menuitem", { name: /meld/i })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Discard" })).toBeInTheDocument();
  });

  it("takes a card back from the hand, or straight from the panel", () => {
    mount(fakeSocket().socket, inPlay(meldable()));
    meld("King of clubs");
    fireEvent.click(handCard("King of clubs"));
    // Still in meld mode, with nothing picked: the panel is open and empty.
    expect(
      within(screen.getByLabelText(/lay-down being built/i)).queryByRole("button", {
        name: "Select the Ks meld",
      }),
    ).toBeNull();

    meld("King of clubs");
    const panel = screen.getByLabelText(/lay-down being built/i);
    fireEvent.click(within(panel).getByRole("button", { name: "King of clubs" }));
    expect(
      within(screen.getByLabelText(/lay-down being built/i)).queryByRole("button", {
        name: "King of clubs",
      }),
    ).toBeNull();
  });

  it("selects a group by clicking its box", () => {
    mount(fakeSocket().socket, inPlay(meldable()));
    meld("King of clubs");
    meld("Ace of clubs");
    const panel = screen.getByLabelText(/lay-down being built/i);
    const kings = within(panel).getByRole("button", { name: "Select the Ks meld" });
    expect(kings).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(kings.closest("li")!);
    expect(kings).toHaveAttribute("aria-pressed", "true");
  });

  it("clears everything on take-them-back", () => {
    mount(fakeSocket().socket, inPlay(meldable()));
    meld("King of clubs");
    fireEvent.click(screen.getByRole("button", { name: /stop melding/i }));
    expect(screen.queryByLabelText(/lay-down being built/i)).toBeNull();
  });

  it("offers only the discard during the discard-only grace", () => {
    // Melding is closed then, so staging could only build a refused submission.
    mount(fakeSocket().socket, inPlay(meldable(), { clock: { inDiscardGrace: true } }));
    fireEvent.click(handCard("King of clubs"));
    expect(screen.queryByRole("menuitem", { name: "Meld" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Discard" })).toBeInTheDocument();
  });

  it("offers no staging on someone else's turn", () => {
    mount(fakeSocket().socket, inPlay(meldable(), { hints: { seatToAct: 1 } }));
    expect(screen.queryByRole("button", { name: "King of clubs" })).toBeNull();
  });
});

describe("the take-pile obligation", () => {
  function withObligation(): ViewUpdate {
    const owed = card("7", "clubs");
    const other = card("K", "spades");
    return update({
      view: {
        hand: [owed, other],
        phase: "play",
        pickedUp: [owed.id],
      },
      hints: { phase: "play", canDraw: false },
    });
  }

  it("says the pile was taken and what is owed", () => {
    mount(fakeSocket().socket, withObligation());
    expect(screen.getByText(/play at least one of the ringed cards/i)).toBeInTheDocument();
  });

  it("offers no discard until it is settled", () => {
    // The server would refuse it, so the card's menu does not offer one.
    mount(fakeSocket().socket, withObligation());
    fireEvent.click(handCard("King of spades"));
    expect(screen.queryByRole("menuitem", { name: "Discard" })).toBeNull();
    expect(
      screen.getByText(/play a card from the pile before you can discard/i),
    ).toBeInTheDocument();
  });

  it("allows the discard once nothing is owed", () => {
    mount(
      fakeSocket().socket,
      update({
        view: { hand: [card("K", "spades")], phase: "play", pickedUp: [] },
        hints: { phase: "play", canDraw: false },
      }),
    );
    fireEvent.click(handCard("King of spades"));
    expect(screen.getByRole("menuitem", { name: "Discard" })).not.toBeDisabled();
  });
});

describe("lay down for me", () => {
  // Took the pile, a king, while not down: two kings and three aces in hand make a
  // lay-down of 75, past round 1's 60.
  const owed = card("K", "clubs");
  const hand = [
    card("9", "clubs"),
    card("K", "hearts"),
    card("A", "hearts"),
    card("K", "spades"),
    card("A", "spades"),
    card("A", "diamonds"),
    owed,
  ];
  function tookThePile(over: { view?: Partial<PlayerView>; hints?: Partial<LegalHints> } = {}) {
    return update({
      view: { hand, phase: "play", pickedUp: [owed.id], ...over.view },
      hints: { phase: "play", canDraw: false, ...over.hints },
    });
  }
  const button = (): HTMLElement | null =>
    screen.queryByRole("button", { name: "Lay down for me" });
  const region = (): HTMLElement => screen.getByRole("region", { name: /^your hand$/i });
  const shown = (): string[] =>
    [...region().querySelectorAll("[data-card-id]")].map((el) => el.getAttribute("aria-label")!);
  const kingsAndAces = [
    "King of hearts",
    "King of spades",
    "King of clubs",
    "Ace of hearts",
    "Ace of spades",
    "Ace of diamonds",
  ];

  it("is offered after taking the pile before getting down", () => {
    mount(fakeSocket().socket, tookThePile());
    expect(button()).toBeInTheDocument();
  });

  it("stages a lay-down that would be accepted, and plays nothing by itself", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, tookThePile());
    fireEvent.click(button()!);
    expect(sent).toHaveLength(0);
    const panel = screen.getByLabelText(/lay-down being built/i);
    expect(screen.getByLabelText(/worth 75 of 60 needed/i)).toBeInTheDocument();
    for (const name of kingsAndAces) {
      expect(handCard(name)).toHaveAttribute("aria-pressed", "true");
    }
    expect(handCard("Nine of clubs")).toHaveAttribute("aria-pressed", "false");
    expect(within(panel).queryByText(/below the round minimum/i)).toBeNull();
    const play = screen.getByRole("button", { name: "Play melds" });
    expect(play).not.toBeDisabled();
    fireEvent.click(play);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({
      type: "playMelds",
      melds: [
        { rank: "A", cardIds: ["A-diamonds", "A-hearts", "A-spades"] },
        { rank: "K", cardIds: ["K-clubs", "K-hearts", "K-spades"] },
      ],
    });
  });

  it("leaves the lay-down the player's to change", () => {
    mount(fakeSocket().socket, tookThePile());
    fireEvent.click(button()!);
    // Its lay-down staged, there is nothing more for it to do until that changes.
    expect(button()).toBeNull();
    fireEvent.click(handCard("Ace of spades"));
    expect(handCard("Ace of spades")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByLabelText(/worth 60 of 60 needed/i)).toBeInTheDocument();
    // Pressed again, it puts its own lay-down back.
    fireEvent.click(button()!);
    expect(handCard("Ace of spades")).toHaveAttribute("aria-pressed", "true");
    expect(button()).toBeNull();
    // Every card taken back out, the builder stays open, as it does after Meld.
    for (const name of kingsAndAces) fireEvent.click(handCard(name));
    expect(screen.getByLabelText(/lay-down being built/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop melding" })).toBeInTheDocument();
  });

  it("closes a card's open menu", () => {
    mount(fakeSocket().socket, tookThePile());
    fireEvent.click(handCard("Nine of clubs"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.click(button()!);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps the cards where the player arranged them", () => {
    mount(fakeSocket().socket, tookThePile());
    const nine = region().querySelector<HTMLElement>('[data-card-id][aria-label="Nine of clubs"]')!;
    nine.focus();
    fireEvent.keyDown(nine, { key: "ArrowRight", altKey: true });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", altKey: true });
    const arranged = shown();
    expect(arranged.indexOf("Nine of clubs")).toBe(2);
    fireEvent.click(button()!);
    expect(shown()).toEqual(arranged);
  });

  it("is not offered once the pile is settled, to a player down, or out of the play phase", () => {
    mount(fakeSocket().socket, tookThePile({ view: { pickedUp: [] } }));
    expect(button()).toBeNull();
    cleanup();
    mount(fakeSocket().socket, tookThePile({ view: { isDown: true } }));
    expect(button()).toBeNull();
    cleanup();
    mount(fakeSocket().socket, tookThePile({ view: { phase: "draw" }, hints: { phase: "draw" } }));
    expect(button()).toBeNull();
    cleanup();
    mount(fakeSocket().socket, tookThePile({ hints: { seatToAct: 1 } }));
    expect(button()).toBeNull();
    cleanup();
    mount(fakeSocket().socket, update({ ...tookThePile(), clock: { inDiscardGrace: true } }));
    expect(button()).toBeNull();
  });

  it("is not offered when the search finds no lay-down", () => {
    // The pile's nine has no partner: no lay-down plays it.
    const nine = card("9", "hearts");
    mount(
      fakeSocket().socket,
      tookThePile({ view: { hand: [...hand.slice(1), nine], pickedUp: [nine.id] } }),
    );
    expect(button()).toBeNull();
  });

  it("asks for the round's own minimum", () => {
    // 75 clears round 1's 60, not round 2's 90.
    mount(fakeSocket().socket, tookThePile({ view: { roundNumber: 2 } }));
    expect(button()).toBeNull();
  });

  it("brings back no hint: no glow, no new words", () => {
    mount(fakeSocket().socket, tookThePile());
    expect(button()!.className).not.toMatch(/pulse|prompt|glow|animate/);
    expect(button()!.getAttribute("style")).toBeNull();
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toEqual([
      "You took the pile. Play at least one of the ringed cards before discarding.",
    ]);
  });
});

describe("discarding", () => {
  function readyToDiscard(over: Partial<PlayerView> = {}): ViewUpdate {
    return update({
      view: { hand: [card("K", "spades"), card("9", "hearts")], phase: "play", ...over },
      hints: { phase: "play", canDraw: false },
    });
  }

  it("sends the card chosen from its menu", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, readyToDiscard());
    choose("Nine of hearts", /^discard$/i);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({ type: "discard", cardId: "9-hearts" });
  });

  it("discards a wild at once, with no warning", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, readyToDiscard({ hand: [card("JOKER", null), card("9", "hearts")] }));
    fireEvent.click(handCard("Joker, wild"));
    const sheet = screen.getByRole("dialog", { name: /actions for joker/i });
    expect(sheet.textContent).not.toMatch(/wild card|pile|anyway/i);
    expect(within(sheet).queryByRole("menuitem", { name: /discard anyway/i })).toBeNull();
    fireEvent.click(within(sheet).getByRole("menuitem", { name: /^discard$/i }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({ type: "discard", cardId: "JOKER-null" });
  });

  it("says up front when a discard fits one of your own melds, and discards anyway", async () => {
    const nines = [card("9", "clubs"), card("9", "spades"), card("9", "diamonds")];
    const { socket, sent } = fakeSocket();
    mount(socket, readyToDiscard({ isDown: true, melds: [{ rank: "9", cards: nines }] }));
    fireEvent.click(handCard("Nine of hearts"));
    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent("You have 9s down; it could go on them.");
    expect(within(sheet).queryByRole("menuitem", { name: /^discard$/i })).toBeNull();
    fireEvent.click(within(sheet).getByRole("menuitem", { name: /^discard anyway$/i }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({ type: "discard", cardId: "9-hearts" });
  });

  it("says nothing about a fit while no discard is on offer", () => {
    // The pile was just taken and its 7 is owed: the 9 cannot be discarded yet,
    // so there is nothing to warn about.
    const nines = [card("9", "clubs"), card("9", "spades"), card("9", "diamonds")];
    const owed = card("7", "clubs");
    mount(
      fakeSocket().socket,
      readyToDiscard({
        isDown: true,
        melds: [{ rank: "9", cards: nines }],
        hand: [card("9", "hearts"), owed],
        pickedUp: [owed.id],
      }),
    );
    fireEvent.click(handCard("Nine of hearts"));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryByRole("menuitem", { name: /discard/i })).toBeNull();
    expect(sheet.textContent).not.toMatch(/could go on them/i);
  });

  it("says nothing about a card of a rank only another player has down", async () => {
    // Ben has 9s down and the player does not: once, the menu said he could take
    // the pile with it.
    const nines = [card("9", "clubs"), card("9", "spades"), card("9", "diamonds")];
    const { socket, sent } = fakeSocket();
    const ready = readyToDiscard();
    mount(socket, {
      ...ready,
      view: {
        ...ready.view,
        opponents: ready.view.opponents.map((o, i) =>
          i === 0 ? { ...o, isDown: true, melds: [{ rank: "9", cards: nines }] } : o,
        ),
      },
    });
    fireEvent.click(handCard("Nine of hearts"));
    const sheet = screen.getByRole("dialog");
    expect(sheet.textContent).not.toMatch(/down|could|pile|anyway/i);
    fireEvent.click(within(sheet).getByRole("menuitem", { name: /^discard$/i }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({ type: "discard", cardId: "9-hearts" });
  });

  it("is blocked while melds are staged", () => {
    // Playing them is a separate action; discarding first would throw the staged
    // lay-down away without saying so.
    mount(fakeSocket().socket, readyToDiscard());
    meld("King of spades");
    // With a lay-down under way a click stages, so no discard is on offer at all.
    fireEvent.click(handCard("Nine of hearts"));
    expect(screen.queryByRole("menuitem", { name: "Discard" })).toBeNull();
  });

  it("offers nothing to click during the draw phase", () => {
    mount(fakeSocket().socket);
    expect(screen.queryByRole("button", { name: "Ace of spades" })).toBeNull();
    expect(screen.getByText("Your turn.")).toBeInTheDocument();
  });
});

describe("marking your hand", () => {
  it("underlines cards of a rank you already have a meld of", () => {
    mount(
      fakeSocket().socket,
      update({
        view: {
          isDown: true,
          hand: [card("9", "hearts"), card("K", "spades")],
          melds: [
            { rank: "9", cards: [card("9", "clubs"), card("9", "spades"), card("9", "diamonds")] },
          ],
        },
      }),
    );
    const hand = screen.getByRole("region", { name: /your hand/i });
    expect(within(hand).getByTitle(/you have a meld of 9s/i)).toBeInTheDocument();
    expect(within(hand).queryByTitle(/meld of Ks/i)).toBeNull();
  });
});

describe("arranging your own cards", () => {
  const three = [card("A", "spades"), card("4", "hearts"), card("K", "clubs")];
  const region = (): HTMLElement => screen.getByRole("region", { name: /^your (hand|foot)$/i });
  /** The cards' names, left to right, as shown. */
  const shown = (): string[] =>
    [...region().querySelectorAll("[data-card-id]")].map((el) => el.getAttribute("aria-label")!);
  const cardEl = (name: string): HTMLElement =>
    region().querySelector<HTMLElement>(`[data-card-id][aria-label="${name}"]`)!;
  const sortButton = (): HTMLElement | null => screen.queryByRole("button", { name: "Sort" });

  it("moves a focused card with Alt and the arrow keys, and says where it went", () => {
    mount(fakeSocket().socket, update({ view: { hand: three } }));
    expect(shown()).toEqual(["Four of hearts", "King of clubs", "Ace of spades"]);
    expect(sortButton()).toBeNull();
    // Out of turn the cards are not buttons, yet each can still be focused and moved.
    const four = cardEl("Four of hearts");
    expect(four).toHaveAttribute("tabindex", "0");
    expect(four).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight");
    four.focus();
    fireEvent.keyDown(four, { key: "ArrowRight", altKey: true });
    expect(shown()).toEqual(["King of clubs", "Four of hearts", "Ace of spades"]);
    expect(document.activeElement).toBe(cardEl("Four of hearts"));
    const live = region().querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("Four of hearts moved to place 2 of 3");
    fireEvent.keyDown(cardEl("Four of hearts"), { key: "ArrowRight", altKey: true });
    expect(shown()).toEqual(["King of clubs", "Ace of spades", "Four of hearts"]);
    fireEvent.keyDown(cardEl("Four of hearts"), { key: "ArrowRight", altKey: true });
    expect(shown()).toEqual(["King of clubs", "Ace of spades", "Four of hearts"]);
    expect(live.textContent).toBe("Four of hearts is already last");
    fireEvent.keyDown(cardEl("King of clubs"), { key: "ArrowLeft", altKey: true });
    expect(live.textContent).toBe("King of clubs is already first");
    fireEvent.keyDown(cardEl("Ace of spades"), { key: "ArrowLeft", altKey: true });
    expect(shown()).toEqual(["Ace of spades", "King of clubs", "Four of hearts"]);
  });

  it("needs Alt: a plain arrow key moves nothing", () => {
    mount(fakeSocket().socket, update({ view: { hand: three } }));
    fireEvent.keyDown(cardEl("Four of hearts"), { key: "ArrowRight" });
    fireEvent.keyDown(cardEl("Four of hearts"), { key: "Enter", altKey: true });
    expect(shown()).toEqual(["Four of hearts", "King of clubs", "Ace of spades"]);
  });

  it("moves a card in the player's turn too, where it is a button", () => {
    mount(fakeSocket().socket, update({ view: { hand: three }, hints: { phase: "play" } }));
    const king = handCard("King of clubs");
    expect(king).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight");
    king.focus();
    fireEvent.keyDown(king, { key: "ArrowLeft", altKey: true });
    expect(shown()).toEqual(["King of clubs", "Four of hearts", "Ace of spades"]);
    expect(document.activeElement).toBe(handCard("King of clubs"));
  });

  it("puts the usual order back with Sort, which shows only once the cards are moved", () => {
    mount(fakeSocket().socket, update({ view: { hand: three } }));
    fireEvent.keyDown(cardEl("Ace of spades"), { key: "ArrowLeft", altKey: true });
    // Beside the heading, not part of its name.
    const heading = within(region()).getByRole("heading");
    expect(heading.textContent).toMatch(/^ana · hand · 3 cards$/);
    expect(heading.parentElement).toContainElement(sortButton());
    fireEvent.click(sortButton()!);
    expect(shown()).toEqual(["Four of hearts", "King of clubs", "Ace of spades"]);
    expect(sortButton()).toBeNull();
    expect(region().querySelector('[aria-live="polite"]')!.textContent).toBe("Cards sorted");
    expect(window.sessionStorage.getItem("hf.handOrder:ABC234:0")).toBeNull();
  });

  it("keeps the arrangement through a reload, in this tab", () => {
    mount(fakeSocket().socket, update({ view: { hand: three } }));
    fireEvent.keyDown(cardEl("Four of hearts"), { key: "ArrowRight", altKey: true });
    cleanup();
    mount(fakeSocket().socket, update({ view: { hand: three } }));
    expect(shown()).toEqual(["King of clubs", "Four of hearts", "Ace of spades"]);
    expect(sortButton()).not.toBeNull();
  });

  it("puts a card just drawn at the right end, under its NEW mark", () => {
    mount(fakeSocket().socket, update({ view: { hand: three } }));
    fireEvent.keyDown(cardEl("Ace of spades"), { key: "ArrowLeft", altKey: true });
    act(() =>
      useSession.getState().applyUpdate(
        update({
          view: { hand: [...three, card("5", "clubs")], phase: "play" },
          hints: { phase: "play" },
          lastMove: { seq: 1, seat: 0, kind: "draw", card: card("5", "clubs") },
        }),
      ),
    );
    expect(shown()).toEqual(["Four of hearts", "Ace of spades", "King of clubs", "Five of clubs"]);
  });

  it("starts each round, and the foot, in the usual order", () => {
    mount(fakeSocket().socket, update({ view: { hand: three } }));
    fireEvent.keyDown(cardEl("Ace of spades"), { key: "ArrowLeft", altKey: true });
    act(() => useSession.getState().applyUpdate(update({ view: { hand: three, roundNumber: 2 } })));
    expect(shown()).toEqual(["Four of hearts", "King of clubs", "Ace of spades"]);
    expect(sortButton()).toBeNull();
    fireEvent.keyDown(cardEl("Ace of spades"), { key: "ArrowLeft", altKey: true });
    act(() =>
      useSession
        .getState()
        .applyUpdate(update({ view: { hand: [], foot: three, inFoot: true, roundNumber: 2 } })),
    );
    expect(shown()).toEqual(["Four of hearts", "King of clubs", "Ace of spades"]);
  });

  it("opens the card's menu on a plain click, even one that shook a little", () => {
    mount(fakeSocket().socket, update({ view: { hand: three }, hints: { phase: "play" } }));
    const king = handCard("King of clubs");
    fireEvent.pointerDown(king, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(king, { pointerId: 1, clientX: 104, clientY: 104 });
    fireEvent.pointerUp(king, { pointerId: 1, clientX: 104, clientY: 104 });
    fireEvent.click(king);
    expect(screen.getByRole("dialog", { name: /actions for/i })).toBeInTheDocument();
  });

  it("does not open the menu at the end of a drag", () => {
    mount(fakeSocket().socket, update({ view: { hand: three }, hints: { phase: "play" } }));
    const king = handCard("King of clubs");
    fireEvent.pointerDown(king, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(king, { pointerId: 1, clientX: 107, clientY: 100 });
    // The card follows the pointer while it is held, its place left faded.
    expect(document.body.querySelector("[data-dragging]")).not.toBeNull();
    fireEvent.pointerUp(king, { pointerId: 1, clientX: 107, clientY: 100 });
    fireEvent.click(king);
    expect(screen.queryByRole("dialog", { name: /actions for/i })).toBeNull();
    // Let go where it was (jsdom lays nothing out, so every card is at 0,0): nothing moved.
    expect(shown()).toEqual(["Four of hearts", "King of clubs", "Ace of spades"]);
    expect(window.sessionStorage.getItem("hf.handOrder:ABC234:0")).toBeNull();
    expect(region().querySelector('[aria-live="polite"]')!.textContent).toBe("");
    expect(document.body.querySelector("[data-dragging]")).toBeNull();
    // The next click is an ordinary one again.
    fireEvent.click(handCard("King of clubs"));
    expect(screen.getByRole("dialog", { name: /actions for/i })).toBeInTheDocument();
  });

  it("leaves the card menu's own presses and keys to the menu, not the card's drag", () => {
    mount(fakeSocket().socket, update({ view: { hand: three }, hints: { phase: "play" } }));
    fireEvent.click(handCard("King of clubs"));
    const menu = screen.getByRole("dialog", { name: /actions for/i });
    const item = within(menu).getAllByRole("menuitem")[0]!;
    const clicked = vi.fn();
    item.addEventListener("click", clicked);
    fireEvent.pointerDown(item, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(item, { pointerId: 1, clientX: 120, clientY: 100 });
    expect(document.body.querySelector("[data-dragging]")).toBeNull();
    fireEvent.pointerUp(item, { pointerId: 1, clientX: 120, clientY: 100 });
    fireEvent.click(item);
    expect(clicked).toHaveBeenCalledTimes(1);
    item.focus();
    fireEvent.keyDown(item, { key: "ArrowRight", altKey: true });
    expect(shown()).toEqual(["Four of hearts", "King of clubs", "Ace of spades"]);
    expect(window.sessionStorage.getItem("hf.handOrder:ABC234:0")).toBeNull();
  });

  it("drags with the main button only", () => {
    mount(fakeSocket().socket, update({ view: { hand: three }, hints: { phase: "play" } }));
    const king = handCard("King of clubs");
    fireEvent.pointerDown(king, { button: 2, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(king, { pointerId: 1, clientX: 140, clientY: 100 });
    expect(document.body.querySelector("[data-dragging]")).toBeNull();
  });

  it("keeps a card focused when the keyboard moves it to another of a phone's rows", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === PHONE_QUERY,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      const ranks: Rank[] = ["4", "5", "6", "7", "8", "9", "10", "J"];
      mount(fakeSocket().socket, update({ view: { hand: ranks.map((r) => card(r, "clubs")) } }));
      // Seven fit a row at this width, so eight are two rows of four.
      expect(region().querySelectorAll("[data-rows] > div")).toHaveLength(2);
      cardEl("Seven of clubs").focus();
      fireEvent.keyDown(cardEl("Seven of clubs"), { key: "ArrowRight", altKey: true });
      expect(shown().slice(3, 5)).toEqual(["Eight of clubs", "Seven of clubs"]);
      expect(document.activeElement).toBe(cardEl("Seven of clubs"));
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    }
  });

  it("is not offered for a hand that is not the viewer's to arrange", () => {
    const props = {
      cards: three,
      interactive: false,
      stagedIds: new Set<string>(),
      owedIds: new Set<string>(),
      meldRanks: new Set<Rank>(),
      playContext: { inFoot: false, blackThreesHeld: 0, hasBlackThreeMeld: false },
      onSelect: () => {},
      chosenId: null,
      menu: null,
      title: "Ben's hand",
    };
    render(<Hand {...props} />);
    const four = screen.getByRole("img", { name: "Four of hearts" });
    expect(four).not.toHaveAttribute("tabindex");
    expect(four).not.toHaveAttribute("aria-keyshortcuts");
    fireEvent.keyDown(four, { key: "ArrowRight", altKey: true });
    expect(screen.getAllByRole("img").map((el) => el.getAttribute("aria-label"))).toEqual([
      "Four of hearts",
      "King of clubs",
      "Ace of spades",
    ]);
    cleanup();
    // A watched or replayed hand is a fan; it ignores an arrangement even if handed one.
    render(
      <Hand
        {...props}
        fan="medium"
        order={["A-spades", "K-clubs", "4-hearts"]}
        onArrange={() => {}}
      />,
    );
    expect(screen.getByRole("img", { name: "Four of hearts" })).not.toHaveAttribute("tabindex");
    expect(screen.getAllByRole("img").map((el) => el.getAttribute("aria-label"))).toEqual([
      "Four of hearts",
      "King of clubs",
      "Ace of spades",
    ]);
  });
});

describe("when the turn ends without the player", () => {
  /** A socket whose acks are held until released, so a move can be caught in flight. */
  function heldSocket(): {
    socket: HfClientSocket;
    readonly sent: { event: string; args: unknown[] }[];
    release: () => void;
  } {
    const sent: { event: string; args: unknown[] }[] = [];
    const pending: ((result: Ack<unknown>) => void)[] = [];
    const socket = {
      emit: (event: string, ...args: unknown[]) => {
        sent.push({ event, args: args.slice(0, -1) });
        pending.push(args[args.length - 1] as (result: Ack<unknown>) => void);
        return socket;
      },
    } as unknown as HfClientSocket;
    return {
      socket,
      sent,
      release: () => pending.splice(0).forEach((ack) => ack({ ok: true, data: undefined })),
    };
  }

  const hand = [card("K", "clubs"), card("K", "hearts"), card("9", "hearts"), card("4", "spades")];
  const playing = (cards: Card[]): ViewUpdate =>
    update({ view: { hand: cards, phase: "play" }, hints: { phase: "play", canDraw: false } });
  // The clock ran out: the server discarded for the player and the turn passed.
  const passed = (cards: Card[]): ViewUpdate =>
    update({ view: { hand: cards, currentSeat: 1 }, hints: { seatToAct: 1, canDraw: false } });
  const deliver = (payload: ViewUpdate): void =>
    act(() => useSession.getState().applyUpdate(payload));

  it("closes an open card menu when the turn passes", () => {
    mount(fakeSocket().socket, playing(hand));
    fireEvent.click(handCard("Four of spades"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    deliver(passed(hand.filter((c) => c.id !== "4-spades")));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("drops a staged lay-down when the turn passes", () => {
    mount(fakeSocket().socket, playing(hand));
    meld("King of clubs");
    expect(screen.getByLabelText(/lay-down being built/i)).toBeInTheDocument();

    deliver(passed(hand));
    deliver(playing(hand));
    expect(screen.queryByLabelText(/lay-down being built/i)).toBeNull();
  });

  it("closes the menu, and takes the cards out of reach, when the round ends", () => {
    mount(fakeSocket().socket, playing(hand));
    fireEvent.click(handCard("Nine of hearts"));
    act(() => useSession.setState({ result: scored([], 1) }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("button", { name: "Nine of hearts" })).toBeNull();
  });

  it("unstages a card the server has taken out of the hand", async () => {
    const kings = [
      card("K", "clubs"),
      card("K", "hearts"),
      card("K", "spades"),
      card("K", "diamonds"),
    ];
    const down = (cards: Card[]): ViewUpdate =>
      update({
        view: { hand: [...cards, card("9", "hearts")], phase: "play", isDown: true },
        hints: { phase: "play", canDraw: false },
      });
    const { socket, sent } = fakeSocket();
    mount(socket, down(kings));
    for (const suit of ["clubs", "hearts", "spades", "diamonds"]) meld(`King of ${suit}`);

    deliver(down(kings.slice(0, 3)));
    fireEvent.click(screen.getByRole("button", { name: "Play melds" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const action = sent[0].args[0] as { melds: { rank: string; cardIds: string[] }[] };
    expect(action.melds).toEqual([{ rank: "K", cardIds: ["K-clubs", "K-hearts", "K-spades"] }]);
  });

  it("sends exactly one discard for two quick clicks", async () => {
    const { socket, sent, release } = heldSocket();
    mount(socket, playing(hand));
    choose("Four of spades", /^discard$/i);
    // The first is still in flight: its Discard is disabled, and a second card
    // cannot open a menu of its own.
    expect(screen.getByRole("menuitem", { name: "Discard" })).toBeDisabled();
    fireEvent.click(handCard("Nine of hearts"));
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(handCard("Nine of hearts")).toHaveAttribute("aria-pressed", "false");
    await act(async () => release());
    expect(sent.filter((s) => s.event === "submitAction")).toHaveLength(1);
  });
});

describe("going out", () => {
  it("says so when the server says the books are in place", () => {
    mount(
      fakeSocket().socket,
      update({ hints: { canGoOut: true, phase: "play", canDraw: false }, view: { phase: "play" } }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "You have the books to go out. Shed your last card to end the round.",
    );
  });

  it("says nothing when they are not, nor on someone else's turn", () => {
    mount(fakeSocket().socket, update({ hints: { phase: "play", canDraw: false } }));
    expect(screen.queryByText(/books to go out/i)).toBeNull();
    cleanup();
    mount(fakeSocket().socket, update({ hints: { canGoOut: true, seatToAct: 1, canDraw: false } }));
    expect(screen.queryByText(/books to go out/i)).toBeNull();
  });
});

describe("pausing", () => {
  it("is offered at a family table", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.click(screen.getByRole("button", { name: "Main menu" }));
    fireEvent.click(screen.getByRole("button", { name: /^pause$/i }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ event: "setPaused", args: [{ paused: true }] });
  });

  it("says who paused, when the table will close, and offers a resume", async () => {
    const closesAt = new Date(2026, 8, 29, 15, 45).getTime();
    const { socket, sent } = fakeSocket();
    mount(
      socket,
      update({
        clock: { serverNow: Date.now(), paused: true, deadlineAt: null },
        room: { pausedBy: 1, closesAt },
      }),
    );
    const bar = screen.getByRole("status", { name: "Paused" });
    expect(bar.textContent).toMatch(
      /ben paused the table\. It closes at 3:45\sPM unless someone resumes it\./,
    );
    // One way to resume, not two.
    expect(screen.getAllByRole("button", { name: "Resume" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^pause$/i })).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ event: "setPaused", args: [{ paused: false }] });
  });

  it("gives the closing time by this browser's clock, not the server's", () => {
    // The server runs ten minutes ahead: its 3:55 is 3:45 here.
    const skew = 10 * 60_000;
    const closesAt = new Date(2026, 8, 29, 15, 45, 30).getTime() + skew;
    mount(
      fakeSocket().socket,
      update({
        clock: { serverNow: Date.now() + skew, paused: true, deadlineAt: null },
        room: { pausedBy: 1, closesAt },
      }),
    );
    expect(screen.getByRole("status", { name: "Paused" }).textContent).toMatch(
      /It closes at 3:45\sPM unless someone resumes it\./,
    );
  });

  it("offers to save a paused family game for later, and says until when once saved", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, update({ clock: { paused: true, deadlineAt: null }, room: { pausedBy: 0 } }));
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ event: "saveForLater", args: [] });
  });

  it("shows the pause bar under the controls and above the other players", () => {
    mount(
      fakeSocket().socket,
      update({ clock: { paused: true, deadlineAt: null }, room: { pausedBy: 1 } }),
    );
    const bar = screen.getByRole("status", { name: "Paused" });
    const mainMenu = screen.getByRole("button", { name: "Main menu" });
    const players = screen.getByRole("list", { name: "Other players" });
    expect(mainMenu.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.compareDocumentPosition(players) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("explains a table that paused itself, and lets a competitive table resume it", async () => {
    const { socket, sent } = fakeSocket();
    mount(
      socket,
      update({
        clock: { paused: true, deadlineAt: null },
        room: {
          idlePaused: true,
          config: { ...EAST_COAST, mode: "competitive", pauseEnabled: false },
        },
      }),
    );
    const bar = screen.getByRole("status", { name: "Paused" });
    expect(bar.textContent).toMatch(/Paused because nobody has played for a full lap\./);
    // Saving is a family-game thing.
    expect(within(bar).queryByRole("button", { name: "Save for later" })).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(sent[0]).toEqual({ event: "setPaused", args: [{ paused: false }] }));
  });

  it("shows no pause bar while the table is playing", () => {
    mount(fakeSocket().socket);
    expect(screen.queryByRole("status", { name: "Paused" })).toBeNull();
  });

  it("is absent at a competitive table", () => {
    // Where pausing is disabled by the mode, so a button would only be refused.
    mount(
      fakeSocket().socket,
      update({ room: { config: { ...EAST_COAST, mode: "competitive", pauseEnabled: false } } }),
    );
    expect(screen.queryByRole("button", { name: /^pause$/i })).toBeNull();
  });
});

describe("adding to a book already on the table", () => {
  function alreadyDown(): ViewUpdate {
    const wild = card("2", "clubs");
    const spare = card("9", "hearts");
    return update({
      view: {
        hand: [wild, spare],
        phase: "play",
        isDown: true,
        melds: [
          {
            rank: "K",
            cards: [card("K", "clubs"), card("K", "hearts"), card("K", "spades")],
          },
        ],
      },
      hints: { phase: "play", canDraw: false },
    });
  }

  it("makes each meld down selectable", () => {
    mount(fakeSocket().socket, alreadyDown());
    expect(screen.getByRole("button", { name: /select meld of Ks/i })).toBeInTheDocument();
  });

  it("lets a wild be aimed at that book with no natural to open a group", () => {
    // The case that needs the affordance: there is no king left in hand to start a
    // group, so without focusing the rank the wild would have nowhere to go.
    const { socket, sent } = fakeSocket();
    mount(socket, alreadyDown());
    fireEvent.click(screen.getByRole("button", { name: /select meld of Ks/i }));
    expect(screen.getByRole("button", { name: /select meld of Ks/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(handCard("Two of clubs, wild"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to Ks" }));

    const panel = screen.getByLabelText(/lay-down being built/i);
    expect(within(panel).getByRole("button", { name: "Two of clubs, wild" })).toBeInTheDocument();
    // Four cards with the wild. Not a book yet — a book is seven — so the size is
    // shown with no kind against it. The text spans two nodes, hence textContent.
    expect(panel.textContent).toMatch(/4 total/);
    expect(panel.textContent).not.toMatch(/dirty|clean/);

    fireEvent.click(screen.getByRole("button", { name: "Play melds" }));
    return waitFor(() => {
      expect(sent).toHaveLength(1);
      const action = sent[0].args[0] as { type: string; melds: { rank: string }[] };
      expect(action.type).toBe("playMelds");
      expect(action.melds).toEqual([{ rank: "K", cardIds: ["2-clubs"] }]);
    });
  });

  it("moves the focus between groups when another is chosen", () => {
    mount(fakeSocket().socket, alreadyDown());
    // Start a nines group from the hand, then aim back at the kings.
    meld("Nine of hearts");
    const nines = screen.getByRole("button", { name: "Select the 9s meld" });
    const kings = screen.getByRole("button", { name: /select meld of Ks/i });
    expect(nines).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(kings);
    expect(kings).toHaveAttribute("aria-pressed", "true");
    expect(nines).toHaveAttribute("aria-pressed", "false");
  });

  it("shows no way in before the player is down", () => {
    // There are no books to add to yet, so the affordance would be meaningless.
    mount(
      fakeSocket().socket,
      update({ view: { phase: "play" }, hints: { phase: "play", canDraw: false } }),
    );
    expect(screen.queryByRole("button", { name: /select meld/i })).toBeNull();
  });
});

describe("the controls added from play-testing", () => {
  const nines = [card("9", "clubs"), card("9", "spades"), card("9", "diamonds")];
  function down(
    hand: Card[],
    over: Partial<PlayerView> = {},
    hints: Partial<LegalHints> = {},
  ): ViewUpdate {
    return update({
      view: { hand, phase: "play", isDown: true, melds: [{ rank: "9", cards: nines }], ...over },
      hints: { phase: "play", canDraw: false, ...hints },
    });
  }

  it("enters meld mode from a button, without picking a card first", () => {
    mount(
      fakeSocket().socket,
      down([card("K", "clubs"), card("K", "hearts"), card("K", "spades")]),
    );
    fireEvent.click(screen.getByRole("button", { name: /^meld$/i }));
    expect(screen.getByLabelText(/lay-down being built/i)).toBeInTheDocument();
    fireEvent.click(handCard("King of clubs"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByLabelText(/lay-down being built/i)).toHaveTextContent(/Ks· wilds go here/);
    fireEvent.click(screen.getByRole("button", { name: /stop melding/i }));
    expect(screen.queryByLabelText(/lay-down being built/i)).toBeNull();
  });

  it("sends a card of a melded rank straight onto its meld from the card's menu", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, down([card("9", "hearts"), card("K", "spades")]));
    choose("Nine of hearts", /add to 9s meld/i);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({
      type: "playMelds",
      melds: [{ rank: "9", cardIds: ["9-hearts"] }],
    });
  });

  it("plays the last card of the foot straight onto its meld, with nothing to confirm", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, down([], { inFoot: true, foot: [card("9", "hearts")], hand: [] }));
    choose("Nine of hearts", /add to 9s meld/i);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({
      type: "playMelds",
      melds: [{ rank: "9", cardIds: ["9-hearts"] }],
    });
    expect(screen.queryByRole("button", { name: /keep it/i })).toBeNull();
  });

  it("puts Play melds beside Stop melding, above the hand", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, down([card("K", "clubs"), card("K", "hearts"), card("K", "spades")]));
    fireEvent.click(screen.getByRole("button", { name: /^meld$/i }));
    const bar = screen.getByRole("region", { name: /your turn/i });
    const play = within(bar).getByRole("button", { name: /^play melds$/i });
    expect(play).toBeDisabled();
    expect(within(bar).getByRole("button", { name: /stop melding/i })).toBeInTheDocument();
    for (const suit of ["clubs", "hearts", "spades"]) fireEvent.click(handCard(`King of ${suit}`));
    fireEvent.click(play);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect((sent[0].args[0] as { type: string }).type).toBe("playMelds");
  });

  it("offers no auto-add before the player is down", () => {
    mount(
      fakeSocket().socket,
      update({
        view: { phase: "play", hand: [card("9", "hearts")] },
        hints: { phase: "play", canDraw: false },
      }),
    );
    expect(screen.queryByRole("button", { name: /to my melds/i })).toBeNull();
  });

  it("adds every natural it can to the melds already down in one move, and never a wild", async () => {
    const { socket, sent } = fakeSocket();
    const fours = [card("4", "clubs"), card("4", "spades"), card("4", "diamonds")];
    mount(
      socket,
      down(
        [card("9", "hearts"), card("2", "clubs"), card("4", "hearts"), card("9", "hearts")].map(
          (c, i) => ({ ...c, id: `${c.id}-${i}` }),
        ),
        {
          melds: [
            { rank: "9", cards: nines },
            { rank: "4", cards: fours },
          ],
        },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add 3 to my melds" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({
      type: "playMelds",
      melds: [
        { rank: "9", cardIds: ["9-hearts-0", "9-hearts-3"] },
        { rank: "4", cardIds: ["4-hearts-2"] },
      ],
    });
  });

  it("offers the bulk add only in the play phase, and not while a lay-down is being built", () => {
    mount(fakeSocket().socket, down([card("9", "hearts")], { phase: "draw" }, { phase: "draw" }));
    expect(screen.queryByRole("button", { name: /to my melds/i })).toBeNull();
    cleanup();
    mount(fakeSocket().socket, down([card("9", "hearts"), card("K", "spades")]));
    expect(screen.getByRole("button", { name: "Add 1 to my melds" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^meld$/i }));
    expect(screen.queryByRole("button", { name: /to my melds/i })).toBeNull();
  });

  it("draws by clicking the stock and takes the pile by clicking it", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, update({ hints: { canTakePile: true } }));
    fireEvent.click(screen.getByRole("button", { name: /draw a card \(40 left\)/i }));
    await waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /take the pile/i }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((s) => s.args[0])).toEqual([{ type: "draw" }, { type: "takePile" }]);
  });

  it("names the piles for what clicking them does, while they can be clicked", () => {
    mount(fakeSocket().socket, update({ hints: { canTakePile: true } }));
    expect(screen.getByRole("button", { name: /draw a card/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /take the pile/i })).toBeInTheDocument();
  });

  it("pulses the piles in step", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10_250);
    try {
      mount(fakeSocket().socket, update({ hints: { canTakePile: true } }));
      // 10 250 ms is 450 ms into a 1 400 ms cycle, so each starts 450 ms in.
      const piles = [
        screen.getByRole("button", { name: /draw a card/i }),
        screen.getByRole("button", { name: /take the pile/i }),
      ];
      expect(piles.map((el) => el.style.animationDelay)).toEqual(["-450ms", "-450ms"]);
      for (const pile of piles) expect(pile).toHaveClass("pile-prompt");
    } finally {
      now.mockRestore();
    }
  });

  it("sets a pile's phase when it becomes clickable, not when it first appeared", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10_250);
    try {
      mount(fakeSocket().socket, update({ hints: { canDraw: false, phase: "play" } }));
      now.mockReturnValue(11_000);
      act(() => useSession.getState().applyUpdate(update({ hints: { canTakePile: true } })));
      // 11 000 is 1 200 ms into the cycle: in step with a pulse started at any time.
      expect(screen.getByRole("button", { name: /take the pile/i }).style.animationDelay).toBe(
        "-1200ms",
      );
      expect(screen.getByRole("button", { name: /draw a card/i }).style.animationDelay).toBe(
        "-1200ms",
      );
    } finally {
      now.mockRestore();
    }
  });

  it("drops the labels once the draw is done", () => {
    mount(fakeSocket().socket, update({ hints: { canDraw: false, phase: "play" } }));
    expect(screen.queryByText("Draw a card")).toBeNull();
    expect(screen.queryByText("Pick up the pile")).toBeNull();
  });

  it("goes to the main menu without giving up the seat", () => {
    mount(fakeSocket().socket);
    fireEvent.click(screen.getByRole("button", { name: /main menu/i }));
    expect(screen.getByRole("dialog", { name: "Table" })).toHaveTextContent(/your seat is kept/i);
    fireEvent.click(screen.getByRole("button", { name: /go to the main menu/i }));
    expect(screen.getByText("main screen")).toBeInTheDocument();
    expect(useSession.getState().credentials?.roomId).toBe("ABC234");
  });

  it("names each book under it: clean in red, dirty in light ink", () => {
    const clubs = (rank: Rank, i: number): Card => ({ id: `${rank}c${i}`, rank, suit: "clubs" });
    const clean = [...Array.from({ length: 6 }, (_, i) => clubs("9", i)), card("9", "hearts")];
    const dirty = [...Array.from({ length: 6 }, (_, i) => clubs("K", i)), card("JOKER", null)];
    mount(
      fakeSocket().socket,
      update({
        view: {
          isDown: true,
          melds: [
            { rank: "9", cards: clean },
            { rank: "K", cards: dirty },
          ],
        },
      }),
    );
    const note = (name: RegExp): HTMLElement =>
      within(screen.getByLabelText(name)).getByText(/^7 cards/);
    expect(note(/clean book of 9s/)).toHaveTextContent("7 cards · clean · 35");
    expect(note(/clean book of 9s/).className).toMatch(/text-book-red/);
    expect(note(/dirty book of Ks/)).toHaveTextContent("7 cards · dirty · 110");
    expect(note(/dirty book of Ks/).className).toMatch(/text-ink-soft/);
  });

  it("darkens black threes in the hand, and offers no meld for them", () => {
    mount(
      fakeSocket().socket,
      update({
        view: { hand: [card("3", "clubs"), card("K", "spades")], phase: "play" },
        hints: { phase: "play", canDraw: false },
      }),
    );
    const three = handCard("Three of clubs, blocks the pile");
    expect(three.className).toMatch(/brightness\(0\.6\)/);
    expect(handCard("King of spades").className).not.toMatch(/brightness\(0\.6\)/);
    fireEvent.click(three);
    expect(screen.queryByRole("menuitem", { name: /meld/i })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Discard" })).toBeInTheDocument();
  });

  it("lights black threes up in the foot once there are seven to book", () => {
    const threes = Array.from({ length: 7 }, (_, i) => ({
      id: `b3-${i}`,
      rank: "3" as Rank,
      suit: "spades" as Suit,
    }));
    mount(
      fakeSocket().socket,
      update({
        view: { hand: [], inFoot: true, foot: threes, phase: "play" },
        hints: { phase: "play", canDraw: false },
      }),
    );
    const buttons = within(screen.getByRole("region", { name: /your foot/i })).getAllByRole(
      "button",
    );
    expect(buttons.every((b) => !/brightness\(0\.6\)/.test(b.className))).toBe(true);
    fireEvent.click(buttons[0]!);
    expect(screen.getByRole("menuitem", { name: "Meld" })).toBeInTheDocument();
  });

  it("lights up a black three in the foot that can join the black-three book already down", async () => {
    const book = Array.from({ length: 7 }, (_, i) => ({
      id: `m3-${i}`,
      rank: "3" as Rank,
      suit: "clubs" as Suit,
    }));
    const { socket, sent } = fakeSocket();
    mount(
      socket,
      update({
        view: {
          hand: [],
          inFoot: true,
          isDown: true,
          foot: [card("3", "spades"), card("K", "spades")],
          melds: [{ rank: "3", cards: book }],
          phase: "play",
        },
        hints: { phase: "play", canDraw: false },
      }),
    );
    expect(handCard("Three of spades, blocks the pile").className).not.toMatch(
      /brightness\(0\.6\)/,
    );
    // And its menu adds it to the book in one click.
    choose("Three of spades, blocks the pile", /add to 3s meld/i);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({
      type: "playMelds",
      melds: [{ rank: "3", cardIds: ["3-spades"] }],
    });
  });

  it("keeps the unpicked foot beside the hand", () => {
    mount(fakeSocket().socket);
    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByRole("img", { name: "Your foot: 14" })).toBeInTheDocument();
    expect(within(footer).getByRole("region", { name: /your hand/i })).toBeInTheDocument();
  });

  it("shows each opponent's hand as backs with the count, and their foot beside it", () => {
    mount(fakeSocket().socket);
    const seat = screen.getByLabelText(/ben, 11 in hand, 14 in foot/i);
    expect(seat.querySelector("[data-fan]")).toHaveAttribute("data-fan", "11");
    expect(seat.querySelector("[data-held]")).toHaveTextContent("11");
    const foot = seat.querySelector("[data-foot]")!;
    expect(foot).toHaveAttribute("data-foot", "14");
    expect(foot).toHaveTextContent("Foot");
    expect(seat).toHaveTextContent("Waiting");
    // Backs only: no card for anyone to read, and nothing a moving card could land
    // on but the seat itself.
    expect(within(seat).queryAllByRole("img")).toHaveLength(0);
    expect(seat.querySelector("[data-motion]")).toBeNull();
    expect(seat).toHaveAttribute("data-anchor", "seat-1");
  });

  it("keeps the count in view on the opponent's turn, beside their clock", () => {
    mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
    const seat = screen.getByLabelText(/ben, 11 in hand, 14 in foot, not down, to play/i);
    expect(seat).toHaveTextContent(/Playing/);
    expect(seat.querySelector("[data-held]")).toHaveTextContent("11");
    expect(seat.querySelector("[data-foot]")).toHaveAttribute("data-foot", "14");
  });

  it("fans a big hand as a dealt hand's worth of backs, with the exact count beside it", () => {
    mount(
      fakeSocket().socket,
      update({
        view: {
          opponents: [
            { seat: 1, handCount: 22, footCount: 14, melds: [], isDown: false, inFoot: false },
          ],
        },
      }),
    );
    const seat = screen.getByLabelText(/ben, 22 in hand/i);
    expect(seat.querySelector("[data-fan]")).toHaveAttribute("data-fan", "14");
    expect(seat.querySelector("[data-held]")).toHaveTextContent("22");
  });

  it("announces a go-out and a final lap loudly, and tells the player it is their last turn", () => {
    mount(fakeSocket().socket, update({ view: { wentOutSeat: 1, finalLapRemaining: 1 } }));
    expect(screen.getByRole("status")).toHaveTextContent("ben went out! This is your last turn.");
  });

  it("keeps the next-game choices on screen with the scores hidden", async () => {
    const { socket, sent } = fakeSocket([{ ok: false, error: "nope" }]);
    mount(socket);
    act(() => useSession.setState({ result: scored([[0, 10]], 0) }));
    fireEvent.click(screen.getByRole("button", { name: /look at the table/i }));
    const bar = screen.getByRole("region", { name: /round over/i });
    expect(
      within(bar).getByRole("button", { name: /back to the main screen/i }),
    ).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole("button", { name: /^play again$/i }));
    await waitFor(() => expect(sent).toEqual([{ event: "playAgain", args: [] }]));
  });

  it("steps aside to show the table, keeping what to do next, and comes back", () => {
    mount(fakeSocket().socket);
    act(() => useSession.setState({ result: scored([[0, 10]], 0) }));
    fireEvent.click(screen.getByRole("button", { name: "Look at the table" }));
    expect(screen.queryByRole("dialog", { name: /round result/i })).toBeNull();
    const bar = screen.getByRole("region", { name: "Round over" });
    expect(
      within(bar).getByRole("button", { name: "Back to the main screen" }),
    ).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole("button", { name: "Show the scores" }));
    expect(screen.getByRole("dialog", { name: /round result/i })).toBeInTheDocument();
  });

  it("puts the round result over the table, headed by who went out, and can hide it", () => {
    mount(fakeSocket().socket);
    act(() =>
      useSession.setState({
        result: scored(
          [
            [0, 10],
            [1, 5],
          ],
          1,
          { matchOver: false, roundNumber: 1 },
        ),
      }),
    );
    const dialog = screen.getByRole("dialog", { name: /round result/i });
    expect(dialog).toHaveTextContent("ben went out!");
    fireEvent.click(within(dialog).getByRole("button", { name: /look at the table/i }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /show the scores/i }));
    expect(screen.getByRole("dialog", { name: /round result/i })).toBeInTheDocument();
  });

  it("lets a player leave the finished table for the main screen", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket);
    act(() => useSession.setState({ result: scored([[0, 10]], 0) }));
    fireEvent.click(screen.getByRole("button", { name: /back to the main screen/i }));
    await waitFor(() => expect(screen.getByText("main screen")).toBeInTheDocument());
    expect(sent).toEqual([{ event: "leaveRoom", args: [] }]);
    expect(useSession.getState().credentials).toBeNull();
  });

  it("goes to the next game's waiting room, forgetting the old table", async () => {
    const next = { roomId: "NEXT23", seat: 0, token: "t-next" };
    const { socket, sent } = fakeSocket([{ ok: true, data: next }]);
    mount(socket);
    act(() => useSession.setState({ result: scored([[0, 10]], 0) }));
    fireEvent.click(screen.getByRole("button", { name: /^play again$/i }));
    await waitFor(() => expect(useSession.getState().credentials).toEqual(next));
    expect(sent).toEqual([{ event: "playAgain", args: [] }]);
    expect(useSession.getState().result).toBeNull();
    expect(useSession.getState().update).toBeNull();
  });

  it("stays put and says why when the next game started without them", async () => {
    const { socket } = fakeSocket([
      { ok: false, error: "the next game has already started without you" },
    ]);
    mount(socket);
    act(() => useSession.setState({ result: scored([[0, 10]], 0) }));
    fireEvent.click(screen.getByRole("button", { name: /^play again$/i }));
    const dialog = screen.getByRole("dialog", { name: /round result/i });
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(/started without you/),
    );
    expect(useSession.getState().credentials?.roomId).toBe("ABC234");
  });

  it("shows who is already waiting in the next game", () => {
    mount(fakeSocket().socket);
    act(() =>
      useSession.setState({
        result: scored(
          [
            [0, 10],
            [1, 5],
          ],
          0,
        ),
      }),
    );
    act(() => useSession.getState().applyRoom(roomInfo({ playAgain: [1] })));
    expect(within(screen.getByRole("dialog")).getByRole("status")).toHaveTextContent(
      "Waiting in the next game: ben (1 of 2)",
    );
  });

  it("offers to save the match for later between rounds", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket);
    act(() =>
      useSession.setState({
        result: scored([[0, 10]], 0, { matchOver: false, roundNumber: 1 }),
      }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save for later" }),
    );
    await waitFor(() => expect(sent).toEqual([{ event: "saveForLater", args: [] }]));
  });

  it("offers no save once the match is over, nor at a competitive table", () => {
    mount(fakeSocket().socket);
    act(() => useSession.setState({ result: scored([[0, 10]], 0) }));
    expect(screen.queryByRole("button", { name: "Save for later" })).toBeNull();
    act(() =>
      useSession.setState({
        result: scored([[0, 10]], 0, { matchOver: false, roundNumber: 1 }),
      }),
    );
    act(() =>
      useSession
        .getState()
        .applyRoom(
          roomInfo({ config: { ...EAST_COAST, mode: "competitive", pauseEnabled: false } }),
        ),
    );
    expect(screen.queryByRole("button", { name: "Save for later" })).toBeNull();
  });

  it("says when the stock ran out rather than naming anyone", () => {
    mount(fakeSocket().socket);
    act(() =>
      useSession.setState({
        result: scored([[0, 10]], undefined, { matchOver: false, roundNumber: 1 }),
      }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("The stock ran out.");
  });

  it("keeps a book's size under it, like any meld", () => {
    const sevenAces = Array.from({ length: 7 }, (_, i) => ({
      id: `a${i}`,
      rank: "A" as Rank,
      suit: "spades" as Suit,
    }));
    mount(
      fakeSocket().socket,
      update({ view: { isDown: true, melds: [{ rank: "A", cards: sevenAces }] } }),
    );
    const book = within(screen.getByLabelText(/your melds/i)).getByLabelText(
      "clean book of As, 7 cards",
    );
    expect(book).toHaveTextContent("7 cards · clean");
  });
});

describe("a match of several rounds", () => {
  it("says which round of how many, and the scores so far once past the first", () => {
    mount(fakeSocket().socket, update({ view: { roundNumber: 2, scoresSoFar: [120, 450] } }));
    expect(screen.getByRole("heading", { name: "Round 2 of 4" })).toBeInTheDocument();
    expect(screen.getByText(/^90 to get down/)).toBeInTheDocument();
    // Highest first, the player as "You".
    expect(screen.getByRole("list", { name: "Scores so far" })).toHaveTextContent("ben450You120");
  });

  it("shows everyone at nought in the first round", () => {
    mount(fakeSocket().socket);
    expect(screen.getByRole("heading", { name: "Round 1 of 4" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Scores so far" })).toHaveTextContent("You0ben0");
  });

  it("offers the next round, not a new game, while the match goes on", async () => {
    const { socket, sent } = fakeSocket([{ ok: true, data: false }]);
    mount(socket);
    act(() =>
      useSession.setState({
        result: scored(
          [
            [0, 300],
            [1, 500],
          ],
          1,
          { matchOver: false, roundNumber: 1, totals: [300, 500] },
        ),
      }),
    );
    const dialog = screen.getByRole("dialog", { name: /round result/i });
    expect(dialog).toHaveTextContent("Round 1 over");
    expect(within(dialog).queryByRole("button", { name: /^play again$/i })).toBeNull();
    // Ranked by the match so far: ben leads.
    const rows = within(within(dialog).getByRole("list", { name: /scores/i })).getAllByRole(
      "listitem",
    );
    expect(rows[0]).toHaveAccessibleName(/^ben/);
    fireEvent.click(within(dialog).getByRole("button", { name: /^next round$/i }));
    await waitFor(() => expect(sent).toEqual([{ event: "nextRound", args: [] }]));

    act(() => useSession.getState().applyRoom(roomInfo({ nextRoundReady: [0] })));
    expect(within(dialog).getByRole("status")).toHaveTextContent("You are ready. Waiting for ben.");
    expect(within(dialog).getByRole("button", { name: /waiting for the others/i })).toBeDisabled();
  });

  it("names the winner at the end of the match, with the final totals", () => {
    mount(fakeSocket().socket);
    act(() =>
      useSession.setState({
        result: scored(
          [
            [0, 40],
            [1, 90],
          ],
          0,
          { matchOver: true, roundNumber: 4, totals: [2400, 1800] },
        ),
      }),
    );
    const dialog = screen.getByRole("dialog", { name: /round result/i });
    expect(dialog).toHaveTextContent("ana wins!");
    expect(dialog).toHaveTextContent("Match over · 4 rounds");
    expect(within(dialog).getByRole("listitem", { name: /^ana/ })).toHaveTextContent("2,400");
    expect(within(dialog).getByRole("button", { name: /^play again$/i })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /next round/i })).toBeNull();
  });

  it("calls a tie a tie", () => {
    mount(fakeSocket().socket);
    act(() =>
      useSession.setState({
        result: scored(
          [
            [0, 40],
            [1, 90],
          ],
          0,
          { matchOver: true, totals: [2000, 2000] },
        ),
      }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("A tie between ana and ben!");
  });

  it("clears the last round's scores when the next one is dealt", () => {
    mount(fakeSocket().socket);
    act(() =>
      useSession.setState({ result: scored([[0, 10]], 0, { matchOver: false, roundNumber: 1 }) }),
    );
    act(() => useSession.getState().applyUpdate(update({ view: { roundNumber: 2 } })));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("on a phone", () => {
  /** Answer the phone query as a phone would, for the length of one test. */
  function asPhone(): void {
    const listeners = new Set<() => void>();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === PHONE_QUERY,
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
      }),
    });
    // And as wide as a phone, which the hand's rows are sized to.
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  }

  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    window.localStorage.removeItem("hf.compactMelds");
  });

  const kings = {
    rank: "K" as const,
    cards: ["hearts", "spades", "diamonds", "clubs", "hearts", "spades", "diamonds"].map(
      (s, i) => ({
        id: `K-${s}-${i}`,
        rank: "K" as const,
        suit: s as Suit,
      }),
    ),
  };

  it("puts a compact face and the player's name on the hand's line in the footer", () => {
    asPhone();
    mount(fakeSocket().socket, update({ room: { grabbyPants: { seat: 0, streak: 3 } } }));
    const footer = screen.getByRole("contentinfo");
    const heading = within(
      within(footer).getByRole("region", { name: "Your hand (Grabby Pants)" }),
    ).getByRole("heading");
    expect(heading.textContent).toMatch(/^Grabby Pants \(ana\) · hand · \d+ cards/);
    expect(heading.querySelector("svg[data-avatar]")).toHaveAttribute("width", "20");
  });

  it("shows each opponent as a chip, with their melds a tap away", () => {
    asPhone();
    mount(
      fakeSocket().socket,
      update({
        view: {
          opponents: [
            { seat: 1, handCount: 0, footCount: 9, melds: [kings], isDown: true, inFoot: true },
          ],
        },
      }),
    );
    const chip = screen.getByRole("button", {
      name: "ben, 9 in foot, playing from it, 1 book, 1 clean",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(chip);
    const sheet = screen.getByRole("dialog", { name: "ben's melds" });
    expect(sheet.textContent).toMatch(/In the foot · 9 cards/);
    expect(
      within(sheet).getByRole("listitem", { name: "clean book of Ks, 7 cards" }),
    ).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("moves focus into the melds sheet, and closes it on Escape", () => {
    asPhone();
    mount(fakeSocket().socket);
    fireEvent.click(screen.getByRole("button", { name: /^ben,/ }));
    const sheet = screen.getByRole("dialog", { name: "ben's melds" });
    expect(sheet).toHaveAttribute("aria-modal", "true");
    expect(within(sheet).getByRole("button", { name: "Close" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers a card's actions in a sheet over the table, which a tap outside closes", () => {
    asPhone();
    const ranks: Rank[] = ["4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
    mount(
      fakeSocket().socket,
      update({
        view: { phase: "play", hand: ranks.map((rank) => card(rank, "hearts")) },
        hints: { phase: "play", canDraw: false },
      }),
    );
    const four = handCard("Four of hearts");
    fireEvent.click(four);
    const sheet = screen.getByRole("dialog", { name: "Actions for Four of hearts" });
    // Fixed over the screen, not inside the hand's scrolling footer, so nothing clips it.
    expect(sheet.parentElement).toHaveClass("fixed");
    expect(sheet.closest("footer")).toBeNull();
    expect(within(sheet).getByRole("menu", { name: "Card actions" })).toBeInTheDocument();
    expect(four).toHaveAttribute("aria-pressed", "true");
    // A tap inside the sheet leaves it open; a tap on the table around it closes it.
    fireEvent.click(sheet);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.click(sheet.parentElement!);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(four).toHaveAttribute("aria-pressed", "false");
  });

  it("says who has not gone down, and who is on turn", () => {
    asPhone();
    mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
    expect(
      screen.getByRole("button", { name: "ben, 11 in hand, not down, to play" }),
    ).toBeInTheDocument();
  });

  it("keeps an opponent's count and foot on their chip, on their turn too", () => {
    asPhone();
    mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
    const chip = screen.getByRole("button", { name: "ben, 11 in hand, not down, to play" });
    expect(chip).toHaveTextContent(/Playing/);
    expect(chip.querySelector("[data-held]")).toHaveTextContent("11");
    expect(chip.querySelector("[data-foot]")).toHaveAttribute("data-foot", "14");
    expect(chip.closest("li")).toHaveAttribute("data-anchor", "seat-1");
    // The sheet shows the hand in full as backs, with the foot beside it.
    fireEvent.click(chip);
    const sheet = screen.getByRole("dialog", { name: "ben's melds" });
    expect(sheet.querySelector("[data-fan]")).toHaveAttribute("data-fan", "11");
    expect(sheet.querySelector("[data-foot]")).toHaveTextContent("Foot");
    expect(sheet.querySelector("[data-motion]")).toBeNull();
  });

  it("drops the foot from a chip once the opponent is playing from it", () => {
    asPhone();
    mount(
      fakeSocket().socket,
      update({
        view: {
          opponents: [
            { seat: 1, handCount: 0, footCount: 9, melds: [], isDown: true, inFoot: true },
          ],
        },
      }),
    );
    const chip = screen.getByRole("button", { name: /^ben, 9 in foot, playing from it/ });
    expect(chip).toHaveTextContent("In the foot");
    expect(chip.querySelector("[data-held]")).toHaveTextContent("9");
    expect(chip.querySelector("[data-foot]")).toBeNull();
  });

  it("shows the player's melds as chips that still aim a wild", () => {
    asPhone();
    const { socket } = fakeSocket();
    mount(
      socket,
      update({
        view: { melds: [kings], isDown: true, phase: "play", hand: [card("2", "clubs")] },
        hints: { phase: "play", canDraw: false },
      }),
    );
    // Cards by default, as on the desktop; chips once the player collapses them.
    expect(
      screen.getByRole("button", { name: "Select clean book of Ks, 7 cards" }).textContent,
    ).toMatch(/7 cards · clean/);
    fireEvent.click(screen.getByRole("button", { name: "Collapse" }));
    const chip = screen.getByRole("button", { name: "Select clean book of Ks, 7 cards" });
    expect(chip.textContent).toBe("K7");
    expect(chip.className).toMatch(/bg-suit-red/);
    expect(screen.getByRole("button", { name: "Expand" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the header's buttons named for what they do, drawn as icons", () => {
    asPhone();
    mount(fakeSocket().socket);
    for (const name of ["Main menu", "React", "Scores so far"]) {
      expect(screen.getByRole("button", { name }).textContent).toBe("");
    }
    expect(screen.getByText("Your turn.")).toBeInTheDocument();
  });
});

describe("laying a hand out in rows", () => {
  it("fits as many whole cards as the hand's measured width holds, gaps included", () => {
    // Exactly six cards and their gaps are 356 wide; a pixel less fits five.
    expect(perRow(356)).toBe(6);
    expect(perRow(355)).toBe(5);
    // A phone's hand uses 46-wide cards: a 390 phone's hand, beside the foot pile,
    // is about 326 wide, which holds six.
    expect(perRow(326, 46)).toBe(6);
    expect(perRow(100)).toBe(3);
  });

  it("splits into rows of even length, so no card is left alone at the end", () => {
    const sizes = (n: number) => evenRows([...Array(n).keys()], 6).map((row) => row.length);
    expect(sizes(0)).toEqual([]);
    expect(sizes(6)).toEqual([6]);
    expect(sizes(7)).toEqual([4, 3]);
    expect(sizes(14)).toEqual([5, 5, 4]);
    expect(sizes(15)).toEqual([5, 5, 5]);
  });

  it("sizes the rows to the room the hand is given, and follows it as it changes", () => {
    const observers: { fire: (width: number) => void }[] = [];
    const Real = globalThis.ResizeObserver;
    const measure = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 330 } as DOMRect);
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {
        observers.push({
          fire: (width) =>
            this.callback(
              [{ contentRect: { width } } as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            ),
        });
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    try {
      // A 390-wide window, but the foot and the padding leave the hand 330.
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
      const ranks = ["4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "4"] as const;
      const hand = ranks.map((rank, i) => card(rank, i % 2 ? "hearts" : "spades"));
      render(
        <Hand
          cards={hand}
          interactive={false}
          stagedIds={new Set()}
          owedIds={new Set()}
          meldRanks={new Set()}
          playContext={{
            inFoot: false,
            blackThreesHeld: 0,

            hasBlackThreeMeld: false,
          }}
          onSelect={() => {}}
          chosenId={null}
          menu={null}
          title="Your hand"
          rows
        />,
      );
      const rowSizes = () =>
        [
          ...screen.getByRole("region", { name: "Your hand" }).querySelector("[data-rows]")!
            .children,
        ].map((row) => within(row as HTMLElement).getAllByRole("img").length);
      // 330 holds six of a phone's 46-wide cards with their gaps.
      expect(rowSizes()).toEqual([6, 6]);
      act(() => observers.at(-1)!.fire(1_000));
      expect(rowSizes()).toEqual([12]);
    } finally {
      measure.mockRestore();
      globalThis.ResizeObserver = Real;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    }
  });
});

describe("taking back this turn's melds", () => {
  const kings = [card("K", "hearts"), card("K", "spades"), card("K", "clubs")];
  const wild = card("2", "hearts");
  function played(): ViewUpdate {
    return update({
      view: {
        phase: "play",
        isDown: true,
        hand: [card("5", "spades")],
        melds: [{ rank: "K", cards: [...kings, wild] }],
        playedThisTurn: [...kings, wild].map((c) => c.id),
      },
      hints: { phase: "play", canDraw: false },
    });
  }

  it("marks what was played this turn as not yet final", () => {
    mount(fakeSocket().socket, played());
    const meld = screen.getByRole("listitem", { name: "Meld of Ks, 4 cards, 1 wild" });
    expect(meld.textContent).toMatch(/this turn/);
  });

  it("puts the played cards back into the lay-down being built, grouped as played", async () => {
    const { socket, sent } = fakeSocket([{ ok: true, data: undefined }]);
    mount(socket, played());
    fireEvent.click(screen.getByRole("button", { name: "Take back melds" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ event: "submitAction", args: [{ type: "takeBack" }] });
    // The server's answer: the cards are back in hand, the meld gone.
    act(() =>
      useSession.getState().applyUpdate(
        update({
          view: { phase: "play", isDown: false, hand: [card("5", "spades"), ...kings, wild] },
          hints: { phase: "play", canDraw: false },
        }),
      ),
    );
    const panel = await screen.findByLabelText(/lay-down being built/i);
    for (const name of [
      "King of hearts",
      "King of spades",
      "King of clubs",
      "Two of hearts, wild",
    ]) {
      expect(within(panel).getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("is not offered with nothing played this turn", () => {
    mount(fakeSocket().socket, update({ view: { phase: "play" }, hints: { phase: "play" } }));
    expect(screen.queryByRole("button", { name: "Take back melds" })).toBeNull();
  });
});

describe("what just happened", () => {
  it("marks the card this player just drew, for the rest of the turn", () => {
    const drawn = card("Q", "diamonds");
    mount(
      fakeSocket().socket,
      update({
        view: { phase: "play", hand: [card("A", "spades"), drawn] },
        hints: { phase: "play", canDraw: false },
        lastMove: { seq: 4, seat: 0, kind: "draw", card: drawn },
      }),
    );
    expect(screen.getByText("NEW")).toBeInTheDocument();
    // The turn passes: the mark goes.
    act(() =>
      useSession
        .getState()
        .applyUpdate(update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } })),
    );
    expect(screen.queryByText("NEW")).toBeNull();
  });

  it("says the latest move under the piles, and keeps the last few beside the table", () => {
    mount(fakeSocket().socket, update({ lastMove: { seq: 1, seat: 1, kind: "draw" } }));
    const line = (): string => screen.getByLabelText("Latest move").textContent ?? "";
    expect(line()).toBe("ben drew a card");
    const seven = card("7", "hearts");
    const discard = update({
      view: { discard: [seven] },
      lastMove: { seq: 2, seat: 1, kind: "discard", card: seven },
    });
    act(() => useSession.getState().applyUpdate(discard));
    expect(line()).toBe("ben discarded the 7♥");
    // The same move again (every view repeats it) is listed once.
    act(() => useSession.getState().applyUpdate(discard));
    act(() =>
      useSession
        .getState()
        .applyUpdate(update({ lastMove: { seq: 3, seat: 0, kind: "takePile", count: 12 } })),
    );
    // The player's own move, as theirs.
    expect(line()).toBe("You took the pile (12 cards)");
    const moves = within(screen.getByRole("list", { name: "Latest moves" })).getAllByRole(
      "listitem",
    );
    expect(moves.map((m) => m.textContent)).toEqual([
      "ben drew a card",
      "ben discarded the 7♥",
      "You took the pile (12 cards)",
    ]);
  });
});

describe("sound", () => {
  /** An audio device that counts what it is asked to play. */
  function fakeAudio(): {
    oscillators: number;
    /** When each oscillator and each noise was started, on the audio clock. */
    starts: { kind: "tone" | "noise"; at: number }[];
    noises: number;
    silences: number;
    contexts: number;
    closed: number;
    resumes: number;
    refuseResume: boolean;
    made: { state: string; become: (state: AudioContextState | "interrupted") => void }[];
    restore: () => void;
  } {
    const counts = {
      oscillators: 0,
      starts: [] as { kind: "tone" | "noise"; at: number }[],
      noises: 0,
      silences: 0,
      contexts: 0,
      closed: 0,
      resumes: 0,
      refuseResume: false,
      made: [] as { state: string; become: (state: AudioContextState | "interrupted") => void }[],
    };
    const node = () => ({
      connect: (n: unknown) => n,
      gain: {
        value: 0,
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {},
      },
    });
    class FakeContext extends EventTarget {
      currentTime = 0;
      sampleRate = 8_000;
      destination = {};
      state: AudioContextState | "interrupted" = "suspended";
      constructor() {
        super();
        counts.contexts++;
        counts.made.push(this);
      }
      /** What the browser does to a page's audio: suspend it, or close it outright. */
      become(state: AudioContextState | "interrupted"): void {
        this.state = state;
        this.dispatchEvent(new Event("statechange"));
      }
      resume = () => {
        counts.resumes++;
        // A browser that will not let it run yet (no gesture, a call in progress)
        // leaves the promise unsettled.
        if (counts.refuseResume) return new Promise<void>(() => {});
        this.become("running");
        return Promise.resolve();
      };
      close = () => {
        counts.closed++;
        this.become("closed");
        return Promise.resolve();
      };
      createGain = node;
      createBiquadFilter = () => ({
        ...node(),
        type: "",
        frequency: { value: 0 },
        Q: { value: 0 },
      });
      createBuffer = (_: number, length: number) => ({
        length,
        getChannelData: () => new Float32Array(length),
      });
      createBufferSource = () => ({
        ...node(),
        buffer: null as { length: number } | null,
        start(at = 0) {
          if (this.buffer && this.buffer.length > 1) {
            counts.noises++;
            counts.starts.push({ kind: "noise", at });
          } else counts.silences++;
        },
      });
      createOscillator = () => {
        counts.oscillators++;
        return {
          ...node(),
          type: "",
          frequency: { value: 0 },
          start: (at = 0) => void counts.starts.push({ kind: "tone", at }),
          stop() {},
        };
      };
    }
    Object.defineProperty(window, "AudioContext", { configurable: true, value: FakeContext });
    return Object.assign(counts, {
      restore: () => delete (window as { AudioContext?: unknown }).AudioContext,
    });
  }

  afterEach(() => window.localStorage.removeItem("hf.muted"));

  it("dings when the turn comes round, once the player has touched the page", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
      fireEvent.pointerUp(window);
      expect(audio.silences).toBe(1);
      act(() => useSession.getState().applyUpdate(update()));
      // The ding: a bell's five partials, all struck at once, at once.
      expect(audio.oscillators).toBe(5);
      expect(new Set(audio.starts.map((s) => s.at))).toEqual(new Set([0.01]));
    } finally {
      audio.restore();
    }
  });

  it("dings a quarter of a second after the discard that hands this player the turn", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
      fireEvent.pointerUp(window);
      act(() =>
        useSession
          .getState()
          .applyUpdate(
            update({ lastMove: { seq: 4, seat: 1, kind: "discard", card: card("4", "clubs") } }),
          ),
      );
      const noise = audio.starts.filter((s) => s.kind === "noise");
      const tones = audio.starts.filter((s) => s.kind === "tone");
      expect(noise).toEqual([{ kind: "noise", at: 0.01 }]);
      expect(tones).toHaveLength(5);
      for (const t of tones) expect(t.at).toBeCloseTo(0.26, 6);
    } finally {
      audio.restore();
    }
  });

  /** Another player's discard: a move this player hears. */
  const theirDiscard = (seq: number) =>
    update({ lastMove: { seq, seat: 1, kind: "discard", card: card("4", "clubs") } });

  it("opens one audio context however many gestures unlock it, and keeps it for the next table", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      fireEvent.touchEnd(window);
      fireEvent.click(window);
      fireEvent.keyDown(window, { key: "a" });
      expect(audio.contexts).toBe(1);
      expect(audio.silences).toBe(1);
      // Leaving one table for the next must not throw the context away: the next
      // table would be silent until the player happened to tap it.
      cleanup();
      expect(audio.closed).toBe(0);
      mount(fakeSocket().socket);
      act(() => useSession.getState().applyUpdate(theirDiscard(3)));
      expect(audio.contexts).toBe(1);
      expect(audio.noises).toBe(1);
    } finally {
      audio.restore();
    }
  });

  it("is ready at once when the player has already used the page, as in the lobby", () => {
    const audio = fakeAudio();
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { hasBeenActive: true },
    });
    try {
      mount(fakeSocket().socket);
      // No tap on the table itself, and nothing to ask the player for.
      expect(audio.contexts).toBe(1);
      expect(screen.getByRole("button", { name: "Turn sound off" })).toBeInTheDocument();
      act(() => useSession.getState().applyUpdate(theirDiscard(3)));
      expect(audio.contexts).toBe(1);
      expect(audio.noises).toBe(1);
    } finally {
      delete (navigator as { userActivation?: unknown }).userActivation;
      audio.restore();
    }
  });

  it("counts a tap on a control that keeps its events to itself", () => {
    const audio = fakeAudio();
    const keep = (event: Event) => event.stopPropagation();
    document.body.addEventListener("pointerup", keep);
    try {
      mount(fakeSocket().socket);
      fireEvent.pointerUp(document.body);
      expect(audio.contexts).toBe(1);
    } finally {
      document.body.removeEventListener("pointerup", keep);
      audio.restore();
    }
  });

  it("comes back by itself when the browser suspends it, with no tap", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      fireEvent.pointerUp(window);
      // A laptop asleep, a phone call: the browser takes the audio away, and lets
      // it run again as soon as the page asks.
      act(() => audio.made[0]!.become("suspended"));
      expect(audio.made[0]!.state).toBe("running");
      act(() => useSession.getState().applyUpdate(theirDiscard(3)));
      expect(audio.noises).toBe(1);
    } finally {
      audio.restore();
    }
  });

  it("tries again when the tab comes back, and plays nothing into a suspended context", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      fireEvent.pointerUp(window);
      // While the tab is away the browser will not let it run.
      audio.refuseResume = true;
      act(() => audio.made[0]!.become("suspended"));
      act(() => useSession.getState().applyUpdate(theirDiscard(3)));
      expect(audio.noises).toBe(0);
      audio.refuseResume = false;
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(audio.made[0]!.state).toBe("running");
      act(() => useSession.getState().applyUpdate(theirDiscard(4)));
      expect(audio.noises).toBe(1);
    } finally {
      audio.restore();
    }
  });

  it("plays a sound that arrives while suspended once the context resumes", async () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      fireEvent.pointerUp(window);
      // Suspended without saying so, as a browser may leave it.
      audio.made[0]!.state = "suspended";
      await act(async () => useSession.getState().applyUpdate(theirDiscard(3)));
      expect(audio.made[0]!.state).toBe("running");
      expect(audio.noises).toBe(1);
    } finally {
      audio.restore();
    }
  });

  it("replaces a context the browser closed, on the next tap", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      fireEvent.pointerUp(window);
      act(() => audio.made[0]!.become("closed"));
      fireEvent.pointerUp(window);
      expect(audio.contexts).toBe(2);
      act(() => useSession.getState().applyUpdate(theirDiscard(3)));
      expect(audio.noises).toBe(1);
    } finally {
      audio.restore();
    }
  });

  it("replaces a context that a tap could not bring back", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      fireEvent.pointerUp(window);
      // Safari after a call: interrupted, and no tap gets it running again.
      audio.refuseResume = true;
      act(() => audio.made[0]!.become("interrupted"));
      fireEvent.pointerUp(window);
      act(() => vi.advanceTimersByTime(STUCK_MS));
      audio.refuseResume = false;
      fireEvent.pointerUp(window);
      expect(audio.contexts).toBe(2);
      expect(audio.closed).toBe(1);
      expect(audio.made[1]!.state).toBe("running");
    } finally {
      audio.restore();
      vi.useRealTimers();
    }
  });

  it("keeps a context that was given up on but then ran again by itself", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      fireEvent.pointerUp(window);
      audio.refuseResume = true;
      act(() => audio.made[0]!.become("interrupted"));
      fireEvent.pointerUp(window);
      act(() => vi.advanceTimersByTime(STUCK_MS));
      // The call ends and the browser lets it run, with no tap and no new context.
      act(() => audio.made[0]!.become("running"));
      fireEvent.pointerUp(window);
      expect(audio.contexts).toBe(1);
      expect(audio.closed).toBe(0);
    } finally {
      audio.restore();
      vi.useRealTimers();
    }
  });

  it("says when the browser is holding sound back, and a tap on it lets sound play rather than muting", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      const hint = screen.getByRole("button", { name: "Tap to let sound play" });
      fireEvent.click(hint);
      expect(screen.getByRole("button", { name: "Turn sound off" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(window.localStorage.getItem("hf.muted")).toBeNull();
      act(() => audio.made[0]!.become("suspended"));
      // Back by itself, so no hint is left behind.
      expect(screen.getByRole("button", { name: "Turn sound off" })).toBeInTheDocument();
    } finally {
      audio.restore();
    }
  });

  it("gives no hint where there is no Web Audio to hold back", () => {
    mount(fakeSocket().socket);
    expect(screen.getByRole("button", { name: "Turn sound off" })).toBeInTheDocument();
  });

  it("plays one sound for a pile pickup, and a phrase at the end of a round and the match", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket);
      fireEvent.pointerUp(window);
      act(() =>
        useSession
          .getState()
          .applyUpdate(update({ lastMove: { seq: 3, seat: 1, kind: "takePile", count: 4 } })),
      );
      // One sound for the whole pile, not one per card. (Here the synthesized
      // stand-in, since there is no recording to fetch in a test.)
      expect(audio.noises).toBe(1);
      act(() =>
        useSession.setState({ result: scored([[0, 10]], 0, { matchOver: false, roundNumber: 1 }) }),
      );
      expect(audio.oscillators).toBe(3);
      // Clearing the result reopens this player's turn, which dings.
      act(() => useSession.setState({ result: null }));
      expect(audio.oscillators).toBe(3 + 5);
      act(() => useSession.setState({ result: scored([[0, 10]], 0, { matchOver: true }) }));
      expect(audio.oscillators).toBe(3 + 5 + 5);
    } finally {
      audio.restore();
    }
  });

  it("makes one sound per reaction: an emote's own, a phrase's blip, two emotes at most at once", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
      fireEvent.pointerUp(window);
      const before = audio.oscillators;
      const react = (seq: number, seat: number, id: ReactionId): void =>
        act(() => useSession.getState().applyReaction({ seq, seat, id }));
      // No recordings in jsdom, so an emote's sound is the blip standing in: two notes.
      react(1, 1, "laugh");
      expect(audio.oscillators).toBe(before + 2);
      // My own emote sounds too; my own phrase does not.
      react(2, 0, "party");
      expect(audio.oscillators).toBe(before + 4);
      react(3, 0, "nice");
      expect(audio.oscillators).toBe(before + 4);
      // A third emote while two still play is shown but not heard.
      react(4, 1, "cry");
      expect(screen.getByRole("status", { name: "ben: Crying" })).toBeInTheDocument();
      expect(audio.oscillators).toBe(before + 4);
      // Another player's phrase blips whatever the emotes are doing.
      react(5, 1, "bruh");
      expect(audio.oscillators).toBe(before + 6);
      // Muted, another player's reactions are neither shown nor heard; mine are.
      fireEvent.click(screen.getByRole("button", { name: "React" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Mute other players' reactions" }));
      react(6, 1, "wow-phrase");
      expect(screen.queryByRole("status", { name: "ben: Wow!" })).toBeNull();
      expect(audio.oscillators).toBe(before + 6);
    } finally {
      audio.restore();
      window.localStorage.removeItem("hf.muteReactions");
    }
  });

  it("blips for another player's chat, never for my own, and not once chat is muted", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
      fireEvent.pointerUp(window);
      const before = audio.oscillators;
      const say = (seq: number, seat: number): void =>
        act(() =>
          useSession.getState().applyChat({
            seq,
            seat,
            name: seat === 0 ? "ana" : "ben",
            text: "hi",
            at: seq,
          }),
        );
      say(1, 1);
      // The reaction blip: two quick notes.
      expect(audio.oscillators).toBe(before + 2);
      say(2, 0);
      expect(audio.oscillators).toBe(before + 2);
      fireEvent.click(screen.getByRole("tab", { name: "Chat, 1 unread" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Mute chat" }));
      say(3, 1);
      expect(audio.oscillators).toBe(before + 2);
    } finally {
      audio.restore();
      window.localStorage.removeItem("hf.muteChat");
      window.localStorage.removeItem("hf.sideTab");
    }
  });

  it("stays silent when muted, and remembers the choice", () => {
    const audio = fakeAudio();
    try {
      mount(fakeSocket().socket, update({ hints: { seatToAct: 1 }, view: { currentSeat: 1 } }));
      fireEvent.touchEnd(window);
      const toggle = screen.getByRole("button", { name: "Turn sound off" });
      fireEvent.click(toggle);
      expect(screen.getByRole("button", { name: "Turn sound on" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(window.localStorage.getItem("hf.muted")).toBe("1");
      act(() =>
        useSession
          .getState()
          .applyUpdate(
            update({ lastMove: { seq: 3, seat: 1, kind: "discard", card: card("4", "clubs") } }),
          ),
      );
      expect(audio.oscillators + audio.noises).toBe(0);
    } finally {
      audio.restore();
    }
  });
});

describe("Grabby Pants", () => {
  /** A speech engine that remembers what it was asked to say. */
  function fakeSpeech(options: { voices?: { name: string }[]; events?: boolean } = {}): {
    said: string[];
    voices: (string | undefined)[];
    cancels: () => number;
    loadVoices: (names: string[]) => void;
    restore: () => void;
  } {
    const said: string[] = [];
    const voices: (string | undefined)[] = [];
    let cancelled = 0;
    let available = options.voices ?? [];
    const listeners = new Set<() => void>();
    class Utterance {
      pitch = 1;
      rate = 1;
      voice: { name: string } | null = null;
      constructor(readonly text: string) {}
    }
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: Utterance,
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: (u: Utterance) => {
          said.push(u.text);
          voices.push(u.voice?.name);
        },
        cancel: () => void cancelled++,
        getVoices: () => available,
        ...(options.events && {
          addEventListener: (_: string, fn: () => void) => listeners.add(fn),
          removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
        }),
      },
    });
    return {
      said,
      voices,
      cancels: () => cancelled,
      loadVoices: (names) => {
        available = names.map((name) => ({ name }));
        for (const fn of [...listeners]) fn();
      },
      restore: () => {
        delete (window as { speechSynthesis?: unknown }).speechSynthesis;
        delete (window as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
      },
    };
  }

  afterEach(() => window.localStorage.removeItem("hf.muted"));

  it("announces a new holder to everyone, in a deep voice, and renames them at the table", () => {
    const speech = fakeSpeech();
    try {
      mount(fakeSocket().socket);
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 1, streak: 3 } })));
      expect(screen.getByRole("status", { name: "Grabby Pants" })).toHaveTextContent(
        "ben is Grabby Pants",
      );
      expect(speech.said).toEqual(["Grabby Pants"]);
      // Renamed wherever the table shows the name, with the grabbing hand beside it.
      const seat = screen.getByLabelText(/^Grabby Pants, 11 in hand/);
      expect(seat.querySelector("svg path[fill='#2f5da8']")).not.toBeNull();
    } finally {
      speech.restore();
    }
  });

  it("can be clicked away once it has popped in, which stops the voice", () => {
    vi.useFakeTimers();
    const speech = fakeSpeech();
    try {
      mount(fakeSocket().socket);
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 1, streak: 3 } })));
      const panel = screen.getByRole("status", { name: "Grabby Pants" });
      const overlay = panel.parentElement!;
      // Through its entrance it lets clicks through to the table and ignores them.
      expect(overlay).toHaveClass("pointer-events-none");
      act(() => vi.advanceTimersByTime(799));
      fireEvent.click(overlay);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.getByRole("status", { name: "Grabby Pants" })).toBeInTheDocument();
      // 800ms, pinned: the pop and the settle, then a tap anywhere puts it away.
      expect(CELEBRATION_DISMISS_AFTER_MS).toBe(800);
      act(() => vi.advanceTimersByTime(1));
      expect(overlay).not.toHaveClass("pointer-events-none");
      const before = speech.cancels();
      fireEvent.click(overlay);
      expect(screen.queryByRole("status", { name: "Grabby Pants" })).toBeNull();
      expect(speech.cancels()).toBe(before + 1);
      // Its timer went with it: the next holder's announcement gets its own full time.
      act(() => vi.advanceTimersByTime(1_000));
      act(() =>
        useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 0, streak: 3, from: 1 } })),
      );
      act(() => vi.advanceTimersByTime(GRABBY_MS - 1));
      expect(screen.getByRole("status", { name: "Grabby Pants" })).toHaveTextContent(
        "ana takes Grabby Pants from ben",
      );
      // And Escape does the same as a click.
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("status", { name: "Grabby Pants" })).toBeNull();
    } finally {
      speech.restore();
      vi.useRealTimers();
    }
  });

  it("picks a male voice, never a female one whose name contains 'male'", () => {
    const speech = fakeSpeech({
      voices: [{ name: "Google UK English Female" }, { name: "Google UK English Male" }],
    });
    try {
      mount(fakeSocket().socket);
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 1, streak: 3 } })));
      expect(speech.voices).toEqual(["Google UK English Male"]);
    } finally {
      speech.restore();
    }
  });

  it("waits for the device's voices to load before speaking", () => {
    const speech = fakeSpeech({ events: true });
    try {
      mount(fakeSocket().socket);
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 1, streak: 3 } })));
      expect(speech.said).toEqual([]);
      speech.loadVoices(["Samantha", "Daniel"]);
      expect(speech.voices).toEqual(["Daniel"]);
      speech.loadVoices(["Daniel"]);
      expect(speech.said).toEqual(["Grabby Pants"]);
    } finally {
      speech.restore();
    }
  });

  it("speaks with the default voice when none ever load", () => {
    vi.useFakeTimers();
    const speech = fakeSpeech({ events: true });
    try {
      mount(fakeSocket().socket);
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 1, streak: 3 } })));
      expect(speech.said).toEqual([]);
      act(() => vi.advanceTimersByTime(1_000));
      expect(speech.said).toEqual(["Grabby Pants"]);
      expect(speech.voices).toEqual([undefined]);
      speech.loadVoices(["Daniel"]);
      expect(speech.said).toEqual(["Grabby Pants"]);
    } finally {
      speech.restore();
      vi.useRealTimers();
    }
  });

  it("badges the player's own hand when they hold the title", () => {
    const speech = fakeSpeech();
    try {
      mount(fakeSocket().socket);
      expect(screen.getByRole("region", { name: "Your hand" })).toBeInTheDocument();
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 0, streak: 3 } })));
      const hand = screen.getByRole("region", { name: "Your hand (Grabby Pants)" });
      const heading = within(hand).getByRole("heading");
      // The title and its icon, the real name after it, as another player's box says it.
      expect(heading.textContent).toMatch(/^Grabby Pants \(ana\) · hand · \d+ cards/);
      expect(heading.querySelector("svg path[fill='#2f5da8']")).not.toBeNull();
      // Renamed but not re-faced: still the face drawn from ana's own name.
      expect(heading.querySelector("[data-avatar]")).toHaveAttribute(
        "data-avatar",
        Object.values(defaultAvatar("ana")).join(" "),
      );
    } finally {
      speech.restore();
    }
  });

  it("says who took it from whom", () => {
    const speech = fakeSpeech();
    try {
      mount(fakeSocket().socket, update({ room: { grabbyPants: { seat: 1, streak: 3 } } }));
      // Already held when the page opened: old news, nothing announced.
      expect(screen.queryByRole("status", { name: "Grabby Pants" })).toBeNull();
      act(() =>
        useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 0, streak: 4, from: 1 } })),
      );
      expect(screen.getByRole("status", { name: "Grabby Pants" })).toHaveTextContent(
        "ana takes Grabby Pants from ben",
      );
    } finally {
      speech.restore();
    }
  });

  it("keeps quiet about the holder going further, and says nothing aloud when muted", () => {
    const speech = fakeSpeech();
    try {
      window.localStorage.setItem("hf.muted", "1");
      mount(fakeSocket().socket, update({ room: { grabbyPants: { seat: 1, streak: 3 } } }));
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 1, streak: 4 } })));
      expect(screen.queryByRole("status", { name: "Grabby Pants" })).toBeNull();
      act(() =>
        useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 0, streak: 5, from: 1 } })),
      );
      expect(screen.getByRole("status", { name: "Grabby Pants" })).toBeInTheDocument();
      expect(speech.said).toEqual([]);
    } finally {
      speech.restore();
    }
  });

  it("says nothing when the title lapses at a new round, and announces it earned again", () => {
    const speech = fakeSpeech();
    try {
      mount(fakeSocket().socket, update({ room: { grabbyPants: { seat: 1, streak: 3 } } }));
      // The next round is dealt: nobody holds it. That is not news.
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: null })));
      expect(screen.queryByRole("status", { name: "Grabby Pants" })).toBeNull();
      expect(screen.queryByLabelText(/^Grabby Pants, /)).toBeNull();
      expect(speech.said).toEqual([]);
      // Ben earns it afresh: the same player, but a new earning, so it is announced.
      act(() => useSession.getState().applyRoom(roomInfo({ grabbyPants: { seat: 1, streak: 3 } })));
      expect(screen.getByRole("status", { name: "Grabby Pants" })).toHaveTextContent(
        "ben is Grabby Pants",
      );
      expect(speech.said).toEqual(["Grabby Pants"]);
    } finally {
      speech.restore();
    }
  });
});

describe("the Marva Rule", () => {
  const marva = { seq: 9, seat: 1, kind: "meld" as const, count: 4, marva: true as const };

  it("is celebrated on every screen when a lay-down arrives that the rule got down", () => {
    mount(fakeSocket().socket, update({ lastMove: { seq: 8, seat: 1, kind: "draw" } }));
    expect(screen.queryByRole("status", { name: "Marva Rule" })).toBeNull();
    act(() => useSession.getState().applyUpdate(update({ lastMove: marva })));
    expect(screen.getByRole("status", { name: "Marva Rule" })).toHaveTextContent(
      "ben got down with the Marva Rule",
    );
  });

  it("is not celebrated again on reload, for the move the table was already showing", () => {
    mount(fakeSocket().socket, update({ lastMove: marva }));
    expect(screen.queryByRole("status", { name: "Marva Rule" })).toBeNull();
  });

  it("is not set off by an ordinary lay-down", () => {
    mount(fakeSocket().socket, update({ lastMove: { seq: 8, seat: 1, kind: "draw" } }));
    act(() =>
      useSession.getState().applyUpdate(update({ lastMove: { ...marva, marva: undefined } })),
    );
    expect(screen.queryByRole("status", { name: "Marva Rule" })).toBeNull();
  });
});

/** A face ben chose, so his is told apart from one drawn from his name. */
const BEN = {
  faceShape: "square",
  skin: "cocoa",
  nose: "button",
  eyes: "open",
  eyeColor: "brown",
  brows: "thick",
  glasses: "shades",
  mouth: "smile",
  hair: "crop",
  hairColor: "black",
  facialHair: "beard",
  headwear: "cap",
  outfit: "hoodie",
  outfitColor: "navy",
  background: "teal",
} as const;
const BEN_FACE = Object.values(BEN).join(" ");

describe("pictures at the table", () => {
  const faceIn = (el: Element): string | null =>
    el.querySelector("[data-avatar]")?.getAttribute("data-avatar") ?? null;
  afterEach(() => delete (window as { matchMedia?: unknown }).matchMedia);

  it("shows each other player's face in their seat, and in their reactions", () => {
    mount(
      fakeSocket().socket,
      update({
        room: roomInfo({
          players: [
            { seat: 0, name: "ana", connected: true },
            { seat: 1, name: "ben", connected: true, avatar: BEN },
          ],
        }),
      }),
    );
    const seat = screen.getByLabelText(/^ben, /);
    expect(faceIn(seat)).toBe(BEN_FACE);
    act(() => useSession.getState().applyReaction({ seq: 1, seat: 1, id: "nice" }));
    const bubble = within(seat).getByRole("status", { name: "ben: Nice!" });
    expect(faceIn(bubble)).toBe(BEN_FACE);
    // My own reaction, by my hand, carries the face my name gives me.
    act(() => useSession.getState().applyReaction({ seq: 2, seat: 0, id: "oops" }));
    expect(faceIn(screen.getByRole("status", { name: "ana: Oops" }))).toBe(
      Object.values(defaultAvatar("ana")).join(" "),
    );
  });

  it("keeps a player's own face when Grabby Pants renames them", () => {
    mount(fakeSocket().socket, update({ room: roomInfo({ grabbyPants: { seat: 1, streak: 3 } }) }));
    const seat = screen.getByLabelText(/^Grabby Pants, /);
    // Drawn from "ben", the real name, not from the title.
    expect(faceIn(seat)).toBe(Object.values(defaultAvatar("ben")).join(" "));
  });

  it("shows faces on the phone's strip of players too", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === PHONE_QUERY,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    mount(
      fakeSocket().socket,
      update({
        room: roomInfo({
          players: [
            { seat: 0, name: "ana", connected: true },
            { seat: 1, name: "ben", connected: true, avatar: BEN },
          ],
        }),
      }),
    );
    const chip = screen.getByRole("button", { name: /^ben/ });
    expect(faceIn(chip)).toBe(BEN_FACE);
  });
});

describe("quick reactions", () => {
  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.removeItem("hf.muteReactions");
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  const heard = (seq: number, seat: number, id: ReactionId): void =>
    act(() => useSession.getState().applyReaction({ seq, seat, id }));

  it("sends a reaction by its id from the picker, then rests a moment", () => {
    vi.useFakeTimers();
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    const picker = screen.getByRole("group", { name: "Reactions" });
    fireEvent.click(within(picker).getByRole("button", { name: "Nice!" }));
    expect(sent).toContainEqual({ event: "react", args: [{ id: "nice" }] });
    // The picker closes, and the button rests so a burst cannot hit the server's limit.
    expect(screen.queryByRole("group", { name: "Reactions" })).toBeNull();
    expect(screen.getByRole("button", { name: "React" })).toBeDisabled();
    act(() => vi.advanceTimersByTime(REACTION_COOLDOWN_MS));
    expect(screen.getByRole("button", { name: "React" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    fireEvent.click(screen.getByRole("button", { name: "Thumbs up" }));
    expect(sent).toContainEqual({ event: "react", args: [{ id: "thumbs-up" }] });
  });

  it("shows another player's reaction by their seat for a few seconds", () => {
    vi.useFakeTimers();
    mount(fakeSocket().socket);
    heard(1, 1, "hurry");
    const seat = screen.getByLabelText(/^ben, /);
    expect(within(seat).getByRole("status", { name: "ben: Hurry up!" })).toHaveTextContent(
      "Hurry up!",
    );
    // Five seconds, so someone who glanced away can still read it. Pinned as a
    // literal: the symbolic advances below would move with the constant.
    expect(REACTION_SHOW_MS).toBe(5_000);
    // And the bubble's fade runs that long too: the CSS animation used to be fixed at
    // three seconds, leaving it invisible for the last two.
    expect(
      within(seat)
        .getByRole("status", { name: "ben: Hurry up!" })
        .style.getPropertyValue("--reaction-ms"),
    ).toBe("5000ms");
    act(() => vi.advanceTimersByTime(REACTION_SHOW_MS - 100));
    expect(screen.getByRole("status", { name: "ben: Hurry up!" })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByRole("status", { name: "ben: Hurry up!" })).toBeNull();
  });

  it("offers the twelve emotes, drawn on my own face, with the phrases beside them", () => {
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    const picker = screen.getByRole("group", { name: "Reactions" });
    const emotes = within(picker).getByRole("group", { name: "Emotes" });
    const names = (group: HTMLElement) =>
      within(group)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names(emotes)).toEqual([
      "Laughing",
      "Crying",
      "Angry",
      "Thumbs up",
      "Wow",
      "Cheering",
      "Chattering",
      "Smug",
      "Kiss",
      "Nose pick",
      "Shrug",
      "Yell",
    ]);
    // Each is the viewer's own face (ana's, drawn from her name), with no emoji.
    for (const button of within(emotes).getAllByRole("button")) {
      expect(button.querySelector("[data-avatar]")!.getAttribute("data-avatar")).toBe(
        Object.values(defaultAvatar("ana")).join(" "),
      );
      expect(button.textContent).toBe("");
      // Still pictures: nothing in the picker moves.
      const face = button.querySelector("svg[data-emote]")!;
      expect(face.hasAttribute("data-still")).toBe(true);
      expect(face.querySelector("[class*='emote-m'], [class*='emote-p']")).toBeNull();
    }
    const phrases = within(picker).getByRole("group", { name: "Phrases" });
    expect(names(phrases)).toEqual([
      "Good game",
      "Well played",
      "Thanks!",
      "Oops",
      "Nice!",
      "Hurry up!",
      "Grabby!",
      "I hate you!",
      "Hewf!",
      "Wow!",
      "Bruh",
      "Marva!",
      "You stink!",
      "Crud",
    ]);
    // What the picker no longer offers is still a reaction, but not in it.
    expect(within(picker).queryByRole("button", { name: "Good luck" })).toBeNull();
    expect(within(picker).queryByRole("button", { name: "On fire" })).toBeNull();
    fireEvent.click(within(emotes).getByRole("button", { name: "Chattering" }));
    expect(sent).toContainEqual({ event: "react", args: [{ id: "grimace" }] });
  });

  it("sends a new emote picked from the picker, and plays it on my own face when it comes back", () => {
    vi.useFakeTimers();
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    const emotes = within(screen.getByRole("group", { name: "Reactions" })).getByRole("group", {
      name: "Emotes",
    });
    fireEvent.click(within(emotes).getByRole("button", { name: "Yell" }));
    expect(sent).toContainEqual({ event: "react", args: [{ id: "yell" }] });
    heard(1, 0, "yell");
    const drawn = document.body.querySelector('svg[data-emote="yell"]:not([data-still])')!;
    expect(drawn.getAttribute("data-avatar")).toBe(Object.values(defaultAvatar("ana")).join(" "));
    // The face swells and shakes, and both hands claw.
    expect(drawn.querySelector(".emote-m.emote-m-yell")).not.toBeNull();
    expect(drawn.querySelectorAll(".emote-p-yellgrasp")).toHaveLength(2);
    act(() => vi.advanceTimersByTime(EMOTE_SHOW_MS));
    expect(document.body.querySelector('svg[data-emote="yell"]:not([data-still])')).toBeNull();
  });

  it('offers "I hate you!" among the phrases, on the id it always had', () => {
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    const picker = screen.getByRole("group", { name: "Phrases" });
    fireEvent.click(within(picker).getByRole("button", { name: "I hate you!" }));
    expect(sent).toContainEqual({ event: "react", args: [{ id: "i-hate-you" }] });
    heard(1, 1, "i-hate-you");
    expect(screen.getByRole("status", { name: "ben: I hate you!" })).toHaveTextContent(
      "I hate you!",
    );
  });

  it("shows another player's emote as their own face, large, then takes it away", () => {
    vi.useFakeTimers();
    mount(
      fakeSocket().socket,
      update({
        room: roomInfo({
          players: [
            { seat: 0, name: "ana", connected: true },
            { seat: 1, name: "ben", connected: true, avatar: BEN },
          ],
        }),
      }),
    );
    heard(1, 1, "laugh");
    const seat = screen.getByLabelText(/^ben, /);
    // Found with the seat it belongs to...
    expect(within(seat).getByRole("status", { name: "ben: Laughing" })).toBeInTheDocument();
    // ...and drawn over the page, so the seat cannot clip it: ben's face, laughing.
    const drawn = document.body.querySelector('svg[data-emote="laugh"]')!;
    expect(seat.contains(drawn)).toBe(false);
    expect(drawn.getAttribute("data-avatar")).toBe(BEN_FACE);
    expect(drawn.closest(".emote-pop")!.getAttribute("style")).toContain("--emote-ms: 3000ms");
    // Three seconds: a big face covers what is under it. Pinned as a literal.
    expect(EMOTE_SHOW_MS).toBe(3_000);
    act(() => vi.advanceTimersByTime(EMOTE_SHOW_MS - 100));
    expect(screen.getByRole("status", { name: "ben: Laughing" })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByRole("status", { name: "ben: Laughing" })).toBeNull();
    expect(document.body.querySelector("svg[data-emote]")).toBeNull();
  });

  it("still shows an emoji an older page sends, which the picker no longer offers", () => {
    mount(fakeSocket().socket);
    heard(1, 1, "fire");
    expect(screen.getByRole("status", { name: "ben: On fire" })).toHaveTextContent("🔥");
    expect(document.body.querySelector("svg[data-emote]")).toBeNull();
  });

  it("ignores a reaction this page does not know, as a tab loaded before a deploy hears one", () => {
    mount(fakeSocket().socket);
    // Sent by a newer server: an id added after this page loaded.
    heard(1, 1, "brand-new" as ReactionId);
    expect(useSession.getState().reactions).toEqual([]);
    expect(screen.getByRole("button", { name: "React" })).toBeInTheDocument();
    // The table goes on, and the next one it does know shows as usual.
    heard(2, 1, "gg");
    expect(screen.getByRole("status", { name: "ben: GG" })).toBeInTheDocument();
  });

  it("draws nothing for a reaction it cannot name", () => {
    const { container } = render(
      <ReactionBubble reaction={{ seq: 1, seat: 1, id: "brand-new" as ReactionId }} name="ben" />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows my own reaction by my hand, and the latest one only", () => {
    mount(fakeSocket().socket);
    heard(1, 0, "laugh");
    heard(2, 0, "oops");
    expect(screen.getByRole("status", { name: "ana: Oops" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "ana: Laughing" })).toBeNull();
  });

  it("does not replay reactions that were already heard before the table opened", () => {
    useSession.getState().applyReaction({ seq: 1, seat: 1, id: "nice" });
    mount(fakeSocket().socket);
    expect(screen.queryByRole("status", { name: "ben: Nice!" })).toBeNull();
  });

  it("can mute other players' reactions on this device, though not my own", () => {
    mount(fakeSocket().socket);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Mute other players' reactions" }));
    expect(window.localStorage.getItem("hf.muteReactions")).toBe("1");
    heard(1, 1, "nice");
    heard(2, 0, "party");
    expect(screen.queryByRole("status", { name: "ben: Nice!" })).toBeNull();
    expect(screen.getByRole("status", { name: "ana: Cheering" })).toBeInTheDocument();
  });

  it("opens its menu towards whichever side of the button has room", () => {
    mount(fakeSocket().socket);
    const button = screen.getByRole("button", { name: "React" });
    const at = (left: number) =>
      vi.spyOn(button, "getBoundingClientRect").mockReturnValue({ left } as DOMRect);
    at(10);
    fireEvent.click(button);
    expect(screen.getByRole("group", { name: "Reactions" }).className).toContain("left-0");
    fireEvent.click(button);
    at(window.innerWidth - 40);
    fireEvent.click(button);
    expect(screen.getByRole("group", { name: "Reactions" }).className).toContain("right-0");
  });

  it("opens as a sheet over the table on a phone", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === PHONE_QUERY,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    const picker = screen.getByRole("group", { name: "Reactions" });
    // Portalled to the page, so the scrolling table cannot clip it, and capped
    // with its own scroll, so a short screen scrolls the list rather than cutting it.
    expect(picker.closest("main")).toBeNull();
    expect(picker.className).toMatch(/max-h-\[70dvh\]/);
    expect(picker.className).toMatch(/overflow-y-auto/);
    fireEvent.click(within(picker).getByRole("button", { name: "Good game" }));
    expect(sent).toContainEqual({ event: "react", args: [{ id: "good-game" }] });
  });
});

describe("chat at the table", () => {
  afterEach(() => {
    vi.useRealTimers();
    for (const key of ["hf.muteChat", "hf.sideTab", "hf.hideScores"])
      window.localStorage.removeItem(key);
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  const message = (seq: number, seat: number, text: string): ChatMessage => ({
    seq,
    seat,
    name: seat === 0 ? "ana" : "ben",
    text,
    at: seq,
  });
  const said = (seq: number, seat: number, text: string): void =>
    act(() => useSession.getState().applyChat(message(seq, seat, text)));
  const chatTab = (name: string | RegExp = /^Chat/) => screen.getByRole("tab", { name });
  const messages = () => screen.getByRole("list", { name: "Messages" });
  const box = () => screen.getByRole("textbox", { name: "Message" });
  /** Type a line and press Enter, as a player does, and let the ack settle. */
  async function sendLine(text: string): Promise<void> {
    fireEvent.change(box(), { target: { value: text } });
    fireEvent.submit(box().closest("form")!);
    await act(async () => {});
  }
  function onPhone(): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === PHONE_QUERY,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
  }

  it("puts Scores and Chat side by side beside the table, Scores first", () => {
    mount(fakeSocket().socket);
    expect(screen.getByRole("tab", { name: "Scores" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Scores so far");
    fireEvent.click(chatTab());
    expect(chatTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toContainElement(messages());
    expect(messages()).toHaveTextContent("Nothing said yet. Say hello.");
    // Kept on this device.
    expect(window.localStorage.getItem("hf.sideTab")).toBe("chat");
  });

  it("sends a line on Enter, empties the box, and shows it once the table hears it", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.click(chatTab());
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await sendLine("  good luck  ");
    expect(sent).toContainEqual({ event: "chat", args: [{ text: "good luck" }] });
    expect(box()).toHaveValue("");
    // Nothing is shown until the server says it was said.
    expect(within(messages()).queryByText("good luck")).toBeNull();
    said(10, 0, "good luck");
    expect(within(messages()).getByText("good luck")).toBeInTheDocument();
    expect(within(messages()).getByText("You")).toBeInTheDocument();
    // My own line is no news to me, and I see it here rather than in a bubble.
    expect(chatTab()).toHaveAccessibleName("Chat");
    expect(screen.queryByRole("status", { name: "ana: good luck" })).toBeNull();
  });

  it("counts another player's messages as unread until the Chat tab is open", () => {
    mount(fakeSocket().socket);
    said(1, 1, "hello");
    said(2, 1, "anyone?");
    expect(chatTab()).toHaveAccessibleName("Chat, 2 unread");
    expect(chatTab()).toHaveTextContent("2");
    fireEvent.click(chatTab());
    expect(chatTab()).toHaveAccessibleName("Chat");
    expect(within(messages()).getByText("anyone?")).toBeInTheDocument();
    // Read while it is open, too.
    said(3, 1, "there you are");
    expect(chatTab()).toHaveAccessibleName("Chat");
    fireEvent.click(screen.getByRole("tab", { name: "Scores" }));
    said(4, 1, "your turn");
    expect(chatTab()).toHaveAccessibleName("Chat, 1 unread");
  });

  it("shows another player's message by their seat for a few seconds", () => {
    vi.useFakeTimers();
    mount(fakeSocket().socket);
    said(1, 1, "nice one");
    const seat = screen.getByLabelText(/^ben, /);
    expect(within(seat).getByRole("status", { name: "ben: nice one" })).toHaveTextContent(
      "nice one",
    );
    act(() => vi.advanceTimersByTime(REACTION_SHOW_MS));
    expect(screen.queryByRole("status", { name: "ben: nice one" })).toBeNull();
  });

  it("shows whichever came last by a seat, a reaction or a line of chat", () => {
    mount(fakeSocket().socket);
    said(1, 1, "watch this");
    act(() => useSession.getState().applyReaction({ seq: 1, seat: 1, id: "party" }));
    expect(screen.getByRole("status", { name: "ben: Cheering" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "ben: watch this" })).toBeNull();
    said(2, 1, "told you");
    expect(screen.getByRole("status", { name: "ben: told you" })).toBeInTheDocument();
  });

  it("neither pops up nor counts what was said before this page heard the table", () => {
    useSession.getState().applyChat(message(1, 1, "said before"));
    mount(fakeSocket().socket);
    // The history arrives after the table is up, as it does on a reload.
    act(() =>
      useSession.getState().applyChatBacklog([message(1, 1, "said before"), message(2, 1, "and")]),
    );
    expect(chatTab()).toHaveAccessibleName("Chat");
    expect(screen.queryByRole("status", { name: /^ben: / })).toBeNull();
    fireEvent.click(chatTab());
    expect(within(messages()).getByText("said before")).toBeInTheDocument();
    expect(within(messages()).getByText("and")).toBeInTheDocument();
  });

  it("shows a refusal beside the box and keeps the text, until it is edited", async () => {
    const { socket } = fakeSocket([
      { ok: false, error: "a message can be at most 200 characters" },
      { ok: false, error: "too many messages; wait a moment" },
    ]);
    mount(socket);
    fireEvent.click(chatTab());
    const long = "a".repeat(201);
    await sendLine(long);
    expect(screen.getByRole("alert")).toHaveTextContent("A message can be at most 200 characters.");
    expect(box()).toHaveValue(long);
    expect(box()).toHaveAttribute("aria-invalid", "true");
    // Over the limit the count says so, before and after sending.
    expect(screen.getByText("201 of 200")).toBeInTheDocument();
    fireEvent.change(box(), { target: { value: "short" } });
    expect(screen.queryByRole("alert")).toBeNull();
    await sendLine("again");
    expect(screen.getByRole("alert")).toHaveTextContent("Too many messages; wait a moment.");
    // Never the table's own notice.
    expect(useSession.getState().notice).toBeNull();
  });

  it("counts characters only near the limit", () => {
    mount(fakeSocket().socket);
    fireEvent.click(chatTab());
    fireEvent.change(box(), { target: { value: "a".repeat(180) } });
    expect(screen.queryByText(/ of 200$/)).toBeNull();
    fireEvent.change(box(), { target: { value: "a".repeat(181) } });
    expect(screen.getByText("181 of 200")).toBeInTheDocument();
  });

  it("draws a message as the text it is: no markup, no links", () => {
    mount(fakeSocket().socket);
    fireEvent.click(chatTab());
    said(1, 1, "<b>hi</b> see https://example.com");
    expect(within(messages()).getByText("<b>hi</b> see https://example.com")).toBeInTheDocument();
    expect(within(messages()).queryByRole("link")).toBeNull();
    expect(messages().querySelector("b")).toBeNull();
  });

  it("can mute chat on this device: others' messages, bubbles and count go, never my own", () => {
    mount(fakeSocket().socket);
    fireEvent.click(chatTab());
    said(1, 1, "hello");
    fireEvent.click(screen.getByRole("checkbox", { name: "Mute chat" }));
    expect(window.localStorage.getItem("hf.muteChat")).toBe("1");
    expect(within(messages()).queryByText("hello")).toBeNull();
    expect(messages()).toHaveTextContent("Other players' messages are hidden on this device.");
    said(2, 0, "mine");
    expect(within(messages()).getByText("mine")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Scores" }));
    said(3, 1, "still here?");
    expect(chatTab()).toHaveAccessibleName("Chat");
    expect(screen.queryByRole("status", { name: "ben: still here?" })).toBeNull();
  });

  it("remembers the mute on this device", () => {
    window.localStorage.setItem("hf.muteChat", "1");
    mount(fakeSocket().socket);
    said(1, 1, "hello");
    expect(chatTab()).toHaveAccessibleName("Chat");
  });

  it("badges the rail while the panel is put away, and the badge opens the chat", () => {
    window.localStorage.setItem("hf.hideScores", "1");
    mount(fakeSocket().socket);
    expect(screen.queryByRole("button", { name: /^Show chat/ })).toBeNull();
    said(1, 1, "psst");
    fireEvent.click(screen.getByRole("button", { name: "Show chat, 1 unread" }));
    expect(screen.getByRole("button", { name: "Hide scores and moves" })).toBeInTheDocument();
    expect(chatTab()).toHaveAttribute("aria-selected", "true");
    expect(within(messages()).getByText("psst")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Show chat/ })).toBeNull();
  });

  it("counts as unread while the panel is put away, even with the Chat tab chosen", () => {
    window.localStorage.setItem("hf.sideTab", "chat");
    window.localStorage.setItem("hf.hideScores", "1");
    mount(fakeSocket().socket);
    said(1, 1, "are you there?");
    expect(screen.getByRole("button", { name: "Show chat, 1 unread" })).toBeInTheDocument();
  });

  it("says 9+ past nine unread, as the count a glance needs", () => {
    mount(fakeSocket().socket);
    for (let seq = 1; seq <= 10; seq++) said(seq, 1, `line ${seq}`);
    expect(chatTab()).toHaveAccessibleName("Chat, 10 unread");
    expect(chatTab()).toHaveTextContent("Chat9+");
  });

  it("is not offered where everyone else is a computer", () => {
    mount(
      fakeSocket().socket,
      update({
        room: {
          players: [
            { seat: 0, name: "ana", connected: true },
            { seat: 1, name: "Robo Rita", connected: true, bot: true },
          ],
        },
      }),
    );
    expect(screen.queryByRole("tab", { name: /^Chat/ })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Scores and moves" })).toHaveTextContent(
      "Scores so far",
    );
  });

  it("opens from the header on a phone, with a dot for unread, in a sheet", async () => {
    onPhone();
    const { socket, sent } = fakeSocket();
    mount(socket);
    expect(screen.queryByRole("tab", { name: /^Chat/ })).toBeNull();
    const button = () => screen.getByRole("button", { name: /^Chat/ });
    expect(button()).toHaveAccessibleName("Chat");
    expect(button().querySelector("[data-unread]")).toBeNull();
    said(1, 1, "hi from ben");
    expect(button()).toHaveAccessibleName("Chat, 1 unread");
    expect(button().querySelector("[data-unread]")).not.toBeNull();
    fireEvent.click(button());
    const sheet = screen.getByRole("dialog", { name: "Chat" });
    expect(within(sheet).getByText("hi from ben")).toBeInTheDocument();
    expect(button()).toHaveAccessibleName("Chat");
    await sendLine("hi ben");
    expect(sent).toContainEqual({ event: "chat", args: [{ text: "hi ben" }] });
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Chat" })).toBeNull();
    said(2, 1, "later");
    expect(button()).toHaveAccessibleName("Chat, 1 unread");
  });
});

describe("a book of black threes", () => {
  // Seven black threes down, from the foot: a red three is still never meldable,
  // so nothing should suggest it could go on them. Reported from a real game.
  const blackBook = {
    rank: "3" as const,
    cards: Array.from({ length: 7 }, (_, i) => ({
      id: `b3-${i}`,
      rank: "3" as const,
      suit: i % 2 === 0 ? ("clubs" as const) : ("spades" as const),
    })),
  };
  const redThree = { id: "r3", rank: "3" as const, suit: "hearts" as const };
  function inFootWithBook(): ViewUpdate {
    return update({
      view: {
        isDown: true,
        inFoot: true,
        hand: [],
        foot: [redThree, card("9", "hearts")],
        footCount: 2,
        melds: [blackBook],
        phase: "play",
      },
      hints: { phase: "play", canDraw: false },
    });
  }

  it("does not underline a red three as if it could go on them", () => {
    mount(fakeSocket().socket, inFootWithBook());
    const foot = screen.getByRole("region", { name: /your foot/i });
    expect(within(foot).queryByTitle(/you have a meld of 3s/i)).toBeNull();
  });

  it("does not offer to add a red three to them", () => {
    mount(fakeSocket().socket, inFootWithBook());
    fireEvent.click(handCard("Three of hearts, penalty"));
    expect(screen.queryByRole("menuitem", { name: /add to 3s meld/i })).toBeNull();
  });

  it("discards a red three without warning that it could go on them", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, inFootWithBook());
    choose("Three of hearts, penalty", /^discard$/i);
    expect(screen.queryByRole("dialog", { name: /confirm discard/i })).toBeNull();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({ type: "discard", cardId: "r3" });
  });

  it("still underlines a black three, which can go on them from the foot", () => {
    const view = inFootWithBook();
    const blackThree = { id: "b3-extra", rank: "3" as const, suit: "clubs" as const };
    mount(fakeSocket().socket, {
      ...view,
      view: { ...view.view, foot: [blackThree, card("9", "hearts")] },
    });
    const foot = screen.getByRole("region", { name: /your foot/i });
    expect(within(foot).getByTitle(/you have a meld of 3s/i)).toBeInTheDocument();
  });
});

describe("your turn, from a background tab", () => {
  beforeEach(() => {
    document.title = "Hand and Foot";
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as { Notification?: unknown }).Notification;
    window.localStorage.removeItem("hf.notifyTurn");
  });

  it("flashes the title on the player's turn while they are elsewhere, and only then", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    mount(fakeSocket().socket);
    expect(document.title).toBe("Your turn!");
    act(() => useSession.getState().applyUpdate(update({ hints: { seatToAct: 1 } })));
    expect(document.title).toBe("Hand and Foot");
  });

  it("leaves the title alone while the player is looking", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    mount(fakeSocket().socket);
    expect(document.title).toBe("Hand and Foot");
  });

  it("offers no notification toggle where the browser has no notifications", () => {
    mount(fakeSocket().socket);
    expect(screen.queryByRole("button", { name: /notify me/i })).toBeNull();
  });

  it("asks for permission only when the toggle is tapped, then shows it on", async () => {
    let asked = 0;
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: {
        permission: "default",
        requestPermission: () => {
          asked += 1;
          return Promise.resolve("granted");
        },
      },
    });
    mount(fakeSocket().socket);
    fireEvent.click(screen.getByRole("button", { name: "Main menu" }));
    const bell = screen.getByRole("button", { name: "Notify me when it's my turn" });
    expect(bell).toHaveAttribute("aria-pressed", "false");
    expect(asked).toBe(0);
    await act(async () => fireEvent.click(bell));
    expect(asked).toBe(1);
    expect(
      screen.getByRole("button", { name: "Stop notifying me when it's my turn" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("says so, and cannot be tapped, when the browser has blocked notifications", () => {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: { permission: "denied", requestPermission: () => Promise.resolve("denied") },
    });
    mount(fakeSocket().socket);
    fireEvent.click(screen.getByRole("button", { name: "Main menu" }));
    expect(
      screen.getByRole("button", { name: "Turn notifications are blocked by the browser" }),
    ).toBeDisabled();
  });
});

describe("turn notifications on a phone", () => {
  afterEach(() => {
    delete (window as { Notification?: unknown }).Notification;
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it("are not offered, since a page cannot raise one there", () => {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: { permission: "default", requestPermission: () => Promise.resolve("granted") },
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === PHONE_QUERY,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    mount(fakeSocket().socket);
    expect(screen.queryByRole("button", { name: /notify me/i })).toBeNull();
  });
});

describe("carrying on without a player", () => {
  const three = roomInfo({
    players: [
      { seat: 0, name: "ana", connected: true },
      { seat: 1, name: "ben", connected: true },
      { seat: 2, name: "cy", connected: true },
    ],
  });

  function between(room: RoomInfo, result: RoundEnded): HTMLElement {
    act(() => useSession.setState({ result }));
    act(() => useSession.getState().applyRoom(room));
    return screen.getByRole("dialog", { name: /round result/i });
  }

  function roundTwo(departed: RoundEnded["departed"], totals = [300, 900, 500]): RoundEnded {
    return {
      ...scored(
        [
          [0, 100],
          [1, 0],
          [2, 200],
        ],
        2,
        { matchOver: false, roundNumber: 2, totals },
      ),
      ...(departed ? { departed } : {}),
    };
  }

  it("keeps a player who left on the scoreboard, below the rest, as having left", () => {
    mount(fakeSocket().socket, update({ room: three }));
    const dialog = between(
      roomInfo({
        ...three,
        players: three.players.map((p) => (p.seat === 1 ? { ...p, departed: true } : p)),
        nextRoundReady: [0],
      }),
      roundTwo([{ seat: 1, afterRound: 1 }]),
    );
    const rows = within(within(dialog).getByRole("list", { name: /scores/i })).getAllByRole(
      "listitem",
    );
    // Ben leads the totals, but he has gone: the standing is among the rest.
    expect(rows.map((r) => r.getAttribute("aria-label"))).toEqual([
      "cy: 200",
      "ana: 100",
      "ben: left after round 1",
    ]);
    expect(rows[2]).toHaveTextContent("Left after round 1");
    expect(rows[2]).toHaveTextContent("900");
    // Only the people still playing are waited on.
    expect(within(dialog).getByRole("status")).toHaveTextContent("You are ready. Waiting for cy.");
  });

  it("scores a player for the round they leave after, marked as having left", () => {
    mount(fakeSocket().socket, update({ room: three }));
    const dialog = between(three, {
      ...roundTwo([{ seat: 2, afterRound: 2 }]),
    });
    expect(within(dialog).getByRole("listitem", { name: "cy: 200" })).toHaveTextContent(
      "Left after round 2",
    );
  });

  it("does not count a player who left for the win", () => {
    mount(fakeSocket().socket, update({ room: three }));
    act(() =>
      useSession.setState({
        result: {
          ...scored(
            [
              [0, 10],
              [1, 0],
              [2, 20],
            ],
            0,
            { matchOver: true, roundNumber: 4, totals: [1000, 5000, 1200] },
          ),
          departed: [{ seat: 1, afterRound: 2 }],
        },
      }),
    );
    expect(screen.getByRole("dialog", { name: /round result/i })).toHaveTextContent("cy wins!");
  });

  it("offers the host to carry on without a player who has gone, and asks the server", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, update({ room: three }));
    const away = {
      ...three,
      players: three.players.map((p) => (p.seat === 2 ? { ...p, connected: false } : p)),
    };
    const dialog = between(away, roundTwo(undefined));
    expect(dialog).toHaveTextContent("cy is not at the table");
    fireEvent.click(within(dialog).getByRole("button", { name: "Carry on without cy" }));
    await waitFor(() => expect(sent).toEqual([{ event: "removePlayer", args: [{ seat: 2 }] }]));
    // Nobody else at the table is offered it for a player who is there.
    expect(
      within(dialog).queryByRole("button", { name: /carry on without (ana|ben)/i }),
    ).toBeNull();
  });

  it("shows a refusal from the server where the player is looking", async () => {
    const { socket } = fakeSocket([{ ok: false, error: "cy is still at the table" }]);
    mount(socket, update({ room: three }));
    const away = {
      ...three,
      players: three.players.map((p) => (p.seat === 2 ? { ...p, connected: false } : p)),
    };
    const dialog = between(away, roundTwo(undefined));
    fireEvent.click(within(dialog).getByRole("button", { name: "Carry on without cy" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("cy is still at the table");
  });

  it("offers it only to the host, at a family table, with enough players left", () => {
    const away = {
      ...three,
      players: three.players.map((p) => (p.seat === 2 ? { ...p, connected: false } : p)),
    };
    const cases: RoomInfo[] = [
      { ...away, hostSeat: 1 },
      { ...away, config: { ...away.config, mode: "competitive", pauseEnabled: false } },
      { ...away, players: away.players.filter((p) => p.seat !== 1) },
    ];
    for (const room of cases) {
      mount(fakeSocket().socket, update({ room }));
      const dialog = between(room, roundTwo(undefined));
      expect(within(dialog).queryByRole("button", { name: /carry on without/i })).toBeNull();
      cleanup();
    }
  });

  it("marks a player who has left in the scores along the top", () => {
    mount(
      fakeSocket().socket,
      update({
        room: three,
        view: {
          roundNumber: 2,
          scoresSoFar: [300, 900, 500],
          departed: [{ seat: 1, afterRound: 1 }],
          opponents: [],
        },
      }),
    );
    // Kept, marked, and last: a player who left no longer counts for the win.
    expect(screen.getByRole("list", { name: "Scores so far" })).toHaveTextContent(
      "cy500You300ben (left)900",
    );
  });

  it("tells a player at a family table that leaving now takes them out of the match", () => {
    mount(fakeSocket().socket, update({ room: three }));
    const dialog = between(three, roundTwo(undefined));
    expect(dialog).toHaveTextContent(
      "Leaving now takes you out of the match; the others carry on without you.",
    );
  });
});

describe("a computer player at the table", () => {
  const room = roomInfo({
    players: [
      { seat: 0, name: "ana", connected: true },
      { seat: 1, name: "Robo Rita", connected: true, bot: true },
      { seat: 2, name: "cy", connected: true },
    ],
  });

  it("is labelled as a computer in its seat", () => {
    mount(
      fakeSocket().socket,
      update({
        room,
        view: {
          opponents: [
            { seat: 1, handCount: 11, footCount: 11, melds: [], isDown: false, inFoot: false },
            { seat: 2, handCount: 11, footCount: 11, melds: [], isDown: false, inFoot: false },
          ],
        },
      }),
    );
    expect(screen.getByRole("listitem", { name: /^Robo Rita/ })).toHaveTextContent("computer");
    expect(screen.getByRole("listitem", { name: /^cy/ })).not.toHaveTextContent("computer");
  });

  it("is not waited on for the next round", () => {
    mount(fakeSocket().socket, update({ room }));
    act(() =>
      useSession.setState({
        result: scored(
          [
            [0, 10],
            [1, 20],
            [2, 30],
          ],
          2,
          { matchOver: false, roundNumber: 1 },
        ),
      }),
    );
    act(() => useSession.getState().applyRoom({ ...room, nextRoundReady: [0] }));
    expect(screen.getByRole("status")).toHaveTextContent(
      /^You are ready\. Waiting for \w+\. Computers never hold up the next round\.$/,
    );
  });
});

describe("hints", () => {
  it("are not offered at a real table, even when the server says why the pile is closed", () => {
    mount(
      fakeSocket().socket,
      update({
        hints: {
          canTakePile: false,
          takePileWhy: "with the pile your best lay-down is worth 15, short of the 60 you need",
        },
        view: { phase: "draw", discard: [card("9", "clubs")] },
      }),
    );
    // Hints belong to the lessons; a game is played without them.
    expect(screen.queryByRole("button", { name: /hints/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Suggest a move" })).toBeNull();
    expect(screen.queryByText(/short of the 60/)).toBeNull();
  });

  // A seat in its foot, down, with a clean book of 9s and four queens, holding a
  // queen, a joker, a red three and a king; Ben has queens and kings down, and
  // the server says the books to go out are in place. Each aid the family kept is
  // checked there, and each one that coached is checked gone.
  const nines = Array.from({ length: 7 }, (_, i) => ({
    id: `n9-${i}`,
    rank: "9" as Rank,
    suit: (["clubs", "spades", "diamonds", "hearts"] as const)[i % 4] as Suit,
  }));
  const queens = [
    card("Q", "clubs"),
    card("Q", "hearts"),
    card("Q", "diamonds"),
    card("2", "clubs"),
  ];
  const kings = [card("K", "clubs"), card("K", "hearts"), card("K", "diamonds")];
  function inFootNearlyOut(over: Partial<PlayerView> = {}): ViewUpdate {
    const base = update({
      view: {
        hand: [],
        inFoot: true,
        isDown: true,
        foot: [card("Q", "spades"), card("JOKER", null), card("3", "hearts"), card("K", "spades")],
        footCount: 4,
        melds: [
          { rank: "9", cards: nines },
          { rank: "Q", cards: queens },
        ],
        phase: "play",
        ...over,
      },
      hints: { phase: "play", canDraw: false, canGoOut: true },
    });
    return {
      ...base,
      view: {
        ...base.view,
        opponents: base.view.opponents.map((o, i) =>
          i === 0
            ? {
                ...o,
                isDown: true,
                melds: [
                  { rank: "Q", cards: queens },
                  { rank: "K", cards: kings },
                ],
              }
            : o,
        ),
      },
    };
  }

  it("count the books in the foot against what going out needs, and say when they are in place", () => {
    mount(fakeSocket().socket, inFootNearlyOut());
    const status = screen.getByRole("group", { name: "To go out" });
    expect(status).toHaveTextContent("To go outClean books 1/1Dirty books 0/2");
    expect(screen.getByRole("status")).toHaveTextContent(
      "You have the books to go out. Shed your last card to end the round.",
    );
    // Never which meld is nearest a book.
    expect(screen.queryByText(/need \w+ more card/i)).toBeNull();
    expect(status.textContent).not.toMatch(/your|need/i);
  });

  it("count no books while the player is still in their hand", () => {
    mount(fakeSocket().socket, inFootNearlyOut({ inFoot: false, hand: [card("K", "spades")] }));
    expect(screen.queryByRole("group", { name: "To go out" })).toBeNull();
    expect(screen.queryByText(/clean books|dirty books/i)).toBeNull();
  });

  it("add every card that fits the melds in one press, and one card from its menu", async () => {
    const { socket, sent } = fakeSocket();
    mount(socket, inFootNearlyOut());
    // The queen fits; the joker, the red three and the king (whose meld is Ben's) do not.
    fireEvent.click(screen.getByRole("button", { name: "Add 1 to my melds" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].args[0]).toEqual({
      type: "playMelds",
      melds: [{ rank: "Q", cardIds: ["Q-spades"] }],
    });
    choose("Queen of spades", /^add to qs meld$/i);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].args[0]).toEqual(sent[0].args[0]);
  });

  it("warn about a discard only when it fits one of the player's own melds", () => {
    mount(fakeSocket().socket, inFootNearlyOut());
    fireEvent.click(handCard("Queen of spades"));
    let sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent("You have queens down; it could go on them.");
    expect(within(sheet).getByRole("menuitem", { name: "Discard anyway" })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("menuitem", { name: "Cancel" }));
    // A wild, and a king that Ben could take the pile with, are the player's call.
    for (const name of ["Joker, wild", "King of spades"]) {
      fireEvent.click(handCard(name));
      sheet = screen.getByRole("dialog");
      expect(sheet.textContent).not.toMatch(/wild card|could|pile|anyway|down/i);
      expect(within(sheet).getByRole("menuitem", { name: /^discard$/i })).toBeInTheDocument();
      fireEvent.click(within(sheet).getByRole("menuitem", { name: "Cancel" }));
    }
  });

  it("say only whose turn it is, never how to take it", () => {
    for (const phase of ["draw", "play"] as const) {
      cleanup();
      mount(
        fakeSocket().socket,
        update({
          view: { phase },
          hints: { phase, canDraw: phase === "draw", canTakePile: true },
        }),
      );
      const bar = screen.getByRole("region", { name: /your turn/i });
      expect(within(bar).getByText("Your turn.")).toBeInTheDocument();
      expect(screen.queryByText(/click|tap|stock to draw|to meld or discard/i)).toBeNull();
    }
    cleanup();
    mount(fakeSocket().socket, update({ hints: { seatToAct: 1, canDraw: false } }));
    expect(screen.getByRole("region", { name: /your turn/i })).toHaveTextContent(
      "Waiting for ben.",
    );
    cleanup();
    mount(
      fakeSocket().socket,
      update({
        hints: { seatToAct: 1, canDraw: false },
        clock: { deadlineAt: null, paused: true },
      }),
    );
    expect(screen.getByRole("region", { name: /your turn/i })).toHaveTextContent(
      "The table is paused.",
    );
  });

  it("still say the rule that holds a turn: a debt to the pile, a clock run out", () => {
    const owed = card("7", "clubs");
    mount(
      fakeSocket().socket,
      update({
        view: { hand: [owed, card("K", "spades")], phase: "play", pickedUp: [owed.id] },
        hints: { phase: "play", canDraw: false },
      }),
    );
    expect(screen.getByRole("region", { name: /your turn/i })).toHaveTextContent(
      "Play a card from the pile before you can discard.",
    );
    cleanup();
    mount(
      fakeSocket().socket,
      update({
        view: { phase: "play" },
        hints: { phase: "play", canDraw: false },
        clock: { inDiscardGrace: true },
      }),
    );
    expect(screen.getByRole("region", { name: /your turn/i })).toHaveTextContent(
      "Time is up. Only a discard will be accepted.",
    );
  });

  it("light the pile up and make it a button only when it can be taken", () => {
    mount(fakeSocket().socket, update({ hints: { canTakePile: true } }));
    const pile = screen.getByRole("button", { name: /take the pile/i });
    expect(pile).toHaveClass("pile-prompt");
    expect(pile.style.animationDelay).toMatch(/^-\d+ms$/);
    cleanup();
    mount(fakeSocket().socket, update({ hints: { canTakePile: false } }));
    expect(screen.queryByRole("button", { name: /take the pile/i })).toBeNull();
    const piles = screen.getByRole("region", { name: "Piles" });
    expect(piles.querySelectorAll(".pile-prompt")).toHaveLength(1);
    expect(within(piles).getByRole("button", { name: /draw a card/i })).toHaveClass("pile-prompt");
  });

  it("give no instructions in a lay-down being built, only what it is worth", () => {
    mount(
      fakeSocket().socket,
      update({
        view: {
          hand: [card("K", "clubs"), card("K", "hearts"), card("K", "spades"), card("9", "clubs")],
          phase: "play",
        },
        hints: { phase: "play", canDraw: false },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^meld$/i }));
    const panel = screen.getByLabelText(/lay-down being built/i);
    expect(panel.textContent).not.toMatch(/click|tap|send wilds/i);
    // The arithmetic and the engine's refusal reasons stay.
    expect(screen.getByLabelText(/worth 0 of 60 needed/i)).toBeInTheDocument();
    for (const name of ["King of clubs", "King of hearts", "King of spades"]) {
      fireEvent.click(handCard(name));
    }
    expect(screen.getByLabelText(/worth 30 of 60 needed/i)).toBeInTheDocument();
    expect(panel).toHaveTextContent("30 more to get down");
    expect(screen.getByText(/below the round minimum of 60/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play melds" })).toBeDisabled();
  });

  it("keep the marks of the rules and the state: melded ranks, dimmed red threes, the pile's debt, the last lap", () => {
    mount(fakeSocket().socket, inFootNearlyOut());
    const foot = screen.getByRole("region", { name: /your foot/i });
    expect(within(foot).getByTitle(/you have a meld of Qs/i)).toBeInTheDocument();
    expect(within(foot).queryByTitle(/meld of Ks/i)).toBeNull();
    expect(handCard("Three of hearts, penalty").className).toMatch(/brightness\(0\.6\)/);

    cleanup();
    const owed = card("7", "clubs");
    mount(
      fakeSocket().socket,
      update({
        view: {
          hand: [owed, card("K", "spades")],
          phase: "play",
          pickedUp: [owed.id],
          wentOutSeat: 1,
          finalLapRemaining: 1,
        },
        hints: { phase: "play", canDraw: false },
      }),
    );
    expect(screen.getByText(/play at least one of the ringed cards/i)).toBeInTheDocument();
    expect(screen.getByTitle(/taken from the pile/i)).toBeInTheDocument();
    expect(screen.getByText("ben went out! This is your last turn.")).toBeInTheDocument();
  });
});

describe("the rules at the table", () => {
  it("open over the table, for the table's own rules", () => {
    mount(
      fakeSocket().socket,
      update({
        room: roomInfo({ config: { ...EAST_COAST, layDownMinimums: [70, 90, 120, 150] } }),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "How to play" }));
    const dialog = screen.getByRole("dialog", { name: "How to play" });
    expect(within(dialog).getByRole("region", { name: "Getting down" })).toHaveTextContent(
      "70 in round 1",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "How to play" })).toBeNull();
  });
});

describe("the recap and the awards on the scoreboard", () => {
  it("recaps the round, and at the end of the match lists the awards", () => {
    mount(fakeSocket().socket);
    act(() =>
      useSession.setState({
        result: {
          ...scored(
            [
              [0, 900],
              [1, 300],
            ],
            0,
            { matchOver: true, roundNumber: 4, totals: [5000, 4000] },
          ),
          tallies: [
            {
              pilesTaken: 4,
              grabbyPants: 1,
              marvaRules: 0,
              wentOut: 2,
              cleanBooks: 3,
              dirtyBooks: 2,
              redThreesEaten: 0,
            },
            {
              pilesTaken: 1,
              grabbyPants: 0,
              marvaRules: 1,
              wentOut: 0,
              cleanBooks: 1,
              dirtyBooks: 4,
              redThreesEaten: 2,
            },
          ],
        },
      }),
    );
    const dialog = screen.getByRole("dialog", { name: /round result/i });
    expect(within(dialog).getByRole("list", { name: "Round recap" })).toHaveTextContent(
      "Best round: ana, +900.",
    );
    const awards = within(dialog).getByRole("region", { name: "Awards" });
    expect(awards).toHaveTextContent(/Grabby Pants champion\s*ana \(Grabby Pants once\)/);
    expect(awards).toHaveTextContent(/Marva's favorite\s*ben \(one Marva Rule\)/);
    expect(awards).toHaveTextContent(/Ate the most red threes\s*ben \(2 red threes\)/);
  });
});

describe("a rematch", () => {
  const final = () =>
    scored(
      [
        [0, 40],
        [1, 90],
      ],
      0,
      { matchOver: true, roundNumber: 4, totals: [2400, 1800] },
    );

  it("is offered to the host at the end of the match, and deals the same table again", async () => {
    const { socket, sent } = fakeSocket([
      { ok: true, data: { roomId: "NXT234", seat: 0, token: "n0" } },
    ]);
    mount(socket);
    act(() => useSession.setState({ result: final() }));
    fireEvent.click(screen.getByRole("button", { name: "Rematch" }));
    await waitFor(() => expect(sent).toEqual([{ event: "rematch", args: [] }]));
    await waitFor(() =>
      expect(useSession.getState().credentials).toEqual({ roomId: "NXT234", seat: 0, token: "n0" }),
    );
  });

  it("is not offered to anyone but the host, nor once someone has gone on to a new game", () => {
    mount(fakeSocket().socket, update({ room: roomInfo({ hostSeat: 1 }) }));
    act(() => useSession.setState({ result: final() }));
    expect(screen.queryByRole("button", { name: "Rematch" })).toBeNull();
    cleanup();
    mount(fakeSocket().socket);
    act(() => useSession.setState({ result: final() }));
    act(() => useSession.getState().applyRoom(roomInfo({ playAgain: [1] })));
    expect(screen.queryByRole("button", { name: "Rematch" })).toBeNull();
  });
});

describe("watching the match back from the final scores", () => {
  const final = (matchId?: string): RoundEnded => ({
    ...scored(
      [
        [0, 40],
        [1, 90],
      ],
      0,
      { matchOver: true, roundNumber: 4, totals: [2400, 1800] },
    ),
    ...(matchId ? { matchId } : {}),
  });

  /** Where the replay route was opened, and with what. */
  function Opened(): React.ReactElement {
    const { matchId } = useParams();
    const { state } = useLocation();
    return <p>replay {`${matchId} from ${JSON.stringify(state)}`}</p>;
  }

  function mountWithReplay(): void {
    useSession.getState().applyUpdate(update());
    render(
      <MemoryRouter initialEntries={["/room/ABC234"]}>
        <Routes>
          <Route path="/room/:roomId" element={<Table socket={fakeSocket().socket} />} />
          <Route path="/replay/:matchId" element={<Opened />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  afterEach(() => window.localStorage.removeItem(IDENTITY_KEY));

  it("opens the replay of the match just played, saying which table to come back to", () => {
    saveIdentity({ userId: "u".repeat(16), secret: "s".repeat(32) });
    mountWithReplay();
    act(() => useSession.setState({ result: final("uid-123") }));
    fireEvent.click(screen.getByRole("button", { name: "Watch it back" }));
    expect(screen.getByText('replay uid-123 from {"table":"ABC234"}')).toBeInTheDocument();
  });

  it("is not offered for a match that was not kept, nor between rounds", () => {
    saveIdentity({ userId: "u".repeat(16), secret: "s".repeat(32) });
    mountWithReplay();
    act(() => useSession.setState({ result: final() }));
    expect(screen.getByRole("button", { name: "Play again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Watch it back" })).toBeNull();
    act(() =>
      useSession.setState({
        result: { ...final("uid-123"), matchOver: false, roundNumber: 2 },
      }),
    );
    expect(screen.queryByRole("button", { name: "Watch it back" })).toBeNull();
  });

  it("is not offered to a player with no identity on this device, who could not open it", () => {
    mountWithReplay();
    act(() => useSession.setState({ result: final("uid-123") }));
    expect(screen.getByRole("button", { name: "Play again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Watch it back" })).toBeNull();
  });
});

describe("putting away the scores beside the table on a computer", () => {
  afterEach(() => window.localStorage.removeItem("hf.hideScores"));

  const panel = () => screen.getByRole("complementary", { name: "Scores and moves" });

  it("hides the scores and moves to a rail, and brings them back", () => {
    mount(fakeSocket().socket, update({ view: { scoresSoFar: [120, 450] } }));
    const hide = screen.getByRole("button", { name: "Hide scores and moves" });
    expect(hide).toHaveAttribute("aria-expanded", "true");
    const contents = document.getElementById(hide.getAttribute("aria-controls")!)!;
    expect(panel()).toContainElement(contents);
    expect(contents).toHaveTextContent("Scores so far");
    expect(contents).not.toHaveAttribute("inert");

    fireEvent.click(hide);
    const show = screen.getByRole("button", { name: "Show scores and moves" });
    expect(show).toHaveAttribute("aria-expanded", "false");
    // Out of reach for the tab key and a screen reader, and the panel a narrow rail.
    expect(contents).toHaveAttribute("inert");
    expect(panel().className).toMatch(/\bw-9\b/);
    expect(window.localStorage.getItem("hf.hideScores")).toBe("1");

    fireEvent.click(show);
    expect(screen.getByRole("button", { name: "Hide scores and moves" })).toBeInTheDocument();
    expect(contents).not.toHaveAttribute("inert");
    expect(panel().style.width).toBe("260px");
    expect(window.localStorage.getItem("hf.hideScores")).toBe("0");
  });

  it("remembers the choice on this device", () => {
    window.localStorage.setItem("hf.hideScores", "1");
    mount(fakeSocket().socket, update());
    expect(screen.getByRole("button", { name: "Show scores and moves" })).toBeInTheDocument();
  });

  it("works when the browser blocks storage, for as long as the page is open", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      mount(fakeSocket().socket, update());
      fireEvent.click(screen.getByRole("button", { name: "Hide scores and moves" }));
      expect(screen.getByRole("button", { name: "Show scores and moves" })).toBeInTheDocument();
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it("leaves the game alone: the same table, only the panel put away", () => {
    const { socket, sent } = fakeSocket();
    mount(socket, update());
    fireEvent.click(screen.getByRole("button", { name: "Hide scores and moves" }));
    expect(sent).toEqual([]);
    expect(screen.getByLabelText("Table")).toContainElement(screen.getByLabelText("Piles"));
  });

  it("is not offered on a phone, where the scores already wait behind the trophy", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === PHONE_QUERY,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    try {
      mount(fakeSocket().socket, update());
      expect(screen.queryByRole("button", { name: /scores and moves/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Scores so far" })).toBeInTheDocument();
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });
});

describe("resizing the table's parts on a computer", () => {
  afterEach(() => window.localStorage.clear());

  const divider = (name: string) => screen.getByRole("separator", { name });
  const footer = () => document.getElementById("table-footer")!;
  const seats = () => document.getElementById("table-seats")!;
  const side = () => screen.getByRole("complementary", { name: "Scores and moves" });
  const kept = () => JSON.parse(window.localStorage.getItem("hf.tableLayout")!) as unknown;

  it("offers a divider for the side panel, the hand and the other players, each a window splitter", () => {
    mount(fakeSocket().socket);
    const panel = divider("Resize scores and moves");
    expect(panel).toHaveAttribute("aria-orientation", "vertical");
    expect(panel).toHaveAttribute("aria-controls", "table-side");
    expect(panel).toHaveAttribute("tabindex", "0");
    // jsdom's window is 1024 wide: the felt keeps 440 of it.
    expect(panel).toHaveAttribute("aria-valuenow", "260");
    expect(panel).toHaveAttribute("aria-valuemin", "220");
    expect(panel).toHaveAttribute("aria-valuemax", "516");
    const hand = divider("Resize your hand");
    expect(hand).toHaveAttribute("aria-orientation", "horizontal");
    expect(hand).toHaveAttribute("aria-controls", "table-footer");
    expect(hand).toHaveAttribute("aria-valuemin", "240");
    expect(hand).toHaveAttribute("aria-valuemax", "348");
    const players = divider("Resize the other players");
    expect(players).toHaveAttribute("aria-orientation", "horizontal");
    expect(players).toHaveAttribute("aria-controls", "table-seats");
    expect(players).toHaveAttribute("aria-valuemin", "92");
    // Nothing dragged yet: the table as it always was.
    expect(footer().style.height).toBe("");
    expect(seats().style.height).toBe("");
    expect(side().style.width).toBe("260px");
    expect(window.localStorage.getItem("hf.tableLayout")).toBeNull();
  });

  it("makes the hand taller with the arrow keys, keeps it, and restores it next time", () => {
    mount(fakeSocket().socket);
    const hand = divider("Resize your hand");
    // jsdom lays nothing out, so the hand's natural height reads as 0: the first
    // press starts from the smallest the hand may be.
    fireEvent.keyDown(hand, { key: "ArrowUp" });
    expect(footer().style.height).toBe("256px");
    expect(hand).toHaveAttribute("aria-valuenow", "256");
    fireEvent.keyDown(hand, { key: "ArrowUp", shiftKey: true });
    expect(footer().style.height).toBe("320px");
    fireEvent.keyDown(hand, { key: "ArrowDown" });
    expect(footer().style.height).toBe("304px");
    // Keys that are not for a horizontal line do nothing.
    fireEvent.keyDown(hand, { key: "ArrowLeft" });
    fireEvent.keyDown(hand, { key: "Enter" });
    expect(footer().style.height).toBe("304px");
    expect(kept()).toEqual({ sideWidth: 260, footerHeight: 304, seatsHeight: null });
    // Never past the room the rest of the table needs.
    fireEvent.keyDown(hand, { key: "ArrowUp", shiftKey: true });
    expect(footer().style.height).toBe("348px");

    cleanup();
    mount(fakeSocket().socket);
    expect(footer().style.height).toBe("348px");
    expect(divider("Resize your hand")).toHaveAttribute("aria-valuenow", "348");
  });

  it("scrolls the hand inside the footer, under the buttons", () => {
    mount(fakeSocket().socket);
    const scroller = footer().querySelector("[data-hand-scroll]")!;
    expect(scroller.className).toMatch(/\boverflow-y-auto\b/);
    expect(scroller).toContainElement(screen.getByRole("region", { name: /Your hand/ }));
    expect(scroller).not.toContainElement(screen.getByRole("region", { name: "Your turn" }));
    // Scrolled, the hand still says whose it is: its heading stays at the top.
    const heading = within(screen.getByRole("region", { name: /Your hand/ })).getByRole("heading");
    expect(heading.parentElement!.className).toMatch(/\bsticky top-0\b/);
  });

  it("widens the side panel with the arrow keys, its contents with it", () => {
    mount(fakeSocket().socket);
    const panel = divider("Resize scores and moves");
    // The panel is on the right: moving the line left widens it.
    fireEvent.keyDown(panel, { key: "ArrowLeft", shiftKey: true });
    expect(side().style.width).toBe("324px");
    expect(document.getElementById("table-side-panel")!.style.width).toBe("324px");
    fireEvent.keyDown(panel, { key: "ArrowRight" });
    expect(side().style.width).toBe("308px");
    // Never narrower than its minimum.
    for (let i = 0; i < 10; i++) fireEvent.keyDown(panel, { key: "ArrowRight", shiftKey: true });
    expect(side().style.width).toBe("220px");
    // Keys that are not for a vertical line do nothing.
    fireEvent.keyDown(panel, { key: "ArrowUp" });
    expect(side().style.width).toBe("220px");
    expect(kept()).toEqual({ sideWidth: 220, footerHeight: null, seatsHeight: null });
  });

  it("drags a divider with the pointer, keeping the size once it is let go", () => {
    mount(fakeSocket().socket);
    const panel = divider("Resize scores and moves");
    fireEvent.pointerDown(panel, { button: 0, pointerId: 1, clientX: 700, clientY: 300 });
    expect(document.body.dataset.resizing).toBe("vertical");
    fireEvent.pointerMove(panel, { pointerId: 1, clientX: 600, clientY: 340 });
    expect(side().style.width).toBe("360px");
    // Another pointer neither moves nor lets go of it.
    fireEvent.pointerMove(panel, { pointerId: 2, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(panel, { pointerId: 2 });
    expect(side().style.width).toBe("360px");
    expect(window.localStorage.getItem("hf.tableLayout")).toBeNull();
    fireEvent.pointerMove(panel, { pointerId: 1, clientX: 650, clientY: 340 });
    fireEvent.pointerUp(panel, { pointerId: 1 });
    expect(side().style.width).toBe("310px");
    expect(document.body.dataset.resizing).toBeUndefined();
    expect(kept()).toEqual({ sideWidth: 310, footerHeight: null, seatsHeight: null });
    // Let go: moving the pointer no longer resizes.
    fireEvent.pointerMove(panel, { pointerId: 1, clientX: 100, clientY: 0 });
    expect(side().style.width).toBe("310px");
  });

  it("ignores a press of any button but the main one", () => {
    mount(fakeSocket().socket);
    const panel = divider("Resize scores and moves");
    fireEvent.pointerDown(panel, { button: 2, pointerId: 1, clientX: 700 });
    fireEvent.pointerMove(panel, { pointerId: 1, clientX: 600 });
    expect(side().style.width).toBe("260px");
  });

  it("makes the other players' row taller downward, and their boxes with it", () => {
    mount(fakeSocket().socket);
    const players = divider("Resize the other players");
    const box = () => screen.getByRole("list", { name: "Other players" }).querySelector("li")!;
    expect(box().style.maxHeight).toBe("256px");
    fireEvent.pointerDown(players, { button: 0, pointerId: 1, clientX: 0, clientY: 200 });
    fireEvent.pointerMove(players, { pointerId: 1, clientX: 0, clientY: 330 });
    fireEvent.pointerUp(players, { pointerId: 1 });
    // From 92 (jsdom's natural 0, clamped), 130 down.
    expect(seats().style.height).toBe("222px");
    // The box fills the row, inside the part's pixel of padding each side.
    expect(box().style.maxHeight).toBe("220px");
    fireEvent.keyDown(players, { key: "ArrowUp" });
    expect(seats().style.height).toBe("206px");
    expect(kept()).toEqual({ sideWidth: 260, footerHeight: null, seatsHeight: 206 });
  });

  it("never squeezes the other players' row below their held cards", () => {
    window.localStorage.setItem(
      "hf.tableLayout",
      JSON.stringify({ sideWidth: 260, footerHeight: null, seatsHeight: 20 }),
    );
    mount(fakeSocket().socket);
    expect(seats().style.height).toBe("92px");
    fireEvent.keyDown(divider("Resize the other players"), { key: "ArrowUp" });
    expect(seats().style.height).toBe("92px");
  });

  it("puts a part back to its natural size on Home or a double-click", () => {
    window.localStorage.setItem(
      "hf.tableLayout",
      JSON.stringify({ sideWidth: 400, footerHeight: 300, seatsHeight: 200 }),
    );
    mount(fakeSocket().socket);
    expect(footer().style.height).toBe("300px");
    fireEvent.keyDown(divider("Resize your hand"), { key: "Home" });
    expect(footer().style.height).toBe("");
    expect(kept()).toEqual({ sideWidth: 400, footerHeight: null, seatsHeight: 200 });
    fireEvent.doubleClick(divider("Resize scores and moves"));
    expect(side().style.width).toBe("260px");
    fireEvent.doubleClick(divider("Resize the other players"));
    expect(seats().style.height).toBe("");
    expect(kept()).toEqual({ sideWidth: 260, footerHeight: null, seatsHeight: null });
  });

  it("draws a kept size inside a smaller window, and gives it back in a larger one", () => {
    window.localStorage.setItem(
      "hf.tableLayout",
      JSON.stringify({ sideWidth: 500, footerHeight: null, seatsHeight: null }),
    );
    const width = window.innerWidth;
    try {
      mount(fakeSocket().socket);
      expect(side().style.width).toBe("500px");
      act(() => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
        window.dispatchEvent(new Event("resize"));
      });
      // 900 less the row's 68 less the felt's 440.
      expect(side().style.width).toBe("392px");
      act(() => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
        window.dispatchEvent(new Event("resize"));
      });
      expect(side().style.width).toBe("500px");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    }
  });

  it("has no divider for a panel put away to its rail", () => {
    window.localStorage.setItem("hf.hideScores", "1");
    mount(fakeSocket().socket);
    expect(screen.queryByRole("separator", { name: "Resize scores and moves" })).toBeNull();
    expect(side().style.width).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Show scores and moves" }));
    expect(divider("Resize scores and moves")).toBeInTheDocument();
  });

  it("leaves the game alone", () => {
    const { socket, sent } = fakeSocket();
    mount(socket);
    fireEvent.keyDown(divider("Resize your hand"), { key: "ArrowUp" });
    fireEvent.keyDown(divider("Resize scores and moves"), { key: "ArrowLeft" });
    expect(sent).toEqual([]);
  });

  it("works when the browser blocks storage, for as long as the page is open", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      mount(fakeSocket().socket);
      fireEvent.keyDown(divider("Resize your hand"), { key: "ArrowUp" });
      expect(footer().style.height).toBe("256px");
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it("is not on a phone, whose layout is its own", () => {
    window.localStorage.setItem(
      "hf.tableLayout",
      JSON.stringify({ sideWidth: 400, footerHeight: 300, seatsHeight: 200 }),
    );
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === PHONE_QUERY,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    try {
      mount(fakeSocket().socket);
      expect(screen.queryByRole("separator")).toBeNull();
      expect(footer().style.height).toBe("");
      expect(footer().querySelector("[data-hand-scroll]")).toBeNull();
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });
});
