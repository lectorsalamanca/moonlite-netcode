import { WORLD_HALF } from "./constants.js";

/**
 * Quantization helpers. Positions travel as int16 across the world bounds.
 * Encode/decode are exact inverses up to the quantization step.
 */

const I16_MAX = 32767;

/** World coordinate (meters, [-WORLD_HALF, WORLD_HALF]) -> int16. */
export function quantizePos(meters: number): number {
  const clamped = Math.max(-WORLD_HALF, Math.min(WORLD_HALF, meters));
  return Math.round((clamped / WORLD_HALF) * I16_MAX);
}

/** int16 -> world coordinate (meters). */
export function dequantizePos(q: number): number {
  return (q / I16_MAX) * WORLD_HALF;
}

/** Heading in radians [-PI, PI] -> uint8 (256 directions is plenty). */
export function quantizeAngle(rad: number): number {
  const norm = ((rad % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  return Math.round((norm / (Math.PI * 2)) * 255) & 0xff;
}

export function dequantizeAngle(q: number): number {
  return (q / 255) * Math.PI * 2;
}
