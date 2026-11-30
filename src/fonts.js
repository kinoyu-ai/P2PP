/**
 * Standard PostScript font catalog shared by the canvas renderer,
 * PostScript compiler, and UI selector.
 */

export const PS_FONTS = [
  {
    id: 'Helvetica',
    label: 'Helvetica（サンセリフ）',
    psName: 'Helvetica',
    cssFamily: '"Helvetica Neue", Arial, "BIZ UDPGothic", "Hiragino Kaku Gothic ProN", sans-serif',
    weight: '400',
    style: 'normal',
    isJapanese: false,
    fallbackJa: 'GothicBBB-Medium-UniJIS-UTF16-H',
  },
  {
    id: 'Helvetica-Bold',
    label: 'Helvetica Bold（太字サンセリフ）',
    psName: 'Helvetica-Bold',
    cssFamily: '"Helvetica Neue", Arial, "BIZ UDPGothic", "Hiragino Kaku Gothic ProN", sans-serif',
    weight: '700',
    style: 'normal',
    isJapanese: false,
    fallbackJa: 'GothicBBB-Medium-UniJIS-UTF16-H',
  },
  {
    id: 'Times-Roman',
    label: 'Times Roman（セリフ）',
    psName: 'Times-Roman',
    cssFamily: '"Times New Roman", Georgia, "Yu Mincho", "Hiragino Mincho ProN", serif',
    weight: '400',
    style: 'normal',
    isJapanese: false,
    fallbackJa: 'Ryumin-Light-UniJIS-UTF16-H',
  },
  {
    id: 'Times-Bold',
    label: 'Times Bold（太字セリフ）',
    psName: 'Times-Bold',
    cssFamily: '"Times New Roman", Georgia, "Yu Mincho", "Hiragino Mincho ProN", serif',
    weight: '700',
    style: 'normal',
    isJapanese: false,
    fallbackJa: 'Ryumin-Light-UniJIS-UTF16-H',
  },
  {
    id: 'Times-Italic',
    label: 'Times Italic（斜体セリフ）',
    psName: 'Times-Italic',
    cssFamily: '"Times New Roman", Georgia, "Yu Mincho", "Hiragino Mincho ProN", serif',
    weight: '400',
    style: 'italic',
    isJapanese: false,
    fallbackJa: 'Ryumin-Light-UniJIS-UTF16-H',
  },
  {
    id: 'Courier',
    label: 'Courier（等幅）',
    psName: 'Courier',
    cssFamily: '"Courier New", "JetBrains Mono", Consolas, monospace',
    weight: '400',
    style: 'normal',
    isJapanese: false,
    fallbackJa: 'GothicBBB-Medium-UniJIS-UTF16-H',
  },
  {
    id: 'Courier-Bold',
    label: 'Courier Bold（太字等幅）',
    psName: 'Courier-Bold',
    cssFamily: '"Courier New", "JetBrains Mono", Consolas, monospace',
    weight: '700',
    style: 'normal',
    isJapanese: false,
    fallbackJa: 'GothicBBB-Medium-UniJIS-UTF16-H',
  },
  {
    id: 'Ryumin-Light-UniJIS-UTF16-H',
    label: '明朝（Ryumin / 日本語対応）',
    psName: 'Ryumin-Light-UniJIS-UTF16-H',
    cssFamily: '"Yu Mincho", "Hiragino Mincho ProN", "MS PMincho", Georgia, serif',
    weight: '400',
    style: 'normal',
    isJapanese: true,
    fallbackJa: 'Ryumin-Light-UniJIS-UTF16-H',
  },
  {
    id: 'GothicBBB-Medium-UniJIS-UTF16-H',
    label: 'ゴシック（GothicBBB / 日本語対応）',
    psName: 'GothicBBB-Medium-UniJIS-UTF16-H',
    cssFamily: '"BIZ UDPGothic", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", sans-serif',
    weight: '500',
    style: 'normal',
    isJapanese: true,
    fallbackJa: 'GothicBBB-Medium-UniJIS-UTF16-H',
  },
];

export const PS_FONT_MAP = Object.fromEntries(PS_FONTS.map((f) => [f.id, f]));

export function getFontSpec(fontId) {
  return PS_FONT_MAP[fontId] || PS_FONTS[0];
}

export function buildCanvasFont(fontId, sizePx) {
  const spec = getFontSpec(fontId);
  return `${spec.style} ${spec.weight} ${sizePx}px ${spec.cssFamily}`;
}

export function hasNonAscii(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return true;
  }
  return false;
}

/**
 * Measure approximate/exact text line width in PostScript points.
 * Uses an offscreen Canvas 2D context in browsers and a clean width heuristic in Node.
 */
let _measureCtx = null;
export function measureTextLineWidthPt(text, fontId, fontSizePt) {
  if (!text) return 0;
  if (typeof document !== 'undefined') {
    if (!_measureCtx) {
      const c = document.createElement('canvas');
      _measureCtx = c.getContext('2d');
    }
    if (_measureCtx) {
      _measureCtx.font = buildCanvasFont(fontId, fontSizePt);
      return _measureCtx.measureText(text).width;
    }
  }
  // Heuristic fallback (Node tests): CJK/full-width ~1.0em, Latin ~0.58em
  let ems = 0;
  for (let i = 0; i < text.length; i++) {
    ems += text.charCodeAt(i) > 0x7e ? 1.0 : 0.58;
  }
  return ems * fontSizePt;
}
