export function routeSegmentIndex(segments, lane) {
  const buckets = new Map();
  const wide = [];
  const all = [];
  const size = 128;
  const bounds = (a, b, padding) => [
    Math.floor((Math.min(a.x, b.x) - padding) / size),
    Math.floor((Math.max(a.x, b.x) + padding) / size),
    Math.floor((Math.min(a.y, b.y) - padding) / size),
    Math.floor((Math.max(a.y, b.y) + padding) / size),
  ];
  function add(segment) {
    all.push(segment);
    const box = bounds(segment.a, segment.b, lane);
    const [left, right, top, bottom] = box;
    if (!box.every(Number.isSafeInteger) || right - left + bottom - top > 512) {
      wide.push(segment);
      return;
    }
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const key = x + "," + y;
        const existing = buckets.get(key);
        if (existing) existing.push(segment);
        else buckets.set(key, [segment]);
      }
    }
  }
  for (const segment of segments) add(segment);
  return {
    add,
    near(a, b) {
      const box = bounds(a, b, 0);
      const [left, right, top, bottom] = box;
      if (!box.every(Number.isSafeInteger) || right - left + bottom - top > 512) return all;
      if (left === right && top === bottom && !wide.length) {
        return buckets.get(left + "," + top) ?? wide;
      }
      const nearby = new Set(wide);
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          for (const segment of buckets.get(x + "," + y) ?? []) nearby.add(segment);
        }
      }
      return nearby;
    },
  };
}

export function routeObstacleIndex(boxes, segmentHits) {
  const bucketSize = 128;
  const index = (axis, span) => {
    const buckets = new Map();
    const wide = [];
    for (const box of boxes) {
      const from = Math.floor(box[axis] / bucketSize);
      const to = Math.floor((box[axis] + box[span]) / bucketSize);
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to - from > 512) {
        wide.push(box);
        continue;
      }
      for (let n = from; n <= to; n++) {
        const bucket = buckets.get(n);
        if (bucket) bucket.push(box);
        else buckets.set(n, [box]);
      }
    }
    return { buckets, wide };
  };
  const rows = index("y", "h");
  const columns = index("x", "w");
  return (a, b) => {
    const horizontal = a.y === b.y;
    const { buckets, wide } = horizontal ? rows : columns;
    const coordinate = horizontal ? a.y : a.x;
    const candidates = buckets.get(Math.floor(coordinate / bucketSize));
    return (
      Boolean(candidates?.some((box) => segmentHits(a, b, box))) ||
      wide.some((box) => segmentHits(a, b, box))
    );
  };
}
