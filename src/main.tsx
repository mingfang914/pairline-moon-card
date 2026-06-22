import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type Player = "human" | "bot";
type Owner = Player | null;

type Card = {
  id: string;
  phase: number;
};

type Cell = {
  index: number;
  phase: number | null;
  owner: Owner;
  lastCombo: boolean;
  lastPlaced: boolean;
};

type Edge = {
  key: string;
  a: number;
  b: number;
  owner: Owner;
  active: boolean;
};

type ComboKind = "pair" | "balance" | "chain" | "full-cycle";

type Combo = {
  kind: ComboKind;
  cells: number[];
  points: number;
};

type MoveResult = {
  player: Player;
  phase: number;
  index: number;
  combos: Combo[];
  points: number;
  claimedCells: number[];
  claimedEdges: string[];
};

type GameState = {
  boardSize: number;
  board: Cell[];
  edges: Record<string, Edge>;
  deck: Card[];
  humanHand: Card[];
  botHand: Card[];
  scores: Record<Player, number>;
  turn: Player;
  selectedId: string | null;
  log: string[];
  moveCount: number;
  lastMove: MoveResult | null;
  winner: Player | "draw" | null;
};

const HAND_SIZE = 3;
const PHASES = [
  "New Moon",
  "Waxing Crescent",
  "First Quarter",
  "Waxing Gibbous",
  "Full Moon",
  "Waning Gibbous",
  "Last Quarter",
  "Waning Crescent",
];

const PHASE_LABELS = ["NM", "WC", "FQ", "WG", "FM", "NG", "LQ", "NC"];
const SCORE_TARGET = 120;

const phaseName = (phase: number) => PHASES[phase];

const makeCard = (phase: number): Card => ({
  id: crypto.randomUUID(),
  phase,
});

function shuffle<T>(items: T[]) {
  const next = [...items];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

const createDeck = (copies: number) =>
  shuffle(Array.from({ length: copies }, () => PHASES.map((_, phase) => makeCard(phase))).flat());

const drawCards = (deck: Card[], count: number, copies: number) => {
  let pool = [...deck];
  const drawn: Card[] = [];

  while (drawn.length < count) {
    if (pool.length === 0) pool = createDeck(copies);
    const card = pool.shift();
    if (card) drawn.push(card);
  }

  return { cards: drawn, deck: pool };
};

const getCellCoords = (index: number, size: number) => {
  const row = Math.floor(index / size);
  const col = index % size;
  const margin = size === 9 ? 6 : size === 7 ? 8 : size === 5 ? 10 : 15;
  const step = size > 1 ? (100 - 2 * margin) / (size - 1) : 0;
  return {
    x: margin + col * step,
    y: margin + row * step,
  };
};

const createBoard = (size: number): Cell[] =>
  Array.from({ length: size * size }, (_, index) => ({
    index,
    phase: null,
    owner: null,
    lastCombo: false,
    lastPlaced: false,
  }));

const edgeKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

const createEdges = (size: number): Record<string, Edge> => {
  const edges: Record<string, Edge> = {};
  const cellCount = size * size;

  for (let index = 0; index < cellCount; index += 1) {
    const row = Math.floor(index / size);
    const col = index % size;

    if (col < size - 1) {
      const b = index + 1;
      edges[edgeKey(index, b)] = { key: edgeKey(index, b), a: index, b, owner: null, active: false };
    }

    if (row < size - 1) {
      const b = index + size;
      edges[edgeKey(index, b)] = { key: edgeKey(index, b), a: index, b, owner: null, active: false };
    }
  }

  return edges;
};

const neighborsOf = (index: number, size: number) => {
  const row = Math.floor(index / size);
  const col = index % size;
  const neighbors: number[] = [];

  if (row > 0) neighbors.push(index - size);
  if (row < size - 1) neighbors.push(index + size);
  if (col > 0) neighbors.push(index - 1);
  if (col < size - 1) neighbors.push(index + 1);

  return neighbors;
};

const samePhase = (a: number, b: number) => a === b;
const balancedPhase = (a: number, b: number) => (a + 4) % PHASES.length === b;
const nextPhase = (a: number, b: number) => (a + 1) % PHASES.length === b;
const prevPhase = (a: number, b: number) => (a + PHASES.length - 1) % PHASES.length === b;

const unique = <T,>(values: T[]) => Array.from(new Set(values));

function comboEdges(cells: number[]) {
  const edges: string[] = [];
  for (let i = 1; i < cells.length; i += 1) {
    edges.push(edgeKey(cells[i - 1], cells[i]));
  }
  return edges;
}

function containsAllPhases(board: Cell[], cells: number[]) {
  return new Set(cells.map((cellIndex) => board[cellIndex].phase)).size === PHASES.length;
}

function findCyclePaths(board: Cell[], placedIndex: number, size: number): Combo[] {
  const combos: Combo[] = [];

  const walk = (path: number[], direction: 1 | -1) => {
    const current = path[path.length - 1];
    const currentPhase = board[current].phase;
    if (currentPhase === null) return;

    for (const next of neighborsOf(current, size)) {
      if (path.includes(next)) continue;
      const nextCell = board[next];
      if (nextCell.phase === null) continue;

      const valid =
        direction === 1
          ? nextPhase(currentPhase, nextCell.phase)
          : prevPhase(currentPhase, nextCell.phase);

      if (!valid) continue;

      const nextPath = [...path, next];
      if (nextPath.length >= 3) {
        const fullCycle = nextPath.length === PHASES.length && containsAllPhases(board, nextPath);
        combos.push({
          kind: fullCycle ? "full-cycle" : "chain",
          cells: nextPath,
          points: fullCycle ? 24 : nextPath.length + 1,
        });
      }

      if (nextPath.length < PHASES.length) walk(nextPath, direction);
    }
  };

  walk([placedIndex], 1);
  walk([placedIndex], -1);

  return combos;
}

function dedupeCombos(combos: Combo[]) {
  const seen = new Set<string>();
  return combos.filter((combo) => {
    const signature = `${combo.kind}:${[...combo.cells].sort((a, b) => a - b).join("-")}`;
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}

function findCombos(board: Cell[], placedIndex: number, size: number): Combo[] {
  const placed = board[placedIndex];
  if (placed.phase === null) return [];

  const pairCombos = neighborsOf(placedIndex, size).flatMap<Combo>((neighborIndex) => {
    const neighbor = board[neighborIndex];
    if (neighbor.phase === null) return [];

    if (samePhase(placed.phase!, neighbor.phase)) {
      return [{ kind: "pair", cells: [placedIndex, neighborIndex], points: 3 }];
    }

    if (balancedPhase(placed.phase!, neighbor.phase)) {
      return [{ kind: "balance", cells: [placedIndex, neighborIndex], points: 5 }];
    }

    return [];
  });

  const cycles = findCyclePaths(board, placedIndex, size).sort((a, b) => {
    if (a.kind === "full-cycle" && b.kind !== "full-cycle") return -1;
    if (b.kind === "full-cycle" && a.kind !== "full-cycle") return 1;
    return b.cells.length - a.cells.length || b.points - a.points;
  });

  return dedupeCombos([...pairCombos, ...cycles]).slice(0, 4);
}

function summarizeCombos(combos: Combo[]) {
  if (combos.length === 0) return "khong tao combo";

  const labels = combos.map((combo) => {
    if (combo.kind === "pair") return "cap cung pha";
    if (combo.kind === "balance") return "cap doi pha";
    if (combo.kind === "full-cycle") return "Lunar Cycle 8 pha";
    return `chuoi ${combo.cells.length} pha`;
  });

  return labels.join(", ");
}

function comboTitle(combos: Combo[]) {
  if (combos.some((combo) => combo.kind === "full-cycle")) return "Lunar Cycle!";
  if (combos.some((combo) => combo.kind === "chain")) return "Moon Chain";
  if (combos.some((combo) => combo.kind === "balance")) return "Full Pair";
  if (combos.some((combo) => combo.kind === "pair")) return "Phase Pair";
  return "Placed";
}

function applyMove(state: GameState, player: Player, card: Card, index: number): GameState {
  const size = state.boardSize;
  if (state.winner || state.turn !== player || state.board[index].phase !== null) return state;

  const nextBoard = state.board.map((cell) => ({ ...cell, lastCombo: false, lastPlaced: false }));
  const nextEdges = Object.fromEntries(
    Object.entries(state.edges).map(([key, edge]) => [key, { ...edge, active: false }]),
  ) as Record<string, Edge>;

  nextBoard[index] = {
    ...nextBoard[index],
    phase: card.phase,
    owner: player,
    lastCombo: true,
    lastPlaced: true,
  };

  const combos = findCombos(nextBoard, index, size);
  const claimedCells = unique(combos.flatMap((combo) => combo.cells));
  const claimedEdges = unique(combos.flatMap((combo) => comboEdges(combo.cells)));

  for (const cellIndex of claimedCells) {
    nextBoard[cellIndex] = {
      ...nextBoard[cellIndex],
      owner: player,
      lastCombo: true,
    };
  }

  for (const key of claimedEdges) {
    if (!nextEdges[key]) continue;
    nextEdges[key] = {
      ...nextEdges[key],
      owner: player,
      active: true,
    };
  }

  const comboPoints = combos.reduce((total, combo) => total + combo.points, 0);
  const territoryBonus = claimedCells.length > 0 ? claimedCells.length : 0;
  const edgeBonus = claimedEdges.length;
  const points = comboPoints + territoryBonus + edgeBonus;
  const scores = {
    ...state.scores,
    [player]: state.scores[player] + points,
  };

  const handKey = player === "human" ? "humanHand" : "botHand";
  const handAfterPlay = state[handKey].filter((item) => item.id !== card.id);
  const copies = Math.ceil((size * size + 8) / 8);
  const drawn = drawCards(state.deck, nextBoard.some((cell) => cell.phase === null) ? 1 : 0, copies);
  const nextHand = [...handAfterPlay, ...drawn.cards];

  const moveCount = state.moveCount + 1;
  const filled = moveCount >= size * size;

  let finalScores = { ...scores };
  let territoryBonusAdded = { human: 0, bot: 0 };

  if (filled) {
    const humanCellsCount = nextBoard.filter((cell) => cell.owner === "human").length;
    const botCellsCount = nextBoard.filter((cell) => cell.owner === "bot").length;

    const humanEdgesCount = Object.values(nextEdges).filter((edge) => edge.owner === "human").length;
    const botEdgesCount = Object.values(nextEdges).filter((edge) => edge.owner === "bot").length;

    territoryBonusAdded.human = humanCellsCount + humanEdgesCount;
    territoryBonusAdded.bot = botCellsCount + botEdgesCount;

    finalScores.human += territoryBonusAdded.human;
    finalScores.bot += territoryBonusAdded.bot;
  }

  const winner = filled
    ? finalScores.human === finalScores.bot
      ? "draw"
      : finalScores.human > finalScores.bot
        ? "human"
        : "bot"
    : null;

  const moveResult: MoveResult = {
    player,
    phase: card.phase,
    index,
    combos,
    points,
    claimedCells,
    claimedEdges,
  };

  const logLine = `${player === "human" ? "Bạn" : "Bot"} đặt ${phaseName(card.phase)} ở ${
    Math.floor(index / size) + 1
  }-${(index % size) + 1}: ${summarizeCombos(combos)} (+${points})`;

  const nextLog = [logLine, ...state.log];
  if (filled) {
    nextLog.unshift(
      `Hết cờ! Cộng điểm lãnh địa: Bạn +${territoryBonusAdded.human}, Bot +${territoryBonusAdded.bot}. Điểm chung cuộc: Bạn ${finalScores.human} - Bot ${finalScores.bot}.`
    );
  }

  return {
    ...state,
    board: nextBoard,
    edges: nextEdges,
    deck: drawn.deck,
    [handKey]: nextHand,
    scores: finalScores,
    turn: winner ? state.turn : player === "human" ? "bot" : "human",
    selectedId: player === "human" ? null : state.selectedId,
    log: nextLog.slice(0, 8),
    moveCount,
    lastMove: moveResult,
    winner,
  };
}

function evaluateMove(state: GameState, card: Card, index: number, player: Player) {
  const size = state.boardSize;
  const board = state.board.map((cell) => ({ ...cell, lastCombo: false, lastPlaced: false }));
  board[index] = { ...board[index], phase: card.phase, owner: player };
  const combos = findCombos(board, index, size);
  const claimed = unique(combos.flatMap((combo) => combo.cells));
  const edges = unique(combos.flatMap((combo) => comboEdges(combo.cells)));
  const stealValue = claimed.filter((cellIndex) => state.board[cellIndex].owner === "human").length;
  const fullCycleBonus = combos.some((combo) => combo.kind === "full-cycle") ? 30 : 0;
  const center = (size - 1) / 2;
  const centerBias = center - Math.abs(Math.floor(index / size) - center) * 0.15 - Math.abs((index % size) - center) * 0.15;
  return (
    combos.reduce((total, combo) => total + combo.points, 0) +
    claimed.length +
    edges.length +
    stealValue * 1.4 +
    fullCycleBonus +
    centerBias
  );
}

function chooseBotMove(state: GameState) {
  const size = state.boardSize;
  const empties = state.board.filter((cell) => cell.phase === null).map((cell) => cell.index);
  const candidates = state.botHand.flatMap((card) =>
    empties.map((index) => ({
      card,
      index,
      value: evaluateMove(state, card, index, "bot") + Math.random() * 1.1,
    })),
  );

  candidates.sort((a, b) => b.value - a.value);
  const shortlist = candidates.slice(0, Math.min(6, candidates.length));
  return shortlist[Math.floor(Math.random() * shortlist.length)] ?? candidates[0];
}

const initialGame = (boardSize = 7): GameState => {
  const copies = Math.ceil((boardSize * boardSize + 8) / 8);
  const firstDeck = createDeck(copies);
  const humanDraw = drawCards(firstDeck, HAND_SIZE, copies);
  const botDraw = drawCards(humanDraw.deck, HAND_SIZE, copies);

  return {
    boardSize,
    board: createBoard(boardSize),
    edges: createEdges(boardSize),
    deck: botDraw.deck,
    humanHand: humanDraw.cards,
    botHand: botDraw.cards,
    scores: { human: 0, bot: 0 },
    turn: "human",
    selectedId: null,
    log: ["Ván mới bắt đầu. Bạn đi trước."],
    moveCount: 0,
    lastMove: null,
    winner: null,
  };
};

function Starfield() {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animationFrameId: number;
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const handleResize = () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };
    window.addEventListener("resize", handleResize);

    const stars: { x: number; y: number; size: number; speed: number; phase: number }[] = [];
    const starCount = Math.floor((width * height) / 10000);
    for (let i = 0; i < starCount; i++) {
      stars.push({
        x: Math.random() * width,
        y: Math.random() * height,
        size: Math.random() * 1.5 + 0.3,
        speed: Math.random() * 0.015 + 0.003,
        phase: Math.random() * Math.PI * 2,
      });
    }

    // Interactive mouse trail particles
    const trailParticles: {
      x: number;
      y: number;
      vx: number;
      vy: number;
      size: number;
      color: string;
      alpha: number;
      decay: number;
    }[] = [];

    const handleMouseMove = (e: MouseEvent) => {
      for (let i = 0; i < 2; i++) {
        trailParticles.push({
          x: e.clientX,
          y: e.clientY,
          vx: (Math.random() - 0.5) * 1.5,
          vy: (Math.random() - 0.5) * 1.5 - 0.25, // upward drift
          size: Math.random() * 2 + 0.8,
          color: Math.random() < 0.6 ? "#ffe08a" : "#a9f2ff", // Gold or Cyan sparks
          alpha: 1.0,
          decay: Math.random() * 0.022 + 0.014,
        });
      }
    };

    window.addEventListener("mousemove", handleMouseMove);

    let shootingStar: {
      x: number;
      y: number;
      dx: number;
      dy: number;
      length: number;
      life: number;
      maxLife: number;
    } | null = null;

    const spawnShootingStar = () => {
      const startX = Math.random() * width;
      const startY = Math.random() * (height / 3);
      const angle = Math.PI / 6 + Math.random() * (Math.PI / 6);
      const speed = Math.random() * 6 + 4;
      const maxLife = Math.random() * 25 + 15;
      shootingStar = {
        x: startX,
        y: startY,
        dx: Math.cos(angle) * speed,
        dy: Math.sin(angle) * speed,
        length: Math.random() * 60 + 30,
        life: maxLife,
        maxLife,
      };
    };

    const render = () => {
      ctx.clearRect(0, 0, width, height);

      // Deep celestial radial background
      const bgGrad = ctx.createRadialGradient(
        width / 2,
        height / 2,
        0,
        width / 2,
        height / 2,
        Math.max(width, height) * 0.8
      );
      bgGrad.addColorStop(0, "#0e111a");
      bgGrad.addColorStop(0.5, "#08090e");
      bgGrad.addColorStop(1, "#030406");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Draw soft celestial nebula glows
      ctx.save();
      ctx.globalCompositeOperation = "screen";

      // Gold Nebula
      const nebGold = ctx.createRadialGradient(
        width * 0.15,
        height * 0.25,
        0,
        width * 0.15,
        height * 0.25,
        Math.min(width, height) * 0.4
      );
      nebGold.addColorStop(0, "rgba(242, 199, 102, 0.05)");
      nebGold.addColorStop(0.6, "rgba(201, 167, 255, 0.02)");
      nebGold.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = nebGold;
      ctx.beginPath();
      ctx.arc(width * 0.15, height * 0.25, Math.min(width, height) * 0.4, 0, Math.PI * 2);
      ctx.fill();

      // Bot Cyan Nebula
      const nebCyan = ctx.createRadialGradient(
        width * 0.85,
        height * 0.7,
        0,
        width * 0.85,
        height * 0.7,
        Math.min(width, height) * 0.45
      );
      nebCyan.addColorStop(0, "rgba(117, 208, 223, 0.05)");
      nebCyan.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = nebCyan;
      ctx.beginPath();
      ctx.arc(width * 0.85, height * 0.7, Math.min(width, height) * 0.45, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // Stars twinkling
      ctx.fillStyle = "#f6f0df";
      for (const star of stars) {
        star.phase += star.speed;
        const alpha = 0.2 + (Math.sin(star.phase) + 1) * 0.4;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1.0;

      // Draw and update mouse trail particles
      for (let i = trailParticles.length - 1; i >= 0; i--) {
        const p = trailParticles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.alpha -= p.decay;

        if (p.alpha <= 0) {
          trailParticles.splice(i, 1);
          continue;
        }

        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;
        
        ctx.shadowBlur = 6;
        ctx.shadowColor = p.color;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Shooting star logic
      if (shootingStar) {
        shootingStar.x += shootingStar.dx;
        shootingStar.y += shootingStar.dy;
        shootingStar.life--;

        const ratio = shootingStar.life / shootingStar.maxLife;
        ctx.strokeStyle = `rgba(255, 230, 160, ${ratio})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(shootingStar.x, shootingStar.y);
        ctx.lineTo(shootingStar.x - shootingStar.dx * 2.5, shootingStar.y - shootingStar.dy * 2.5);
        ctx.stroke();

        if (shootingStar.life <= 0) {
          shootingStar = null;
        }
      } else {
        if (Math.random() < 0.0008) {
          spawnShootingStar();
        }
      }

      animationFrameId = requestAnimationFrame(render);
    };

    render();

    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("mousemove", handleMouseMove);
      cancelAnimationFrame(animationFrameId);
    };
  }, []);

  return <canvas ref={canvasRef} style={{ position: "fixed", inset: 0, zIndex: -1, pointerEvents: "none" }} />;
}

function FloatingClouds() {
  const clouds = [
    { id: 1, top: "12%", delay: "0s", duration: "68s", scale: 0.85 },
    { id: 2, top: "35%", delay: "-22s", duration: "84s", scale: 0.65 },
    { id: 3, top: "62%", delay: "-10s", duration: "76s", scale: 0.75 },
    { id: 4, top: "80%", delay: "-40s", duration: "90s", scale: 0.55 },
  ];

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden", pointerEvents: "none", zIndex: -1 }}>
      {clouds.map((cloud) => (
        <svg
          key={cloud.id}
          className="doodle-cloud"
          viewBox="0 0 120 80"
          width={120 * cloud.scale}
          height={80 * cloud.scale}
          style={{
            top: cloud.top,
            animationDelay: cloud.delay,
            animationDuration: cloud.duration,
            position: "absolute",
          }}
        >
          <path
            d="M 20 55 A 15 15 0 0 1 38 28 A 22 22 0 0 1 74 24 A 18 18 0 0 1 96 44 A 15 15 0 0 1 85 65 L 20 65 Z"
            fill="#ffffff"
            opacity="0.08"
          />
          <path
            d="M 20 55 A 15 15 0 0 1 38 28 A 22 22 0 0 1 74 24 A 18 18 0 0 1 96 44"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.2"
            opacity="0.15"
          />
        </svg>
      ))}
    </div>
  );
}

function GlobalSvgDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute", zIndex: -100, pointerEvents: "none" }}>
      <defs>
        <radialGradient id="moon-dark-side" cx="30%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#1c1d2d" />
          <stop offset="60%" stopColor="#0f101c" />
          <stop offset="100%" stopColor="#07080f" />
        </radialGradient>
        
        <radialGradient id="moon-light-side" cx="40%" cy="40%" r="60%">
          <stop offset="0%" stopColor="#fff8e5" />
          <stop offset="50%" stopColor="#fcd374" />
          <stop offset="100%" stopColor="#d69a1d" />
        </radialGradient>

        <radialGradient id="gold-glow-ring" cx="50%" cy="50%" r="50%">
          <stop offset="85%" stopColor="#ffe08a" stopOpacity="0" />
          <stop offset="100%" stopColor="#ffe08a" stopOpacity="0.45" />
        </radialGradient>

        <linearGradient id="gold-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#fff5d6" />
          <stop offset="35%" stopColor="#ffe08a" />
          <stop offset="70%" stopColor="#d69a1d" />
          <stop offset="100%" stopColor="#966c22" />
        </linearGradient>

        <linearGradient id="bot-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#f0feff" />
          <stop offset="35%" stopColor="#a9f2ff" />
          <stop offset="70%" stopColor="#43a0b0" />
          <stop offset="100%" stopColor="#205f6a" />
        </linearGradient>

        <filter id="moon-glow-subtle" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="1.2" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
    </svg>
  );
}

function MoonSvg({ phase, size = 48, className = "" }: { phase: number; size?: number; className?: string }) {
  const clipId = React.useId().replace(/:/g, "-");
  let litPath = "";
  if (phase === 1) {
    // Waxing Crescent
    litPath = "M 50 5 A 45 45 0 0 1 50 95 A 19 45 0 0 0 50 5 Z";
  } else if (phase === 2) {
    // First Quarter
    litPath = "M 50 5 A 45 45 0 0 1 50 95 L 50 5 Z";
  } else if (phase === 3) {
    // Waxing Gibbous
    litPath = "M 50 5 A 45 45 0 0 1 50 95 A 19 45 0 0 1 50 5 Z";
  } else if (phase === 4) {
    // Full Moon
    litPath = "M 50 5 A 45 45 0 1 1 50 95 A 45 45 0 1 1 50 5 Z";
  } else if (phase === 5) {
    // Waning Gibbous
    litPath = "M 50 5 A 45 45 0 0 0 50 95 A 19 45 0 0 0 50 5 Z";
  } else if (phase === 6) {
    // Last Quarter
    litPath = "M 50 5 A 45 45 0 0 0 50 95 L 50 5 Z";
  } else if (phase === 7) {
    // Waning Crescent
    litPath = "M 50 5 A 45 45 0 0 0 50 95 A 19 45 0 0 1 50 5 Z";
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={`moon-svg ${className}`}
      aria-hidden="true"
    >
      <defs>
        {phase > 0 && (
          <clipPath id={clipId}>
            <path d={litPath} />
          </clipPath>
        )}
      </defs>

      {/* Dark shadowed background */}
      <circle cx="50" cy="50" r="45" fill="url(#moon-dark-side)" />
      
      {/* Faint dark side craters */}
      <g opacity="0.12" fill="#1b1c2b">
        <circle cx="35" cy="40" r="6" />
        <circle cx="68" cy="30" r="4" />
        <circle cx="45" cy="65" r="8" />
        <circle cx="62" cy="72" r="5" />
      </g>

      {/* Sleeping Face on Dark Side */}
      <g opacity="0.35" stroke="#a3adc2" strokeWidth="1.5" strokeLinecap="round" fill="none">
        {/* Left sleeping eye */}
        <path d="M 37 47 Q 41 50 45 47" />
        {/* Right sleeping eye */}
        <path d="M 55 47 Q 59 50 63 47" />
        {/* Sleeping mouth */}
        <path d="M 48 54 Q 50 56 52 54" />
      </g>

      {/* Golden illuminated side */}
      {phase > 0 && (
        <g clipPath={`url(#${clipId})`}>
          <path d={litPath} fill="url(#moon-light-side)" filter="url(#moon-glow-subtle)" />
          
          {/* Detailed craters on the illuminated part */}
          <g opacity="0.15" fill="#9e6d0a">
            <circle cx="35" cy="40" r="6" />
            <circle cx="68" cy="30" r="4" />
            <circle cx="45" cy="65" r="8" />
            <circle cx="62" cy="72" r="5" />
            <circle cx="30" cy="58" r="3" />
            <circle cx="52" cy="20" r="4" />
          </g>

          {/* Awake/Smiling Face on Lit Side */}
          <g stroke="#5d3e09" strokeWidth="1.8" strokeLinecap="round" fill="none" opacity="0.8">
            {/* Left smiling eye */}
            <path d="M 37 45 Q 41 41 45 45" />
            {/* Right smiling eye */}
            <path d="M 55 45 Q 59 41 63 45" />
            {/* Smiling mouth */}
            <path d="M 46 52 Q 50 55 54 52" />
          </g>
          {/* Cute pink cheeks */}
          <g opacity="0.5" fill="#ff7f7f">
            <circle cx="33" cy="49" r="3.5" />
            <circle cx="67" cy="49" r="3.5" />
          </g>
        </g>
      )}

      {/* Ring glow for New Moon */}
      {phase === 0 && (
        <circle cx="50" cy="50" r="45" stroke="url(#gold-glow-ring)" strokeWidth="1.8" fill="none" opacity="0.7" />
      )}
    </svg>
  );
}

function ScrambleText({ text }: { text: string | number }) {
  const [displayText, setDisplayText] = useState(String(text));
  const targetText = String(text);

  useEffect(() => {
    let shuffles = 0;
    const maxShuffles = 8;
    const chars = "✵☾☉★✧✦☄0123456789";

    if (displayText === targetText) return;

    const interval = setInterval(() => {
      if (shuffles >= maxShuffles) {
        clearInterval(interval);
        setDisplayText(targetText);
      } else {
        let result = "";
        for (let i = 0; i < targetText.length; i++) {
          if (targetText[i] === " " || targetText[i] === "-" || targetText[i] === "+") {
            result += targetText[i];
          } else {
            result += chars[Math.floor(Math.random() * chars.length)];
          }
        }
        setDisplayText(result);
        shuffles++;
      }
    }, 45);

    return () => clearInterval(interval);
  }, [text]);

  return <>{displayText}</>;
}

function CardButton({
  card,
  selected,
  disabled,
  onClick,
}: {
  card: Card;
  selected: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const [style, setStyle] = useState<React.CSSProperties>({});

  const handleMouseMove = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const xc = rect.width / 2;
    const yc = rect.height / 2;

    const tiltX = -(y - yc) / (yc / 10);
    const tiltY = (x - xc) / (xc / 10);

    const shineX = (x / rect.width) * 100;
    const shineY = (y / rect.height) * 100;

    setStyle({
      transform: `translateY(-6px) rotateX(${tiltX}deg) rotateY(${tiltY}deg) scale(1.05)`,
      boxShadow: `0 14px 28px rgba(242, 199, 102, 0.2), 0 0 15px rgba(242, 199, 102, 0.1)`,
      zIndex: 10,
      ["--shine-x" as any]: `${shineX}%`,
      ["--shine-y" as any]: `${shineY}%`,
      ["--shine-opacity" as any]: 0.45,
    });
  };

  const handleMouseLeave = () => {
    setStyle({
      transform: "none",
      boxShadow: "none",
      zIndex: 1,
      ["--shine-opacity" as any]: 0,
    });
  };

  return (
    <button
      className={`hand-card ${selected ? "selected" : ""}`}
      disabled={disabled}
      onClick={onClick}
      aria-pressed={selected}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      style={style}
    >
      <div className="card-inner">
        <div className="card-corner-decor tl" />
        <div className="card-corner-decor tr" />
        <div className="card-corner-decor bl" />
        <div className="card-corner-decor br" />
        
        {/* Holographic reflection shine overlay */}
        <div className="card-shine" />
        
        <div className="card-moon-frame">
          <MoonSvg phase={card.phase} size={42} />
        </div>
        
        <div className="card-info">
          <strong className="card-abbr">{PHASE_LABELS[card.phase]}</strong>
          <span className="card-name">{phaseName(card.phase)}</span>
        </div>
      </div>
    </button>
  );
}

function edgeLine(edge: Edge, size: number) {
  const a = getCellCoords(edge.a, size);
  const b = getCellCoords(edge.b, size);
  return { ax: a.x, ay: a.y, bx: b.x, by: b.y };
}

function Astrolabe({ board, lastMove }: { board: Cell[]; lastMove: MoveResult | null }) {
  const ownedCounts = useMemo(() => {
    return PHASES.map((_, phase) => board.filter((cell) => cell.phase === phase).length);
  }, [board]);

  const needleAngle = useMemo(() => {
    return lastMove ? lastMove.phase * 45 - 90 : -90;
  }, [lastMove]);

  return (
    <div className="astrolabe-panel">
      <h2>Astrolabe Chu Kỳ</h2>
      <div className="astrolabe-viewport">
        <svg viewBox="0 0 200 200" className="astrolabe-svg">
          {/* Rotating coaxial gears */}
          <circle cx="100" cy="100" r="92" stroke="url(#gold-grad)" strokeWidth="0.8" strokeDasharray="3 3" fill="none" opacity="0.3" className="astrolabe-gear-outer" />
          <circle cx="100" cy="100" r="88" stroke="url(#gold-grad)" strokeWidth="1.8" fill="none" opacity="0.7" />
          <circle cx="100" cy="100" r="68" stroke="#2c354a" strokeWidth="1" fill="none" />
          <circle cx="100" cy="100" r="50" stroke="#1d2333" strokeWidth="1.5" strokeDasharray="4 4" fill="none" className="astrolabe-gear-inner" />
          
          {/* Earth core */}
          <circle cx="100" cy="100" r="8" fill="#151924" stroke="#4ca3b3" strokeWidth="1.5" />
          <circle cx="100" cy="100" r="3" fill="#75d0df" />
          <circle cx="100" cy="100" r="14" stroke="rgba(117, 208, 223, 0.15)" strokeWidth="1" fill="none" />

          {/* Clock-like tick marks */}
          {Array.from({ length: 24 }).map((_, i) => {
            const angle = (i * 15 * Math.PI) / 180;
            const x1 = 100 + 84 * Math.cos(angle);
            const y1 = 100 + 84 * Math.sin(angle);
            const x2 = 100 + (i % 3 === 0 ? 79 : 82) * Math.cos(angle);
            const y2 = 100 + (i % 3 === 0 ? 79 : 82) * Math.sin(angle);
            return (
              <line
                key={i}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="url(#gold-grad)"
                strokeWidth={i % 3 === 0 ? 1.2 : 0.6}
                opacity="0.4"
              />
            );
          })}

          {/* Render the 8 Moon phases and counts */}
          {PHASES.map((_, index) => {
            const angleDeg = index * 45 - 90;
            const angleRad = (angleDeg * Math.PI) / 180;
            
            // Placement radius for moons
            const mRadius = 60;
            const mx = 100 + mRadius * Math.cos(angleRad);
            const my = 100 + mRadius * Math.sin(angleRad);
            
            // Placement radius for badges/labels
            const bRadius = 80;
            const bx = 100 + bRadius * Math.cos(angleRad);
            const by = 100 + bRadius * Math.sin(angleRad);

            const active = lastMove && lastMove.phase === index;

            return (
              <g key={index} className={`astrolabe-group ${active ? "active" : ""}`}>
                {/* Dotted alignment line */}
                <line x1="100" y1="100" x2={mx} y2={my} stroke="#2c354a" strokeWidth="0.8" strokeDasharray="2 2" />

                {/* Moon Node */}
                <circle cx={mx} cy={my} r="14" fill="#0d1017" stroke={active ? "url(#gold-grad)" : "#202737"} strokeWidth={active ? 1.5 : 1} />
                <g transform={`translate(${mx - 10}, ${my - 10})`}>
                  <MoonSvg phase={index} size={20} />
                </g>

                {/* Info badge (abbreviation + count) */}
                <g transform={`translate(${bx}, ${by})`}>
                  <circle r="7.5" fill="#141822" stroke="#2b354a" strokeWidth="0.8" />
                  <text textAnchor="middle" dominantBaseline="central" fill={ownedCounts[index] > 0 ? "#ffe08a" : "#808a9c"} fontSize="9.5" fontWeight="bold">
                    {ownedCounts[index]}
                  </text>
                  <text
                    x={bx > 100 ? 11 : -11}
                    textAnchor={bx > 100 ? "start" : "end"}
                    dominantBaseline="central"
                    fill={active ? "#ffe08a" : "#6c788e"}
                    fontSize="8.5"
                    fontWeight="800"
                    fontFamily="Outfit"
                  >
                    {PHASE_LABELS[index]}
                  </text>
                </g>
              </g>
            );
          })}

          {/* Rotating Astrolabe Needle */}
          <g>
            {/* Soft Shadow */}
            <line
              x1="100"
              y1="100"
              x2="100"
              y2="46"
              stroke="#000000"
              strokeWidth="4"
              strokeLinecap="round"
              opacity="0.35"
              style={{
                transform: `rotate(${needleAngle + 90}deg)`,
                transformOrigin: "100px 100px",
                transition: "transform 0.8s cubic-bezier(0.34, 1.56, 0.64, 1)",
              }}
            />
            {/* Golden Needle Light Glow */}
            <line
              x1="100"
              y1="100"
              x2="100"
              y2="44"
              stroke="rgba(255, 224, 138, 0.45)"
              strokeWidth="5.5"
              strokeLinecap="round"
              style={{
                transform: `rotate(${needleAngle + 90}deg)`,
                transformOrigin: "100px 100px",
                transition: "transform 0.8s cubic-bezier(0.34, 1.56, 0.64, 1)",
              }}
            />
            {/* Golden Core Needle */}
            <line
              x1="100"
              y1="100"
              x2="100"
              y2="44"
              stroke="url(#gold-grad)"
              strokeWidth="2.2"
              strokeLinecap="round"
              style={{
                transform: `rotate(${needleAngle + 90}deg)`,
                transformOrigin: "100px 100px",
                transition: "transform 0.8s cubic-bezier(0.34, 1.56, 0.64, 1)",
              }}
            />
            {/* Center Pivot Pin */}
            <circle cx="100" cy="100" r="5" fill="#ffe08a" stroke="#966c22" strokeWidth="1" />
            <circle cx="100" cy="100" r="1.5" fill="#0d1017" />
          </g>
        </svg>
      </div>
    </div>
  );
}

function ComboBanner({ move }: { move: MoveResult | null }) {
  if (!move) return <div className="combo-banner idle">Hãy chọn thẻ bài rồi đặt lên điểm chòm sao để liên kết bờ cõi.</div>;

  const isCombo = move.combos.length > 0;
  const title = comboTitle(move.combos);

  return (
    <div className={`combo-banner ${move.player} ${isCombo ? "hit" : ""}`} aria-live="polite">
      <div className="banner-text">
        <span>{move.player === "human" ? "Hành tinh Bạn" : "Lực lượng Bot"}</span>
        <strong>{title}</strong>
      </div>
      <b className="points-added">+{move.points}</b>
      {isCombo && (
        <div className="sparks" aria-hidden="true">
          {Array.from({ length: 12 }, (_, index) => (
            <i key={index} />
          ))}
        </div>
      )}
    </div>
  );
}

function DoodleSparkBurst({ player }: { player: Player }) {
  const color = player === "human" ? "var(--gold-light)" : "var(--bot-light)";
  
  // Generate 8 sparks
  const sparks = useMemo(() => {
    return Array.from({ length: 8 }).map((_, i) => {
      const angle = (i * 45) + Math.random() * 15;
      const rad = (angle * Math.PI) / 180;
      const dist = 28 + Math.random() * 20; // distance in px
      const dx = `${Math.cos(rad) * dist}px`;
      const dy = `${Math.sin(rad) * dist}px`;
      const rot = `${Math.random() * 360}deg`;
      const delay = `${Math.random() * 0.08}s`;
      const duration = `${0.6 + Math.random() * 0.25}s`;
      const scale = 0.5 + Math.random() * 0.5;
      return { dx, dy, rot, delay, duration, scale };
    });
  }, []);

  return (
    <div className="doodle-spark-burst">
      {sparks.map((spark, idx) => (
        <svg
          key={idx}
          className="doodle-spark"
          viewBox="0 0 24 24"
          style={{
            "--dx": spark.dx,
            "--dy": spark.dy,
            "--rot": spark.rot,
            animationDelay: spark.delay,
            animationDuration: spark.duration,
            transform: `scale(${spark.scale})`,
            color: color,
            fill: "currentColor",
          } as React.CSSProperties}
        >
          <path d="M12,2 C13,8 16,11 22,12 C16,13 13,16 12,22 C11,16 8,13 2,12 C8,11 11,8 12,2 Z" />
        </svg>
      ))}
    </div>
  );
}

type ActiveComboInfo = {
  kind: ComboKind;
  points: number;
  player: Player;
  phases: number[];
};

function ComboSplashOverlay({
  activeCombo,
  onClose,
}: {
  activeCombo: ActiveComboInfo | null;
  onClose: () => void;
}) {
  if (!activeCombo) return null;

  const { kind, points, player, phases } = activeCombo;

  let title = "";
  let description = "";
  let bonusText = `+${points} điểm`;

  if (kind === "full-cycle") {
    title = "LUNAR CYCLE!";
    description = "Liên kết trọn vẹn chuỗi tuần hoàn 8 pha trăng";
  } else if (kind === "chain") {
    title = "MOON CHAIN!";
    description = `Kết nối liên hoàn chuỗi ${phases.length} pha trăng`;
  } else if (kind === "balance") {
    title = "FULL PAIR!";
    description = "Cân bằng âm dương: Cặp hai pha trăng đối nghịch";
  } else if (kind === "pair") {
    title = "PHASE PAIR!";
    description = "Đồng thanh tương ứng: Cặp hai pha trăng cùng loại";
  }

  const isHuman = player === "human";
  const themeClass = isHuman ? "human" : "bot";

  return (
    <div className={`combo-splash-overlay ${themeClass}`} onClick={onClose}>
      <div className="combo-splash-content">
        <div className="overlay-stars-container">
          {Array.from({ length: kind === "full-cycle" ? 30 : 16 }).map((_, i) => {
            const angleStep = kind === "full-cycle" ? 12 : 22.5;
            return (
              <div
                key={i}
                className="overlay-sparkle-dot"
                style={{
                  "--angle": `${i * angleStep}deg`,
                  "--delay": `${(i % 4) * 0.06}s`,
                  "--dist": `${70 + Math.random() * 90}px`,
                } as React.CSSProperties}
              />
            );
          })}
        </div>

        <svg className="overlay-cloud left" viewBox="0 0 120 80" width="55" height="38">
          <path
            d="M 20 55 A 15 15 0 0 1 38 28 A 22 22 0 0 1 74 24 A 18 18 0 0 1 96 44 A 15 15 0 0 1 85 65 L 20 65 Z"
            fill="currentColor"
            opacity="0.1"
          />
          <path
            d="M 20 55 A 15 15 0 0 1 38 28 A 22 22 0 0 1 74 24 A 18 18 0 0 1 96 44"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            opacity="0.25"
          />
        </svg>
        <svg className="overlay-cloud right" viewBox="0 0 120 80" width="55" height="38">
          <path
            d="M 20 55 A 15 15 0 0 1 38 28 A 22 22 0 0 1 74 24 A 18 18 0 0 1 96 44 A 15 15 0 0 1 85 65 L 20 65 Z"
            fill="currentColor"
            opacity="0.1"
          />
          <path
            d="M 20 55 A 15 15 0 0 1 38 28 A 22 22 0 0 1 74 24 A 18 18 0 0 1 96 44"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            opacity="0.25"
          />
        </svg>

        <div className={`combo-visual ${kind}`}>
          {kind === "pair" && (
            <div className="pair-moons-container">
              <div className="mascot-moon left bounce-left">
                <MoonSvg phase={phases[0] ?? 4} size={70} />
              </div>
              <div className="mascot-moon right bounce-right">
                <MoonSvg phase={phases[1] ?? 4} size={70} />
              </div>
            </div>
          )}

          {kind === "balance" && (
            <div className="balance-moons-container">
              <div className="mascot-moon first orbit-first">
                <MoonSvg phase={phases[0] ?? 4} size={65} />
              </div>
              <div className="mascot-moon second orbit-second">
                <MoonSvg phase={phases[1] ?? 0} size={65} />
              </div>
              <div className="yin-yang-glow" />
            </div>
          )}

          {kind === "chain" && (
            <div className="chain-moons-container">
              <svg className="chain-line-decor" viewBox="0 0 180 50" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" opacity="0.3">
                <path d="M15,25 Q90,5 165,25" />
              </svg>
              {phases.slice(0, 5).map((ph, idx) => (
                <div
                  key={idx}
                  className="mascot-moon wave-element"
                  style={{ "--index": idx } as React.CSSProperties}
                >
                  <MoonSvg phase={ph} size={Math.max(34, 55 - idx * 4)} />
                </div>
              ))}
            </div>
          )}

          {kind === "full-cycle" && (
            <div className="moon-spinner">
              <MoonSvg phase={4} size={105} />
            </div>
          )}
        </div>

        <h2 className="scramble-title">{title}</h2>
        <p>{description}</p>
        <strong className="overlay-bonus">{bonusText}</strong>
      </div>
    </div>
  );
}

function EndGameSettlementOverlay({
  game,
  onReset,
}: {
  game: GameState;
  onReset: () => void;
}) {
  const humanCellsCount = game.board.filter((c) => c.owner === "human").length;
  const botCellsCount = game.board.filter((c) => c.owner === "bot").length;

  const humanEdgesCount = Object.values(game.edges).filter((e) => e.owner === "human").length;
  const botEdgesCount = Object.values(game.edges).filter((e) => e.owner === "bot").length;

  const baseHuman = game.scores.human - (humanCellsCount + humanEdgesCount);
  const baseBot = game.scores.bot - (botCellsCount + botEdgesCount);

  const winner = game.winner;

  return (
    <div className="settlement-overlay">
      <div className="settlement-content">
        <div className="celebration-particles">
          {Array.from({ length: 40 }).map((_, i) => (
            <div
              key={i}
              className="celebration-sparkle"
              style={{
                "--angle": `${i * 9}deg`,
                "--delay": `${(i % 6) * 0.05}s`,
                "--dist": `${90 + Math.random() * 140}px`,
                color: winner === "human" ? "var(--gold-light)" : winner === "bot" ? "var(--bot-light)" : "var(--muted)",
              } as React.CSSProperties}
            />
          ))}
        </div>

        <h2>KẾT TOÁN THIÊN HÀ</h2>

        <div className="settlement-stages">
          <div className="settlement-stage active">
            <span>Điểm tích lũy cơ bản</span>
            <div className="stage-scores">
              <div className="player-score human">Bạn: <strong>{baseHuman}</strong></div>
              <div className="player-score bot">Bot: <strong>{baseBot}</strong></div>
            </div>
          </div>

          <div className="settlement-stage active">
            <span>Lãnh địa Sao Chiếm Đóng (+1đ / ô)</span>
            <div className="stage-scores">
              <div className="player-score human">Bạn: <strong>+{humanCellsCount} Sao (+{humanCellsCount}đ)</strong></div>
              <div className="player-score bot">Bot: <strong>+{botCellsCount} Sao (+{botCellsCount}đ)</strong></div>
            </div>
          </div>

          <div className="settlement-stage active">
            <span>Liên kết Chòm Sao (+1đ / đường)</span>
            <div className="stage-scores">
              <div className="player-score human">Bạn: <strong>+{humanEdgesCount} đường (+{humanEdgesCount}đ)</strong></div>
              <div className="player-score bot">Bot: <strong>+{botEdgesCount} đường (+{botEdgesCount}đ)</strong></div>
            </div>
          </div>
        </div>

        <div className="settlement-running-board">
          <div className="running-score human">
            <span>TỔNG ĐIỂM BẠN</span>
            <strong>{game.scores.human}</strong>
          </div>
          <div className="running-divider">:</div>
          <div className="running-score bot">
            <span>TỔNG ĐIỂM BOT</span>
            <strong>{game.scores.bot}</strong>
          </div>
        </div>

        <div className="settlement-winner-area">
          {winner === "human" && (
            <div className="winner-announcement">
              <div className="winner-mascot">
                <div className="mascot-crown" />
                <MoonSvg phase={4} size={85} />
              </div>
              <h3>BẠN CHIẾN THẮNG!</h3>
              <p>Bạn đã chiếm lĩnh hoàn toàn bầu trời đêm</p>
            </div>
          )}
          {winner === "bot" && (
            <div className="winner-announcement">
              <div className="winner-mascot">
                <div className="mascot-crown bot" />
                <MoonSvg phase={0} size={85} />
              </div>
              <h3>BOT CHIẾN THẮNG</h3>
              <p>Bot đã kết nối chòm sao hiệu quả hơn</p>
            </div>
          )}
          {winner === "draw" && (
            <div className="winner-announcement">
              <h3>HÒA NHAU!</h3>
              <p>Hai thế lực tinh tú cân bằng quyền lực</p>
            </div>
          )}
          <button className="reset-button victory-reset" onClick={onReset}>
            Trận Mới
          </button>
        </div>
      </div>
    </div>
  );
}

function App() {
  const [game, setGame] = useState(() => initialGame(7));
  const selectedCard = game.humanHand.find((card) => card.id === game.selectedId) ?? null;
  const [activeCombo, setActiveCombo] = useState<ActiveComboInfo | null>(null);
  const [animationPhase, setAnimationPhase] = useState<"idle" | "highlight" | "overlay">("idle");
  const [settlementPhase, setSettlementPhase] = useState<"idle" | "counting-cells" | "counting-edges" | "complete">("idle");
  const [settlementHumanScore, setSettlementHumanScore] = useState(0);
  const [settlementBotScore, setSettlementBotScore] = useState(0);

  const botThinking = game.turn === "bot" && !game.winner && animationPhase === "idle" && settlementPhase === "idle";

  const handleReset = (size: number) => {
    setGame(initialGame(size));
    setSettlementPhase("idle");
    setSettlementHumanScore(0);
    setSettlementBotScore(0);
    setAnimationPhase("idle");
    setActiveCombo(null);
  };

  useEffect(() => {
    if (!botThinking) return;

    const timeout = window.setTimeout(() => {
      setGame((current) => {
        if (current.turn !== "bot" || current.winner) return current;
        const move = chooseBotMove(current);
        return move ? applyMove(current, "bot", move.card, move.index) : current;
      });
    }, 900);

    return () => window.clearTimeout(timeout);
  }, [botThinking, game.moveCount]);

  // Monitor for any combo to display overlay in 2 stages
  useEffect(() => {
    if (!game.lastMove || game.lastMove.combos.length === 0) return;

    // Find the highest scoring combo in the last move
    const sortedCombos = [...game.lastMove.combos].sort((a, b) => b.points - a.points);
    const topCombo = sortedCombos[0];

    // Map cells to phases to pass to overlay
    const comboPhases = topCombo.cells.map((idx) => game.board[idx].phase ?? 4);

    setActiveCombo({
      kind: topCombo.kind,
      points: topCombo.points,
      player: game.lastMove.player,
      phases: comboPhases,
    });

    // Stage 1: Highlight
    setAnimationPhase("highlight");

    // Stage 2: Transition to Overlay after 1000ms
    const overlayTimer = setTimeout(() => {
      setAnimationPhase("overlay");
    }, 1000);

    // Stage 3: Return to Idle (Extended by 0.5s)
    const displayTime = topCombo.kind === "full-cycle" ? 3300 : topCombo.kind === "chain" ? 2500 : 2100;
    const idleTimer = setTimeout(() => {
      setAnimationPhase("idle");
      setActiveCombo(null);
    }, 1000 + displayTime);

    return () => {
      clearTimeout(overlayTimer);
      clearTimeout(idleTimer);
    };
  }, [game.lastMove]);

  // Monitor for game end to run settlement animation
  useEffect(() => {
    if (!game.winner || animationPhase !== "idle" || settlementPhase !== "idle") return;

    const humanCellsCount = game.board.filter((c) => c.owner === "human").length;
    const botCellsCount = game.board.filter((c) => c.owner === "bot").length;

    const humanEdgesCount = Object.values(game.edges).filter((e) => e.owner === "human").length;
    const botEdgesCount = Object.values(game.edges).filter((e) => e.owner === "bot").length;

    const baseHuman = game.scores.human - (humanCellsCount + humanEdgesCount);
    const baseBot = game.scores.bot - (botCellsCount + botEdgesCount);

    setSettlementHumanScore(baseHuman);
    setSettlementBotScore(baseBot);

    // Step 1: Start counting cells on board after 1000ms
    const t1 = setTimeout(() => {
      setSettlementPhase("counting-cells");
      
      let curHuman = baseHuman;
      let curBot = baseBot;
      const interval = setInterval(() => {
        let done = true;
        if (curHuman < baseHuman + humanCellsCount) {
          curHuman++;
          setSettlementHumanScore(curHuman);
          done = false;
        }
        if (curBot < baseBot + botCellsCount) {
          curBot++;
          setSettlementBotScore(curBot);
          done = false;
        }
        if (done) clearInterval(interval);
      }, 70);
    }, 1000);

    // Step 2: Start counting edges on board after 3500ms
    const t2 = setTimeout(() => {
      setSettlementPhase("counting-edges");

      let curHuman = baseHuman + humanCellsCount;
      let curBot = baseBot + botCellsCount;
      const interval = setInterval(() => {
        let done = true;
        if (curHuman < game.scores.human) {
          curHuman++;
          setSettlementHumanScore(curHuman);
          done = false;
        }
        if (curBot < game.scores.bot) {
          curBot++;
          setSettlementBotScore(curBot);
          done = false;
        }
        if (done) clearInterval(interval);
      }, 70);
    }, 3500);

    // Step 3: Transition to complete and open overlay after 6000ms
    const t3 = setTimeout(() => {
      setSettlementPhase("complete");
    }, 6000);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [game.winner, animationPhase]);

  const humanCells = game.board.filter((cell) => cell.owner === "human").length;
  const botCells = game.board.filter((cell) => cell.owner === "bot").length;
  const emptyCells = game.boardSize * game.boardSize - game.moveCount;
  const humanEdges = Object.values(game.edges).filter((edge) => edge.owner === "human").length;
  const botEdges = Object.values(game.edges).filter((edge) => edge.owner === "bot").length;

  const possiblePreview = useMemo(() => {
    if (!selectedCard) return null;
    const empties = game.board.filter((cell) => cell.phase === null).map((cell) => cell.index);
    return new Set(
      empties
        .filter((index) => evaluateMove(game, selectedCard, index, "human") > 4)
        .slice(0, 24),
    );
  }, [game, selectedCard]);

  const directedEdges = useMemo(() => {
    const directions: Record<string, { x1: number; y1: number; x2: number; y2: number }> = {};
    
    Object.values(game.edges).forEach((edge) => {
      const a = getCellCoords(edge.a, game.boardSize);
      const b = getCellCoords(edge.b, game.boardSize);
      directions[edge.key] = { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
    });

    if (game.lastMove) {
      game.lastMove.combos.forEach((combo) => {
        const cells = combo.cells;
        for (let i = 0; i < cells.length - 1; i++) {
          const u = cells[i];
          const v = cells[i + 1];
          const key = edgeKey(u, v);
          const uCoords = getCellCoords(u, game.boardSize);
          const vCoords = getCellCoords(v, game.boardSize);
          directions[key] = { x1: uCoords.x, y1: uCoords.y, x2: vCoords.x, y2: vCoords.y };
        }
      });
    }

    return directions;
  }, [game.edges, game.lastMove, game.boardSize]);

  const onCellClick = (index: number) => {
    if (!selectedCard || game.turn !== "human") return;
    setGame((current) => applyMove(current, "human", selectedCard, index));
  };

  return (
    <main className="shell">
      <Starfield />
      <GlobalSvgDefs />
      <FloatingClouds />
      
      <section className="topbar" aria-label="Trạng thái trận đấu">
        <div className="title-area">
          <p className="eyebrow">Constellation Card Battle</p>
          <h1>Rise of the Moon</h1>
        </div>
        <div className="scoreboard">
          <div className="score human">
            <span>Bạn</span>
            <strong><ScrambleText text={settlementPhase !== "idle" ? settlementHumanScore : game.scores.human} /></strong>
          </div>
          <div className="score bot">
            <span>Bot</span>
            <strong><ScrambleText text={settlementPhase !== "idle" ? settlementBotScore : game.scores.bot} /></strong>
          </div>
          <div className="size-selector">
            <label htmlFor="board-size-select">Bản Đồ</label>
            <select
              id="board-size-select"
              value={game.boardSize}
              onChange={(e) => handleReset(Number(e.target.value))}
            >
              <option value={3}>3 x 3</option>
              <option value={5}>5 x 5</option>
              <option value={7}>7 x 7</option>
              <option value={9}>9 x 9</option>
            </select>
          </div>
          <button className="reset-button" onClick={() => handleReset(game.boardSize)}>
            Trận Mới
          </button>
        </div>
      </section>

      <ComboBanner move={game.lastMove} />

      <section className="game-layout">
        <aside className="panel">
          <div className="turn-card">
            <span>Lượt hiện tại</span>
            <strong className={game.turn === "bot" ? "pulsing-text" : ""}>
              <ScrambleText text={game.winner ? (game.winner === "draw" ? "Hòa Nhau" : game.winner === "human" ? "Bạn Thắng!" : "Bot Thắng") : game.turn === "human" ? "Bạn đi" : "Bot đang tính..."} />
            </strong>
          </div>

          <div className="stat-grid">
            <div className="stat-box human">
              <span>Sao Bạn</span>
              <strong>{humanCells}</strong>
            </div>
            <div className="stat-box bot">
              <span>Sao Bot</span>
              <strong>{botCells}</strong>
            </div>
            <div className="stat-box empty">
              <span>Còn trống</span>
              <strong>{emptyCells}</strong>
            </div>
          </div>

          <div className="territory-bar-label">Thanh lãnh địa chòm sao</div>
          <div className="territory-bar" aria-label="Thanh địa bàn lãnh địa">
            <span style={{ width: `${Math.max(4, (humanEdges / Math.max(1, humanEdges + botEdges)) * 100)}%` }} />
            <b style={{ width: `${Math.max(4, (botEdges / Math.max(1, humanEdges + botEdges)) * 100)}%` }} />
          </div>

          <div className="rules">
            <h2>Luật Liên Kết</h2>
            <p>Đồng pha liền kề (+3), đối pha liền kề (+5), chuỗi từ 3 pha (+k+1). Kích hoạt Lunar Cycle 8 pha để nhận +24 điểm.</p>
          </div>

          <div className="log">
            <h2>Nhật Ký Thiên Văn</h2>
            <div className="log-scroll">
              {game.log.map((entry, index) => (
                <p key={`${entry}-${index}`}>{entry}</p>
              ))}
            </div>
          </div>
        </aside>

        <section className="board-wrap" aria-label="Bàn cờ chòm sao 9x9">
          <div className={`board-shell ${activeCombo?.kind === "full-cycle" && animationPhase === "highlight" ? "shake" : ""} ${animationPhase === "highlight" ? "board-highlighting" : ""} ${settlementPhase === "counting-cells" ? "settle-cells" : ""} ${settlementPhase === "counting-edges" ? "settle-edges" : ""}`}>
            {/* Brass Frame corner highlights */}
            <div className="brass-corner tl" />
            <div className="brass-corner tr" />
            <div className="brass-corner bl" />
            <div className="brass-corner br" />

            <svg className="edge-layer" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {Object.values(game.edges).map((edge) => {
                const coords = directedEdges[edge.key];
                return (
                  <line
                    key={edge.key}
                    className={`edge ${edge.owner ?? "neutral"} ${edge.active ? "active" : ""}`}
                    x1={coords.x1}
                    y1={coords.y1}
                    x2={coords.x2}
                    y2={coords.y2}
                  />
                );
              })}
            </svg>
            <div className="board" style={{ "--board-size": game.boardSize } as React.CSSProperties}>
              {game.board.map((cell) => {
                const preview = possiblePreview?.has(cell.index);

                return (
                  <button
                    key={cell.index}
                    className={`node ${cell.owner ?? "neutral"} ${cell.lastCombo ? "pulse" : ""} ${
                      cell.lastPlaced ? "placed" : ""
                    } ${preview ? "preview" : ""}`}
                    disabled={cell.phase !== null || game.turn !== "human" || !selectedCard || Boolean(game.winner) || animationPhase !== "idle" || settlementPhase !== "idle"}
                    onClick={() => onCellClick(cell.index)}
                    aria-label={`Điểm chòm sao ${Math.floor(cell.index / game.boardSize) + 1}, ${(cell.index % game.boardSize) + 1}`}
                  >
                    {cell.phase === null ? (
                      <div className="empty-star" />
                    ) : (
                      <div className="node-moon-wrap">
                        {/* Rotating planetary orbit */}
                        <div className={`orbit-ring ${cell.owner}`} />
                        <MoonSvg phase={cell.phase} size={34} />
                        <span className="node-label">{PHASE_LABELS[cell.phase]}</span>
                      </div>
                    )}
                    
                    {/* Floating points animation */}
                    {cell.lastPlaced && game.lastMove && (
                      <span className={`floating-score ${game.lastMove.player}`}>
                        +{game.lastMove.points}
                      </span>
                    )}

                    {/* Doodle Spark Burst on combo cells */}
                    {cell.lastCombo && game.lastMove && game.lastMove.combos.length > 0 && (
                      <DoodleSparkBurst player={game.lastMove.player} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <aside className="panel hand-panel">
          <h2>Bài Chiêm Tinh</h2>
          <div className="hand">
            {game.humanHand.map((card) => (
              <CardButton
                key={card.id}
                card={card}
                selected={card.id === game.selectedId}
                disabled={game.turn !== "human" || Boolean(game.winner) || animationPhase !== "idle" || settlementPhase !== "idle"}
                onClick={() => setGame((current) => ({ ...current, selectedId: card.id }))}
              />
            ))}
          </div>

          <Astrolabe board={game.board} lastMove={game.lastMove} />

          {game.winner && (
            <div className="result">
              <span>Kết Quả Thiên Hà</span>
              <strong>
                {game.winner === "draw" ? "Hoà Nhau" : game.winner === "human" ? "Bạn Chiến Thắng!" : "Bot Chiến Thắng"}
              </strong>
            </div>
          )}
        </aside>
      </section>

      <ComboSplashOverlay activeCombo={animationPhase === "overlay" ? activeCombo : null} onClose={() => {
        setAnimationPhase("idle");
        setActiveCombo(null);
      }} />
      {settlementPhase === "complete" && (
        <EndGameSettlementOverlay game={game} onReset={() => handleReset(game.boardSize)} />
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
