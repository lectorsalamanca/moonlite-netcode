import { describe, it, expect } from "vitest";
import { startGame, legalMoves, applyMove, isAttacked, type ChessGame, type Move } from "../src/chess.js";

const sq = (file: number, rank: number) => rank * 8 + file;
/** Play a sequence of (file,rank)->(file,rank) moves, asserting each is legal. */
function play(moves: [number, number, number, number, string?][]): ChessGame {
  let g = startGame();
  for (const [ff, fr, tf, tr, promo] of moves) {
    const ng = applyMove(g, { from: sq(ff, fr), to: sq(tf, tr), promo: promo as Move["promo"] });
    expect(ng, `move ${ff}${fr}->${tf}${tr}`).not.toBeNull();
    g = ng!;
  }
  return g;
}

describe("chess engine", () => {
  it("starts with 20 legal moves and white to move", () => {
    const g = startGame();
    expect(g.turn).toBe("w");
    expect(legalMoves(g).length).toBe(20); // 16 pawn pushes + 4 knight moves
  });

  it("rejects illegal moves and wrong-turn moves", () => {
    const g = startGame();
    expect(applyMove(g, { from: sq(4, 1), to: sq(4, 4) })).toBeNull(); // e2-e5 (3 squares)
    expect(applyMove(g, { from: sq(4, 6), to: sq(4, 4) })).toBeNull(); // black moves on white's turn
  });

  it("detects Fool's Mate (checkmate)", () => {
    // 1. f3 e5 2. g4 Qh4#
    const g = play([[5, 1, 5, 2], [4, 6, 4, 4], [6, 1, 6, 3], [3, 7, 7, 3]]);
    expect(g.status).toBe("checkmate");
    expect(g.turn).toBe("w"); // white is mated
    expect(legalMoves(g).length).toBe(0);
  });

  it("flags check without mate", () => {
    // 1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6?? is not forced; just give a check: 1.e4 f6 2.Qh5+
    const g = play([[4, 1, 4, 3], [5, 6, 5, 5], [3, 0, 7, 4]]);
    expect(g.status).toBe("check");
    expect(legalMoves(g).length).toBeGreaterThan(0);
  });

  it("castles kingside (king + rook jump together)", () => {
    const g: ChessGame = { board: new Array(64).fill(null), turn: "w", castling: "KQkq", ep: -1, status: "play" };
    g.board[sq(4, 0)] = { t: "k", c: "w" };
    g.board[sq(7, 0)] = { t: "r", c: "w" }; // f1, g1 empty
    g.board[sq(4, 7)] = { t: "k", c: "b" };
    const ng = applyMove(g, { from: sq(4, 0), to: sq(6, 0) }); // e1-g1 castles
    expect(ng).not.toBeNull();
    expect(ng!.board[sq(6, 0)]?.t).toBe("k");
    expect(ng!.board[sq(5, 0)]?.t).toBe("r"); // rook hopped to f1
    expect(ng!.castling.includes("K")).toBe(false);
  });

  it("promotes a pawn to a queen", () => {
    // hand-craft: white pawn on a7, kings out of the way
    const g: ChessGame = { board: new Array(64).fill(null), turn: "w", castling: "", ep: -1, status: "play" };
    g.board[sq(0, 6)] = { t: "p", c: "w" };
    g.board[sq(4, 0)] = { t: "k", c: "w" };
    g.board[sq(4, 7)] = { t: "k", c: "b" };
    const ng = applyMove(g, { from: sq(0, 6), to: sq(0, 7), promo: "q" });
    expect(ng).not.toBeNull();
    expect(ng!.board[sq(0, 7)]).toEqual({ t: "q", c: "w" });
  });

  it("captures en passant", () => {
    // 1.e4 a6 2.e5 d5 3.exd6 e.p.
    const g = play([[4, 1, 4, 3], [0, 6, 0, 5], [4, 3, 4, 4], [3, 6, 3, 4]]);
    expect(g.ep).toBe(sq(3, 5)); // d6 is the ep target
    const ng = applyMove(g, { from: sq(4, 4), to: sq(3, 5) }); // e5xd6
    expect(ng).not.toBeNull();
    expect(ng!.board[sq(3, 4)]).toBeNull(); // the black d5 pawn was captured
    expect(ng!.board[sq(3, 5)]?.t).toBe("p");
  });

  it("draws by threefold repetition (knights shuffled back twice)", () => {
    const cyc: [number, number, number, number][] = [[1, 0, 2, 2], [1, 7, 2, 5], [2, 2, 1, 0], [2, 5, 1, 7]];
    const g = play([...cyc, ...cyc]); // the starting position recurs a 3rd time on the final move
    expect(g.status).toBe("draw");
    expect(g.drawReason).toBe("threefold");
  });

  it("draws by the fifty-move rule when the clock reaches 100 plies", () => {
    const g: ChessGame = { board: new Array(64).fill(null), turn: "w", castling: "", ep: -1, status: "play", halfmove: 99 };
    g.board[sq(4, 0)] = { t: "k", c: "w" }; g.board[sq(0, 0)] = { t: "q", c: "w" };
    g.board[sq(4, 7)] = { t: "k", c: "b" }; g.board[sq(7, 7)] = { t: "r", c: "b" }; // enough material (not "insufficient")
    const ng = applyMove(g, { from: sq(0, 0), to: sq(1, 0) }); // a quiet queen move -> halfmove hits 100
    expect(ng).not.toBeNull();
    expect(ng!.status).toBe("draw");
    expect(ng!.drawReason).toBe("fifty");
  });

  it("draws on insufficient material (bare kings, and K+B vs K)", () => {
    const kings: ChessGame = { board: new Array(64).fill(null), turn: "w", castling: "", ep: -1, status: "play" };
    kings.board[sq(4, 0)] = { t: "k", c: "w" }; kings.board[sq(4, 7)] = { t: "k", c: "b" };
    const a = applyMove(kings, { from: sq(4, 0), to: sq(3, 0) }); // K vs K
    expect(a!.status).toBe("draw"); expect(a!.drawReason).toBe("insufficient");
    const kb: ChessGame = { board: new Array(64).fill(null), turn: "w", castling: "", ep: -1, status: "play" };
    kb.board[sq(4, 0)] = { t: "k", c: "w" }; kb.board[sq(2, 0)] = { t: "b", c: "w" }; kb.board[sq(4, 7)] = { t: "k", c: "b" };
    const b = applyMove(kb, { from: sq(4, 0), to: sq(3, 0) }); // K+B vs K
    expect(b!.status).toBe("draw"); expect(b!.drawReason).toBe("insufficient");
  });

  it("does NOT draw while a pawn remains (mate still possible)", () => {
    const g: ChessGame = { board: new Array(64).fill(null), turn: "w", castling: "", ep: -1, status: "play" };
    g.board[sq(4, 0)] = { t: "k", c: "w" }; g.board[sq(0, 1)] = { t: "p", c: "w" }; g.board[sq(4, 7)] = { t: "k", c: "b" };
    const ng = applyMove(g, { from: sq(4, 0), to: sq(3, 0) });
    expect(ng!.status).not.toBe("draw");
  });

  it("isAttacked sees a rook down an open file", () => {
    const g: ChessGame = { board: new Array(64).fill(null), turn: "w", castling: "", ep: -1, status: "play" };
    g.board[sq(0, 0)] = { t: "r", c: "w" };
    expect(isAttacked(g.board, sq(0, 5), "w")).toBe(true);
    g.board[sq(0, 3)] = { t: "p", c: "b" }; // block
    expect(isAttacked(g.board, sq(0, 5), "w")).toBe(false);
  });
});
