export interface WorkflowCanvasPosition {
  id: string;
  position: { x: number; y: number };
}

export function expandedWorkflowPositions(
  nodes: WorkflowCanvasPosition[],
  nodeWidth: number,
  nodeHeight: number,
  gap = 24,
) {
  const requiredX = nodeWidth + gap;
  const requiredY = nodeHeight + gap;
  const maxUniformStretch = 1.15;
  let scale = 1;

  for (let first = 0; first < nodes.length; first++) {
    for (let second = first + 1; second < nodes.length; second++) {
      const a = nodes[first]!.position;
      const b = nodes[second]!.position;
      const dx = Math.abs(a.x - b.x);
      const dy = Math.abs(a.y - b.y);
      if (dx >= requiredX || dy >= requiredY || (dx === 0 && dy === 0)) continue;
      const scaleX = dx === 0 ? Infinity : requiredX / dx;
      const scaleY = dy === 0 ? Infinity : requiredY / dy;
      scale = Math.max(scale, Math.min(scaleX, scaleY));
    }
  }

  scale = Math.min(maxUniformStretch, scale);
  const positions = nodes.map(({ id, position }) => ({
    id,
    x: position.x * scale,
    y: position.y * scale,
  }));
  for (let current = 0; current < positions.length; current++) {
    const point = positions[current]!;
    for (let previous = 0; previous < current; previous++) {
      const other = positions[previous]!;
      const dx = point.x - other.x;
      const dy = point.y - other.y;
      if (Math.abs(dx) >= requiredX || Math.abs(dy) >= requiredY) continue;
      if (dx === 0 && dy === 0) {
        point.x = other.x + requiredX;
      } else if (Math.abs(dx) / requiredX >= Math.abs(dy) / requiredY) {
        point.x = other.x + Math.sign(dx || 1) * requiredX;
      } else {
        point.y = other.y + Math.sign(dy || 1) * requiredY;
      }
    }
  }
  return new Map(positions.map(({ id, x, y }) => [id, { x, y }]));
}
