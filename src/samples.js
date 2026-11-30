/**
 * Optional sample plates for P2PP so visitors can inspect real multi-operator
 * PostScript output in one click, or clear immediately to draw their own work.
 * Coordinates are defined in normalized 0..1 plate space and mapped to current sheet pt.
 */

let sampleSeq = 1;
function nextId(prefix = 's') {
  return `${prefix}-${Date.now().toString(36)}-${sampleSeq++}`;
}

export const SAMPLE_PLATES = [
  {
    id: 'geometric-study',
    name: '幾何学プレート（曲線・楕円・矩形）',
    build(w, h) {
      // Smooth sine-like calligraphic curve sampled into freehand points
      const curvePts = [];
      const steps = 36;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = w * (0.14 + 0.72 * t);
        const y = h * (0.32 + 0.22 * Math.sin(t * Math.PI * 2.15) * (1 - 0.15 * t));
        curvePts.push({ x, y });
      }

      const arcPts = [];
      for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        const angle = Math.PI * 0.15 + t * Math.PI * 0.7;
        arcPts.push({
          x: w * 0.5 + Math.cos(angle) * w * 0.28,
          y: h * 0.56 + Math.sin(angle) * h * 0.24,
        });
      }

      return [
        {
          id: nextId('sample'),
          type: 'rect',
          x: w * 0.12,
          y: h * 0.16,
          w: w * 0.34,
          h: h * 0.32,
          color: '#335c81',
          fillColor: '#e7eef4',
          lineWidth: 2.5,
          strokeEnabled: true,
          fillEnabled: true,
        },
        {
          id: nextId('sample'),
          type: 'ellipse',
          cx: w * 0.68,
          cy: h * 0.62,
          rx: w * 0.17,
          ry: h * 0.17,
          color: '#1b2a3d',
          fillColor: '#f6ebe2',
          lineWidth: 2.5,
          strokeEnabled: true,
          fillEnabled: false,
        },
        {
          id: nextId('sample'),
          type: 'line',
          x1: w * 0.12,
          y1: h * 0.84,
          x2: w * 0.88,
          y2: h * 0.84,
          color: '#1b2a3d',
          lineWidth: 1.5,
          strokeEnabled: true,
          fillEnabled: false,
        },
        {
          id: nextId('sample'),
          type: 'freehand',
          points: curvePts,
          color: '#a34d20',
          lineWidth: 3.5,
          strokeEnabled: true,
          fillEnabled: false,
        },
        {
          id: nextId('sample'),
          type: 'freehand',
          points: arcPts,
          color: '#265c42',
          lineWidth: 2.5,
          strokeEnabled: true,
          fillEnabled: false,
        },
      ];
    },
  },
  {
    id: 'house-sketch',
    name: '家と太陽（基本図形＋手描き）',
    build(w, h) {
      const hillPts = [];
      for (let i = 0; i <= 28; i++) {
        const t = i / 28;
        hillPts.push({
          x: w * (0.08 + 0.84 * t),
          y: h * (0.2 + 0.08 * Math.sin(t * Math.PI * 1.6)),
        });
      }
      const smokePts = [];
      for (let i = 0; i <= 18; i++) {
        const t = i / 18;
        smokePts.push({
          x: w * (0.61 + 0.05 * Math.sin(t * Math.PI * 2.5)),
          y: h * (0.67 + 0.2 * t),
        });
      }

      return [
        {
          id: nextId('sample'),
          type: 'freehand',
          points: hillPts,
          color: '#265c42',
          lineWidth: 3,
          strokeEnabled: true,
          fillEnabled: false,
        },
        {
          id: nextId('sample'),
          type: 'rect',
          x: w * 0.34,
          y: h * 0.24,
          w: w * 0.32,
          h: h * 0.3,
          color: '#1b2a3d',
          fillColor: '#f8f4ec',
          lineWidth: 2.5,
          strokeEnabled: true,
          fillEnabled: true,
        },
        {
          id: nextId('sample'),
          type: 'line',
          x1: w * 0.30,
          y1: h * 0.54,
          x2: w * 0.50,
          y2: h * 0.74,
          color: '#a34d20',
          lineWidth: 3.5,
          strokeEnabled: true,
          fillEnabled: false,
        },
        {
          id: nextId('sample'),
          type: 'line',
          x1: w * 0.50,
          y1: h * 0.74,
          x2: w * 0.70,
          y2: h * 0.54,
          color: '#a34d20',
          lineWidth: 3.5,
          strokeEnabled: true,
          fillEnabled: false,
        },
        {
          id: nextId('sample'),
          type: 'rect',
          x: w * 0.45,
          y: h * 0.24,
          w: w * 0.10,
          h: h * 0.16,
          color: '#335c81',
          fillColor: '#d9e5f0',
          lineWidth: 2,
          strokeEnabled: true,
          fillEnabled: true,
        },
        {
          id: nextId('sample'),
          type: 'ellipse',
          cx: w * 0.78,
          cy: h * 0.76,
          rx: Math.min(w, h) * 0.085,
          ry: Math.min(w, h) * 0.085,
          color: '#a34d20',
          fillColor: '#f5dec9',
          lineWidth: 2.5,
          strokeEnabled: true,
          fillEnabled: true,
        },
        {
          id: nextId('sample'),
          type: 'freehand',
          points: smokePts,
          color: '#5c6876',
          lineWidth: 2,
          strokeEnabled: true,
          fillEnabled: false,
        },
      ];
    },
  },
];
