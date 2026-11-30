/**
 * Real-time PostScript Level 2 / EPSF-3.0 code compiler for P2PS.
 *
 * Input coordinates are already in PostScript page space:
 *   origin (0, 0) at bottom-left, X right, Y up, measured in PostScript points (1/72 in).
 */

import { processFreehandPoints, pointsToCubicBeziers, getItemBounds } from './geometry.js';
import { getFontSpec, hasNonAscii } from './fonts.js';

function escapePsAsciiString(str) {
  return `(${str
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')})`;
}

function encodePsUtf16BeHex(str) {
  let hex = '';
  for (let i = 0; i < str.length; i++) {
    hex += str.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  }
  return `<${hex}>`;
}

export function hexToRgbNormalized(hex) {
  const clean = (hex || '#18191c').replace('#', '').trim();
  let r = 24;
  let g = 25;
  let b = 28;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (clean.length === 6) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  }
  return [
    (r / 255).toFixed(3),
    (g / 255).toFixed(3),
    (b / 255).toFixed(3),
  ];
}

function fmt(num, precision = 1) {
  const factor = Math.pow(10, precision);
  const rounded = Math.round(num * factor) / factor;
  const fixed = rounded.toFixed(precision);
  return fixed.replace(/\.0+$/, '').replace(/(\.\d*?[1-9])0+$/, '$1').replace(/^-0$/, '0');
}

const TOOL_LABELS_JA = {
  freehand: '曲線',
  line: '直線',
  polyline: '連続線',
  arc: '円弧',
  rect: '矩形',
  ellipse: '楕円',
  text: '文字',
};

const TOOL_LABELS_PS = {
  freehand: 'Freehand',
  line: 'Line',
  polyline: 'Polyline',
  arc: 'Arc',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  text: 'Text',
};

export function getItemSummaryLabel(item, index, pointCount = null) {
  const num = String(index + 1).padStart(2, '0');
  if (item.type === 'text') {
    const clean = String(item.text || '').replace(/\s+/g, ' ').trim();
    const preview = clean.length > 7 ? `${clean.slice(0, 7)}…` : clean;
    return preview ? `#${num} 文字「${preview}」` : `#${num} 文字`;
  }
  const label = item.type === 'polyline' && item.closed ? '多角形' : (TOOL_LABELS_JA[item.type] || item.type);
  if (pointCount !== null && (item.type === 'freehand' || item.type === 'polyline')) {
    return `#${num} ${label} · ${pointCount}点`;
  }
  return `#${num} ${label}`;
}

/**
 * Compile the document model into structured PostScript blocks and plain source text.
 */
export function compilePostScript(items, options) {
  const {
    widthPt = 640,
    heightPt = 480,
    format = 'ps',         // 'ps' | 'eps'
    curveMode = 'curveto', // 'curveto' | 'lineto'
    sampleStep = 2,
    precision = 1,
    includeComments = true,
    lineCap = 1,           // 0=butt, 1=round, 2=square
    lineJoin = 1,          // 0=miter, 1=round, 2=bevel
  } = options;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const item of items) {
    const b = getItemBounds(item, sampleStep, curveMode);
    if (!b) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  const hasContent = items.length > 0 && Number.isFinite(minX);
  const bbox = hasContent
    ? {
        llx: Math.max(0, Math.floor(minX)),
        lly: Math.max(0, Math.floor(minY)),
        urx: Math.min(Math.ceil(widthPt), Math.ceil(maxX)),
        ury: Math.min(Math.ceil(heightPt), Math.ceil(maxY)),
        hiRes: [
          Math.max(0, minX),
          Math.max(0, minY),
          Math.min(widthPt, maxX),
          Math.min(heightPt, maxY),
        ],
      }
    : {
        llx: 0,
        lly: 0,
        urx: Math.round(widthPt),
        ury: Math.round(heightPt),
        hiRes: [0, 0, widthPt, heightPt],
      };

  const bboxForHeader =
    format === 'eps' && hasContent
      ? `${bbox.llx} ${bbox.lly} ${bbox.urx} ${bbox.ury}`
      : `0 0 ${Math.round(widthPt)} ${Math.round(heightPt)}`;

  const hiResStr =
    format === 'eps' && hasContent
      ? bbox.hiRes.map((v) => fmt(v, 2)).join(' ')
      : `0 0 ${fmt(widthPt, 2)} ${fmt(heightPt, 2)}`;

  const headerLines = [];
  if (format === 'eps') {
    headerLines.push('%!PS-Adobe-3.0 EPSF-3.0');
  } else {
    headerLines.push('%!PS-Adobe-3.0');
  }
  headerLines.push('%%Creator: P2PS (Paint to PostScript)');
  headerLines.push('%%Title: Untitled Plate');
  headerLines.push(`%%BoundingBox: ${bboxForHeader}`);
  if (format === 'eps') {
    if (precision > 0) {
      headerLines.push(`%%HiResBoundingBox: ${hiResStr}`);
    }
  } else {
    headerLines.push(`%%DocumentMedia: Plate ${Math.round(widthPt)} ${Math.round(heightPt)} 0 () ()`);
    headerLines.push('%%Pages: 1');
  }
  headerLines.push('%%EndComments');

  if (format === 'ps') {
    headerLines.push(`<< /PageSize [${Math.round(widthPt)} ${Math.round(heightPt)}] >> setpagedevice`);
    headerLines.push('%%Page: 1 1');
  }
  headerLines.push(`${lineCap} setlinecap ${lineJoin} setlinejoin`);

  let operatorCount = format === 'ps' ? 3 : 2;
  let freehandSampleCount = 0;
  let freehandRawCount = 0;
  const itemBlocks = [];

  items.forEach((item, index) => {
    const lines = [];
    const num = String(index + 1).padStart(2, '0');
    const psName = item.type === 'polyline' && item.closed ? 'Polygon' : (TOOL_LABELS_PS[item.type] || item.type);

    const strokeEnabled = item.strokeEnabled !== false;
    const fillEnabled =
      Boolean(item.fillEnabled) &&
      (item.type === 'rect' ||
        item.type === 'ellipse' ||
        item.type === 'arc' ||
        (item.type === 'polyline' && item.closed));
    const [sr, sg, sb] = hexToRgbNormalized(item.color);
    const [fr, fg, fb] = hexToRgbNormalized(item.fillColor || item.color);
    const rawLw = item.lineWidth || 2;
    const lw = precision === 0 ? fmt(Math.max(1, Math.round(rawLw)), 0) : fmt(rawLw, 1);
    let pointCount = null;

    if (item.type === 'freehand') {
      const pts = processFreehandPoints(item.points, sampleStep);
      if (pts.length === 0) return;
      pointCount = pts.length;
      freehandSampleCount += pts.length;
      freehandRawCount += (item.points || []).length;

      if (includeComments) {
        lines.push(`% [#${num}] ${psName} (${curveMode}, ${pts.length} pts)`);
      }

      lines.push(`${sr} ${sg} ${sb} setrgbcolor`);
      lines.push(`${lw} setlinewidth`);
      lines.push('newpath');
      operatorCount += 3;

      if (pts.length === 1) {
        const rawRadius = Math.max(0.5, rawLw / 2);
        const radius = precision === 0 ? fmt(Math.max(1, Math.round(rawRadius)), 0) : fmt(rawRadius, precision);
        lines.push(`${fmt(pts[0].x, precision)} ${fmt(pts[0].y, precision)} ${radius} 0 360 arc`);
        lines.push('fill');
        operatorCount += 2;
      } else if (curveMode === 'curveto') {
        lines.push(`${fmt(pts[0].x, precision)} ${fmt(pts[0].y, precision)} moveto`);
        operatorCount += 1;
        const beziers = pointsToCubicBeziers(pts);
        for (const seg of beziers) {
          lines.push(
            `${fmt(seg.cp1.x, precision)} ${fmt(seg.cp1.y, precision)} ` +
              `${fmt(seg.cp2.x, precision)} ${fmt(seg.cp2.y, precision)} ` +
              `${fmt(seg.end.x, precision)} ${fmt(seg.end.y, precision)} curveto`
          );
          operatorCount += 1;
        }
        lines.push('stroke');
        operatorCount += 1;
      } else {
        lines.push(`${fmt(pts[0].x, precision)} ${fmt(pts[0].y, precision)} moveto`);
        operatorCount += 1;
        for (let i = 1; i < pts.length; i++) {
          lines.push(`${fmt(pts[i].x, precision)} ${fmt(pts[i].y, precision)} lineto`);
          operatorCount += 1;
        }
        lines.push('stroke');
        operatorCount += 1;
      }
    } else if (item.type === 'polyline') {
      const pts = item.points || [];
      if (pts.length < 2) return;
      pointCount = pts.length;

      if (includeComments) {
        lines.push(`% [#${num}] ${psName} (${pts.length} pts)`);
      }

      lines.push('newpath');
      lines.push(`${fmt(pts[0].x, precision)} ${fmt(pts[0].y, precision)} moveto`);
      operatorCount += 2;
      for (let i = 1; i < pts.length; i++) {
        lines.push(`${fmt(pts[i].x, precision)} ${fmt(pts[i].y, precision)} lineto`);
        operatorCount += 1;
      }
      if (item.closed) {
        lines.push('closepath');
        operatorCount += 1;
      }

      if (fillEnabled && strokeEnabled) {
        lines.push(`gsave ${fr} ${fg} ${fb} setrgbcolor fill grestore`);
        lines.push(`${sr} ${sg} ${sb} setrgbcolor ${lw} setlinewidth stroke`);
        operatorCount += 7;
      } else if (fillEnabled) {
        lines.push(`${fr} ${fg} ${fb} setrgbcolor fill`);
        operatorCount += 2;
      } else {
        lines.push(`${sr} ${sg} ${sb} setrgbcolor ${lw} setlinewidth stroke`);
        operatorCount += 3;
      }
    } else if (item.type === 'line') {
      if (includeComments) {
        lines.push(`% [#${num}] ${psName}`);
      }
      lines.push(`${sr} ${sg} ${sb} setrgbcolor`);
      lines.push(`${lw} setlinewidth`);
      lines.push('newpath');
      lines.push(`${fmt(item.x1, precision)} ${fmt(item.y1, precision)} moveto`);
      lines.push(`${fmt(item.x2, precision)} ${fmt(item.y2, precision)} lineto`);
      lines.push('stroke');
      operatorCount += 6;
    } else if (item.type === 'rect') {
      if (includeComments) {
        lines.push(`% [#${num}] ${psName}`);
      }
      const rMinX = Math.min(item.x, item.x + item.w);
      const rMinY = Math.min(item.y, item.y + item.h);
      const rMaxX = Math.max(item.x, item.x + item.w);
      const rMaxY = Math.max(item.y, item.y + item.h);
      const rx = precision === 0 ? Math.round(rMinX) : rMinX;
      const ry = precision === 0 ? Math.round(rMinY) : rMinY;
      const rw = precision === 0 ? Math.max(1, Math.round(rMaxX) - rx) : Math.abs(item.w);
      const rh = precision === 0 ? Math.max(1, Math.round(rMaxY) - ry) : Math.abs(item.h);

      lines.push('newpath');
      lines.push(`${fmt(rx, precision)} ${fmt(ry, precision)} moveto`);
      lines.push(`${fmt(rw, precision)} 0 rlineto`);
      lines.push(`0 ${fmt(rh, precision)} rlineto`);
      lines.push(`${fmt(-rw, precision)} 0 rlineto`);
      lines.push('closepath');
      operatorCount += 6;

      if (fillEnabled && strokeEnabled) {
        lines.push(`gsave ${fr} ${fg} ${fb} setrgbcolor fill grestore`);
        lines.push(`${sr} ${sg} ${sb} setrgbcolor ${lw} setlinewidth stroke`);
        operatorCount += 7;
      } else if (fillEnabled) {
        lines.push(`${fr} ${fg} ${fb} setrgbcolor fill`);
        operatorCount += 2;
      } else {
        lines.push(`${sr} ${sg} ${sb} setrgbcolor ${lw} setlinewidth stroke`);
        operatorCount += 3;
      }
    } else if (item.type === 'ellipse') {
      if (includeComments) {
        lines.push(`% [#${num}] ${psName}`);
      }
      const rx = precision === 0 ? Math.max(1, Math.round(Math.abs(item.rx))) : Math.max(0.5, Math.abs(item.rx));
      const ry = precision === 0 ? Math.max(1, Math.round(Math.abs(item.ry))) : Math.max(0.5, Math.abs(item.ry));
      const isCircle = Math.abs(rx - ry) < 0.05;

      lines.push('newpath');
      if (isCircle) {
        lines.push(`${fmt(item.cx, precision)} ${fmt(item.cy, precision)} ${fmt(rx, precision)} 0 360 arc`);
        operatorCount += 2;
      } else {
        lines.push('matrix currentmatrix');
        lines.push(`  ${fmt(item.cx, precision)} ${fmt(item.cy, precision)} translate`);
        lines.push(`  ${fmt(rx, precision)} ${fmt(ry, precision)} scale`);
        lines.push('  0 0 1 0 360 arc');
        lines.push('setmatrix');
        operatorCount += 7;
      }

      if (fillEnabled && strokeEnabled) {
        lines.push(`gsave ${fr} ${fg} ${fb} setrgbcolor fill grestore`);
        lines.push(`${sr} ${sg} ${sb} setrgbcolor ${lw} setlinewidth stroke`);
        operatorCount += 7;
      } else if (fillEnabled) {
        lines.push(`${fr} ${fg} ${fb} setrgbcolor fill`);
        operatorCount += 2;
      } else {
        lines.push(`${sr} ${sg} ${sb} setrgbcolor ${lw} setlinewidth stroke`);
        operatorCount += 3;
      }
    } else if (item.type === 'arc') {
      const op = item.ccw ? 'arc' : 'arcn';
      const rVal = precision === 0 ? Math.max(1, Math.round(item.r)) : item.r;
      if (includeComments) {
        lines.push(`% [#${num}] ${psName} (${op})`);
      }
      lines.push('newpath');
      lines.push(
        `${fmt(item.cx, precision)} ${fmt(item.cy, precision)} ${fmt(rVal, precision)} ` +
          `${fmt(item.startAngle, precision)} ${fmt(item.endAngle, precision)} ${op}`
      );
      operatorCount += 2;
      if (fillEnabled && strokeEnabled) {
        lines.push(`gsave ${fr} ${fg} ${fb} setrgbcolor fill grestore`);
        lines.push(`${sr} ${sg} ${sb} setrgbcolor ${lw} setlinewidth stroke`);
        operatorCount += 7;
      } else if (fillEnabled) {
        lines.push(`${fr} ${fg} ${fb} setrgbcolor fill`);
        operatorCount += 2;
      } else {
        lines.push(`${sr} ${sg} ${sb} setrgbcolor ${lw} setlinewidth stroke`);
        operatorCount += 3;
      }
    } else if (item.type === 'text') {
      const rawText = String(item.text || '');
      if (!rawText.trim()) return;

      const spec = getFontSpec(item.fontFamily);
      const needsUnicode = spec.isJapanese || hasNonAscii(rawText);
      const emittedFont = needsUnicode ? (spec.isJapanese ? spec.psName : spec.fallbackJa) : spec.psName;
      const rawFs = Math.max(4, item.fontSize || 24);
      const fsVal = precision === 0 ? fmt(Math.round(rawFs), 0) : fmt(rawFs, 1);
      const align = item.align || 'left';
      const textLines = rawText.split('\n');
      const lineStep = rawFs * 1.25;

      if (includeComments) {
        const inlinePreview = rawText.replace(/\s+/g, ' ').trim();
        const note = needsUnicode && !spec.isJapanese ? ' (auto-CID for UTF-16)' : '';
        lines.push(`% [#${num}] Text (${emittedFont} ${fsVal}pt${note}) "${inlinePreview}"`);
      }

      lines.push(`/${emittedFont} findfont ${fsVal} scalefont setfont`);
      lines.push(`${sr} ${sg} ${sb} setrgbcolor`);
      operatorCount += 4;

      textLines.forEach((lineText, li) => {
        if (!lineText) return;
        const ly = item.y - li * lineStep;
        const literal = needsUnicode ? encodePsUtf16BeHex(lineText) : escapePsAsciiString(lineText);
        lines.push(`${fmt(item.x, precision)} ${fmt(ly, precision)} moveto`);
        if (align === 'center') {
          lines.push(`${literal} dup stringwidth pop 2 div neg 0 rmoveto show`);
          operatorCount += 8;
        } else if (align === 'right') {
          lines.push(`${literal} dup stringwidth pop neg 0 rmoveto show`);
          operatorCount += 6;
        } else {
          lines.push(`${literal} show`);
          operatorCount += 2;
        }
      });
    }

    itemBlocks.push({
      id: item.id,
      index,
      label: getItemSummaryLabel(item, index, pointCount),
      pointCount,
      color: item.strokeEnabled !== false ? item.color : (item.fillColor || item.color),
      type: item.type,
      lines,
    });
  });

  const footerLines = [];
  if (format === 'ps') {
    footerLines.push('showpage');
    operatorCount += 1;
  }
  footerLines.push('%%EOF');

  const parts = [headerLines.join('\n')];
  if (itemBlocks.length === 0 && includeComments) {
    parts.push('% キャンバスに線や図形を描くと、ここにPostScript命令が生成されます');
  } else {
    for (const blk of itemBlocks) {
      parts.push(blk.lines.join('\n'));
    }
  }
  parts.push(footerLines.join('\n'));

  const plainText = parts.join('\n\n') + '\n';
  const byteSize = new TextEncoder().encode(plainText).length;

  return {
    headerLines,
    itemBlocks,
    footerLines,
    plainText,
    bbox,
    hasContent,
    stats: {
      pathCount: items.length,
      operatorCount,
      byteSize,
      freehandSampleCount,
      freehandRawCount,
    },
  };
}
