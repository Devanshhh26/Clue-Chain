/**
 * Pre-computed client-side benchmark curve for Endless Chain mode.
 * Maps chain length + score efficiency onto a smooth estimated standing curve.
 * ZERO external network requests and ZERO player data collected or stored.
 */

export interface EndlessStanding {
  /** Percentage of runs this result beats (0..99.9), e.g. 72 means 72nd percentile */
  percentile: number;
  /** Friendly "Top X%" label value (0.1..99), e.g. 28 means "Top 28%" */
  topPercent: number;
  /** Formatted string such as "Top 28%" or "Top 0.8%" */
  topLabel: string;
  /** Rank title matching the curve bracket */
  rankTitle: string;
  /** Normalized x position along the displayed bell curve (0.04..0.96) */
  curveX: number;
}

/**
 * Piecewise anchor table mapping Endless chain length -> estimated "Top %"
 * Tuned for ClueChain's 4-tier difficulty curve (Warm-Up -> Rising -> Sharp -> Master).
 */
const TOP_PERCENT_ANCHORS: ReadonlyArray<readonly [chain: number, topPct: number]> = [
  [0, 99],
  [1, 92],
  [2, 84],
  [3, 75],
  [4, 66],
  [5, 57],
  [6, 50],
  [8, 38],
  [10, 28],
  [12, 20],
  [15, 12],
  [18, 7],
  [22, 3.5],
  [26, 1.5],
  [30, 0.8],
  [40, 0.2],
  [55, 0.1],
];

function interpolateTopPercent(chainLength: number): number {
  const c = Math.max(0, chainLength);
  if (c <= TOP_PERCENT_ANCHORS[0][0]) return TOP_PERCENT_ANCHORS[0][1];
  const last = TOP_PERCENT_ANCHORS[TOP_PERCENT_ANCHORS.length - 1];
  if (c >= last[0]) return last[1];

  for (let i = 1; i < TOP_PERCENT_ANCHORS.length; i++) {
    const [x0, y0] = TOP_PERCENT_ANCHORS[i - 1];
    const [x1, y1] = TOP_PERCENT_ANCHORS[i];
    if (c <= x1) {
      const t = (c - x0) / (x1 - x0);
      return y0 + (y1 - y0) * t;
    }
  }
  return last[1];
}

function getRankTitle(topPercent: number): string {
  if (topPercent <= 1) return 'Grand Linker';
  if (topPercent <= 5) return 'Chain Master';
  if (topPercent <= 15) return 'Word Tactician';
  if (topPercent <= 32) return 'Sharp Mind';
  if (topPercent <= 55) return 'Chain Builder';
  if (topPercent <= 80) return 'Clue Seeker';
  return 'Warming Up';
}

function formatTopLabel(topPercent: number): string {
  if (topPercent < 1) {
    return `Top ${topPercent.toFixed(1)}%`;
  }
  if (topPercent < 10) {
    const rounded = Math.round(topPercent * 10) / 10;
    return `Top ${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
  }
  return `Top ${Math.round(topPercent)}%`;
}

/**
 * Estimates where an Endless Chain run sits on the pre-fed benchmark curve.
 * Includes a gentle score-efficiency adjustment so solving links on fewer clues
 * shifts your marker slightly further right within your chain bracket.
 */
export function estimateEndlessStanding(chainLength: number, score: number): EndlessStanding {
  const safeChain = Math.max(0, Math.floor(chainLength));
  const safeScore = Math.max(0, Math.floor(score));

  let baseTopPct = interpolateTopPercent(safeChain);

  // Small efficiency bonus when solving puzzles quickly (avg score per link > 320)
  if (safeChain > 0 && safeScore > 0) {
    const avgPerLink = safeScore / safeChain;
    // Compare against a typical ~340 pts/link baseline (Clue 2–3 avg)
    const efficiency = Math.max(-1, Math.min(1, (avgPerLink - 340) / 220));
    // Shift up to ~12% relative along the remaining tail (stays strictly monotonic!)
    baseTopPct = baseTopPct * (1 - efficiency * 0.12);
  }

  const topPercent = Math.max(0.1, Math.min(99, baseTopPct));
  const percentile = Math.round((100 - topPercent) * 10) / 10;

  // Map percentile smoothly onto a visual Gaussian curve position (0.04..0.96)
  const curveX = Math.max(0.04, Math.min(0.96, 0.04 + (percentile / 100) * 0.92));

  return {
    percentile,
    topPercent,
    topLabel: formatTopLabel(topPercent),
    rankTitle: getRankTitle(topPercent),
    curveX,
  };
}

/**
 * Standard Gaussian height for drawing a clean bell curve in SVG coordinates.
 */
function bellY(xNorm: number, topY: number, baseY: number): number {
  const z = (xNorm - 0.5) / 0.19;
  const h = Math.exp(-0.5 * z * z);
  return baseY - h * (baseY - topY);
}

/**
 * Renders a crisp stickerbook-styled inline SVG bell curve marking the player's
 * estimated standing along the Endless Chain distribution.
 */
export function renderStandingCurveSvg(standing: EndlessStanding): string {
  const W = 320;
  const H = 112;
  const padX = 16;
  const usableW = W - padX * 2;
  const topY = 24;
  const baseY = 86;
  const steps = 48;

  const points: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    points.push({ x: padX + t * usableW, y: bellY(t, topY, baseY) });
  }

  const fullPath =
    `M ${padX.toFixed(1)} ${baseY.toFixed(1)} ` +
    points.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ') +
    ` L ${(padX + usableW).toFixed(1)} ${baseY.toFixed(1)} Z`;

  const markerT = Math.max(0.03, Math.min(0.97, (standing.curveX - 0.04) / 0.92));
  const markerX = padX + markerT * usableW;
  const markerY = bellY(markerT, topY, baseY);

  // Shaded cheddar area up to the player's standing marker
  const fillPts = points.filter((p) => p.x <= markerX);
  fillPts.push({ x: markerX, y: markerY });
  const filledPath =
    `M ${padX.toFixed(1)} ${baseY.toFixed(1)} ` +
    fillPts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ') +
    ` L ${markerX.toFixed(1)} ${baseY.toFixed(1)} Z`;

  const labelAnchor = markerX < 62 ? 'start' : markerX > W - 62 ? 'end' : 'middle';
  const labelX = markerX < 62 ? markerX - 4 : markerX > W - 62 ? markerX + 4 : markerX;

  return `
    <svg class="standing-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Estimated Endless standing curve: ${standing.topLabel}">
      <!-- Baseline -->
      <line x1="${padX}" y1="${baseY}" x2="${W - padX}" y2="${baseY}" stroke="#281811" stroke-width="2.5" stroke-linecap="round" />
      <!-- Unfilled tail -->
      <path d="${fullPath}" fill="#fffdf8" stroke="none" />
      <!-- Shaded area behind player -->
      <path d="${filledPath}" fill="#fbb026" opacity="0.88" />
      <!-- Crisp bell curve ink outline -->
      <path d="M ${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ')}" fill="none" stroke="#281811" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
      <!-- Player vertical pin -->
      <line x1="${markerX.toFixed(1)}" y1="${markerY.toFixed(1)}" x2="${markerX.toFixed(1)}" y2="${baseY}" stroke="#281811" stroke-width="2.5" stroke-dasharray="4 3" />
      <!-- Player marker dot -->
      <circle cx="${markerX.toFixed(1)}" cy="${markerY.toFixed(1)}" r="7" fill="#7da636" stroke="#281811" stroke-width="2.8" />
      <!-- YOU tag -->
      <text x="${labelX.toFixed(1)}" y="${Math.max(13, markerY - 12).toFixed(1)}" text-anchor="${labelAnchor}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="#281811">YOU</text>
      <!-- Axis labels -->
      <text x="${padX}" y="${H - 7}" text-anchor="start" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" font-weight="700" fill="#5a4337">0</text>
      <text x="${W / 2}" y="${H - 7}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" font-weight="700" fill="#5a4337">~6 LINKS</text>
      <text x="${W - padX}" y="${H - 7}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" font-weight="700" fill="#5a4337">TOP 1%</text>
    </svg>
  `;
}
