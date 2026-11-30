import { createEmptyBoard } from './boardLayout';
import { createBag, drawTiles, RACK_SIZE, shuffle } from './letters';
import { boardHasTiles, commitPending, validateAndScore } from './rules';
import type { GameState, Letter, PendingPlacement, Player } from './types';

function fillRack(player: Player, bag: TileBag): { player: Player; bag: TileBag } {
  const need = RACK_SIZE - player.rack.length;
  if (need <= 0) return { player, bag };
  const { drawn, bag: nextBag } = drawTiles(bag, need);
  return {
    player: { ...player, rack: [...player.rack, ...drawn] },
    bag: nextBag,
  };
}

type TileBag = GameState['bag'];

/** Create a game for 2–4 players (default 2). */
export function createGame(names?: string[] | [string, string]): GameState {
  const playerNames =
    names && names.length >= 2 ? names.slice(0, 4) : ['Oyuncu 1', 'Oyuncu 2'];
  let bag = createBag();
  const players: Player[] = [];

  for (let i = 0; i < playerNames.length; i++) {
    const base: Player = { id: i, name: playerNames[i] ?? `Oyuncu ${i + 1}`, rack: [], score: 0 };
    const filled = fillRack(base, bag);
    bag = filled.bag;
    players.push(filled.player);
  }

  return {
    board: createEmptyBoard(),
    bag,
    players,
    currentPlayer: 0,
    pending: [],
    consecutivePasses: 0,
    phase: 'playing',
    lastMoveScore: 0,
    lastWords: [],
    message: 'İlk kelimeyi merkezden kur.',
    moveCount: 0,
    winner: null,
  };
}

function endIfNeeded(state: GameState): GameState {
  const n = state.players.length;
  // Classic: bag empty and a player empties rack
  if (state.bag.length === 0 && state.players.some((p) => p.rack.length === 0)) {
    return finalizeScores(state);
  }
  // All players passed twice in a row, or 2 passes when bag empty
  if (state.consecutivePasses >= 2 && state.bag.length === 0) {
    return finalizeScores(state);
  }
  if (state.consecutivePasses >= n * 2) {
    return finalizeScores(state);
  }
  return state;
}

function finalizeScores(state: GameState): GameState {
  const players = state.players.map((p) => {
    const leftover = p.rack.reduce((s, t) => s + t.points, 0);
    return { ...p, score: Math.max(0, p.score - leftover) };
  });

  let winner: GameState['winner'] = 'draw';
  let best = -1;
  for (const p of players) {
    if (p.score > best) {
      best = p.score;
      winner = p.id;
    } else if (p.score === best) {
      winner = 'draw';
    }
  }

  return {
    ...state,
    players,
    phase: 'ended',
    winner,
    message:
      winner === 'draw'
        ? 'Berabere!'
        : `${players[winner as number].name} kazandı!`,
  };
}

function switchTurn(state: GameState, message: string): GameState {
  const next = (state.currentPlayer + 1) % state.players.length;
  return {
    ...state,
    currentPlayer: next,
    pending: [],
    phase: 'passPhone',
    message,
  };
}

export function acknowledgePassPhone(state: GameState): GameState {
  if (state.phase !== 'passPhone') return state;
  return { ...state, phase: 'playing' };
}

export function placePending(
  state: GameState,
  tileId: string,
  row: number,
  col: number,
  blankAs?: Letter,
): GameState {
  if (state.phase !== 'playing') return state;
  const player = state.players[state.currentPlayer];
  if (!player) return state;
  const tile = player.rack.find((t) => t.id === tileId);
  if (!tile) return state;
  if (state.board[row][col].tile) return { ...state, message: 'Kare dolu.' };
  if (state.pending.some((p) => p.row === row && p.col === col)) {
    return { ...state, message: 'Kare dolu.' };
  }
  if (state.pending.some((p) => p.tileId === tileId)) {
    // move existing pending tile
    return {
      ...state,
      pending: state.pending.map((p) =>
        p.tileId === tileId ? { tileId, row, col, blankAs: blankAs ?? p.blankAs } : p,
      ),
      message: null,
    };
  }
  if (tile.isBlank && !blankAs) {
    return { ...state, message: 'Joker için harf seç.' };
  }

  const pending: PendingPlacement[] = [
    ...state.pending,
    { tileId, row, col, blankAs },
  ];
  return { ...state, pending, message: null };
}

export function recallTile(state: GameState, tileId: string): GameState {
  return {
    ...state,
    pending: state.pending.filter((p) => p.tileId !== tileId),
  };
}

export function recallAll(state: GameState): GameState {
  return { ...state, pending: [], message: null };
}

export function setBlankLetter(state: GameState, tileId: string, letter: Letter): GameState {
  return {
    ...state,
    pending: state.pending.map((p) => (p.tileId === tileId ? { ...p, blankAs: letter } : p)),
  };
}

export function confirmPlay(state: GameState): GameState {
  if (state.phase !== 'playing') return state;
  const player = state.players[state.currentPlayer];
  if (!player) return state;
  const first = !boardHasTiles(state.board);
  const result = validateAndScore(state.board, state.pending, player.rack, first);
  if (!result.ok) {
    return { ...state, message: result.error ?? 'Geçersiz hamle.' };
  }

  const { board, rack } = commitPending(state.board, state.pending, player.rack);
  let bag = state.bag;
  let updated: Player = {
    ...player,
    rack,
    score: player.score + (result.score ?? 0),
  };
  const filled = fillRack(updated, bag);
  updated = filled.player;
  bag = filled.bag;

  const players = state.players.map((p, i) => (i === state.currentPlayer ? updated : p));

  let next: GameState = {
    ...state,
    board,
    bag,
    players,
    pending: [],
    consecutivePasses: 0,
    lastMoveScore: result.score ?? 0,
    lastWords: result.words ?? [],
    moveCount: state.moveCount + 1,
    message: `+${result.score}: ${(result.words ?? []).join(', ')}`,
  };

  next = endIfNeeded(next);
  if (next.phase === 'ended') return next;
  return switchTurn(next, next.message ?? 'Hamle tamam.');
}

export function passTurn(state: GameState): GameState {
  if (state.phase !== 'playing') return state;
  let next: GameState = {
    ...state,
    pending: [],
    consecutivePasses: state.consecutivePasses + 1,
    message: `${state.players[state.currentPlayer]?.name ?? 'Oyuncu'} pas geçti.`,
  };
  next = endIfNeeded(next);
  if (next.phase === 'ended') return next;
  return switchTurn(next, next.message ?? 'Pas.');
}

export function exchangeTiles(state: GameState, tileIds: string[]): GameState {
  if (state.phase !== 'playing') return state;
  if (state.bag.length < tileIds.length) {
    return { ...state, message: 'Torba yetersiz; değiştirilemez.' };
  }
  if (tileIds.length === 0) return { ...state, message: 'Değişecek taş seç.' };

  const player = state.players[state.currentPlayer];
  if (!player) return state;
  const returning = player.rack.filter((t) => tileIds.includes(t.id));
  if (returning.length !== tileIds.length) {
    return { ...state, message: 'Geçersiz taş seçimi.' };
  }

  let bag = [...state.bag, ...returning];
  bag = shuffle(bag);
  const kept = player.rack.filter((t) => !tileIds.includes(t.id));
  const { drawn, bag: nextBag } = drawTiles(bag, returning.length);
  const updated: Player = { ...player, rack: [...kept, ...drawn] };
  const players = state.players.map((p, i) => (i === state.currentPlayer ? updated : p));

  const next: GameState = {
    ...state,
    bag: nextBag,
    players,
    pending: [],
    consecutivePasses: state.consecutivePasses + 1,
    message: `${player.name} taş değiştirdi.`,
  };
  return switchTurn(next, next.message ?? 'Taş değiştirildi.');
}
