const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const direction = (a, b, terminal) =>
  (terminal.axis === 1 ? b.y - a.y : b.x - a.x) * terminal.direction;

function scoreRoute(points, options, bestScore) {
  const { occupied, bundles, first, last, hitObstacle, segmentCost } = options;
  if (first && direction(points[0], points[1], first) < 0) return Infinity;
  if (last && direction(points.at(-2), points.at(-1), last) > 0) return Infinity;
  let score = 0;
  let lastAxis = first?.axis ?? -1;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a.x !== b.x && a.y !== b.y) return Infinity;
    if (hitObstacle(a, b)) return Infinity;
    const axis = a.x === b.x ? 1 : 0;
    const cost = segmentCost(a, b, occupied.near(a, b), bundles);
    score += distance(a, b) + cost + (lastAxis >= 0 && axis !== lastAxis ? 64 : 0);
    if (score >= bestScore) return Infinity;
    lastAxis = axis;
  }
  return score;
}

function centralLanes(a, b, axis, padded, lane) {
  const middle = (a + b) / 2;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const values = new Set([middle, middle - lane, middle + lane]);
  for (const delta of [-3, -2, -1, 1, 2, 3]) {
    values.add(a + delta * lane);
    values.add(b + delta * lane);
  }
  const boundaries = [];
  for (const box of padded) {
    const min = axis === 0 ? box.x : box.y;
    const max = min + (axis === 0 ? box.w : box.h);
    if (min <= hi + 3 * lane && max >= lo - 3 * lane)
      boundaries.push(min, max, min - lane, max + lane);
  }
  const nearMiddle = (p, q) => Math.abs(p - middle) - Math.abs(q - middle);
  for (const step of boundaries.sort(nearMiddle).slice(0, 16)) values.add(step);
  return [...values].sort(nearMiddle);
}

// Check direct and short orthogonal paths before constructing a search grid.
export function fastRouteSection(from, goal, options) {
  const { padded, lane } = options;
  const { x: fx, y: fy } = from;
  const { x: gx, y: gy } = goal;
  const minimum = distance(from, goal);
  if (!minimum) return [from];
  let best = null;
  let bestScore = Infinity;
  const test = (...candidate) => {
    const points = [from];
    for (const p of [...candidate, goal]) {
      if (distance(p, points.at(-1))) points.push(p);
    }
    const score = scoreRoute(points, options, bestScore);
    if (score < bestScore) {
      best = points;
      bestScore = score;
    }
  };
  if (fx === gx || fy === gy) {
    test();
    if (bestScore <= minimum) return best;
  } else {
    test({ x: fx, y: gy });
    test({ x: gx, y: fy });
    if (bestScore <= minimum + 64) return best;
  }
  for (const x of centralLanes(fx, gx, 0, padded, lane)) test({ x, y: fy }, { x, y: gy });
  for (const y of centralLanes(fy, gy, 1, padded, lane)) test({ x: fx, y }, { x: gx, y });
  return best;
}

function nearbyGrid(from, goal, padded, lane) {
  const space = 220;
  const left = Math.min(from.x, goal.x) - space;
  const right = Math.max(from.x, goal.x) + space;
  const top = Math.min(from.y, goal.y) - space;
  const bottom = Math.max(from.y, goal.y) + space;
  const x = new Set([from.x, goal.x, left, right]);
  const y = new Set([from.y, goal.y, top, bottom]);
  for (const box of padded) {
    if (box.x >= right || box.x + box.w <= left || box.y >= bottom || box.y + box.h <= top)
      continue;
    x.add(box.x);
    x.add(box.x + box.w);
    y.add(box.y);
    y.add(box.y + box.h);
    y.add(box.y - lane);
    y.add(box.y + box.h + lane);
  }
  for (const p of [from, goal]) {
    for (const delta of [-3, -2, -1, 1, 2, 3]) {
      x.add(p.x + delta * lane);
      y.add(p.y + delta * lane);
    }
  }
  return { xs: [...x].sort((a, b) => a - b), ys: [...y].sort((a, b) => a - b) };
}

function sectionStepCost(a, b, axis, entering, first, last, options) {
  if (first && direction(a, b, first) < 0) return Infinity;
  if (last && direction(a, b, last) > 0) return Infinity;
  const { occupied, bundles, segmentCost } = options;
  return (
    distance(a, b) + segmentCost(a, b, occupied.near(a, b), bundles) + (axis === entering ? 0 : 64)
  );
}

function searchNearbyGrid(grid, from, goal, options) {
  const { first, last, hitObstacle, MinQueue, epsilon } = options;
  const { xs, ys } = grid;
  const width = xs.length;
  const height = ys.length;
  const count = width * height;
  if (count > 18_000) return null;
  const start = ys.indexOf(from.y) * width + xs.indexOf(from.x);
  const target = ys.indexOf(goal.y) * width + xs.indexOf(goal.x);
  const points = [];
  const point = (i) => (points[i] ??= { x: xs[i % width], y: ys[Math.floor(i / width)] });
  const blocked = new Uint8Array(count * 2);
  const previous = new Int32Array(count * 2).fill(-1);
  const scores = new Float64Array(count * 2).fill(Infinity);
  const steps = [-1, 1, -width, width];
  const queue = new MinQueue();
  const heuristic = (p) => distance(p, goal) * 6;
  const seed = start * 2 + (first?.axis ?? 0);
  scores[seed] = 0;
  queue.push(seed, heuristic(from));

  function explore(current, index, a) {
    const ix = index % width;
    const iy = Math.floor(index / width);
    const within = [ix > 0, ix < width - 1, iy > 0, iy < height - 1];
    const entering = current.state & 1;
    for (let d = 0; d < steps.length; d++) {
      if (!within[d]) continue;
      const next = index + steps[d];
      const axis = d >> 1;
      const b = point(next);
      const segment = Math.min(next, index) * 2 + axis;
      if (!blocked[segment]) blocked[segment] = hitObstacle(a, b) ? 2 : 1;
      if (blocked[segment] === 2) continue;
      const cost = sectionStepCost(
        a,
        b,
        axis,
        entering,
        index === start && first,
        next === target && last,
        options,
      );
      const id = next * 2 + axis;
      const score = scores[current.state] + cost;
      if (score >= scores[id]) continue;
      scores[id] = score;
      previous[id] = current.state;
      queue.push(id, score + heuristic(b));
    }
  }

  for (let handled = 0; handled < 1200; handled++) {
    const current = queue.pop();
    if (!current) return null;
    const index = current.state >> 1;
    const a = point(index);
    if (index === target) {
      const path = [];
      for (let node = current.state; node >= 0; node = previous[node]) path.push(point(node >> 1));
      return path.toReversed();
    }
    if (current.score <= scores[current.state] + heuristic(a) + epsilon) explore(current, index, a);
  }
  return null;
}

// Try nearby lanes; the caller can use the full graph if this search cannot find a path.
export function coarseRouteSection(from, goal, options) {
  return searchNearbyGrid(
    nearbyGrid(from, goal, options.padded, options.lane),
    from,
    goal,
    options,
  );
}
