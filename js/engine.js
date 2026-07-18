import { haversineKm } from "./geo.js";
import { CLASSES, HUBS } from "./data/config.js";

export function headwayMinutes(cls, freq) {
  const c = CLASSES[cls];
  if (c.mode === "ferry") return 1440 / freq; // freq = sailings/day
  return 60 / freq; // freq = per hour
}

function averageWait(cls, freq, isHub) {
  const c = CLASSES[cls];
  const hw = headwayMinutes(cls, freq);
  // Clockface-synced hubs: connections are timetabled to meet, so the
  // effective average wait is much lower than a random-arrival assumption.
  if (isHub && c.mode === "rail") return hw / 4;
  return hw / 2;
}

function interchangePenalty(modeA, modeB) {
  if (modeA === modeB) {
    if (modeA === "rail") return 8;
    if (modeA === "bus") return 6;
    return 20; // ferry-ferry
  }
  if (modeA === "ferry" || modeB === "ferry") return 30;
  return 10; // rail<->bus
}

/**
 * Build the live network model from town/line data plus the user's chosen
 * frequency per line class (and optional per-line overrides).
 */
export function buildNetwork(towns, lines, freqByClass, lineOverrides = {}) {
  const townById = new Map(towns.map((t) => [t.id, t]));
  const hubSet = new Set(HUBS);

  const lineInfo = new Map(); // lineId -> { ...line, freq, headwayMin, distKm, stopSet }
  const adjacency = new Map(); // townId -> [{ toTown, lineId }]
  const edgeAgg = new Map(); // "a|b" sorted -> { townA, townB, distKm, entries: [{lineId,cls,freq}], ceiling }

  for (const t of towns) adjacency.set(t.id, []);

  for (const line of lines) {
    const freq = lineOverrides[line.id] ?? freqByClass[line.cls] ?? CLASSES[line.cls].defaultFreq;
    const cls = CLASSES[line.cls];
    let totalDist = 0;
    const segs = [];
    for (let i = 0; i < line.stops.length - 1; i++) {
      const a = townById.get(line.stops[i]);
      const b = townById.get(line.stops[i + 1]);
      const distKm = haversineKm(a.lat, a.lon, b.lat, b.lon) * 1.18; // route/coastline sinuosity factor
      totalDist += distKm;
      segs.push({ a: a.id, b: b.id, distKm });

      const segTimeMin = (distKm / cls.speedKmh) * 60 + cls.dwellMin;
      adjacency.get(a.id).push({ toTown: b.id, lineId: line.id, timeMin: segTimeMin });
      adjacency.get(b.id).push({ toTown: a.id, lineId: line.id, timeMin: segTimeMin });

      const key = [a.id, b.id].sort().join("|");
      if (!edgeAgg.has(key)) {
        edgeAgg.set(key, { townA: a.id, townB: b.id, distKm, entries: [], ceiling: Infinity });
      }
      const e = edgeAgg.get(key);
      e.entries.push({ lineId: line.id, cls: line.cls, freq });
      if (cls.capacityCeiling != null) e.ceiling = Math.min(e.ceiling, cls.capacityCeiling);
    }
    lineInfo.set(line.id, {
      ...line,
      freq,
      headwayMin: headwayMinutes(line.cls, freq),
      distKm: totalDist,
      stopSet: new Set(line.stops),
      segs,
    });
  }

  return { townById, hubSet, lineInfo, adjacency, edgeAgg };
}

/** Pinch points: edges where combined frequency of all lines exceeds capacity. */
export function findPinchPoints(network) {
  const results = [];
  for (const [, e] of network.edgeAgg) {
    if (!isFinite(e.ceiling)) continue;
    const totalFreq = e.entries.reduce((s, x) => s + x.freq, 0);
    if (totalFreq > e.ceiling) {
      results.push({
        townA: e.townA,
        townB: e.townB,
        totalFreq,
        ceiling: e.ceiling,
        excess: totalFreq - e.ceiling,
        lines: e.entries.map((x) => x.lineId),
      });
    }
  }
  results.sort((a, b) => b.excess - a.excess);
  return results;
}

class MinHeap {
  constructor() {
    this.a = [];
  }
  push(item) {
    this.a.push(item);
    let i = this.a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.a[p][0] <= this.a[i][0]) break;
      [this.a[p], this.a[i]] = [this.a[i], this.a[p]];
      i = p;
    }
  }
  pop() {
    const top = this.a[0];
    const last = this.a.pop();
    if (this.a.length) {
      this.a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1,
          r = i * 2 + 2;
        let s = i;
        if (l < this.a.length && this.a[l][0] < this.a[s][0]) s = l;
        if (r < this.a.length && this.a[r][0] < this.a[s][0]) s = r;
        if (s === i) break;
        [this.a[s], this.a[i]] = [this.a[i], this.a[s]];
        i = s;
      }
    }
    return top;
  }
  get size() {
    return this.a.length;
  }
}

/**
 * Shortest-time journey between two towns, with state = (town, currentLine).
 * Returns { totalMin, legs: [{lineId, fromTown, toTown, boardWaitMin, rideMin, mode}] } or null.
 */
export function findJourney(network, originId, destId) {
  if (originId === destId) return { totalMin: 0, legs: [] };
  const { adjacency, lineInfo, hubSet } = network;

  const linesAtTown = new Map();
  for (const t of adjacency.keys()) linesAtTown.set(t, new Set());
  for (const [lineId, info] of lineInfo) {
    for (const s of info.stopSet) linesAtTown.get(s)?.add(lineId);
  }

  const startKey = (town, line) => `${town}::${line ?? "START"}`;
  const dist = new Map();
  const prev = new Map(); // key -> { prevKey, kind: 'board'|'ride', lineId, fromTown, toTown, cost }
  const heap = new MinHeap();
  const s0 = startKey(originId, null);
  dist.set(s0, 0);
  heap.push([0, originId, null]);

  while (heap.size) {
    const [d, town, curLine] = heap.pop();
    const key = startKey(town, curLine);
    if (d > (dist.get(key) ?? Infinity)) continue;

    // Ride: continue on curLine to adjacent stop
    if (curLine) {
      for (const edge of adjacency.get(town)) {
        if (edge.lineId !== curLine) continue;
        const nd = d + edge.timeMin;
        const nk = startKey(edge.toTown, curLine);
        if (nd < (dist.get(nk) ?? Infinity)) {
          dist.set(nk, nd);
          prev.set(nk, { prevKey: key, kind: "ride", lineId: curLine, fromTown: town, toTown: edge.toTown, cost: edge.timeMin });
          heap.push([nd, edge.toTown, curLine]);
        }
      }
    }

    // Board: switch to (or start) a different line available at this town
    for (const lineId of linesAtTown.get(town) ?? []) {
      if (lineId === curLine) continue;
      const info = lineInfo.get(lineId);
      const cls = CLASSES[info.cls];
      const wait = averageWait(info.cls, info.freq, hubSet.has(town));
      const penalty = curLine ? interchangePenalty(CLASSES[lineInfo.get(curLine).cls].mode, cls.mode) : 0;
      const nd = d + wait + penalty;
      const nk = startKey(town, lineId);
      if (nd < (dist.get(nk) ?? Infinity)) {
        dist.set(nk, nd);
        prev.set(nk, { prevKey: key, kind: "board", lineId, fromTown: town, toTown: town, cost: wait + penalty, waitMin: wait, penaltyMin: penalty });
        heap.push([nd, town, lineId]);
      }
    }
  }

  // Best arrival at destination across any current line
  let bestKey = null,
    bestDist = Infinity;
  for (const [k, d] of dist) {
    if (k.startsWith(`${destId}::`) && d < bestDist) {
      bestDist = d;
      bestKey = k;
    }
  }
  if (bestKey == null) return null;

  // Walk back
  const steps = [];
  let k = bestKey;
  while (prev.has(k)) {
    const p = prev.get(k);
    steps.push(p);
    k = p.prevKey;
  }
  steps.reverse();

  // Collapse into legs (consecutive 'ride' steps on the same line form one leg)
  const legs = [];
  let cur = null;
  for (const step of steps) {
    if (step.kind === "board") {
      cur = { lineId: step.lineId, mode: CLASSES[lineInfo.get(step.lineId).cls].mode, fromTown: step.fromTown, toTown: step.fromTown, boardWaitMin: step.waitMin, interchangePenaltyMin: step.penaltyMin, rideMin: 0, stops: [step.fromTown] };
      legs.push(cur);
    } else {
      cur.toTown = step.toTown;
      cur.rideMin += step.cost;
      cur.stops.push(step.toTown);
    }
  }

  return { totalMin: bestDist, legs };
}

/** Clockface departure minutes-past-the-hour for a given class/frequency. */
export function clockfaceMinutes(cls, freq) {
  const hw = headwayMinutes(cls, freq);
  if (CLASSES[cls].mode === "ferry") return null; // shown as sailings/day instead
  const marks = [];
  for (let m = 0; m < 60; m += hw) marks.push(Math.round(m));
  return marks;
}
