/**
 * Geometry, freehand resampling/simplification, and magnetic snap utilities for P2PS.
 * All coordinates are in PostScript page space (points, bottom-left origin).
 */

import { measureTextLineWidthPt } from './fonts.js';

export function distSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function normDeg(deg) {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

/**
 * Check whether angleDeg lies on the arc sweep from startDeg to endDeg.
 * ccw=true matches PostScript `arc` (counter-clockwise in Y-up space);
 * ccw=false matches PostScript `arcn` (clockwise in Y-up space).
 */
export function isAngleOnArc(angleDeg, startDeg, endDeg, ccw, tolDeg = 0) {
  const a = normDeg(angleDeg);
  const s = normDeg(startDeg);
  const e = normDeg(endDeg);
  const span = ccw ? normDeg(e - s) : normDeg(s - e);
  const offset = ccw ? normDeg(a - s) : normDeg(s - a);
  if (offset <= span + tolDeg) return true;
  if (360 - offset <= tolDeg) return true;
  return false;
}

/**
 * Compute exact circular arc passing from p1 through p3 to p2 in PostScript Y-up space.
 * Returns null if points are collinear or degenerate.
 */
export function computeArcFromThreePoints(p1, p2, p3) {
  const x1 = p1.x;
  const y1 = p1.y;
  const x2 = p2.x;
  const y2 = p2.y;
  const x3 = p3.x;
  const y3 = p3.y;

  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(d) < 1e-4) return null;

  const aSq = x1 * x1 + y1 * y1;
  const bSq = x2 * x2 + y2 * y2;
  const cSq = x3 * x3 + y3 * y3;

  const cx = (aSq * (y2 - y3) + bSq * (y3 - y1) + cSq * (y1 - y2)) / d;
  const cy = (aSq * (x3 - x2) + bSq * (x1 - x3) + cSq * (x2 - x1)) / d;
  const r = Math.hypot(x1 - cx, y1 - cy);
  if (!Number.isFinite(r) || r < 1 || r > 50000) return null;

  const startAngle = normDeg((Math.atan2(y1 - cy, x1 - cx) * 180) / Math.PI);
  const endAngle = normDeg((Math.atan2(y2 - cy, x2 - cx) * 180) / Math.PI);
  const midAngle = normDeg((Math.atan2(y3 - cy, x3 - cx) * 180) / Math.PI);

  const ccwSpanAB = normDeg(endAngle - startAngle);
  const ccwSpanAC = normDeg(midAngle - startAngle);
  const ccw = ccwSpanAC <= ccwSpanAB;

  return {
    cx,
    cy,
    r,
    startAngle,
    endAngle,
    ccw,
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
    p3: { x: x3, y: y3 },
  };
}

/**
 * Find the topmost text item whose bounding box contains pt (with small padding).
 */
export function findTextItemAt(items, pt, padPt = 5) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type !== 'text') continue;
    const b = getItemBounds(item);
    if (!b) continue;
    if (
      pt.x >= b.minX - padPt &&
      pt.x <= b.maxX + padPt &&
      pt.y >= b.minY - padPt &&
      pt.y <= b.maxY + padPt
    ) {
      return item;
    }
  }
  return null;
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
 * Non-destructive freehand sampling decimation + simplification.
 * sampleStepPt (0..40):
 *   0  -> keep near-raw captured points (only 0.25pt dedupe)
 *   >0 -> arc-length thinning (preserving sharp corners and exact start/end)
 *         followed by proportional RDP pruning so users can smoothly dial down
 *         PostScript point count without drifting snapped endpoints.
 */
export function processFreehandPoints(points, sampleStepPt = 2) {
  const raw = dedupePoints(points, 0.25);
  if (raw.length <= 2 || sampleStepPt <= 0) {
    return raw;
  }

  const thinned = [raw[0]];
  let accum = 0;

  for (let i = 1; i < raw.length - 1; i++) {
    const prev = raw[i - 1];
    const curr = raw[i];
    const next = raw[i + 1];
    accum += dist(prev, curr);

    // Detect sharp direction change (> ~58 deg) so corners stay crisp
    let isCorner = false;
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > 0.5 && l2 > 0.5) {
      const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (cos < 0.53 && dist(curr, thinned[thinned.length - 1]) >= Math.max(2, sampleStepPt * 0.35)) {
        isCorner = true;
      }
    }

    if (accum >= sampleStepPt || isCorner) {
      thinned.push(curr);
      accum = 0;
    }
  }

  const endPt = raw[raw.length - 1];
  // Avoid placing a redundant penultimate point right next to exact snapped endPt
  if (thinned.length > 1 && dist(thinned[thinned.length - 1], endPt) < sampleStepPt * 0.45) {
    thinned[thinned.length - 1] = endPt;
  } else {
    thinned.push(endPt);
  }

  const rdpEpsilon = sampleStepPt <= 2 ? sampleStepPt * 0.75 : Math.min(12, sampleStepPt * 0.42);
  return simplifyRDP(thinned, rdpEpsilon);
}

/**
 * Convert an ordered array of points into smooth cubic Bézier segments
 * using Catmull-Rom to cubic Bézier conversion.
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
 * Snap an end point relative to a start point to 45-degree increments (for Shift+Line / Shift+Polyline).
 * Cardinal directions (0/90/180/270 deg) lock the orthogonal coordinate bit-exactly.
 */
export function snapAngle45(start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return { ...end };
  const octant = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
  if (octant === 0) return { x: start.x + length, y: start.y };
  if (octant === 4) return { x: start.x - length, y: start.y };
  if (octant === 2) return { x: start.x, y: start.y + length };
  if (octant === 6) return { x: start.x, y: start.y - length };
  const angle = octant * (Math.PI / 4);
  return {
    x: start.x + Math.cos(angle) * length,
    y: start.y + Math.sin(angle) * length,
  };
}

/**
 * Magnetically snap nearly-horizontal or nearly-vertical segments to exact 0/90/180/270 deg.
 * Uses a hybrid corridor (up to maxAngleDeg within maxDriftPx, or longAngleDeg at any length)
 * so short segments snap intuitively while long shallow diagonals can still break free cleanly.
 */
export function snapOrthoAxis(
  start,
  end,
  {
    scale = 1,
    maxAngleDeg = 6,
    longAngleDeg = 3.2,
    maxDriftPx = 18,
    minLengthPx = 6,
  } = {}
) {
  if (!start || !end) return null;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  const safeScale = Math.max(0.1, scale);
  if (len * safeScale < minLengthPx) return null;

  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  if (absDx >= absDy) {
    const angleDeg = (Math.atan2(absDy, absDx) * 180) / Math.PI;
    const driftPx = absDy * safeScale;
    if (angleDeg <= longAngleDeg || (angleDeg <= maxAngleDeg && driftPx <= maxDriftPx)) {
      return {
        axis: 'h',
        label: '水平',
        pt: { x: end.x, y: start.y },
        lengthPt: absDx,
      };
    }
    return null;
  }

  const angleDeg = (Math.atan2(absDx, absDy) * 180) / Math.PI;
  const driftPx = absDx * safeScale;
  if (angleDeg <= longAngleDeg || (angleDeg <= maxAngleDeg && driftPx <= maxDriftPx)) {
    return {
      axis: 'v',
      label: '垂直',
      pt: { x: start.x, y: end.y },
      lengthPt: absDy,
    };
  }
  return null;
}

/**
 * Detect whether a freehand pen stroke is a straight nearly-horizontal or nearly-vertical line.
 * Returns exact aligned line endpoints if all straightness & angle criteria pass; null otherwise
 * so genuine curves, loops, waves, and tilted diagonals remain untouched.
 */
export function detectOrthoFreehandStroke(
  points,
  {
    scale = 1,
    maxAngleDeg = 6.5,
    longAngleDeg = 3.5,
    maxDriftPx = 22,
    minLengthPt = 16,
    startSnapped = false,
    endSnapped = false,
  } = {}
) {
  if (!points || points.length < 2) return null;
  const p0 = points[0];
  const pEnd = points[points.length - 1];
  const safeScale = Math.max(0.1, scale);
  const chordLen = dist(p0, pEnd);
  if (chordLen < Math.max(minLengthPt, 16 / safeScale)) return null;

  const ortho = snapOrthoAxis(p0, pEnd, {
    scale: safeScale,
    maxAngleDeg,
    longAngleDeg,
    maxDriftPx,
    minLengthPx: 14,
  });
  if (!ortho) return null;

  // Reject backtracking, zigzags, and loops via path-length ratio and primary-axis bounds
  let pathLen = 0;
  let maxChordDev = 0;
  const isHoriz = ortho.axis === 'h';
  const minPrimary = Math.min(isHoriz ? p0.x : p0.y, isHoriz ? pEnd.x : pEnd.y);
  const maxPrimary = Math.max(isHoriz ? p0.x : p0.y, isHoriz ? pEnd.x : pEnd.y);
  const overshootTol = Math.max(4, chordLen * 0.04);

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (i > 0) {
      pathLen += dist(points[i - 1], pt);
    }
    const primaryVal = isHoriz ? pt.x : pt.y;
    if (primaryVal < minPrimary - overshootTol || primaryVal > maxPrimary + overshootTol) {
      return null;
    }
    const dev = pointToSegmentDistance(pt, p0, pEnd);
    if (dev > maxChordDev) maxChordDev = dev;
  }

  if (pathLen > chordLen * 1.06) return null;
  const chordDevLimit = Math.min(7.5, Math.max(3.0, chordLen * 0.038));
  if (maxChordDev > chordDevLimit) return null;

  // Preserve explicitly point-snapped endpoints
  let x1 = p0.x;
  let y1 = p0.y;
  let x2 = pEnd.x;
  let y2 = pEnd.y;

  if (startSnapped && endSnapped) {
    const misaligned = isHoriz ? Math.abs(y2 - y1) > 0.05 : Math.abs(x2 - x1) > 0.05;
    if (misaligned) return null;
  } else if (endSnapped && !startSnapped) {
    if (isHoriz) y1 = y2;
    else x1 = x2;
  } else {
    if (isHoriz) y2 = y1;
    else x2 = x1;
  }

  // Ensure every raw point stays tight against the final snapped horizontal/vertical axis
  const axisDevLimit = Math.min(14, Math.max(5.5, chordLen * 0.07));
  for (let i = 0; i < points.length; i++) {
    const axisDev = isHoriz ? Math.abs(points[i].y - y1) : Math.abs(points[i].x - x1);
    if (axisDev > axisDevLimit) return null;
  }

  return {
    axis: ortho.axis,
    label: ortho.label,
    x1,
    y1,
    x2,
    y2,
    lengthPt: Math.hypot(x2 - x1, y2 - y1),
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
 * Collect connectable snap targets from committed items (and optional active polyline start).
 * Lower priority number wins ties (1 = endpoint/corner/vertex, 2 = midpoint/quadrant/center).
 */
export function collectSnapTargets(items, sampleStepPt = 2, excludeId = null) {
  const targets = [];

  for (const item of items) {
    if (excludeId && item.id === excludeId) continue;
    if (item.type === 'line') {
      targets.push({ x: item.x1, y: item.y1, kind: 'endpoint', label: '端点', priority: 1 });
      targets.push({ x: item.x2, y: item.y2, kind: 'endpoint', label: '端点', priority: 1 });
      targets.push({
        x: (item.x1 + item.x2) / 2,
        y: (item.y1 + item.y2) / 2,
        kind: 'midpoint',
        label: '中点',
        priority: 2,
      });
    } else if (item.type === 'polyline') {
      const pts = item.points || [];
      pts.forEach((p, idx) => {
        const isEnd = !item.closed && (idx === 0 || idx === pts.length - 1);
        targets.push({
          x: p.x,
          y: p.y,
          kind: isEnd ? 'endpoint' : 'vertex',
          label: isEnd ? '端点' : '頂点',
          priority: 1,
        });
      });
    } else if (item.type === 'freehand') {
      const pts = processFreehandPoints(item.points, sampleStepPt);
      if (pts.length > 0) {
        targets.push({ x: pts[0].x, y: pts[0].y, kind: 'endpoint', label: '端点', priority: 1 });
        if (pts.length > 1) {
          const last = pts[pts.length - 1];
          targets.push({ x: last.x, y: last.y, kind: 'endpoint', label: '端点', priority: 1 });
        }
        // Intermediate vertices at slightly lower priority so endpoints take precedence
        for (let i = 1; i < pts.length - 1; i++) {
          targets.push({ x: pts[i].x, y: pts[i].y, kind: 'vertex', label: '制御点', priority: 2 });
        }
      }
    } else if (item.type === 'rect') {
      const x1 = Math.min(item.x, item.x + item.w);
      const x2 = Math.max(item.x, item.x + item.w);
      const y1 = Math.min(item.y, item.y + item.h);
      const y2 = Math.max(item.y, item.y + item.h);
      targets.push({ x: x1, y: y1, kind: 'corner', label: '角', priority: 1 });
      targets.push({ x: x2, y: y1, kind: 'corner', label: '角', priority: 1 });
      targets.push({ x: x2, y: y2, kind: 'corner', label: '角', priority: 1 });
      targets.push({ x: x1, y: y2, kind: 'corner', label: '角', priority: 1 });
      targets.push({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, kind: 'center', label: '中心', priority: 2 });
    } else if (item.type === 'ellipse') {
      const rx = Math.abs(item.rx);
      const ry = Math.abs(item.ry);
      targets.push({ x: item.cx, y: item.cy + ry, kind: 'quadrant', label: '四分点', priority: 1 });
      targets.push({ x: item.cx + rx, y: item.cy, kind: 'quadrant', label: '四分点', priority: 1 });
      targets.push({ x: item.cx, y: item.cy - ry, kind: 'quadrant', label: '四分点', priority: 1 });
      targets.push({ x: item.cx - rx, y: item.cy, kind: 'quadrant', label: '四分点', priority: 1 });
      targets.push({ x: item.cx, y: item.cy, kind: 'center', label: '中心', priority: 2 });
    } else if (item.type === 'arc') {
      const sRad = (item.startAngle * Math.PI) / 180;
      const eRad = (item.endAngle * Math.PI) / 180;
      const sx = item.cx + Math.cos(sRad) * item.r;
      const sy = item.cy + Math.sin(sRad) * item.r;
      const ex = item.cx + Math.cos(eRad) * item.r;
      const ey = item.cy + Math.sin(eRad) * item.r;
      targets.push({ x: sx, y: sy, kind: 'endpoint', label: '端点', priority: 1 });
      targets.push({ x: ex, y: ey, kind: 'endpoint', label: '端点', priority: 1 });
      targets.push({ x: item.cx, y: item.cy, kind: 'center', label: '中心', priority: 2 });
    } else if (item.type === 'text') {
      targets.push({ x: item.x, y: item.y, kind: 'endpoint', label: '文字基準点', priority: 1 });
    }
  }

  return targets;
}

/**
 * Find the best magnetic snap target within snapRadiusPt.
 * Endpoints/corners (priority 1) beat midpoints/centers (priority 2) within a small bias.
 */
export function findSnapTarget(pt, targets, snapRadiusPt) {
  if (!pt || !targets || targets.length === 0 || snapRadiusPt <= 0) return null;
  let best = null;
  let bestScore = Infinity;

  for (const t of targets) {
    const d = dist(pt, t);
    if (d > snapRadiusPt) continue;
    const score = d + (t.priority - 1) * (snapRadiusPt * 0.35);
    if (score < bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

/**
 * Compute bounding box of a single drawable object in page coordinates (pt, bottom-left origin).
 */
export function getItemBounds(item, sampleStepPt = 2, curveMode = 'curveto') {
  const pad = item.strokeEnabled !== false ? (item.lineWidth || 1) * 0.65 : 0;

  if (item.type === 'freehand') {
    const pts = processFreehandPoints(item.points, sampleStepPt);
    if (pts.length === 0) return null;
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

  if (item.type === 'polyline') {
    const pts = item.points || [];
    if (pts.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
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

  if (item.type === 'arc') {
    const sRad = (item.startAngle * Math.PI) / 180;
    const eRad = (item.endAngle * Math.PI) / 180;
    const pts = [
      { x: item.cx + Math.cos(sRad) * item.r, y: item.cy + Math.sin(sRad) * item.r },
      { x: item.cx + Math.cos(eRad) * item.r, y: item.cy + Math.sin(eRad) * item.r },
    ];
    for (const card of [0, 90, 180, 270]) {
      if (isAngleOnArc(card, item.startAngle, item.endAngle, item.ccw)) {
        const rad = (card * Math.PI) / 180;
        pts.push({ x: item.cx + Math.cos(rad) * item.r, y: item.cy + Math.sin(rad) * item.r });
      }
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return {
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
    };
  }

  if (item.type === 'text') {
    const lines = String(item.text || '').split('\n');
    const fs = item.fontSize || 24;
    const lh = fs * 1.25;
    let maxW = 0;
    for (const line of lines) {
      maxW = Math.max(maxW, measureTextLineWidthPt(line, item.fontFamily, fs));
    }
    const align = item.align || 'left';
    let minX = item.x;
    if (align === 'center') minX = item.x - maxW / 2;
    else if (align === 'right') minX = item.x - maxW;
    const maxX = minX + Math.max(maxW, fs * 0.5);
    const maxY = item.y + fs * 0.88;
    const minY = item.y - (lines.length - 1) * lh - fs * 0.24;
    return { minX, minY, maxX, maxY };
  }

  return null;
}

/**
 * Ray-casting point-in-polygon check for filled closed polylines.
 */
function pointInPolygon(pt, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Check if a point (in pt) hits a geometric item within eraserRadius.
 */
export function hitTestShape(item, pt, eraserRadius) {
  const halfStroke = item.strokeEnabled !== false ? (item.lineWidth || 1) * 0.5 : 0;
  const tol = eraserRadius + halfStroke;

  if (item.type === 'line') {
    return pointToSegmentDistance(pt, { x: item.x1, y: item.y1 }, { x: item.x2, y: item.y2 }) <= tol;
  }

  if (item.type === 'polyline') {
    const pts = item.points || [];
    if (pts.length < 2) return false;
    if (item.closed && item.fillEnabled && pointInPolygon(pt, pts)) {
      return true;
    }
    const segCount = item.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segCount; i++) {
      if (pointToSegmentDistance(pt, pts[i], pts[(i + 1) % pts.length]) <= tol) {
        return true;
      }
    }
    return false;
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

    const nx = dx / rx;
    const ny = dy / ry;
    const r = Math.hypot(nx, ny);
    if (r === 0) return Math.min(rx, ry) <= tol;
    const approxBoundaryDist = Math.abs(r - 1) * Math.min(rx, ry);
    return approxBoundaryDist <= tol;
  }

  if (item.type === 'arc') {
    const d = Math.hypot(pt.x - item.cx, pt.y - item.cy);
    if (item.fillEnabled && d <= item.r + tol) {
      const sRad = (item.startAngle * Math.PI) / 180;
      const eRad = (item.endAngle * Math.PI) / 180;
      const span = item.ccw
        ? normDeg(item.endAngle - item.startAngle)
        : normDeg(item.startAngle - item.endAngle);
      const midDeg = item.ccw
        ? normDeg(item.startAngle + span / 2)
        : normDeg(item.startAngle - span / 2);
      const mRad = (midDeg * Math.PI) / 180;
      const sx = item.cx + Math.cos(sRad) * item.r;
      const sy = item.cy + Math.sin(sRad) * item.r;
      const ex = item.cx + Math.cos(eRad) * item.r;
      const ey = item.cy + Math.sin(eRad) * item.r;
      const mx = item.cx + Math.cos(mRad) * item.r;
      const my = item.cy + Math.sin(mRad) * item.r;
      const crossMid = (ex - sx) * (my - sy) - (ey - sy) * (mx - sx);
      const crossPt = (ex - sx) * (pt.y - sy) - (ey - sy) * (pt.x - sx);
      if (crossMid * crossPt >= 0) return true;
      if (pointToSegmentDistance(pt, { x: sx, y: sy }, { x: ex, y: ey }) <= tol) return true;
    }
    if (Math.abs(d - item.r) > tol) return false;
    const ang = normDeg((Math.atan2(pt.y - item.cy, pt.x - item.cx) * 180) / Math.PI);
    const tolDeg = (tol / Math.max(1, item.r)) * (180 / Math.PI);
    return isAngleOnArc(ang, item.startAngle, item.endAngle, item.ccw, tolDeg);
  }

  if (item.type === 'text') {
    const b = getItemBounds(item);
    if (!b) return false;
    return (
      pt.x >= b.minX - eraserRadius &&
      pt.x <= b.maxX + eraserRadius &&
      pt.y >= b.minY - eraserRadius &&
      pt.y <= b.maxY + eraserRadius
    );
  }

  return false;
}

/**
 * Carve a circular eraser brush out of a freehand stroke.
 */
export function eraseFromFreehand(points, eraserPt, radius) {
  if (!points || points.length === 0) {
    return { modified: false, segments: [] };
  }

  const rSq = radius * radius;
  let touched = false;

  if (points.length === 1) {
    if (distSq(points[0], eraserPt) <= rSq) {
      return { modified: true, segments: [] };
    }
    return { modified: false, segments: [points] };
  }

  for (let i = 0; i < points.length - 1; i++) {
    if (pointToSegmentDistance(eraserPt, points[i], points[i + 1]) <= radius) {
      touched = true;
      break;
    }
  }
  if (!touched) {
    return { modified: false, segments: [points] };
  }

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
