import type { FlightSim } from '../flight/sim.ts';
import { fromEuler } from '../flight/math.ts';
import type { Terrain } from './heightfield.ts';

/**
 * Lay a quad that has just been reset on the mountainside where it is: at the
 * ground's height and tilted with the slope, as one put down there by hand
 * would lie. Standing it level instead drops one edge and starts a tumble.
 */
export function layOnSlope(sim: FlightSim, terrain: Terrain, yawDeg: number): void {
  const stand = -sim.pos.z; // what reset() left: the height of its feet
  const up = terrain.heightAt(sim.pos.x, sim.pos.y);
  const { slopeN, slopeE } = terrain;
  const yaw = (yawDeg * Math.PI) / 180;
  const ahead = slopeN * Math.cos(yaw) + slopeE * Math.sin(yaw);
  const right = -slopeN * Math.sin(yaw) + slopeE * Math.cos(yaw);
  const pitch = Math.atan(ahead);
  fromEuler(sim.q, -Math.atan(right * Math.cos(pitch)), pitch, yaw);
  const inv = 1 / Math.hypot(slopeN, slopeE, 1);
  sim.pos.x -= slopeN * inv * stand;
  sim.pos.y -= slopeE * inv * stand;
  sim.pos.z = -(up + inv * stand);
}
