/**
 * Safe, zero-dependency PostScript Level 2 interpreter & Canvas 2D preview compiler for P2PS.
 *
 * Implements a genuine stack-based PostScript execution engine:
 *   - Tokenizer with accurate 1-based line numbers, nested (...) strings, <hex> / UTF-16BE strings,
 *     radix numbers (16#FF), procedures { ... }, arrays [ ... ], dictionaries << ... >>, and DSC headers.
 *   - Operand stack, dictionary stack (systemdict + userdict + begin/end), def/load/store/where.
 *   - Full control flow: exec, if, ifelse, for, repeat, loop, exit, forall, stop/stopped.
 *   - Math (degree trig: sin, cos, atan), stack, array, string, dict, relational & bitwise ops.
 *   - Exact 2D CTM affine matrix stack & gsave/grestore/matrix/currentmatrix/setmatrix parity.
 *   - Path construction stored in page space (arc/arcn converted to exact piecewise cubics under CTM)
 *     so scaled ellipses (matrix currentmatrix ... scale ... arc setmatrix stroke) render identically
 *     to Ghostscript and Adobe PostScript.
 *   - Colors: setgray, setrgbcolor, sethsbcolor, setcmykcolor.
 *   - Fonts & Text: findfont, scalefont, makefont, selectfont, setfont, show, ashow, widthshow,
 *     stringwidth, Base-14 & Japanese CID (UTF-16BE) font mapping, full CTM-transformed text.
 *   - Execution guards (max steps, recursion depth, wall-clock timeout) so live typing never freezes.
 */

import { PS_FONT_MAP } from './fonts.js';

const MAX_STEPS = 120000;
const MAX_RECURSION = 96;
const MAX_TIME_MS = 180;
const MAX_PATH_OPS = 60000;

class PsError extends Error {
  constructor(message, line = null) {
    super(message);
    this.name = 'PsError';
    this.line = line;
  }
}

class ExitSignal {}
class StopSignal {
  constructor(err) {
    this.err = err;
  }
}

// ============================================================================
// Matrix & Color Utilities (PostScript 6-element matrix [a b c d tx ty])
// PostScript point transform: x' = a*x + c*y + tx, y' = b*x + d*y + ty
// ============================================================================

function matIdentity() {
  return [1, 0, 0, 1, 0, 0];
}

function matClone(m) {
  return [m[0], m[1], m[2], m[3], m[4], m[5]];
}

// PostScript concat: CTM' = M * CTM (point p -> CTM(M(p)))
function matMultiply(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

function matTransform(m, x, y) {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function matDTransform(m, dx, dy) {
  return {
    x: m[0] * dx + m[2] * dy,
    y: m[1] * dx + m[3] * dy,
  };
}

function matInvert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) {
    throw new PsError('特異行列（逆行列が存在しません）');
  }
  const inv = 1 / det;
  return [
    m[3] * inv,
    -m[1] * inv,
    -m[2] * inv,
    m[0] * inv,
    (m[2] * m[5] - m[3] * m[4]) * inv,
    (m[1] * m[4] - m[0] * m[5]) * inv,
  ];
}

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function rgbToCss(r, g, b) {
  return `rgb(${Math.round(clamp01(r) * 255)}, ${Math.round(clamp01(g) * 255)}, ${Math.round(clamp01(b) * 255)})`;
}

function hsbToRgb(h, s, b) {
  h = ((h % 1) + 1) % 1;
  s = clamp01(s);
  b = clamp01(b);
  if (s === 0) return [b, b, b];
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = b * (1 - s);
  const q = b * (1 - f * s);
  const t = b * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0: return [b, t, p];
    case 1: return [q, b, p];
    case 2: return [p, b, t];
    case 3: return [p, q, b];
    case 4: return [t, p, b];
    default: return [b, p, q];
  }
}

function rgbToHsb(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-9) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  const s = max === 0 ? 0 : d / max;
  return [h, s, max];
}

// ============================================================================
// Font Resolver (supports Base-14, P2PS catalog, and common Japanese CID fonts)
// ============================================================================

function resolvePsFontToCanvasSpec(psFontName) {
  const name = String(psFontName || 'Helvetica');
  if (PS_FONT_MAP[name]) {
    const spec = PS_FONT_MAP[name];
    return {
      psName: name,
      cssFamily: spec.cssFamily,
      weight: spec.weight,
      style: spec.style,
      isUnicode: spec.isJapanese,
    };
  }

  const lower = name.toLowerCase();
  const isUnicode =
    lower.includes('utf16') ||
    lower.includes('ucs2') ||
    lower.includes('unijis') ||
    lower.includes('ryumin') ||
    lower.includes('gothicbbb') ||
    lower.includes('heisei') ||
    lower.includes('kozmin') ||
    lower.includes('kozgo') ||
    lower.includes('hiragino') ||
    lower.includes('mincho') ||
    lower.includes('gothic');

  const isBold =
    lower.includes('bold') ||
    lower.includes('heavy') ||
    lower.includes('demi') ||
    lower.includes('black');
  const isItalic = lower.includes('italic') || lower.includes('oblique');
  const isSerif =
    lower.includes('times') ||
    lower.includes('palatino') ||
    lower.includes('garamond') ||
    lower.includes('bookman') ||
    lower.includes('century') ||
    lower.includes('ryumin') ||
    lower.includes('mincho') ||
    lower.includes('heiseimin') ||
    lower.includes('kozmin');
  const isMono = lower.includes('courier') || lower.includes('mono');

  let cssFamily;
  if (isMono) {
    cssFamily = '"Courier New", "JetBrains Mono", Consolas, monospace';
  } else if (isSerif) {
    cssFamily = isUnicode
      ? '"Yu Mincho", "Hiragino Mincho ProN", "MS PMincho", Georgia, serif'
      : '"Times New Roman", Georgia, "Yu Mincho", "Hiragino Mincho ProN", serif';
  } else {
    cssFamily = isUnicode
      ? '"BIZ UDPGothic", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", sans-serif'
      : '"Helvetica Neue", Arial, "BIZ UDPGothic", "Hiragino Kaku Gothic ProN", sans-serif';
  }

  return {
    psName: name,
    cssFamily,
    weight: isBold ? '700' : '400',
    style: isItalic ? 'italic' : 'normal',
    isUnicode,
  };
}

function buildPreviewCanvasFont(fontObj, sizePx) {
  const spec = resolvePsFontToCanvasSpec(fontObj?.name || 'Helvetica');
  return `${spec.style} ${spec.weight} ${sizePx}px ${spec.cssFamily}`;
}

function decodePsStringForFont(psStrObj, fontObj) {
  if (!psStrObj) return '';
  const spec = resolvePsFontToCanvasSpec(fontObj?.name || 'Helvetica');
  if (psStrObj.isHex && psStrObj.bytes && (spec.isUnicode || psStrObj.bytes.length >= 2)) {
    // Check if UTF-16BE decoding makes sense:
    // Always decode UTF-16BE for Unicode/CID fonts, or if bytes contain 0x00 high-byte pattern
    const bytes = psStrObj.bytes;
    let looksUtf16 = spec.isUnicode && bytes.length % 2 === 0;
    if (!looksUtf16 && bytes.length >= 2 && bytes.length % 2 === 0) {
      let hasNonAsciiHigh = false;
      for (let i = 0; i < bytes.length; i += 2) {
        if (bytes[i] === 0 || bytes[i] >= 0x30) {
          hasNonAsciiHigh = true;
          break;
        }
      }
      // If all bytes are printable ASCII and not a Unicode font, treat as ASCII bytes
      let allPrintableAscii = true;
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] < 0x20 || bytes[i] > 0x7e) {
          allPrintableAscii = false;
          break;
        }
      }
      if (!allPrintableAscii && hasNonAsciiHigh) {
        looksUtf16 = true;
      }
    }
    if (looksUtf16) {
      let out = '';
      for (let i = 0; i + 1 < bytes.length; i += 2) {
        out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      }
      return out;
    }
  }
  return psStrObj.value;
}

let _measureCtx = null;
function measurePreviewTextWidth(text, fontObj) {
  if (!text) return 0;
  const size = Math.max(0.5, fontObj?.size || 12);
  const fm = fontObj?.matrix;
  const sxRatio = fm ? Math.hypot(fm[0], fm[1]) / size : 1;
  if (typeof document !== 'undefined') {
    if (!_measureCtx) {
      const c = document.createElement('canvas');
      _measureCtx = c.getContext('2d');
    }
    if (_measureCtx) {
      _measureCtx.font = buildPreviewCanvasFont(fontObj, size);
      return _measureCtx.measureText(text).width * sxRatio;
    }
  }
  let ems = 0;
  for (let i = 0; i < text.length; i++) {
    ems += text.charCodeAt(i) > 0x7e ? 1.0 : 0.58;
  }
  return ems * size * sxRatio;
}

// ============================================================================
// DSC Comment Metadata Extractor
// ============================================================================

function parseDscMetadata(source) {
  let bbox = null;
  let hiResBBox = null;
  let documentMedia = null;
  const lines = source.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('%%')) continue;

    if (line.startsWith('%%BoundingBox:')) {
      const vals = line.slice(14).trim().split(/\s+/).map(Number);
      if (vals.length >= 4 && vals.slice(0, 4).every(Number.isFinite)) {
        const [llx, lly, urx, ury] = vals;
        if (urx > llx && ury > lly) {
          bbox = { llx, lly, urx, ury };
        }
      }
    } else if (line.startsWith('%%HiResBoundingBox:')) {
      const vals = line.slice(19).trim().split(/\s+/).map(Number);
      if (vals.length >= 4 && vals.slice(0, 4).every(Number.isFinite)) {
        const [llx, lly, urx, ury] = vals;
        if (urx > llx && ury > lly) {
          hiResBBox = { llx, lly, urx, ury };
        }
      }
    } else if (line.startsWith('%%DocumentMedia:')) {
      const parts = line.slice(16).trim().split(/\s+/);
      if (parts.length >= 3) {
        const w = Number(parts[1]);
        const h = Number(parts[2]);
        if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
          documentMedia = { width: w, height: h };
        }
      }
    }
  }

  return { bbox, hiResBBox, documentMedia };
}

// ============================================================================
// PostScript Tokenizer & Procedure Parser
// ============================================================================

function isWs(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\0';
}

function isDelim(ch) {
  return (
    ch === '(' ||
    ch === ')' ||
    ch === '<' ||
    ch === '>' ||
    ch === '[' ||
    ch === ']' ||
    ch === '{' ||
    ch === '}' ||
    ch === '/' ||
    ch === '%'
  );
}

function parseNumberToken(tok) {
  // Radix integer: base#digits (base 2..36)
  const radixMatch = /^(\d+)#([0-9A-Za-z]+)$/.exec(tok);
  if (radixMatch) {
    const base = parseInt(radixMatch[1], 10);
    if (base >= 2 && base <= 36) {
      const val = parseInt(radixMatch[2], base);
      if (Number.isFinite(val)) return val;
    }
    return null;
  }

  // Standard PostScript integer or real
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(tok)) {
    const n = Number(tok);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function tokenizePostScript(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  while (i < len) {
    const ch = source[i];

    // Whitespace
    if (isWs(ch)) {
      if (ch === '\n') line++;
      else if (ch === '\r') {
        if (source[i + 1] === '\n') i++;
        line++;
      }
      i++;
      continue;
    }

    // Comment
    if (ch === '%') {
      while (i < len && source[i] !== '\n' && source[i] !== '\r') i++;
      continue;
    }

    const startLine = line;

    // Parenthesized string (...)
    if (ch === '(') {
      i++;
      let depth = 1;
      let str = '';
      while (i < len && depth > 0) {
        const c = source[i];
        if (c === '\\') {
          i++;
          if (i >= len) break;
          const esc = source[i];
          if (esc === '\n') {
            line++;
          } else if (esc === '\r') {
            if (source[i + 1] === '\n') i++;
            line++;
          } else if (esc === 'n') str += '\n';
          else if (esc === 'r') str += '\r';
          else if (esc === 't') str += '\t';
          else if (esc === 'b') str += '\b';
          else if (esc === 'f') str += '\f';
          else if (esc >= '0' && esc <= '7') {
            let oct = esc;
            if (i + 1 < len && source[i + 1] >= '0' && source[i + 1] <= '7') {
              oct += source[++i];
              if (i + 1 < len && source[i + 1] >= '0' && source[i + 1] <= '7') {
                oct += source[++i];
              }
            }
            str += String.fromCharCode(parseInt(oct, 8) & 0xff);
          } else {
            str += esc;
          }
          i++;
          continue;
        }
        if (c === '(') {
          depth++;
          str += c;
        } else if (c === ')') {
          depth--;
          if (depth > 0) str += c;
        } else {
          if (c === '\n') line++;
          else if (c === '\r') {
            if (source[i + 1] === '\n') i++;
            line++;
            str += '\n';
            i++;
            continue;
          }
          str += c;
        }
        i++;
      }
      if (depth !== 0) {
        throw new PsError('文字列の閉じ括弧 ")" が見つかりません', startLine);
      }
      tokens.push({ kind: 'string', value: str, isHex: false, line: startLine });
      continue;
    }

    // Dict delimiters << >> or Hex string <...>
    if (ch === '<') {
      if (source[i + 1] === '<') {
        tokens.push({ kind: 'execname', value: '<<', line: startLine });
        i += 2;
        continue;
      }
      if (source[i + 1] === '~') {
        // ASCII85 string <~...~>
        i += 2;
        const start = i;
        while (i < len && !(source[i] === '~' && source[i + 1] === '>')) {
          if (source[i] === '\n') line++;
          i++;
        }
        const raw = source.slice(start, i);
        if (i < len) i += 2;
        tokens.push({ kind: 'string', value: raw, isHex: false, line: startLine });
        continue;
      }
      // Hex string <...>
      i++;
      let hex = '';
      let closed = false;
      while (i < len) {
        const c = source[i++];
        if (c === '>') {
          closed = true;
          break;
        }
        if (c === '\n') {
          line++;
          continue;
        }
        if (isWs(c)) continue;
        if (!/[0-9A-Fa-f]/.test(c)) {
          throw new PsError(`16進文字列に不正な文字 '${c}' があります`, startLine);
        }
        hex += c;
      }
      if (!closed) {
        throw new PsError('16進文字列の閉じ ">" が見つかりません', startLine);
      }
      if (hex.length % 2 === 1) hex += '0';
      const bytes = [];
      let ascii = '';
      for (let k = 0; k < hex.length; k += 2) {
        const b = parseInt(hex.slice(k, k + 2), 16);
        bytes.push(b);
        ascii += String.fromCharCode(b);
      }
      tokens.push({ kind: 'string', value: ascii, isHex: true, bytes, line: startLine });
      continue;
    }

    if (ch === '>') {
      if (source[i + 1] === '>') {
        tokens.push({ kind: 'execname', value: '>>', line: startLine });
        i += 2;
        continue;
      }
      throw new PsError('予期しない ">" です', startLine);
    }

    if (ch === '[' || ch === ']' || ch === '{' || ch === '}') {
      tokens.push({ kind: ch, value: ch, line: startLine });
      i++;
      continue;
    }

    if (ch === ')') {
      throw new PsError('対応する "(" のない ")" です', startLine);
    }

    // Literal name /foo or immediately evaluated //foo
    if (ch === '/') {
      const immediate = source[i + 1] === '/';
      i += immediate ? 2 : 1;
      const start = i;
      while (i < len && !isWs(source[i]) && !isDelim(source[i])) i++;
      const name = source.slice(start, i);
      tokens.push({
        kind: immediate ? 'immname' : 'name',
        value: name,
        line: startLine,
      });
      continue;
    }

    // Regular token (number or executable name)
    const start = i;
    while (i < len && !isWs(source[i]) && !isDelim(source[i])) i++;
    const word = source.slice(start, i);
    const num = parseNumberToken(word);
    if (num !== null) {
      tokens.push({ kind: 'number', value: num, line: startLine });
    } else {
      tokens.push({ kind: 'execname', value: word, line: startLine });
    }
  }

  return tokens;
}

/**
 * Group `{ ... }` tokens into nested executable procedure arrays.
 */
function buildProcedures(rawTokens) {
  const root = [];
  const stack = [{ arr: root, line: 1 }];

  for (const tok of rawTokens) {
    if (tok.kind === '{') {
      const proc = { kind: 'proc', items: [], executable: true, line: tok.line };
      stack[stack.length - 1].arr.push(proc);
      stack.push({ arr: proc.items, line: tok.line });
    } else if (tok.kind === '}') {
      if (stack.length <= 1) {
        throw new PsError('対応する "{" のない "}" です', tok.line);
      }
      stack.pop();
    } else if (tok.kind === '[') {
      stack[stack.length - 1].arr.push({ kind: 'execname', value: '[', line: tok.line });
    } else if (tok.kind === ']') {
      stack[stack.length - 1].arr.push({ kind: 'execname', value: ']', line: tok.line });
    } else {
      stack[stack.length - 1].arr.push(tok);
    }
  }

  if (stack.length > 1) {
    const open = stack[stack.length - 1];
    throw new PsError('プロシージャ "{" が閉じられていません', open.line);
  }
  return root;
}

// ============================================================================
// Arc-to-Cubic-Bézier Helper (exact under arbitrary CTM!)
// ============================================================================

function appendArcToPath(pathOps, ctm, cx, cy, r, startDeg, endDeg, ccw) {
  if (r < 0) {
    throw new PsError('arc の半径は 0 以上である必要があります');
  }
  const sRad = (startDeg * Math.PI) / 180;
  let sweepDeg;
  if (ccw) {
    sweepDeg = endDeg - startDeg;
    while (sweepDeg < 0) sweepDeg += 360;
    if (sweepDeg === 0 && endDeg !== startDeg) sweepDeg = 360;
    // Standard PostScript: if endDeg > startDeg + 360, clamp or take exact diff
    if (endDeg - startDeg >= 360) sweepDeg = 360;
  } else {
    sweepDeg = endDeg - startDeg;
    while (sweepDeg > 0) sweepDeg -= 360;
    if (sweepDeg === 0 && endDeg !== startDeg) sweepDeg = -360;
    if (startDeg - endDeg >= 360) sweepDeg = -360;
  }

  const startPt = matTransform(ctm, cx + r * Math.cos(sRad), cy + r * Math.sin(sRad));
  if (pathOps.length === 0) {
    pathOps.push({ op: 'M', x: startPt.x, y: startPt.y });
  } else {
    pathOps.push({ op: 'L', x: startPt.x, y: startPt.y });
  }

  if (Math.abs(sweepDeg) < 1e-6 || r === 0) {
    return startPt;
  }

  const segCount = Math.max(1, Math.ceil(Math.abs(sweepDeg) / 90));
  const deltaRad = ((sweepDeg / segCount) * Math.PI) / 180;
  const k = (4 / 3) * Math.tan(deltaRad / 4);

  let angle = sRad;
  let lastPt = startPt;
  for (let s = 0; s < segCount; s++) {
    const a1 = angle;
    const a2 = angle + deltaRad;
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);

    const cp1 = matTransform(ctm, cx + r * (cos1 - k * sin1), cy + r * (sin1 + k * cos1));
    const cp2 = matTransform(ctm, cx + r * (cos2 + k * sin2), cy + r * (sin2 - k * cos2));
    const end = matTransform(ctm, cx + r * cos2, cy + r * sin2);

    pathOps.push({
      op: 'C',
      x1: cp1.x,
      y1: cp1.y,
      x2: cp2.x,
      y2: cp2.y,
      x: end.x,
      y: end.y,
    });
    lastPt = end;
    angle = a2;
  }
  return lastPt;
}

function clonePathOps(ops) {
  return ops.map((seg) => ({ ...seg }));
}

// ============================================================================
// PostScript Virtual Machine
// ============================================================================

export function interpretPostScript(source, options = {}) {
  const startTime = performance.now();
  const fallbackWidth = options.widthPt || 640;
  const fallbackHeight = options.heightPt || 480;

  const dsc = parseDscMetadata(source || '');
  const drawCommands = [];
  const consoleLogs = [];
  let explicitPageSize = null;
  let paintCount = 0;

  // Computed ink bounding box of actual painted graphics in page coordinates
  let inkMinX = Infinity;
  let inkMinY = Infinity;
  let inkMaxX = -Infinity;
  let inkMaxY = -Infinity;

  function expandInk(x, y, pad = 0) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x - pad < inkMinX) inkMinX = x - pad;
    if (y - pad < inkMinY) inkMinY = y - pad;
    if (x + pad > inkMaxX) inkMaxX = x + pad;
    if (y + pad > inkMaxY) inkMaxY = y + pad;
  }

  function expandInkFromPath(ops, pad = 0) {
    for (const s of ops) {
      if (s.op === 'M' || s.op === 'L') {
        expandInk(s.x, s.y, pad);
      } else if (s.op === 'C') {
        expandInk(s.x1, s.y1, pad);
        expandInk(s.x2, s.y2, pad);
        expandInk(s.x, s.y, pad);
      }
    }
  }

  // Graphics state
  function makeInitialGState() {
    return {
      ctm: matIdentity(),
      color: [0, 0, 0], // RGB 0..1 (PostScript default is black: 0 setgray)
      lineWidth: 1,
      lineCap: 0,       // PostScript default: 0 (butt)
      lineJoin: 0,      // PostScript default: 0 (miter)
      miterLimit: 10,
      dashArray: [],
      dashOffset: 0,
      font: { kind: 'font', name: 'Helvetica', size: 12, matrix: [12, 0, 0, 12, 0, 0] },
      path: [],
      currentPoint: null,
      subpathStart: null,
      clips: [],        // Array of { path, rule } in page space
    };
  }

  function cloneGState(gs) {
    return {
      ctm: matClone(gs.ctm),
      color: [...gs.color],
      lineWidth: gs.lineWidth,
      lineCap: gs.lineCap,
      lineJoin: gs.lineJoin,
      miterLimit: gs.miterLimit,
      dashArray: [...gs.dashArray],
      dashOffset: gs.dashOffset,
      font: { ...gs.font, matrix: [...gs.font.matrix] },
      path: clonePathOps(gs.path),
      currentPoint: gs.currentPoint ? { ...gs.currentPoint } : null,
      subpathStart: gs.subpathStart ? { ...gs.subpathStart } : null,
      clips: gs.clips.map((c) => ({ path: clonePathOps(c.path), rule: c.rule })),
    };
  }

  let gs = makeInitialGState();
  const gStack = [];

  // Operand & Dictionary stacks
  const opStack = [];
  const userDict = new Map();
  const systemDict = new Map();
  const dictStack = [systemDict, userDict];

  let stepCount = 0;
  let callDepth = 0;
  let currentLine = 1;
  let randSeed = 1;

  function checkBudget() {
    stepCount++;
    if (stepCount > MAX_STEPS) {
      throw new PsError(`実行ステップ上限 (${MAX_STEPS.toLocaleString()}) を超えました（無限ループの可能性があります）`, currentLine);
    }
    if ((stepCount & 255) === 0 && performance.now() - startTime > MAX_TIME_MS) {
      throw new PsError(`実行時間上限 (${MAX_TIME_MS}ms) を超えました`, currentLine);
    }
  }

  function pop() {
    if (opStack.length === 0) {
      throw new PsError('スタックアンダーフロー（引数が不足しています）', currentLine);
    }
    return opStack.pop();
  }

  function popNum(opName = '') {
    const v = pop();
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new PsError(`${opName ? opName + ': ' : ''}数値が必要です`, currentLine);
    }
    return v;
  }

  function popBool(opName = '') {
    const v = pop();
    if (typeof v !== 'boolean') {
      throw new PsError(`${opName ? opName + ': ' : ''}真偽値 (true/false) が必要です`, currentLine);
    }
    return v;
  }

  function popArray(opName = '') {
    const v = pop();
    if (!v || (v.kind !== 'array' && v.kind !== 'proc')) {
      throw new PsError(`${opName ? opName + ': ' : ''}配列またはプロシージャが必要です`, currentLine);
    }
    return v;
  }

  function popMatrix(opName = '') {
    const arr = popArray(opName);
    if (arr.items.length < 6) {
      throw new PsError(`${opName ? opName + ': ' : ''}6要素の行列配列が必要です`, currentLine);
    }
    return arr;
  }

  function popString(opName = '') {
    const v = pop();
    if (!v || v.kind !== 'string') {
      throw new PsError(`${opName ? opName + ': ' : ''}文字列が必要です`, currentLine);
    }
    return v;
  }

  function keyToString(k) {
    if (typeof k === 'string') return k;
    if (k && (k.kind === 'name' || k.kind === 'execname' || k.kind === 'string')) return k.value;
    if (typeof k === 'number' || typeof k === 'boolean') return String(k);
    return String(k);
  }

  function isNumericMatrix(val) {
    return (
      val &&
      (val.kind === 'array' || val.kind === 'proc') &&
      val.items.length >= 6 &&
      val.items.slice(0, 6).every((n) => typeof n === 'number')
    );
  }

  function lookup(name) {
    for (let i = dictStack.length - 1; i >= 0; i--) {
      if (dictStack[i].has(name)) {
        return { dict: dictStack[i], val: dictStack[i].get(name) };
      }
    }
    return null;
  }

  function ensureCurrentPoint(opName) {
    if (!gs.currentPoint) {
      throw new PsError(`${opName}: 現在の座標がありません（先に moveto を実行してください）`, currentLine);
    }
  }

  function addPathOp(seg) {
    if (gs.path.length > MAX_PATH_OPS) {
      throw new PsError('パスの頂点数上限を超えました', currentLine);
    }
    gs.path.push(seg);
  }

  function ctmScaleEstimate(m) {
    const sx = Math.hypot(m[0], m[1]);
    const sy = Math.hypot(m[2], m[3]);
    return (sx + sy) / 2 || 1;
  }

  function emitStroke(pathOps) {
    if (pathOps.length === 0) return;
    const scaleEst = ctmScaleEstimate(gs.ctm);
    const lwPage = Math.max(0.25, gs.lineWidth * scaleEst);
    const dashScaled = gs.dashArray.map((d) => Math.max(0.1, d * scaleEst));
    drawCommands.push({
      type: 'stroke',
      path: clonePathOps(pathOps),
      color: rgbToCss(gs.color[0], gs.color[1], gs.color[2]),
      lineWidth: lwPage,
      lineCap: gs.lineCap,
      lineJoin: gs.lineJoin,
      miterLimit: gs.miterLimit,
      dashArray: dashScaled,
      dashOffset: gs.dashOffset * scaleEst,
      clips: gs.clips.map((c) => ({ path: clonePathOps(c.path), rule: c.rule })),
    });
    expandInkFromPath(pathOps, lwPage * 0.6);
    paintCount++;
  }

  function emitFill(pathOps, rule = 'nonzero') {
    if (pathOps.length === 0) return;
    drawCommands.push({
      type: 'fill',
      rule,
      path: clonePathOps(pathOps),
      color: rgbToCss(gs.color[0], gs.color[1], gs.color[2]),
      clips: gs.clips.map((c) => ({ path: clonePathOps(c.path), rule: c.rule })),
    });
    expandInkFromPath(pathOps, 0);
    paintCount++;
  }

  function emitText(psStrObj, extraAx = 0, extraAy = 0, charCode = null, cx = 0, cy = 0) {
    ensureCurrentPoint('show');
    const text = decodePsStringForFont(psStrObj, gs.font);
    const f = gs.font;
    // Combine font matrix [fx 0 0 fy 0 0] scaling with CTM
    const size = Math.max(0.5, f.size || 12);
    const baseWidth = measurePreviewTextWidth(text, f);
    const totalAdvanceX = baseWidth + extraAx * text.length + (charCode !== null ? (text.split(String.fromCharCode(charCode)).length - 1) * cx : 0);
    const totalAdvanceY = extraAy * text.length + (charCode !== null ? (text.split(String.fromCharCode(charCode)).length - 1) * cy : 0);

    // Current point is in page space; build local text transform at currentPoint
    const m = gs.ctm;
    const textMatrix = [m[0], m[1], m[2], m[3], gs.currentPoint.x, gs.currentPoint.y];

    if (text.length > 0) {
      drawCommands.push({
        type: 'text',
        text,
        fontName: f.name,
        fontSize: size,
        fontMatrix: [...f.matrix],
        matrix: textMatrix,
        color: rgbToCss(gs.color[0], gs.color[1], gs.color[2]),
        extraAx,
        clips: gs.clips.map((c) => ({ path: clonePathOps(c.path), rule: c.rule })),
      });

      // Expand bounding box around rendered text corners
      const corners = [
        [0, -size * 0.25],
        [totalAdvanceX, -size * 0.25],
        [totalAdvanceX, size * 0.9],
        [0, size * 0.9],
      ];
      for (const [lx, ly] of corners) {
        const pt = matTransform(textMatrix, lx, ly);
        expandInk(pt.x, pt.y, 0);
      }
      paintCount++;
    }

    const delta = matDTransform(gs.ctm, totalAdvanceX, totalAdvanceY);
    gs.currentPoint = {
      x: gs.currentPoint.x + delta.x,
      y: gs.currentPoint.y + delta.y,
    };
  }

  // ==========================================================================
  // Built-in Operator Dictionary (systemdict)
  // ==========================================================================

  const op = (name, fn) => {
    systemDict.set(name, { kind: 'operator', name, fn });
  };

  // --- Stack Operators ---
  op('pop', () => { pop(); });
  op('exch', () => {
    const b = pop();
    const a = pop();
    opStack.push(b, a);
  });
  op('dup', () => {
    const a = pop();
    opStack.push(a, a);
  });
  op('copy', () => {
    const top = pop();
    if (typeof top === 'number') {
      const n = Math.trunc(top);
      if (n < 0 || n > opStack.length) throw new PsError('copy: 範囲外です', currentLine);
      const slice = opStack.slice(opStack.length - n);
      opStack.push(...slice);
    } else if (top && top.kind === 'array') {
      const src = popArray('copy');
      for (let i = 0; i < src.items.length; i++) top.items[i] = src.items[i];
      opStack.push({ kind: 'array', items: top.items.slice(0, src.items.length) });
    } else if (top && top.kind === 'dict') {
      const src = pop();
      if (src?.kind === 'dict') {
        for (const [k, v] of src.map.entries()) top.map.set(k, v);
      }
      opStack.push(top);
    } else {
      opStack.push(top);
    }
  });
  op('index', () => {
    const n = Math.trunc(popNum('index'));
    if (n < 0 || n >= opStack.length) throw new PsError('index: スタック範囲外です', currentLine);
    opStack.push(opStack[opStack.length - 1 - n]);
  });
  op('roll', () => {
    const j = Math.trunc(popNum('roll'));
    const n = Math.trunc(popNum('roll'));
    if (n < 0 || n > opStack.length) throw new PsError('roll: 範囲外です', currentLine);
    if (n === 0) return;
    const shift = ((j % n) + n) % n;
    if (shift === 0) return;
    const items = opStack.splice(opStack.length - n, n);
    const rotated = items.slice(n - shift).concat(items.slice(0, n - shift));
    opStack.push(...rotated);
  });
  op('clear', () => { opStack.length = 0; });
  op('count', () => { opStack.push(opStack.length); });
  const MARK = { kind: 'mark' };
  op('mark', () => { opStack.push(MARK); });
  op('[', () => { opStack.push(MARK); });
  op('<<', () => { opStack.push(MARK); });
  op(']', () => {
    const items = [];
    while (opStack.length > 0) {
      const v = opStack.pop();
      if (v === MARK) {
        items.reverse();
        opStack.push({ kind: 'array', items, executable: false });
        return;
      }
      items.push(v);
    }
    throw new PsError('"]" に対応する "[" が見つかりません', currentLine);
  });
  op('>>', () => {
    const pairs = [];
    while (opStack.length > 0) {
      const v = opStack.pop();
      if (v === MARK) {
        pairs.reverse();
        if (pairs.length % 2 !== 0) {
          throw new PsError('辞書 << ... >> のキーと値のペアが揃っていません', currentLine);
        }
        const map = new Map();
        for (let i = 0; i < pairs.length; i += 2) {
          map.set(keyToString(pairs[i]), pairs[i + 1]);
        }
        opStack.push({ kind: 'dict', map });
        return;
      }
      pairs.push(v);
    }
    throw new PsError('">>" に対応する "<<" が見つかりません', currentLine);
  });
  op('cleartomark', () => {
    while (opStack.length > 0) {
      if (opStack.pop() === MARK) return;
    }
    throw new PsError('cleartomark: マークが見つかりません', currentLine);
  });
  op('counttomark', () => {
    for (let i = opStack.length - 1; i >= 0; i--) {
      if (opStack[i] === MARK) {
        opStack.push(opStack.length - 1 - i);
        return;
      }
    }
    throw new PsError('counttomark: マークが見つかりません', currentLine);
  });

  // --- Arithmetic & Math Operators ---
  op('add', () => { const b = popNum('add'); const a = popNum('add'); opStack.push(a + b); });
  op('sub', () => { const b = popNum('sub'); const a = popNum('sub'); opStack.push(a - b); });
  op('mul', () => { const b = popNum('mul'); const a = popNum('mul'); opStack.push(a * b); });
  op('div', () => {
    const b = popNum('div');
    const a = popNum('div');
    if (b === 0) throw new PsError('0 で除算しました (div)', currentLine);
    opStack.push(a / b);
  });
  op('idiv', () => {
    const b = Math.trunc(popNum('idiv'));
    const a = Math.trunc(popNum('idiv'));
    if (b === 0) throw new PsError('0 で除算しました (idiv)', currentLine);
    opStack.push(Math.trunc(a / b));
  });
  op('mod', () => {
    const b = Math.trunc(popNum('mod'));
    const a = Math.trunc(popNum('mod'));
    if (b === 0) throw new PsError('0 で剰余を計算しました (mod)', currentLine);
    opStack.push(a % b);
  });
  op('neg', () => { opStack.push(-popNum('neg')); });
  op('abs', () => { opStack.push(Math.abs(popNum('abs'))); });
  op('ceiling', () => { opStack.push(Math.ceil(popNum('ceiling'))); });
  op('floor', () => { opStack.push(Math.floor(popNum('floor'))); });
  op('round', () => { opStack.push(Math.floor(popNum('round') + 0.5)); });
  op('truncate', () => { opStack.push(Math.trunc(popNum('truncate'))); });
  op('sqrt', () => {
    const v = popNum('sqrt');
    if (v < 0) throw new PsError('負の数の平方根 (sqrt)', currentLine);
    opStack.push(Math.sqrt(v));
  });
  op('sin', () => { opStack.push(Math.sin((popNum('sin') * Math.PI) / 180)); });
  op('cos', () => { opStack.push(Math.cos((popNum('cos') * Math.PI) / 180)); });
  op('atan', () => {
    const den = popNum('atan');
    const num = popNum('atan');
    let deg = (Math.atan2(num, den) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    opStack.push(deg);
  });
  op('exp', () => { const e = popNum('exp'); const b = popNum('exp'); opStack.push(Math.pow(b, e)); });
  op('ln', () => { opStack.push(Math.log(popNum('ln'))); });
  op('log', () => { opStack.push(Math.log10(popNum('log'))); });
  op('srand', () => { randSeed = Math.trunc(popNum('srand')) || 1; });
  op('rrand', () => { opStack.push(randSeed); });
  op('rand', () => {
    randSeed = (Math.imul(randSeed, 1664525) + 1013904223) & 0x7fffffff;
    opStack.push(randSeed);
  });

  // --- Relational, Boolean & Bitwise ---
  systemDict.set('true', true);
  systemDict.set('false', false);
  systemDict.set('null', null);
  op('eq', () => {
    const b = pop();
    const a = pop();
    if (a && b && a.kind === 'name' && b.kind === 'name') opStack.push(a.value === b.value);
    else if (a && b && a.kind === 'string' && b.kind === 'string') opStack.push(a.value === b.value);
    else opStack.push(a === b);
  });
  op('ne', () => {
    systemDict.get('eq').fn();
    opStack.push(!pop());
  });
  op('gt', () => { const b = popNum('gt'); const a = popNum('gt'); opStack.push(a > b); });
  op('ge', () => { const b = popNum('ge'); const a = popNum('ge'); opStack.push(a >= b); });
  op('lt', () => { const b = popNum('lt'); const a = popNum('lt'); opStack.push(a < b); });
  op('le', () => { const b = popNum('le'); const a = popNum('le'); opStack.push(a <= b); });
  op('and', () => {
    const b = pop();
    const a = pop();
    if (typeof a === 'boolean' && typeof b === 'boolean') opStack.push(a && b);
    else opStack.push((Math.trunc(a) & Math.trunc(b)) | 0);
  });
  op('or', () => {
    const b = pop();
    const a = pop();
    if (typeof a === 'boolean' && typeof b === 'boolean') opStack.push(a || b);
    else opStack.push((Math.trunc(a) | Math.trunc(b)) | 0);
  });
  op('xor', () => {
    const b = pop();
    const a = pop();
    if (typeof a === 'boolean' && typeof b === 'boolean') opStack.push(a !== b);
    else opStack.push((Math.trunc(a) ^ Math.trunc(b)) | 0);
  });
  op('not', () => {
    const a = pop();
    if (typeof a === 'boolean') opStack.push(!a);
    else opStack.push(~Math.trunc(a));
  });
  op('bitshift', () => {
    const shift = Math.trunc(popNum('bitshift'));
    const val = Math.trunc(popNum('bitshift'));
    opStack.push(shift >= 0 ? val << shift : val >>> -shift);
  });

  // --- Dictionary & Variable Operators ---
  op('def', () => {
    const val = pop();
    const key = keyToString(pop());
    dictStack[dictStack.length - 1].set(key, val);
  });
  op('dict', () => {
    popNum('dict');
    opStack.push({ kind: 'dict', map: new Map() });
  });
  op('begin', () => {
    const d = pop();
    if (!d || d.kind !== 'dict') throw new PsError('begin: 辞書が必要です', currentLine);
    dictStack.push(d.map);
  });
  op('end', () => {
    if (dictStack.length <= 2) throw new PsError('end: 辞書スタックの下限です', currentLine);
    dictStack.pop();
  });
  op('currentdict', () => {
    opStack.push({ kind: 'dict', map: dictStack[dictStack.length - 1] });
  });
  op('load', () => {
    const key = keyToString(pop());
    const found = lookup(key);
    if (!found) throw new PsError(`未定義の名前 '${key}' (load)`, currentLine);
    opStack.push(found.val);
  });
  op('store', () => {
    const val = pop();
    const key = keyToString(pop());
    const found = lookup(key);
    if (found) found.dict.set(key, val);
    else dictStack[dictStack.length - 1].set(key, val);
  });
  op('where', () => {
    const key = keyToString(pop());
    const found = lookup(key);
    if (found) {
      opStack.push({ kind: 'dict', map: found.dict }, true);
    } else {
      opStack.push(false);
    }
  });
  op('known', () => {
    const key = keyToString(pop());
    const d = pop();
    opStack.push(Boolean(d && d.kind === 'dict' && d.map.has(key)));
  });
  op('undef', () => {
    const key = keyToString(pop());
    const d = pop();
    if (d && d.kind === 'dict') d.map.delete(key);
  });
  op('bind', () => {
    // Returns procedure as-is (safe & standard)
    const p = pop();
    opStack.push(p);
  });
  op('userdict', () => { opStack.push({ kind: 'dict', map: userDict }); });
  op('systemdict', () => { opStack.push({ kind: 'dict', map: systemDict }); });

  // --- Array, String & Conversion Operators ---
  op('array', () => {
    const n = Math.max(0, Math.trunc(popNum('array')));
    opStack.push({ kind: 'array', items: new Array(n).fill(null), executable: false });
  });
  op('string', () => {
    const n = Math.max(0, Math.trunc(popNum('string')));
    opStack.push({ kind: 'string', value: '\0'.repeat(n), isHex: false });
  });
  op('length', () => {
    const v = pop();
    if (v?.kind === 'array' || v?.kind === 'proc') opStack.push(v.items.length);
    else if (v?.kind === 'string') opStack.push(v.value.length);
    else if (v?.kind === 'dict') opStack.push(v.map.size);
    else if (v?.kind === 'name') opStack.push(v.value.length);
    else throw new PsError('length: 対象が配列・文字列・辞書ではありません', currentLine);
  });
  op('get', () => {
    const idx = pop();
    const container = pop();
    if (container?.kind === 'array' || container?.kind === 'proc') {
      const i = Math.trunc(idx);
      if (i < 0 || i >= container.items.length) throw new PsError('get: 配列範囲外です', currentLine);
      opStack.push(container.items[i]);
    } else if (container?.kind === 'string') {
      const i = Math.trunc(idx);
      if (i < 0 || i >= container.value.length) throw new PsError('get: 文字列範囲外です', currentLine);
      opStack.push(container.value.charCodeAt(i));
    } else if (container?.kind === 'dict') {
      const k = keyToString(idx);
      if (!container.map.has(k)) throw new PsError(`get: キー '${k}' が見つかりません`, currentLine);
      opStack.push(container.map.get(k));
    } else {
      throw new PsError('get: 無効なコンテナです', currentLine);
    }
  });
  op('put', () => {
    const val = pop();
    const idx = pop();
    const container = pop();
    if (container?.kind === 'array' || container?.kind === 'proc') {
      const i = Math.trunc(idx);
      if (i < 0 || i >= container.items.length) throw new PsError('put: 配列範囲外です', currentLine);
      container.items[i] = val;
    } else if (container?.kind === 'string') {
      const i = Math.trunc(idx);
      const ch = String.fromCharCode(Math.trunc(val) & 0xff);
      container.value = container.value.slice(0, i) + ch + container.value.slice(i + 1);
    } else if (container?.kind === 'dict') {
      container.map.set(keyToString(idx), val);
    } else {
      throw new PsError('put: 無効なコンテナです', currentLine);
    }
  });
  op('getinterval', () => {
    const count = Math.trunc(popNum('getinterval'));
    const idx = Math.trunc(popNum('getinterval'));
    const container = pop();
    if (container?.kind === 'array' || container?.kind === 'proc') {
      opStack.push({ kind: container.kind, items: container.items.slice(idx, idx + count), executable: container.executable });
    } else if (container?.kind === 'string') {
      opStack.push({ kind: 'string', value: container.value.slice(idx, idx + count), isHex: false });
    } else {
      throw new PsError('getinterval: 配列または文字列が必要です', currentLine);
    }
  });
  op('aload', () => {
    const arr = popArray('aload');
    opStack.push(...arr.items, arr);
  });
  op('astore', () => {
    const arr = popArray('astore');
    const n = arr.items.length;
    if (opStack.length < n) throw new PsError('astore: スタック要素が不足しています', currentLine);
    const items = opStack.splice(opStack.length - n, n);
    arr.items = items;
    opStack.push(arr);
  });
  op('cvi', () => {
    const v = pop();
    opStack.push(Math.trunc(typeof v === 'number' ? v : Number(v?.value || 0)));
  });
  op('cvr', () => {
    const v = pop();
    opStack.push(typeof v === 'number' ? v : Number(v?.value || 0));
  });
  op('cvs', () => {
    const target = popString('cvs');
    const val = pop();
    const s =
      typeof val === 'number' || typeof val === 'boolean'
        ? String(val)
        : val?.value !== undefined
          ? String(val.value)
          : '--nostringval--';
    target.value = s;
    opStack.push({ kind: 'string', value: s, isHex: false });
  });
  op('cvn', () => {
    const s = popString('cvn');
    opStack.push({ kind: 'name', value: s.value });
  });
  op('cvlit', () => {
    const v = pop();
    if (v && v.kind === 'proc') opStack.push({ ...v, kind: 'array', executable: false });
    else opStack.push(v);
  });
  op('cvx', () => {
    const v = pop();
    if (v && v.kind === 'array') opStack.push({ ...v, kind: 'proc', executable: true });
    else opStack.push(v);
  });
  op('=', () => { consoleLogs.push(String(pop())); });
  op('==', () => { consoleLogs.push(JSON.stringify(pop())); });
  op('print', () => { consoleLogs.push(popString('print').value); });
  op('pstack', () => { consoleLogs.push(`[stack: ${opStack.length}]`); });

  // --- Control Flow Operators ---
  function execValue(val) {
    if (val && val.kind === 'proc') {
      execProc(val);
    } else if (val && val.kind === 'operator') {
      val.fn();
    } else if (val && val.kind === 'execname') {
      execToken(val);
    } else {
      opStack.push(val);
    }
  }

  function execProc(proc) {
    callDepth++;
    if (callDepth > MAX_RECURSION) {
      throw new PsError(`再帰の深さが上限 (${MAX_RECURSION}) を超えました`, proc.line || currentLine);
    }
    try {
      for (const item of proc.items) {
        execToken(item);
      }
    } finally {
      callDepth--;
    }
  }

  function execToken(tok) {
    checkBudget();
    if (tok && tok.line) currentLine = tok.line;

    if (typeof tok === 'number' || typeof tok === 'boolean' || tok === null) {
      opStack.push(tok);
      return;
    }

    switch (tok.kind) {
      case 'number':
        opStack.push(tok.value);
        return;
      case 'string':
      case 'name':
      case 'proc':
      case 'array':
      case 'dict':
      case 'font':
      case 'mark':
        opStack.push(tok);
        return;
      case 'immname': {
        const found = lookup(tok.value);
        if (!found) throw new PsError(`未定義の名前 '//${tok.value}'`, currentLine);
        opStack.push(found.val);
        return;
      }
      case 'operator':
        tok.fn();
        return;
      case 'execname': {
        const found = lookup(tok.value);
        if (!found) {
          throw new PsError(`未定義の演算子 '${tok.value}'`, currentLine);
        }
        execValue(found.val);
        return;
      }
      default:
        opStack.push(tok);
    }
  }

  op('exec', () => {
    const v = pop();
    execValue(v);
  });
  op('if', () => {
    const proc = pop();
    const cond = popBool('if');
    if (cond) execValue(proc);
  });
  op('ifelse', () => {
    const elseProc = pop();
    const thenProc = pop();
    const cond = popBool('ifelse');
    execValue(cond ? thenProc : elseProc);
  });
  op('repeat', () => {
    const proc = pop();
    const n = Math.trunc(popNum('repeat'));
    try {
      for (let i = 0; i < n; i++) {
        checkBudget();
        execValue(proc);
      }
    } catch (e) {
      if (!(e instanceof ExitSignal)) throw e;
    }
  });
  op('for', () => {
    const proc = pop();
    const limit = popNum('for');
    const inc = popNum('for');
    const init = popNum('for');
    if (inc === 0) throw new PsError('for: 増分に 0 は指定できません', currentLine);
    try {
      const eps = Math.abs(inc) * 1e-9;
      if (inc > 0) {
        for (let v = init; v <= limit + eps; v += inc) {
          checkBudget();
          opStack.push(v);
          execValue(proc);
        }
      } else {
        for (let v = init; v >= limit - eps; v += inc) {
          checkBudget();
          opStack.push(v);
          execValue(proc);
        }
      }
    } catch (e) {
      if (!(e instanceof ExitSignal)) throw e;
    }
  });
  op('loop', () => {
    const proc = pop();
    try {
      while (true) {
        checkBudget();
        execValue(proc);
      }
    } catch (e) {
      if (!(e instanceof ExitSignal)) throw e;
    }
  });
  op('forall', () => {
    const proc = pop();
    const container = pop();
    try {
      if (container?.kind === 'array' || container?.kind === 'proc') {
        for (const item of container.items) {
          checkBudget();
          opStack.push(item);
          execValue(proc);
        }
      } else if (container?.kind === 'string') {
        for (let i = 0; i < container.value.length; i++) {
          checkBudget();
          opStack.push(container.value.charCodeAt(i));
          execValue(proc);
        }
      } else if (container?.kind === 'dict') {
        for (const [k, v] of container.map.entries()) {
          checkBudget();
          opStack.push({ kind: 'name', value: k }, v);
          execValue(proc);
        }
      } else {
        throw new PsError('forall: 配列・文字列・辞書が必要です', currentLine);
      }
    } catch (e) {
      if (!(e instanceof ExitSignal)) throw e;
    }
  });
  op('exit', () => { throw new ExitSignal(); });
  op('stop', () => { throw new StopSignal(null); });
  op('stopped', () => {
    const proc = pop();
    try {
      execValue(proc);
      opStack.push(false);
    } catch (e) {
      if (e instanceof StopSignal || e instanceof PsError) {
        opStack.push(true);
      } else {
        throw e;
      }
    }
  });

  // --- Graphics State & Matrix Operators ---
  let colorSpace = 'DeviceRGB';
  op('save', () => {
    const snap = { kind: 'save', gDepth: gStack.length, gs: cloneGState(gs) };
    gStack.push(cloneGState(gs));
    opStack.push(snap);
  });
  op('restore', () => {
    const snap = pop();
    if (snap && snap.kind === 'save') {
      gStack.length = Math.min(gStack.length, snap.gDepth);
      gs = cloneGState(snap.gs);
    } else if (gStack.length > 0) {
      gs = gStack.pop();
    }
  });
  op('setstrokeadjust', () => { pop(); });
  op('setoverprint', () => { pop(); });
  op('languagelevel', () => { opStack.push(2); });
  op('setcolorspace', () => {
    const cs = pop();
    if (cs?.kind === 'name') colorSpace = cs.value;
    else if (cs?.kind === 'array' && cs.items.length > 0) colorSpace = keyToString(cs.items[0]);
  });
  op('setcolor', () => {
    if (colorSpace === 'DeviceGray') {
      const g = clamp01(popNum('setcolor'));
      gs.color = [g, g, g];
    } else if (colorSpace === 'DeviceCMYK') {
      const k = clamp01(popNum('setcolor'));
      const y = clamp01(popNum('setcolor'));
      const m = clamp01(popNum('setcolor'));
      const c = clamp01(popNum('setcolor'));
      gs.color = [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
    } else {
      const b = clamp01(popNum('setcolor'));
      const g = clamp01(popNum('setcolor'));
      const r = clamp01(popNum('setcolor'));
      gs.color = [r, g, b];
    }
  });
  op('gsave', () => { gStack.push(cloneGState(gs)); });
  op('grestore', () => {
    if (gStack.length > 0) gs = gStack.pop();
  });
  op('grestoreall', () => {
    if (gStack.length > 0) {
      gs = gStack[0];
      gStack.length = 0;
    }
  });
  op('initgraphics', () => { gs = makeInitialGState(); });
  op('matrix', () => {
    opStack.push({ kind: 'array', items: matIdentity(), executable: false });
  });
  op('identmatrix', () => {
    const m = popMatrix('identmatrix');
    m.items = matIdentity();
    opStack.push(m);
  });
  op('initmatrix', () => { gs.ctm = matIdentity(); });
  op('defaultmatrix', () => {
    const m = popMatrix('defaultmatrix');
    m.items = matIdentity();
    opStack.push(m);
  });
  op('currentmatrix', () => {
    const m = popMatrix('currentmatrix');
    m.items = matClone(gs.ctm);
    opStack.push(m);
  });
  op('setmatrix', () => {
    const m = popMatrix('setmatrix');
    gs.ctm = matClone(m.items);
  });
  op('translate', () => {
    const top = opStack[opStack.length - 1];
    if (isNumericMatrix(top)) {
      const m = popMatrix('translate');
      const ty = popNum('translate');
      const tx = popNum('translate');
      m.items = [1, 0, 0, 1, tx, ty];
      opStack.push(m);
    } else {
      const ty = popNum('translate');
      const tx = popNum('translate');
      gs.ctm = matMultiply([1, 0, 0, 1, tx, ty], gs.ctm);
    }
  });
  op('scale', () => {
    const top = opStack[opStack.length - 1];
    if (isNumericMatrix(top)) {
      const m = popMatrix('scale');
      const sy = popNum('scale');
      const sx = popNum('scale');
      m.items = [sx, 0, 0, sy, 0, 0];
      opStack.push(m);
    } else {
      const sy = popNum('scale');
      const sx = popNum('scale');
      gs.ctm = matMultiply([sx, 0, 0, sy, 0, 0], gs.ctm);
    }
  });
  op('rotate', () => {
    const top = opStack[opStack.length - 1];
    if (isNumericMatrix(top)) {
      const m = popMatrix('rotate');
      const deg = popNum('rotate');
      const rad = (deg * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      m.items = [c, s, -s, c, 0, 0];
      opStack.push(m);
    } else {
      const deg = popNum('rotate');
      const rad = (deg * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      gs.ctm = matMultiply([c, s, -s, c, 0, 0], gs.ctm);
    }
  });
  op('concat', () => {
    const m = popMatrix('concat');
    gs.ctm = matMultiply(m.items, gs.ctm);
  });
  op('concatmatrix', () => {
    const m3 = popMatrix('concatmatrix');
    const m2 = popMatrix('concatmatrix');
    const m1 = popMatrix('concatmatrix');
    m3.items = matMultiply(m1.items, m2.items);
    opStack.push(m3);
  });
  op('invertmatrix', () => {
    const m2 = popMatrix('invertmatrix');
    const m1 = popMatrix('invertmatrix');
    m2.items = matInvert(m1.items);
    opStack.push(m2);
  });
  op('transform', () => {
    const top = opStack[opStack.length - 1];
    const m = isNumericMatrix(top) ? popMatrix('transform').items : gs.ctm;
    const y = popNum('transform');
    const x = popNum('transform');
    const p = matTransform(m, x, y);
    opStack.push(p.x, p.y);
  });
  op('dtransform', () => {
    const top = opStack[opStack.length - 1];
    const m = isNumericMatrix(top) ? popMatrix('dtransform').items : gs.ctm;
    const dy = popNum('dtransform');
    const dx = popNum('dtransform');
    const p = matDTransform(m, dx, dy);
    opStack.push(p.x, p.y);
  });
  op('itransform', () => {
    const top = opStack[opStack.length - 1];
    const m = matInvert(isNumericMatrix(top) ? popMatrix('itransform').items : gs.ctm);
    const y = popNum('itransform');
    const x = popNum('itransform');
    const p = matTransform(m, x, y);
    opStack.push(p.x, p.y);
  });
  op('idtransform', () => {
    const top = opStack[opStack.length - 1];
    const m = matInvert(isNumericMatrix(top) ? popMatrix('idtransform').items : gs.ctm);
    const dy = popNum('idtransform');
    const dx = popNum('idtransform');
    const p = matDTransform(m, dx, dy);
    opStack.push(p.x, p.y);
  });

  // --- Line Style & Color Operators ---
  op('setlinewidth', () => { gs.lineWidth = Math.max(0, popNum('setlinewidth')); });
  op('currentlinewidth', () => { opStack.push(gs.lineWidth); });
  op('setlinecap', () => { gs.lineCap = Math.max(0, Math.min(2, Math.trunc(popNum('setlinecap')))); });
  op('currentlinecap', () => { opStack.push(gs.lineCap); });
  op('setlinejoin', () => { gs.lineJoin = Math.max(0, Math.min(2, Math.trunc(popNum('setlinejoin')))); });
  op('currentlinejoin', () => { opStack.push(gs.lineJoin); });
  op('setmiterlimit', () => { gs.miterLimit = Math.max(1, popNum('setmiterlimit')); });
  op('currentmiterlimit', () => { opStack.push(gs.miterLimit); });
  op('setdash', () => {
    const offset = popNum('setdash');
    const arr = popArray('setdash');
    gs.dashArray = arr.items.map((n) => Math.max(0, Number(n) || 0));
    gs.dashOffset = offset;
  });
  op('currentdash', () => {
    opStack.push({ kind: 'array', items: [...gs.dashArray], executable: false }, gs.dashOffset);
  });
  op('setflat', () => { popNum('setflat'); });
  op('setgray', () => {
    const g = clamp01(popNum('setgray'));
    gs.color = [g, g, g];
  });
  op('currentgray', () => {
    opStack.push(0.3 * gs.color[0] + 0.59 * gs.color[1] + 0.11 * gs.color[2]);
  });
  op('setrgbcolor', () => {
    const b = clamp01(popNum('setrgbcolor'));
    const g = clamp01(popNum('setrgbcolor'));
    const r = clamp01(popNum('setrgbcolor'));
    gs.color = [r, g, b];
  });
  op('currentrgbcolor', () => { opStack.push(gs.color[0], gs.color[1], gs.color[2]); });
  op('sethsbcolor', () => {
    const b = popNum('sethsbcolor');
    const s = popNum('sethsbcolor');
    const h = popNum('sethsbcolor');
    gs.color = hsbToRgb(h, s, b);
  });
  op('currenthsbcolor', () => {
    const [h, s, b] = rgbToHsb(gs.color[0], gs.color[1], gs.color[2]);
    opStack.push(h, s, b);
  });
  op('setcmykcolor', () => {
    const k = clamp01(popNum('setcmykcolor'));
    const y = clamp01(popNum('setcmykcolor'));
    const m = clamp01(popNum('setcmykcolor'));
    const c = clamp01(popNum('setcmykcolor'));
    gs.color = [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
  });
  op('currentcmykcolor', () => {
    const k = 1 - Math.max(gs.color[0], gs.color[1], gs.color[2]);
    if (k >= 1 - 1e-9) {
      opStack.push(0, 0, 0, 1);
    } else {
      opStack.push(
        (1 - gs.color[0] - k) / (1 - k),
        (1 - gs.color[1] - k) / (1 - k),
        (1 - gs.color[2] - k) / (1 - k),
        k
      );
    }
  });

  // --- Path Construction Operators ---
  op('newpath', () => {
    gs.path = [];
    gs.currentPoint = null;
    gs.subpathStart = null;
  });
  op('moveto', () => {
    const y = popNum('moveto');
    const x = popNum('moveto');
    const p = matTransform(gs.ctm, x, y);
    addPathOp({ op: 'M', x: p.x, y: p.y });
    gs.currentPoint = p;
    gs.subpathStart = p;
  });
  op('rmoveto', () => {
    ensureCurrentPoint('rmoveto');
    const dy = popNum('rmoveto');
    const dx = popNum('rmoveto');
    const d = matDTransform(gs.ctm, dx, dy);
    const p = { x: gs.currentPoint.x + d.x, y: gs.currentPoint.y + d.y };
    addPathOp({ op: 'M', x: p.x, y: p.y });
    gs.currentPoint = p;
    gs.subpathStart = p;
  });
  op('lineto', () => {
    ensureCurrentPoint('lineto');
    const y = popNum('lineto');
    const x = popNum('lineto');
    const p = matTransform(gs.ctm, x, y);
    addPathOp({ op: 'L', x: p.x, y: p.y });
    gs.currentPoint = p;
  });
  op('rlineto', () => {
    ensureCurrentPoint('rlineto');
    const dy = popNum('rlineto');
    const dx = popNum('rlineto');
    const d = matDTransform(gs.ctm, dx, dy);
    const p = { x: gs.currentPoint.x + d.x, y: gs.currentPoint.y + d.y };
    addPathOp({ op: 'L', x: p.x, y: p.y });
    gs.currentPoint = p;
  });
  op('curveto', () => {
    ensureCurrentPoint('curveto');
    const y3 = popNum('curveto');
    const x3 = popNum('curveto');
    const y2 = popNum('curveto');
    const x2 = popNum('curveto');
    const y1 = popNum('curveto');
    const x1 = popNum('curveto');
    const p1 = matTransform(gs.ctm, x1, y1);
    const p2 = matTransform(gs.ctm, x2, y2);
    const p3 = matTransform(gs.ctm, x3, y3);
    addPathOp({ op: 'C', x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, x: p3.x, y: p3.y });
    gs.currentPoint = p3;
  });
  op('rcurveto', () => {
    ensureCurrentPoint('rcurveto');
    const dy3 = popNum('rcurveto');
    const dx3 = popNum('rcurveto');
    const dy2 = popNum('rcurveto');
    const dx2 = popNum('rcurveto');
    const dy1 = popNum('rcurveto');
    const dx1 = popNum('rcurveto');
    const cur = gs.currentPoint;
    const d1 = matDTransform(gs.ctm, dx1, dy1);
    const d2 = matDTransform(gs.ctm, dx2, dy2);
    const d3 = matDTransform(gs.ctm, dx3, dy3);
    const p3 = { x: cur.x + d3.x, y: cur.y + d3.y };
    addPathOp({
      op: 'C',
      x1: cur.x + d1.x,
      y1: cur.y + d1.y,
      x2: cur.x + d2.x,
      y2: cur.y + d2.y,
      x: p3.x,
      y: p3.y,
    });
    gs.currentPoint = p3;
  });
  op('arc', () => {
    const endDeg = popNum('arc');
    const startDeg = popNum('arc');
    const r = popNum('arc');
    const cy = popNum('arc');
    const cx = popNum('arc');
    const hadPoint = gs.path.length > 0;
    const endPt = appendArcToPath(gs.path, gs.ctm, cx, cy, r, startDeg, endDeg, true);
    if (!hadPoint && gs.path.length > 0) {
      gs.subpathStart = { x: gs.path[0].x, y: gs.path[0].y };
    }
    gs.currentPoint = endPt;
  });
  op('arcn', () => {
    const endDeg = popNum('arcn');
    const startDeg = popNum('arcn');
    const r = popNum('arcn');
    const cy = popNum('arcn');
    const cx = popNum('arcn');
    const hadPoint = gs.path.length > 0;
    const endPt = appendArcToPath(gs.path, gs.ctm, cx, cy, r, startDeg, endDeg, false);
    if (!hadPoint && gs.path.length > 0) {
      gs.subpathStart = { x: gs.path[0].x, y: gs.path[0].y };
    }
    gs.currentPoint = endPt;
  });
  function doArct(pushTangentPts) {
    ensureCurrentPoint('arct');
    const r = popNum('arct');
    const y2 = popNum('arct');
    const x2 = popNum('arct');
    const y1 = popNum('arct');
    const x1 = popNum('arct');
    const inv = matInvert(gs.ctm);
    const p0 = matTransform(inv, gs.currentPoint.x, gs.currentPoint.y);
    const v1x = p0.x - x1;
    const v1y = p0.y - y1;
    const v2x = x2 - x1;
    const v2y = y2 - y1;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6 || r <= 0) {
      const tp = matTransform(gs.ctm, x1, y1);
      addPathOp({ op: 'L', x: tp.x, y: tp.y });
      gs.currentPoint = tp;
      if (pushTangentPts) opStack.push(x1, y1, x1, y1);
      return;
    }
    const u1x = v1x / l1;
    const u1y = v1y / l1;
    const u2x = v2x / l2;
    const u2y = v2y / l2;
    const cross = u1x * u2y - u1y * u2x;
    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    if (Math.abs(cross) < 1e-6) {
      const tp = matTransform(gs.ctm, x1, y1);
      addPathOp({ op: 'L', x: tp.x, y: tp.y });
      gs.currentPoint = tp;
      if (pushTangentPts) opStack.push(x1, y1, x1, y1);
      return;
    }
    const halfAngle = Math.acos(dot) / 2;
    const distT = r / Math.tan(halfAngle);
    const t1x = x1 + u1x * distT;
    const t1y = y1 + u1y * distT;
    const t2x = x1 + u2x * distT;
    const t2y = y1 + u2y * distT;
    const bx = u1x + u2x;
    const by = u1y + u2y;
    const bl = Math.hypot(bx, by);
    const distC = r / Math.sin(halfAngle);
    const cx = x1 + (bx / bl) * distC;
    const cy = y1 + (by / bl) * distC;
    const startDeg = (Math.atan2(t1y - cy, t1x - cx) * 180) / Math.PI;
    const endDeg = (Math.atan2(t2y - cy, t2x - cx) * 180) / Math.PI;
    const ccw = cross < 0;
    const endPt = appendArcToPath(gs.path, gs.ctm, cx, cy, r, startDeg, endDeg, ccw);
    gs.currentPoint = endPt;
    if (pushTangentPts) opStack.push(t1x, t1y, t2x, t2y);
  }
  op('arct', () => doArct(false));
  op('arcto', () => doArct(true));

  op('closepath', () => {
    if (gs.path.length > 0) {
      addPathOp({ op: 'Z' });
      if (gs.subpathStart) gs.currentPoint = { ...gs.subpathStart };
    }
  });
  op('currentpoint', () => {
    ensureCurrentPoint('currentpoint');
    const p = matTransform(matInvert(gs.ctm), gs.currentPoint.x, gs.currentPoint.y);
    opStack.push(p.x, p.y);
  });
  op('pathbbox', () => {
    if (gs.path.length === 0) throw new PsError('pathbbox: 現在のパスが空です', currentLine);
    const inv = matInvert(gs.ctm);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const add = (px, py) => {
      const p = matTransform(inv, px, py);
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    };
    for (const s of gs.path) {
      if (s.op === 'M' || s.op === 'L') add(s.x, s.y);
      else if (s.op === 'C') {
        add(s.x1, s.y1);
        add(s.x2, s.y2);
        add(s.x, s.y);
      }
    }
    opStack.push(minX, minY, maxX, maxY);
  });
  op('flattenpath', () => {});
  op('reversepath', () => {});
  op('clip', () => {
    if (gs.path.length > 0) {
      gs.clips.push({ path: clonePathOps(gs.path), rule: 'nonzero' });
    }
  });
  op('eoclip', () => {
    if (gs.path.length > 0) {
      gs.clips.push({ path: clonePathOps(gs.path), rule: 'evenodd' });
    }
  });
  op('initclip', () => { gs.clips = []; });

  // --- Painting Operators ---
  op('stroke', () => {
    emitStroke(gs.path);
    gs.path = [];
    gs.currentPoint = null;
    gs.subpathStart = null;
  });
  op('fill', () => {
    emitFill(gs.path, 'nonzero');
    gs.path = [];
    gs.currentPoint = null;
    gs.subpathStart = null;
  });
  op('eofill', () => {
    emitFill(gs.path, 'evenodd');
    gs.path = [];
    gs.currentPoint = null;
    gs.subpathStart = null;
  });

  function buildRectPath(x, y, w, h) {
    const p1 = matTransform(gs.ctm, x, y);
    const p2 = matTransform(gs.ctm, x + w, y);
    const p3 = matTransform(gs.ctm, x + w, y + h);
    const p4 = matTransform(gs.ctm, x, y + h);
    return [
      { op: 'M', x: p1.x, y: p1.y },
      { op: 'L', x: p2.x, y: p2.y },
      { op: 'L', x: p3.x, y: p3.y },
      { op: 'L', x: p4.x, y: p4.y },
      { op: 'Z' },
    ];
  }
  op('rectfill', () => {
    const h = popNum('rectfill');
    const w = popNum('rectfill');
    const y = popNum('rectfill');
    const x = popNum('rectfill');
    emitFill(buildRectPath(x, y, w, h), 'nonzero');
  });
  op('rectstroke', () => {
    const top = opStack[opStack.length - 1];
    const savedCtm = isNumericMatrix(top) ? matClone(gs.ctm) : null;
    if (savedCtm) {
      const m = popMatrix('rectstroke');
      gs.ctm = matMultiply(m.items, gs.ctm);
    }
    const h = popNum('rectstroke');
    const w = popNum('rectstroke');
    const y = popNum('rectstroke');
    const x = popNum('rectstroke');
    emitStroke(buildRectPath(x, y, w, h));
    if (savedCtm) gs.ctm = savedCtm;
  });
  op('rectclip', () => {
    const h = popNum('rectclip');
    const w = popNum('rectclip');
    const y = popNum('rectclip');
    const x = popNum('rectclip');
    gs.clips.push({ path: buildRectPath(x, y, w, h), rule: 'nonzero' });
  });
  op('erasepage', () => {
    drawCommands.length = 0;
    paintCount = 0;
    inkMinX = Infinity;
    inkMinY = Infinity;
    inkMaxX = -Infinity;
    inkMaxY = -Infinity;
  });
  op('showpage', () => {
    // Keep rendered marks visible on the preview plate; reset graphics state per Red Book
    gs = makeInitialGState();
    gStack.length = 0;
  });
  op('copypage', () => {});
  op('setpagedevice', () => {
    const d = pop();
    if (d && d.kind === 'dict' && d.map.has('PageSize')) {
      const ps = d.map.get('PageSize');
      if (ps?.kind === 'array' && ps.items.length >= 2) {
        const w = Number(ps.items[0]);
        const h = Number(ps.items[1]);
        if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
          explicitPageSize = { width: w, height: h };
        }
      }
    }
  });

  // --- Font & Text Operators ---
  op('findfont', () => {
    const name = keyToString(pop());
    opStack.push({ kind: 'font', name, size: 1, matrix: [1, 0, 0, 1, 0, 0] });
  });
  op('scalefont', () => {
    const scale = popNum('scalefont');
    const f = pop();
    if (!f || f.kind !== 'font') throw new PsError('scalefont: フォントが必要です', currentLine);
    const s = Math.abs(scale);
    opStack.push({
      kind: 'font',
      name: f.name,
      size: (f.size || 1) * s,
      matrix: matMultiply([scale, 0, 0, scale, 0, 0], f.matrix),
    });
  });
  op('makefont', () => {
    const m = popMatrix('makefont');
    const f = pop();
    if (!f || f.kind !== 'font') throw new PsError('makefont: フォントが必要です', currentLine);
    const nextMat = matMultiply(m.items, f.matrix);
    const sx = Math.hypot(nextMat[0], nextMat[1]);
    const sy = Math.hypot(nextMat[2], nextMat[3]);
    opStack.push({
      kind: 'font',
      name: f.name,
      size: Math.max(sx, sy) || 12,
      matrix: nextMat,
    });
  });
  op('setfont', () => {
    const f = pop();
    if (!f || f.kind !== 'font') throw new PsError('setfont: フォントが必要です', currentLine);
    gs.font = { ...f, matrix: [...f.matrix] };
  });
  op('currentfont', () => {
    opStack.push({ ...gs.font, matrix: [...gs.font.matrix] });
  });
  op('selectfont', () => {
    const scaleOrMat = pop();
    const key = keyToString(pop());
    if (typeof scaleOrMat === 'number') {
      const s = Math.abs(scaleOrMat);
      gs.font = { kind: 'font', name: key, size: s, matrix: [scaleOrMat, 0, 0, scaleOrMat, 0, 0] };
    } else if (isNumericMatrix(scaleOrMat)) {
      const m = matClone(scaleOrMat.items);
      const sx = Math.hypot(m[0], m[1]);
      const sy = Math.hypot(m[2], m[3]);
      gs.font = { kind: 'font', name: key, size: Math.max(sx, sy) || 12, matrix: m };
    } else {
      throw new PsError('selectfont: サイズまたは行列が必要です', currentLine);
    }
  });
  op('stringwidth', () => {
    const s = popString('stringwidth');
    const decoded = decodePsStringForFont(s, gs.font);
    const w = measurePreviewTextWidth(decoded, gs.font);
    opStack.push(w, 0);
  });
  op('show', () => {
    const s = popString('show');
    emitText(s);
  });
  op('ashow', () => {
    const s = popString('ashow');
    const ay = popNum('ashow');
    const ax = popNum('ashow');
    emitText(s, ax, ay);
  });
  op('widthshow', () => {
    const s = popString('widthshow');
    const ch = Math.trunc(popNum('widthshow'));
    const cy = popNum('widthshow');
    const cx = popNum('widthshow');
    emitText(s, 0, 0, ch, cx, cy);
  });
  op('awidthshow', () => {
    const s = popString('awidthshow');
    const ay = popNum('awidthshow');
    const ax = popNum('awidthshow');
    const ch = Math.trunc(popNum('awidthshow'));
    const cy = popNum('awidthshow');
    const cx = popNum('awidthshow');
    emitText(s, ax, ay, ch, cx, cy);
  });
  op('charpath', () => {
    popBool('charpath');
    const s = popString('charpath');
    // Approximate charpath by recording its text command so outlined text stays visible
    emitText(s);
  });

  // ==========================================================================
  // Execute Program
  // ==========================================================================

  let error = null;
  try {
    const rawTokens = tokenizePostScript(source || '');
    const program = buildProcedures(rawTokens);
    for (const tok of program) {
      execToken(tok);
    }
  } catch (e) {
    if (e instanceof PsError) {
      error = { message: e.message, line: e.line || currentLine };
    } else if (e instanceof ExitSignal) {
      error = { message: 'ループ外で exit が呼ばれました', line: currentLine };
    } else if (e instanceof StopSignal) {
      error = { message: 'stop が実行されました', line: currentLine };
    } else {
      error = { message: e?.message || String(e), line: currentLine };
    }
  }

  const elapsedMs = Math.max(0.1, performance.now() - startTime);

  // Determine preview plate dimensions & origin
  let originX = 0;
  let originY = 0;
  let widthPt = fallbackWidth;
  let heightPt = fallbackHeight;
  let pageSizeSource = 'preset';

  if (explicitPageSize) {
    widthPt = Math.max(40, Math.min(2400, explicitPageSize.width));
    heightPt = Math.max(40, Math.min(2400, explicitPageSize.height));
    pageSizeSource = 'setpagedevice';
  } else if (dsc.documentMedia) {
    widthPt = Math.max(40, Math.min(2400, dsc.documentMedia.width));
    heightPt = Math.max(40, Math.min(2400, dsc.documentMedia.height));
    pageSizeSource = 'DocumentMedia';
  } else if (dsc.bbox) {
    const bb = dsc.bbox;
    if (bb.llx < 0 || bb.lly < 0) {
      originX = bb.llx;
      originY = bb.lly;
      widthPt = Math.max(40, Math.min(2400, bb.urx - bb.llx));
      heightPt = Math.max(40, Math.min(2400, bb.ury - bb.lly));
      pageSizeSource = 'BoundingBox';
    } else {
      widthPt = Math.max(40, Math.min(2400, Math.max(fallbackWidth, bb.urx)));
      heightPt = Math.max(40, Math.min(2400, Math.max(fallbackHeight, bb.ury)));
      if (bb.llx === 0 && bb.lly === 0) {
        widthPt = Math.max(40, Math.min(2400, bb.urx));
        heightPt = Math.max(40, Math.min(2400, bb.ury));
        pageSizeSource = 'BoundingBox';
      }
    }
  }

  const hasContent = drawCommands.length > 0 && Number.isFinite(inkMinX);
  const computedBBox = hasContent
    ? {
        llx: Math.floor(inkMinX),
        lly: Math.floor(inkMinY),
        urx: Math.ceil(inkMaxX),
        ury: Math.ceil(inkMaxY),
      }
    : {
        llx: Math.round(originX),
        lly: Math.round(originY),
        urx: Math.round(originX + widthPt),
        ury: Math.round(originY + heightPt),
      };

  return {
    ok: !error,
    error,
    commands: drawCommands,
    hasContent,
    bbox: computedBBox,
    dsc,
    page: {
      originX,
      originY,
      widthPt,
      heightPt,
      source: pageSizeSource,
    },
    stats: {
      paintCount,
      stepCount,
      stackDepth: opStack.length,
      elapsedMs,
      byteSize: new TextEncoder().encode(source || '').length,
    },
    logs: consoleLogs,
  };
}

// ============================================================================
// Canvas 2D Replay Renderer (used by PlateCanvasEngine in preview mode)
// ============================================================================

const CAP_NAMES = ['butt', 'round', 'square'];
const JOIN_NAMES = ['miter', 'round', 'bevel'];

function replayPath(ctx, ops) {
  ctx.beginPath();
  for (const s of ops) {
    if (s.op === 'M') ctx.moveTo(s.x, s.y);
    else if (s.op === 'L') ctx.lineTo(s.x, s.y);
    else if (s.op === 'C') ctx.bezierCurveTo(s.x1, s.y1, s.x2, s.y2, s.x, s.y);
    else if (s.op === 'Z') ctx.closePath();
  }
}

/**
 * Render compiled PostScript draw commands onto a Canvas 2D context whose
 * transform has already been set to CSS pixels (dpr scaled).
 */
export function renderPostScriptPreview(ctx, result, { scale, originX = 0, originY = 0, heightPt = 480 }) {
  if (!result || !result.commands || result.commands.length === 0) return;

  // Map PostScript page coords (x, y) -> Canvas CSS px:
  //   cx = (x - originX) * scale
  //   cy = (originY + heightPt - y) * scale
  // Affine: [scale, 0, 0, -scale, -originX * scale, (originY + heightPt) * scale]
  ctx.save();
  ctx.transform(scale, 0, 0, -scale, -originX * scale, (originY + heightPt) * scale);

  for (const cmd of result.commands) {
    ctx.save();

    if (cmd.clips && cmd.clips.length > 0) {
      for (const clipObj of cmd.clips) {
        replayPath(ctx, clipObj.path);
        ctx.clip(clipObj.rule === 'evenodd' ? 'evenodd' : 'nonzero');
      }
    }

    if (cmd.type === 'stroke') {
      replayPath(ctx, cmd.path);
      ctx.strokeStyle = cmd.color;
      ctx.lineWidth = cmd.lineWidth;
      ctx.lineCap = CAP_NAMES[cmd.lineCap] || 'butt';
      ctx.lineJoin = JOIN_NAMES[cmd.lineJoin] || 'miter';
      ctx.miterLimit = cmd.miterLimit || 10;
      if (cmd.dashArray && cmd.dashArray.length > 0) {
        ctx.setLineDash(cmd.dashArray);
        ctx.lineDashOffset = cmd.dashOffset || 0;
      }
      ctx.stroke();
    } else if (cmd.type === 'fill') {
      replayPath(ctx, cmd.path);
      ctx.fillStyle = cmd.color;
      ctx.fill(cmd.rule === 'evenodd' ? 'evenodd' : 'nonzero');
    } else if (cmd.type === 'text') {
      // Apply the text's local PostScript CTM, then flip Y back to Y-down for Canvas fillText!
      const m = cmd.matrix;
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      // Also account for non-uniform makefont skew/scale if present
      const fm = cmd.fontMatrix || [cmd.fontSize, 0, 0, cmd.fontSize, 0, 0];
      const fs = Math.max(0.5, cmd.fontSize || 12);
      ctx.transform(fm[0] / fs, fm[1] / fs, fm[2] / fs, fm[3] / fs, 0, 0);
      ctx.scale(1, -1);

      ctx.font = buildPreviewCanvasFont({ name: cmd.fontName }, fs);
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
      ctx.fillStyle = cmd.color;

      if (cmd.extraAx) {
        let xCursor = 0;
        for (const ch of cmd.text) {
          ctx.fillText(ch, xCursor, 0);
          xCursor += ctx.measureText(ch).width + cmd.extraAx;
        }
      } else {
        ctx.fillText(cmd.text, 0, 0);
      }
    }

    ctx.restore();
  }

  ctx.restore();
}
