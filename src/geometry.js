/**
 * Geometry & vector simplification utilities for P2PS.
 * All coordinates are in PostScript page space (points, bottom-left origin)
 * or canvas space consistently — pure 2D math functions.
 */

export function distSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Perpendicular distance from point p to line segment a-b.
 */
export function pointToSegmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return dist(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Ramer-Douglas-Peucker polyline simplification.
 * Preserves endpoints and sharp corners within epsilon (in points).
 */
export function simplifyRDP(points, epsilon) {
  if (!points || points.length <= 2 || epsilon <= 0) {
    return points ? points.slice() : [];
  }

  let maxDist = 0;
  let splitIndex = 0;
  const first = points[0];
  const last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i++) {
    const d = pointToSegmentDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIndex = i;
    }
  }

  if (maxDist > epsilon) {
    const left = simplifyRDP(points.slice(0, splitIndex + 1), epsilon);
    const right = simplifyRDP(points.slice(splitIndex), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

/**
 * Deduplicate consecutive nearly-identical points.
 */
export function dedupePoints(points, minDist = 0.25) {
  if (!points || points.length === 0) return [];
  const out = [points[0]];
  const minSq = minDist * minDist;
  for (let i = 1; i < points.length; i++) {
    if (distSq(points[i], out[out.length - 1]) >= minSq) {
      out.push(points[i]);
    }
  }
  if (points.length > 1 && out.length === 1) {
    out.push(points[points.length - 1]);
  }
  return out;
}

/**
 * Convert an ordered array of points into smooth cubic Bézier segments
 * using centripetal/uniform Catmull-Rom to cubic Bézier conversion.
 * Returns array of { cp1: {x,y}, cp2: {x,y}, end: {x,y} } starting from points[0].
 */
export function pointsToCubicBeziers(points, tension = 1) {
  if (!points || points.length < 2) return [];
  if (points.length === 2) {
    const p0 = points[0];
    const p1 = points[1];
    return [
      {
        cp1: { x: p0.x + (p1.x - p0.x) / 3, y: p0.y + (p1.y - p0.y) / 3 },
        cp2: { x: p0.x + ((p1.x - p0.x) * 2) / 3, y: p0.y + ((p1.y - p0.y) * 2) / 3 },
        end: { x: p1.x, y: p1.y },
      },
    ];
  }

  const segments = [];
  const factor = tension / 6;
  const n = points.length;

  for (let i = 0; i < n - 1; i++) {
    const p0 = i > 0 ? points[i - 1] : points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = i + 2 < n ? points[i + 2] : p2;

    const cp1 = {
      x: p1.x + (p2.x - p0.x) * factor,
      y: p1.y + (p2.y - p0.y) * factor,
    };
    const cp2 = {
      x: p2.x - (p3.x - p1.x) * factor,
      y: p2.y - (p3.y - p1.y) * factor,
    };

    segments.push({ cp1, cp2, end: { x: p2.x, y: p2.y } });
  }
  return segments;
}

/**
 * Snap an end point relative to a start point to 45-degree increments (for Shift+Line).
 */
export function snapAngle45(start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return { ...end };
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: start.x + Math.cos(angle) * length,
    y: start.y + Math.sin(angle) * length,
  };
}

/**
 * Constrain a drag rectangle to a square anchored at start (for Shift+Rect / Shift+Ellipse).
 */
export function constrainSquare(start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return {
    x: start.x + (dx >= 0 ? side : -side),
    y: start.y + (dy >= 0 ? side : -side),
  };
}

/**
 * Compute bounding box of a single drawable object in page coordinates (pt, bottom-left origin).
 * Accounts for stroke half-width.
 */
export function getItemBounds(item, simplifyTolerance = 1.5, curveMode = 'curveto') {
  const pad = item.strokeEnabled !== false ? (item.lineWidth || 1) * 0.65 : 0;

  if (item.type === 'freehand') {
    const raw = dedupePoints(item.points);
    if (raw.length === 0) return null;
    const pts = simplifyRDP(raw, simplifyTolerance);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const expand = (p) => {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    };

    for (const p of pts) expand(p);
    if (curveMode === 'curveto' && pts.length >= 2) {
      const segs = pointsToCubicBeziers(pts);
      for (const s of segs) {
        expand(s.cp1);
        expand(s.cp2);
        expand(s.end);
      }
    }
    return {
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
    };
  }

  if (item.type === 'line') {
    return {
      minX: Math.min(item.x1, item.x2) - pad,
      minY: Math.min(item.y1, item.y2) - pad,
      maxX: Math.max(item.x1, item.x2) + pad,
      maxY: Math.max(item.y1, item.y2) + pad,
    };
  }

  if (item.type === 'rect') {
    const minX = Math.min(item.x, item.x + item.w);
    const maxX = Math.max(item.x, item.x + item.w);
    const minY = Math.min(item.y, item.y + item.h);
    const maxY = Math.max(item.y, item.y + item.h);
    return {
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
    };
  }

  if (item.type === 'ellipse') {
    return {
      minX: item.cx - Math.abs(item.rx) - pad,
      minY: item.cy - Math.abs(item.ry) - pad,
      maxX: item.cx + Math.abs(item.rx) + pad,
      maxY: item.cy + Math.abs(item.ry) + pad,
    };
  }

  return null;
}

/**
 * Check if a point (in pt) hits a non-freehand geometric item within eraserRadius.
 */
export function hitTestShape(item, pt, eraserRadius) {
  const halfStroke = item.strokeEnabled !== false ? (item.lineWidth || 1) * 0.5 : 0;
  const tol = eraserRadius + halfStroke;

  if (item.type === 'line') {
    return pointToSegmentDistance(pt, { x: item.x1, y: item.y1 }, { x: item.x2, y: item.y2 }) <= tol;
  }

  if (item.type === 'rect') {
    const x1 = Math.min(item.x, item.x + item.w);
    const x2 = Math.max(item.x, item.x + item.w);
    const y1 = Math.min(item.y, item.y + item.h);
    const y2 = Math.max(item.y, item.y + item.h);

    if (item.fillEnabled) {
      return pt.x >= x1 - tol && pt.x <= x2 + tol && pt.y >= y1 - tol && pt.y <= y2 + tol;
    }

    const corners = [
      { x: x1, y: y1 },
      { x: x2, y: y1 },
      { x: x2, y: y2 },
      { x: x1, y: y2 },
    ];
    for (let i = 0; i < 4; i++) {
      if (pointToSegmentDistance(pt, corners[i], corners[(i + 1) % 4]) <= tol) {
        return true;
      }
    }
    return false;
  }

  if (item.type === 'ellipse') {
    const rx = Math.max(Math.abs(item.rx), 0.5);
    const ry = Math.max(Math.abs(item.ry), 0.5);
    const dx = pt.x - item.cx;
    const dy = pt.y - item.cy;

    if (item.fillEnabled) {
      const nx = dx / (rx + tol);
      const ny = dy / (ry + tol);
      return nx * nx + ny * ny <= 1;
    }

    // Approximate distance to ellipse boundary
    const nx = dx / rx;
    const ny = dy / ry;
    const r = Math.hypot(nx, ny);
    if (r === 0) return Math.min(rx, ry) <= tol;
    const approxBoundaryDist = Math.abs(r - 1) * Math.min(rx, ry);
    return approxBoundaryDist <= tol;
  }

  return false;
}

/**
 * Carve a circular eraser brush out of a freehand stroke.
 * Returns { modified: boolean, segments: Array<Array<{x,y}>> }.
 * Splits a freehand stroke cleanly into surviving sub-paths so PostScript
 * stays 100% pure vector geometry with no white-mask overpainting.
 */
export function eraseFromFreehand(points, eraserPt, radius) {
  if (!points || points.length === 0) {
    return { modified: false, segments: [] };
  }

  const rSq = radius * radius;
  let touched = false;

  // Quick single-dot stroke check
  if (points.length === 1) {
    if (distSq(points[0], eraserPt) <= rSq) {
      return { modified: true, segments: [] };
    }
    return { modified: false, segments: [points] };
  }

  // First check if any segment passes within radius
  for (let i = 0; i < points.length - 1; i++) {
    if (pointToSegmentDistance(eraserPt, points[i], points[i + 1]) <= radius) {
      touched = true;
      break;
    }
  }
  if (!touched) {
    return { modified: false, segments: [points] };
  }

  // Subdivide any long segments that cross the eraser circle so fast strokes carve cleanly
  const dense = [points[0]];
  const step = Math.max(2, radius * 0.4);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const segLen = dist(a, b);
    if (segLen > step && pointToSegmentDistance(eraserPt, a, b) <= radius) {
      const count = Math.ceil(segLen / step);
      for (let k = 1; k <= count; k++) {
        const t = k / count;
        dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    } else {
      dense.push(b);
    }
  }

  const segments = [];
  let current = [];
  for (const p of dense) {
    if (distSq(p, eraserPt) > rSq) {
      current.push(p);
    } else if (current.length > 0) {
      if (current.length >= 2) segments.push(current);
      current = [];
    }
  }
  if (current.length >= 2) {
    segments.push(current);
  }

  return { modified: true, segments };
}
