/**
 * A small but complete chess engine (pure, no deps) — used by the server to validate moves and by the client
 * for the move-highlight UI. Full legal rules: castling, en passant, promotion, and check/checkmate/stalemate.
 *
 * Board indexing: 64 squares, `idx = rank*8 + file`, **rank 0 = White's home row** (so White pawns advance by
 * +rank). file/rank are 0..7. This matches how the giant board is laid out in the world (white on the west ranks).
 */

export type Color = "w" | "b";
export type PieceType = "p" | "n" | "b" | "r" | "q" | "k";
export interface Piece { t: PieceType; c: Color; }
export interface Move { from: number; to: number; promo?: PieceType; }
export interface ChessGame {
  board: (Piece | null)[];                                   // 64
  turn: Color;
  castling: string;                                          // subset of "KQkq"
  ep: number;                                                // en-passant target square, or -1
  status: "play" | "check" | "checkmate" | "stalemate" | "draw";
  drawReason?: "fifty" | "threefold" | "insufficient";       // why a "draw" status was reached
  halfmove?: number;                                         // plies since the last pawn move/capture (fifty-move rule)
  history?: string[];                                        // position keys since the last irreversible move (threefold)
  last?: { from: number; to: number };                       // last move, for board highlight
}

const FILE = (i: number) => i & 7;
const RANK = (i: number) => i >> 3;
const onB = (f: number, r: number) => f >= 0 && f < 8 && r >= 0 && r < 8;
const sqi = (f: number, r: number) => r * 8 + f;
const opp = (c: Color): Color => (c === "w" ? "b" : "w");

const KN = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KG = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const BD = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const RD = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function startGame(): ChessGame {
  const board: (Piece | null)[] = new Array(64).fill(null);
  const back: PieceType[] = ["r", "n", "b", "q", "k", "b", "n", "r"];
  for (let f = 0; f < 8; f++) {
    board[sqi(f, 0)] = { t: back[f]!, c: "w" };
    board[sqi(f, 1)] = { t: "p", c: "w" };
    board[sqi(f, 6)] = { t: "p", c: "b" };
    board[sqi(f, 7)] = { t: back[f]!, c: "b" };
  }
  const g: ChessGame = { board, turn: "w", castling: "KQkq", ep: -1, status: "play", halfmove: 0, history: [] };
  g.history = [posKey(g)];
  return g;
}

/** A compact position signature for repetition: piece placement + side to move + castling rights + ep square. */
function posKey(g: ChessGame): string {
  let s = "";
  for (let i = 0; i < 64; i++) { const p = g.board[i]; s += p ? (p.c === "w" ? p.t.toUpperCase() : p.t) : "."; }
  return s + g.turn + (g.castling || "-") + g.ep;
}

/** How many times the most recent position in `history` has occurred (3 ⇒ threefold repetition). */
function repeated(history: string[]): number {
  const last = history[history.length - 1];
  let n = 0; for (const k of history) if (k === last) n++;
  return n;
}

/** Neither side has enough material to deliver mate: K-K, K+minor-K, or K+B-K+B with same-coloured bishops. */
function insufficientMaterial(board: (Piece | null)[]): boolean {
  const minors: { sq: number; t: PieceType }[] = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i]; if (!p || p.t === "k") continue;
    if (p.t === "p" || p.t === "r" || p.t === "q") return false; // a pawn/rook/queen exists -> mate is possible
    minors.push({ sq: i, t: p.t });
  }
  if (minors.length <= 1) return true;                          // bare kings, or a single lone minor
  if (minors.length === 2 && minors[0]!.t === "b" && minors[1]!.t === "b") {
    const col = (s: number) => (FILE(s) + RANK(s)) & 1;
    if (col(minors[0]!.sq) === col(minors[1]!.sq)) return true; // all bishops on one colour -> no mate possible
  }
  return false;
}

/** Is `sq` attacked by any `by`-coloured piece on `board`? */
export function isAttacked(board: (Piece | null)[], sq: number, by: Color): boolean {
  const f0 = FILE(sq), r0 = RANK(sq);
  const pr = by === "w" ? -1 : 1; // a `by` pawn sits one rank "behind" the square it attacks
  for (const df of [-1, 1]) { const f = f0 + df, r = r0 + pr; if (onB(f, r)) { const p = board[sqi(f, r)]; if (p && p.c === by && p.t === "p") return true; } }
  for (const [df, dr] of KN) { const f = f0 + df!, r = r0 + dr!; if (onB(f, r)) { const p = board[sqi(f, r)]; if (p && p.c === by && p.t === "n") return true; } }
  for (const [df, dr] of KG) { const f = f0 + df!, r = r0 + dr!; if (onB(f, r)) { const p = board[sqi(f, r)]; if (p && p.c === by && p.t === "k") return true; } }
  for (const [df, dr] of BD) { let f = f0 + df!, r = r0 + dr!; while (onB(f, r)) { const p = board[sqi(f, r)]; if (p) { if (p.c === by && (p.t === "b" || p.t === "q")) return true; break; } f += df!; r += dr!; } }
  for (const [df, dr] of RD) { let f = f0 + df!, r = r0 + dr!; while (onB(f, r)) { const p = board[sqi(f, r)]; if (p) { if (p.c === by && (p.t === "r" || p.t === "q")) return true; break; } f += df!; r += dr!; } }
  return false;
}

function kingSq(board: (Piece | null)[], c: Color): number {
  for (let i = 0; i < 64; i++) { const p = board[i]; if (p && p.t === "k" && p.c === c) return i; }
  return -1;
}

/** Pseudo-legal moves for the side to move (ignores leaving own king in check). `only` limits to one square. */
function pseudo(game: ChessGame, only: number): Move[] {
  const { board, turn, ep, castling } = game;
  const moves: Move[] = [];
  const add = (from: number, to: number, promo?: PieceType) => moves.push(promo ? { from, to, promo } : { from, to });
  const PROMOS: PieceType[] = ["q", "r", "b", "n"];
  for (let i = 0; i < 64; i++) {
    if (only >= 0 && i !== only) continue;
    const p = board[i]; if (!p || p.c !== turn) continue;
    const f = FILE(i), r = RANK(i);
    if (p.t === "p") {
      const dir = turn === "w" ? 1 : -1, startR = turn === "w" ? 1 : 6, lastR = turn === "w" ? 7 : 0;
      const r1 = r + dir;
      if (onB(f, r1) && !board[sqi(f, r1)]) {
        if (r1 === lastR) for (const pr of PROMOS) add(i, sqi(f, r1), pr); else add(i, sqi(f, r1));
        const r2 = r + 2 * dir;
        if (r === startR && !board[sqi(f, r2)]) add(i, sqi(f, r2));
      }
      for (const df of [-1, 1]) {
        const cf = f + df, cr = r + dir; if (!onB(cf, cr)) continue;
        const t = sqi(cf, cr), tp = board[t];
        if ((tp && tp.c !== turn) || t === ep) { if (cr === lastR) for (const pr of PROMOS) add(i, t, pr); else add(i, t); }
      }
    } else if (p.t === "n") {
      for (const [df, dr] of KN) { const cf = f + df!, cr = r + dr!; if (onB(cf, cr)) { const tp = board[sqi(cf, cr)]; if (!tp || tp.c !== turn) add(i, sqi(cf, cr)); } }
    } else if (p.t === "k") {
      for (const [df, dr] of KG) { const cf = f + df!, cr = r + dr!; if (onB(cf, cr)) { const tp = board[sqi(cf, cr)]; if (!tp || tp.c !== turn) add(i, sqi(cf, cr)); } }
      const hR = turn === "w" ? 0 : 7, K = turn === "w" ? "K" : "k", Q = turn === "w" ? "Q" : "q", o = opp(turn);
      if (i === sqi(4, hR) && !isAttacked(board, i, o)) {
        if (castling.includes(K) && !board[sqi(5, hR)] && !board[sqi(6, hR)] && board[sqi(7, hR)]?.t === "r"
          && !isAttacked(board, sqi(5, hR), o) && !isAttacked(board, sqi(6, hR), o)) add(i, sqi(6, hR));
        if (castling.includes(Q) && !board[sqi(3, hR)] && !board[sqi(2, hR)] && !board[sqi(1, hR)] && board[sqi(0, hR)]?.t === "r"
          && !isAttacked(board, sqi(3, hR), o) && !isAttacked(board, sqi(2, hR), o)) add(i, sqi(2, hR));
      }
    } else {
      const dirs = p.t === "b" ? BD : p.t === "r" ? RD : [...BD, ...RD];
      for (const [df, dr] of dirs) { let cf = f + df!, cr = r + dr!; while (onB(cf, cr)) { const t = sqi(cf, cr), tp = board[t]; if (!tp) add(i, t); else { if (tp.c !== turn) add(i, t); break; } cf += df!; cr += dr!; } }
    }
  }
  return moves;
}

/** Apply a (already-legal) move to a fresh game object, handling ep/castling/promotion + rights. No status. */
function makeMove(game: ChessGame, m: Move): ChessGame {
  const board = game.board.slice();
  const p = board[m.from]!;
  let ep = -1, castling = game.castling;
  const f0 = FILE(m.from), r0 = RANK(m.from), f1 = FILE(m.to), r1 = RANK(m.to);
  if (p.t === "p" && m.to === game.ep && f0 !== f1 && !board[m.to]) board[sqi(f1, r0)] = null; // en-passant capture
  board[m.to] = m.promo ? { t: m.promo, c: p.c } : p;
  board[m.from] = null;
  if (p.t === "p" && Math.abs(r1 - r0) === 2) ep = sqi(f0, (r0 + r1) / 2);
  if (p.t === "k" && Math.abs(f1 - f0) === 2) { // move the castling rook too
    if (f1 === 6) { board[sqi(5, r0)] = board[sqi(7, r0)]!; board[sqi(7, r0)] = null; }
    else { board[sqi(3, r0)] = board[sqi(0, r0)]!; board[sqi(0, r0)] = null; }
  }
  const rm = (ch: string) => { castling = castling.replace(ch, ""); };
  if (p.t === "k") { if (p.c === "w") { rm("K"); rm("Q"); } else { rm("k"); rm("q"); } }
  for (const s of [m.from, m.to]) { if (s === sqi(0, 0)) rm("Q"); if (s === sqi(7, 0)) rm("K"); if (s === sqi(0, 7)) rm("q"); if (s === sqi(7, 7)) rm("k"); }
  return { board, turn: opp(game.turn), castling, ep, status: "play", last: { from: m.from, to: m.to } };
}

/** Fully-legal moves (own king not left in check). `only` (a square) limits to that piece — for the UI. */
export function legalMoves(game: ChessGame, only = -1): Move[] {
  const out: Move[] = [];
  for (const m of pseudo(game, only)) {
    const ng = makeMove(game, m);
    if (!isAttacked(ng.board, kingSq(ng.board, game.turn), opp(game.turn))) out.push(m);
  }
  return out;
}

/** Is the game finished (checkmate, stalemate, or a draw)? Decides when leaving a balcony resets the field. */
export const isGameOver = (g: ChessGame | null | undefined): boolean =>
  !!g && (g.status === "checkmate" || g.status === "stalemate" || g.status === "draw");

/** Validate + apply a move. Returns the new game (with status), or null if the move is illegal. */
export function applyMove(game: ChessGame, m: Move): ChessGame | null {
  if (isGameOver(game)) return null;
  const match = legalMoves(game, m.from).find((x) => x.to === m.to && (x.promo ?? null) === (m.promo ?? null));
  if (!match) return null;
  const ng = makeMove(game, match);
  // fifty-move clock + repetition history reset on an "irreversible" move (a pawn push or any capture, incl. ep)
  const mover = game.board[match.from]!;
  const captured = !!game.board[match.to] || (mover.t === "p" && match.to === game.ep && FILE(match.from) !== FILE(match.to));
  const irreversible = mover.t === "p" || captured;
  ng.halfmove = irreversible ? 0 : (game.halfmove ?? 0) + 1;
  const key = posKey(ng);
  ng.history = irreversible ? [key] : [...(game.history ?? [posKey(game)]), key];
  // status: mate/stalemate first (a king with no legal reply), then the draw rules
  const inChk = isAttacked(ng.board, kingSq(ng.board, ng.turn), opp(ng.turn));
  if (legalMoves(ng).length === 0) ng.status = inChk ? "checkmate" : "stalemate";
  else if (ng.halfmove >= 100) { ng.status = "draw"; ng.drawReason = "fifty"; }
  else if (repeated(ng.history) >= 3) { ng.status = "draw"; ng.drawReason = "threefold"; }
  else if (insufficientMaterial(ng.board)) { ng.status = "draw"; ng.drawReason = "insufficient"; }
  else ng.status = inChk ? "check" : "play";
  return ng;
}
