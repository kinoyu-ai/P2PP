/**
 * P2PS application controller — state management, history (Undo/Redo),
 * magnetic point snapping, continuous polylines, live freehand sampling control,
 * syntax-tinted PostScript output, keyboard shortcuts, and file export.
 */

import { PlateCanvasEngine } from './canvas-engine.js';
import { compilePostScript } from './postscript.js';
import { SAMPLE_PLATES } from './samples.js';

const STORAGE_KEY = 'p2ps-studio-v1';
const LEGACY_STORAGE_KEY = 'p2pp-studio-v1';
const MAX_HISTORY = 100;

export const PAPER_PRESETS = {
  plate43: { label: '4:3 プレート (640×480 pt)', widthPt: 640, heightPt: 480 },
  postcardPortrait: { label: 'ポストカード 縦 (283×420 pt)', widthPt: 283, heightPt: 420 },
  postcardLandscape: { label: 'ポストカード 横 (420×283 pt)', widthPt: 420, heightPt: 283 },
  a4Landscape: { label: 'A4 横 (842×595 pt)', widthPt: 842, heightPt: 595 },
  a4Portrait: { label: 'A4 縦 (595×842 pt)', widthPt: 595, heightPt: 842 },
  square: { label: '正方形 (500×500 pt)', widthPt: 500, heightPt: 500 },
};

const PS_KEYWORDS = new Set([
  'newpath',
  'moveto',
  'lineto',
  'rlineto',
  'curveto',
  'arc',
  'closepath',
  'stroke',
  'fill',
  'gsave',
  'grestore',
  'matrix',
  'currentmatrix',
  'setmatrix',
  'translate',
  'scale',
  'setlinewidth',
  'setlinecap',
  'setlinejoin',
  'setpagedevice',
  'showpage',
]);

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlightPsLine(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith('%%') || trimmed.startsWith('%!')) {
    return `<span class="tok-dsc">${escapeHtml(line)}</span>`;
  }
  if (trimmed.startsWith('%')) {
    return `<span class="tok-cm">${escapeHtml(line)}</span>`;
  }

  const leading = line.match(/^\s*/)[0];
  const rest = line.slice(leading.length);
  const tokens = rest.split(/(\s+)/);
  const rendered = tokens
    .map((tok) => {
      if (!tok || /^\s+$/.test(tok)) return tok;
      if (tok === 'setrgbcolor' || tok === 'setgray') {
        return `<span class="tok-color">${escapeHtml(tok)}</span>`;
      }
      if (PS_KEYWORDS.has(tok)) {
        return `<span class="tok-op">${escapeHtml(tok)}</span>`;
      }
      if (/^-?\d+(\.\d+)?$/.test(tok)) {
        return `<span class="tok-num">${escapeHtml(tok)}</span>`;
      }
      return escapeHtml(tok);
    })
    .join('');

  return `${leading}${rendered}`;
}

function cloneItems(items) {
  return items.map((item) =>
    item.type === 'freehand' || item.type === 'polyline'
      ? { ...item, points: (item.points || []).map((p) => ({ x: p.x, y: p.y })) }
      : { ...item }
  );
}

class P2PSApp {
  constructor() {
    this.state = {
      presetKey: 'plate43',
      widthPt: 640,
      heightPt: 480,
      tool: 'pen', // 'pen' | 'line' | 'polyline' | 'rect' | 'ellipse' | 'eraser'
      strokeColor: '#1b2a3d',
      fillColor: '#e7eef4',
      strokeEnabled: true,
      fillEnabled: false,
      lineWidth: 2.5,
      lineCap: 1,
      lineJoin: 1,
      curveMode: 'curveto', // 'curveto' | 'lineto'
      sampleStep: 2,        // 0..40 pt freehand sampling interval
      showSampleNodes: false,
      snapEnabled: true,
      format: 'ps',         // 'ps' | 'eps'
      integerOutput: false,
      includeComments: true,
      showGrid: true,
      showBBox: false,
      items: [],
      selectedId: null,
      hoveredId: null,
      lastCompile: null,
      hintDismissed: false,
      mobileTab: 'canvas',  // 'canvas' | 'code'
    };

    this.undoStack = [];
    this.redoStack = [];
    this.draftItem = null;
    this.clearConfirmTimer = null;
    this.clearConfirmArmed = false;
    this.toastTimer = null;

    this._queryDom();
    this._loadDraft();
    this._initEngine();
    this._bindUi();
    this._bindKeyboard();
    this._syncAll();
  }

  _queryDom() {
    const $ = (id) => document.getElementById(id);
    this.el = {
      app: $('appShell'),
      canvas: $('plateCanvas'),
      rulerTop: $('rulerTop'),
      rulerLeft: $('rulerLeft'),
      stage: $('plateStage'),
      plateFrame: $('plateFrame'),
      emptyHint: $('plateEmptyHint'),
      emptySampleBtn: $('emptySampleBtn'),
      emptyCloseBtn: $('emptyCloseBtn'),
      emptyDismissBtn: $('emptyDismissBtn'),

      // Header controls
      paperSelect: $('paperPreset'),
      sampleSelect: $('sampleSelect'),
      undoBtn: $('undoBtn'),
      redoBtn: $('redoBtn'),
      clearBtn: $('clearBtn'),
      copyBtn: $('copyBtn'),
      downloadPsBtn: $('downloadPsBtn'),
      downloadEpsBtn: $('downloadEpsBtn'),

      // Tool rail & ink swatches
      toolBtns: Array.from(document.querySelectorAll('[data-tool]')),
      swatchBtns: Array.from(document.querySelectorAll('[data-swatch]')),
      customStrokeColor: $('customStrokeColor'),
      fillControls: $('fillControls'),
      fillToggleBtn: $('fillToggleBtn'),
      customFillColor: $('customFillColor'),

      // Parameter strip
      widthSlider: $('lineWidthSlider'),
      widthLabel: $('lineWidthLabel'),
      widthReadout: $('lineWidthReadout'),
      penSamplingGroup: $('penSamplingGroup'),
      curveBtns: Array.from(document.querySelectorAll('[data-curve]')),
      sampleSlider: $('sampleSlider'),
      sampleReadout: $('sampleReadout'),
      sampleCountBadge: $('sampleCountBadge'),
      capSelect: $('lineCapSelect'),
      snapToggle: $('snapToggle'),
      gridToggle: $('gridToggle'),
      bboxToggle: $('bboxToggle'),

      // Floating polyline bar
      polylineBar: $('polylineBar'),
      polylineCount: $('polylineCount'),
      polyCommitBtn: $('polyCommitBtn'),
      polyCloseBtn: $('polyCloseBtn'),
      polyUndoBtn: $('polyUndoBtn'),
      polyCancelBtn: $('polyCancelBtn'),

      // Inspector
      formatBtns: Array.from(document.querySelectorAll('[data-format]')),
      integerToggle: $('integerToggle'),
      commentsToggle: $('commentsToggle'),
      ledgerEl: $('plateLedger'),
      codePre: $('psCodeOutput'),

      // Status bar
      statusCursor: $('statusCursor'),
      statusSnap: $('statusSnap'),
      statusBbox: $('statusBbox'),
      statusStats: $('statusStats'),
      statusToast: $('statusToast'),

      // Mobile view switch
      mobileTabBtns: Array.from(document.querySelectorAll('[data-mobile-tab]')),
      mobileCodeBadge: $('mobileCodeBadge'),
    };
  }

  _initEngine() {
    this.engine = new PlateCanvasEngine({
      canvas: this.el.canvas,
      rulerTop: this.el.rulerTop,
      rulerLeft: this.el.rulerLeft,
      stageEl: this.el.stage,
      plateFrameEl: this.el.plateFrame,
      callbacks: {
        onCanvasInteract: () => this._dismissEmptyHint(),
        onCursorMove: (pt, snap) => this._updateCursorReadout(pt, snap),
        onPolylineStateChange: (poly) => this._syncPolylineBar(poly),
        onDraftChange: (draft) => {
          this.draftItem = draft;
          this._renderPostScript(true);
          this._updateEmptyState();
        },
        onCommitItem: (item) => {
          this._clearToast();
          this._pushUndo();
          this.state.items.push(item);
          this.state.selectedId = item.id;
          this.draftItem = null;
          this._saveDraft();
          this._syncAll();
        },
        onEraseStart: () => {
          this._clearToast();
          this._pushUndo();
        },
        onEraseLiveUpdate: (nextItems) => {
          this.state.items = nextItems;
          if (
            this.state.selectedId &&
            !nextItems.some((i) => i.id === this.state.selectedId)
          ) {
            this.state.selectedId = null;
          }
          this._syncAll();
        },
        onEraseComplete: () => {
          this._saveDraft();
          this._syncAll();
        },
      },
    });
  }

  _finalizeActivePolylineIfAny() {
    if (!this.engine || !this.engine.hasActivePolyline()) return;
    if (this.engine.getActivePolylineCount() >= 2) {
      this.engine.commitPolyline(false);
    } else {
      this.engine.cancelPolyline();
    }
  }

  _syncPolylineBar(poly) {
    if (!this.el.polylineBar) return;
    const count = poly?.points?.length || 0;
    const visible = count > 0;
    this.el.polylineBar.classList.toggle('is-hidden', !visible);
    if (!visible) return;
    this.el.polylineCount.textContent = `頂点 ${count}`;
    this.el.polyCommitBtn.disabled = count < 2;
    this.el.polyCloseBtn.disabled = count < 3;
  }

  _pushUndo() {
    this.undoStack.push(cloneItems(this.state.items));
    if (this.undoStack.length > MAX_HISTORY) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  undo() {
    if (this.engine?.hasActivePolyline()) {
      this.engine.undoPolylineVertex();
      return;
    }
    if (this.undoStack.length === 0) return;
    this._clearToast();
    this.engine?.clearSnap();
    this.redoStack.push(cloneItems(this.state.items));
    this.state.items = this.undoStack.pop();
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this._saveDraft();
    this._syncAll();
  }

  redo() {
    this._finalizeActivePolylineIfAny();
    if (this.redoStack.length === 0) return;
    this._clearToast();
    this.engine?.clearSnap();
    this.undoStack.push(cloneItems(this.state.items));
    this.state.items = this.redoStack.pop();
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this._saveDraft();
    this._syncAll();
  }

  deleteItemById(id) {
    const idx = this.state.items.findIndex((item) => item.id === id);
    if (idx === -1) return;
    this._clearToast();
    this._pushUndo();
    this.state.items.splice(idx, 1);
    if (this.state.selectedId === id) this.state.selectedId = null;
    if (this.state.hoveredId === id) this.state.hoveredId = null;
    this._saveDraft();
    this._syncAll();
  }

  clearAll() {
    this.engine?.cancelPolyline();
    this.engine?.clearSnap();
    if (this.state.items.length === 0) return;
    this._pushUndo();
    this.state.items = [];
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this.state.hintDismissed = true;
    this._disarmClear();
    this._saveDraft();
    this._syncAll();
    this._showToast('プレートを消去しました（元に戻すで復元可）');
  }

  loadSample(sampleId) {
    this.engine?.cancelPolyline();
    this.engine?.clearSnap();
    const sample = SAMPLE_PLATES.find((s) => s.id === sampleId) || SAMPLE_PLATES[0];
    if (!sample) return;
    this._pushUndo();
    this.state.items = sample.build(this.state.widthPt, this.state.heightPt);
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this.state.hintDismissed = true;
    this._saveDraft();
    this._syncAll();
    this._showToast(`サンプル「${sample.name}」を読み込みました`);
  }

  _dismissEmptyHint() {
    if (this.state.hintDismissed) return;
    this.state.hintDismissed = true;
    this._updateEmptyState();
    this._saveDraft();
  }

  _armOrExecuteClear() {
    if (this.state.items.length === 0) return;
    if (this.clearConfirmArmed) {
      this.clearAll();
      return;
    }
    this.clearConfirmArmed = true;
    this.el.clearBtn.classList.add('is-armed');
    this.el.clearBtn.querySelector('.btn-label').textContent = 'もう一度押して消去';
    clearTimeout(this.clearConfirmTimer);
    this.clearConfirmTimer = setTimeout(() => this._disarmClear(), 3200);
  }

  _disarmClear() {
    this.clearConfirmArmed = false;
    clearTimeout(this.clearConfirmTimer);
    this.el.clearBtn.classList.remove('is-armed');
    this.el.clearBtn.querySelector('.btn-label').textContent = '全消去';
  }

  _clearToast() {
    clearTimeout(this.toastTimer);
    if (this.el.statusToast) {
      this.el.statusToast.classList.remove('is-visible');
    }
  }

  _showToast(message) {
    if (!this.el.statusToast) return;
    this.el.statusToast.textContent = message;
    this.el.statusToast.classList.add('is-visible');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.el.statusToast.classList.remove('is-visible');
    }, 2600);
  }

  async _copyCode() {
    this._finalizeActivePolylineIfAny();
    const compiled = this.state.lastCompile;
    if (!compiled) return;
    try {
      await navigator.clipboard.writeText(compiled.plainText);
      this._showToast('PostScript コードをコピーしました');
      this._flashButtonText(this.el.copyBtn, 'コピー済み');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = compiled.plainText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      this._showToast('PostScript コードをコピーしました');
      this._flashButtonText(this.el.copyBtn, 'コピー済み');
    }
  }

  _flashButtonText(btn, tempText) {
    if (!btn) return;
    const label = btn.querySelector('.btn-label');
    if (!label) return;
    const original = label.dataset.original || label.textContent;
    label.dataset.original = original;
    label.textContent = tempText;
    btn.classList.add('is-success');
    clearTimeout(btn._flashTimer);
    btn._flashTimer = setTimeout(() => {
      label.textContent = original;
      btn.classList.remove('is-success');
    }, 1600);
  }

  _downloadFile(format) {
    this._finalizeActivePolylineIfAny();
    const compiled = compilePostScript(this.state.items, {
      widthPt: this.state.widthPt,
      heightPt: this.state.heightPt,
      format,
      curveMode: this.state.curveMode,
      sampleStep: this.state.sampleStep,
      precision: this.state.integerOutput ? 0 : 1,
      includeComments: this.state.includeComments,
      lineCap: this.state.lineCap,
      lineJoin: this.state.lineJoin,
    });

    const blob = new Blob([compiled.plainText], { type: 'application/postscript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.href = url;
    a.download = `p2ps-plate-${stamp}.${format}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    this._showToast(`.${format} ファイルを書き出しました（${compiled.stats.byteSize} B）`);
  }

  _bindUi() {
    this.el.paperSelect.addEventListener('change', (e) => {
      const key = e.target.value;
      const preset = PAPER_PRESETS[key];
      if (!preset) return;
      this._finalizeActivePolylineIfAny();
      this.state.presetKey = key;
      this.state.widthPt = preset.widthPt;
      this.state.heightPt = preset.heightPt;
      this._saveDraft();
      this._syncAll();
    });

    this.el.sampleSelect.addEventListener('change', (e) => {
      const val = e.target.value;
      if (!val) return;
      this.loadSample(val);
      e.target.value = '';
    });

    this.el.emptySampleBtn?.addEventListener('click', () => {
      this.loadSample(SAMPLE_PLATES[0].id);
    });
    this.el.emptyCloseBtn?.addEventListener('click', () => this._dismissEmptyHint());
    this.el.emptyDismissBtn?.addEventListener('click', () => this._dismissEmptyHint());

    // Header actions
    this.el.undoBtn.addEventListener('click', () => this.undo());
    this.el.redoBtn.addEventListener('click', () => this.redo());
    this.el.clearBtn.addEventListener('click', () => this._armOrExecuteClear());
    this.el.copyBtn.addEventListener('click', () => this._copyCode());
    this.el.downloadPsBtn.addEventListener('click', () => this._downloadFile('ps'));
    this.el.downloadEpsBtn.addEventListener('click', () => this._downloadFile('eps'));

    // Tools
    this.el.toolBtns.forEach((btn) => {
      btn.addEventListener('click', () => this._setTool(btn.dataset.tool));
    });

    // Swatches
    this.el.swatchBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.strokeColor = btn.dataset.swatch;
        this.el.customStrokeColor.value = this.state.strokeColor;
        if (this.state.tool === 'eraser') {
          this.state.tool = 'pen';
        }
        this._syncControls();
        this.engine.setState(this.state);
      });
    });

    this.el.customStrokeColor.addEventListener('input', (e) => {
      this.state.strokeColor = e.target.value;
      if (this.state.tool === 'eraser') {
        this.state.tool = 'pen';
      }
      this._syncControls();
      this.engine.setState(this.state);
    });

    this.el.fillToggleBtn.addEventListener('click', () => {
      this.state.fillEnabled = !this.state.fillEnabled;
      this._syncControls();
      this.engine.setState(this.state);
    });

    this.el.customFillColor.addEventListener('input', (e) => {
      this.state.fillColor = e.target.value;
      this.state.fillEnabled = true;
      this._syncControls();
      this.engine.setState(this.state);
    });

    // Stroke width slider
    this.el.widthSlider.addEventListener('input', (e) => {
      this.state.lineWidth = parseFloat(e.target.value);
      this._syncControls();
      this.engine.setState(this.state);
    });

    // Curve mode
    this.el.curveBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.curveMode = btn.dataset.curve;
        this._saveDraft();
        this._syncAll();
      });
    });

    // Freehand sampling interval slider (shows surviving sample nodes live while adjusting!)
    const showNodes = () => {
      if (!this.state.showSampleNodes) {
        this.state.showSampleNodes = true;
        this.engine.render();
      }
    };
    const hideNodes = () => {
      if (this.state.showSampleNodes) {
        this.state.showSampleNodes = false;
        this.engine.render();
      }
    };
    this.el.sampleSlider.addEventListener('pointerdown', showNodes);
    this.el.sampleSlider.addEventListener('focus', showNodes);
    this.el.sampleSlider.addEventListener('pointerup', hideNodes);
    this.el.sampleSlider.addEventListener('blur', hideNodes);
    this.el.sampleSlider.addEventListener('input', (e) => {
      this.state.sampleStep = parseInt(e.target.value, 10);
      this.state.showSampleNodes = true;
      this._syncAll();
    });
    this.el.sampleSlider.addEventListener('change', () => {
      this.state.showSampleNodes = false;
      this._saveDraft();
      this.engine.render();
    });

    // Line cap
    this.el.capSelect.addEventListener('change', (e) => {
      const cap = parseInt(e.target.value, 10);
      this.state.lineCap = cap;
      this.state.lineJoin = cap === 0 ? 0 : cap === 2 ? 2 : 1;
      this._saveDraft();
      this._syncAll();
    });

    // Snap / Grid / BBox toggles
    this.el.snapToggle.addEventListener('click', () => {
      this.state.snapEnabled = !this.state.snapEnabled;
      this._saveDraft();
      this._syncControls();
      this.engine.setState(this.state);
      this._showToast(
        this.state.snapEnabled
          ? '点スナップ ON（既存の端点・角へ自動吸着）'
          : '点スナップ OFF'
      );
    });

    this.el.gridToggle.addEventListener('click', () => {
      this.state.showGrid = !this.state.showGrid;
      this._syncControls();
      this.engine.setState(this.state);
    });

    this.el.bboxToggle.addEventListener('click', () => {
      this.state.showBBox = !this.state.showBBox;
      this._syncControls();
      this.engine.setState(this.state);
    });

    // Floating polyline bar controls
    this.el.polyCommitBtn?.addEventListener('click', () => this.engine.commitPolyline(false));
    this.el.polyCloseBtn?.addEventListener('click', () => this.engine.commitPolyline(true));
    this.el.polyUndoBtn?.addEventListener('click', () => this.engine.undoPolylineVertex());
    this.el.polyCancelBtn?.addEventListener('click', () => this.engine.cancelPolyline());

    // PostScript format (.ps / .eps)
    this.el.formatBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.format = btn.dataset.format;
        this._saveDraft();
        this._syncAll();
      });
    });

    // Integer output toggle
    this.el.integerToggle?.addEventListener('click', () => {
      this.state.integerOutput = !this.state.integerOutput;
      this._saveDraft();
      this._syncAll();
    });

    // Comments toggle
    this.el.commentsToggle.addEventListener('click', () => {
      this.state.includeComments = !this.state.includeComments;
      this._saveDraft();
      this._syncAll();
    });

    // Mobile tabs
    this.el.mobileTabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.mobileTab = btn.dataset.mobileTab;
        this.el.app.dataset.mobileTab = this.state.mobileTab;
        this.el.mobileTabBtns.forEach((b) => {
          const active = b.dataset.mobileTab === this.state.mobileTab;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-selected', String(active));
        });
        if (this.state.mobileTab === 'canvas') {
          requestAnimationFrame(() => this.engine.resize());
        }
      });
    });
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.redo();
        return;
      }
      if (mod) return;

      const key = e.key.toLowerCase();
      if (key === 'enter' && this.engine.hasActivePolyline()) {
        e.preventDefault();
        this.engine.commitPolyline(false);
        return;
      }
      if (key === 'p') this._setTool('pen');
      else if (key === 'l') this._setTool('line');
      else if (key === 'k') this._setTool('polyline');
      else if (key === 'r') this._setTool('rect');
      else if (key === 'o') this._setTool('ellipse');
      else if (key === 'e') this._setTool('eraser');
      else if (key === 's') {
        this.state.snapEnabled = !this.state.snapEnabled;
        this._saveDraft();
        this._syncControls();
        this.engine.setState(this.state);
      } else if (key === 'g') {
        this.state.showGrid = !this.state.showGrid;
        this._syncControls();
        this.engine.setState(this.state);
      } else if (key === '[') {
        this.state.lineWidth = Math.max(0.5, Math.round((this.state.lineWidth - 0.5) * 10) / 10);
        this._syncControls();
        this.engine.setState(this.state);
      } else if (key === ']') {
        this.state.lineWidth = Math.min(24, Math.round((this.state.lineWidth + 0.5) * 10) / 10);
        this._syncControls();
        this.engine.setState(this.state);
      } else if (key === 'backspace' && this.engine.hasActivePolyline()) {
        e.preventDefault();
        this.engine.undoPolylineVertex();
      } else if ((key === 'delete' || key === 'backspace') && this.state.selectedId) {
        e.preventDefault();
        this.deleteItemById(this.state.selectedId);
      } else if (key === 'escape') {
        if (this.engine.hasActivePolyline()) {
          this.engine.cancelPolyline();
          return;
        }
        this._dismissEmptyHint();
        this.state.selectedId = null;
        this.state.hoveredId = null;
        this._disarmClear();
        this._syncHighlightClasses();
        this.engine.render();
      }
    });
  }

  _setTool(tool) {
    if (this.state.tool !== tool) {
      this._finalizeActivePolylineIfAny();
      this.engine?.clearSnap();
    }
    this.state.tool = tool;
    this._syncControls();
    this.engine.setState(this.state);
  }

  _updateCursorReadout(pt, snap = null) {
    if (this.el.statusCursor) {
      if (!pt) {
        this.el.statusCursor.textContent = 'X — pt  Y — pt';
      } else {
        const digits = this.state.integerOutput ? 0 : 1;
        this.el.statusCursor.textContent = `X ${pt.x.toFixed(digits)} pt  Y ${pt.y.toFixed(digits)} pt`;
      }
    }
    if (this.el.statusSnap) {
      if (snap) {
        this.el.statusSnap.textContent = `吸着: ${snap.label}`;
        this.el.statusSnap.classList.remove('is-hidden');
      } else {
        this.el.statusSnap.classList.add('is-hidden');
      }
    }
  }

  _updateEmptyState() {
    const showHint = !this.state.hintDismissed && this.state.items.length === 0 && !this.draftItem;
    this.el.emptyHint.classList.toggle('is-hidden', !showHint);
  }

  _syncControls() {
    this.el.paperSelect.value = this.state.presetKey;

    this.el.undoBtn.disabled = this.undoStack.length === 0 && !this.engine?.hasActivePolyline();
    this.el.redoBtn.disabled = this.redoStack.length === 0;
    this.el.clearBtn.disabled = this.state.items.length === 0;
    if (this.state.items.length === 0 && this.clearConfirmArmed) {
      this._disarmClear();
    }

    this.el.toolBtns.forEach((btn) => {
      const active = btn.dataset.tool === this.state.tool;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.el.canvas.dataset.tool = this.state.tool;

    const curColor = this.state.strokeColor.toLowerCase();
    this.el.swatchBtns.forEach((btn) => {
      const active = btn.dataset.swatch.toLowerCase() === curColor;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.el.customStrokeColor.value = this.state.strokeColor;

    const isFillable =
      this.state.tool === 'rect' ||
      this.state.tool === 'ellipse' ||
      this.state.tool === 'polyline';
    this.el.fillControls.classList.toggle('is-relevant', isFillable);
    this.el.fillToggleBtn.classList.toggle('is-active', this.state.fillEnabled);
    this.el.fillToggleBtn.setAttribute('aria-pressed', String(this.state.fillEnabled));
    this.el.customFillColor.value = this.state.fillColor;

    this.el.widthSlider.value = String(this.state.lineWidth);
    if (this.state.tool === 'eraser') {
      const r = Math.max(7, this.state.lineWidth * 2.2 + 5);
      this.el.widthLabel.textContent = '消去径';
      this.el.widthReadout.textContent = `${r.toFixed(0)} pt`;
    } else {
      this.el.widthLabel.textContent = '線幅';
      this.el.widthReadout.textContent = `${this.state.lineWidth.toFixed(1)} pt`;
    }

    // Highlight freehand sampling controls cleanly when Pen tool is active
    this.el.penSamplingGroup?.classList.toggle('is-active', this.state.tool === 'pen');

    this.el.curveBtns.forEach((btn) => {
      const active = btn.dataset.curve === this.state.curveMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    this.el.sampleSlider.value = String(this.state.sampleStep);
    this.el.sampleReadout.textContent = this.state.sampleStep === 0 ? '密' : `${this.state.sampleStep} pt`;

    this.el.capSelect.value = String(this.state.lineCap);

    this.el.snapToggle.classList.toggle('is-active', this.state.snapEnabled);
    this.el.snapToggle.setAttribute('aria-pressed', String(this.state.snapEnabled));
    this.el.gridToggle.classList.toggle('is-active', this.state.showGrid);
    this.el.gridToggle.setAttribute('aria-pressed', String(this.state.showGrid));
    this.el.bboxToggle.classList.toggle('is-active', this.state.showBBox);
    this.el.bboxToggle.setAttribute('aria-pressed', String(this.state.showBBox));

    this.el.formatBtns.forEach((btn) => {
      const active = btn.dataset.format === this.state.format;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    if (this.el.integerToggle) {
      this.el.integerToggle.classList.toggle('is-active', this.state.integerOutput);
      this.el.integerToggle.setAttribute('aria-pressed', String(this.state.integerOutput));
    }

    this.el.commentsToggle.classList.toggle('is-active', this.state.includeComments);
    this.el.commentsToggle.setAttribute('aria-pressed', String(this.state.includeComments));

    if (this.el.mobileCodeBadge) {
      this.el.mobileCodeBadge.textContent = String(this.state.items.length);
    }
  }

  _renderPostScript(includeDraft = false) {
    const items =
      includeDraft && this.draftItem
        ? [...this.state.items, this.draftItem]
        : this.state.items;

    const compiled = compilePostScript(items, {
      widthPt: this.state.widthPt,
      heightPt: this.state.heightPt,
      format: this.state.format,
      curveMode: this.state.curveMode,
      sampleStep: this.state.sampleStep,
      precision: this.state.integerOutput ? 0 : 1,
      includeComments: this.state.includeComments,
      lineCap: this.state.lineCap,
      lineJoin: this.state.lineJoin,
    });
    this.state.lastCompile = compiled;

    // Live freehand sample count pill beside sampling slider
    if (this.el.sampleCountBadge) {
      const n = compiled.stats.freehandSampleCount;
      this.el.sampleCountBadge.classList.toggle('is-hidden', n === 0);
      if (n > 0) {
        this.el.sampleCountBadge.textContent = `${n}点`;
      }
    }

    if (this.state.items.length === 0) {
      this.el.ledgerEl.innerHTML =
        '<span class="ledger-empty">プレート待機中 — キャンバスに描くと #01 から自動登録されます</span>';
    } else {
      const frag = document.createDocumentFragment();
      compiled.itemBlocks.forEach((blk) => {
        if (this.draftItem && blk.id === this.draftItem.id) return;
        const chip = document.createElement('div');
        chip.className = 'ledger-chip';
        chip.dataset.id = blk.id;
        if (blk.id === this.state.selectedId) chip.classList.add('is-selected');
        if (blk.id === this.state.hoveredId) chip.classList.add('is-hovered');

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ledger-chip-main';
        btn.innerHTML = `<span class="ledger-dot" style="background:${escapeHtml(blk.color)}"></span><span>${escapeHtml(blk.label)}</span>`;
        btn.addEventListener('click', () => {
          this.state.selectedId = this.state.selectedId === blk.id ? null : blk.id;
          this._syncHighlightClasses(true);
          this.engine.render();
        });

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'ledger-chip-del';
        del.setAttribute('aria-label', `${blk.label} を削除`);
        del.innerHTML =
          '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 3l6 6M9 3L3 9"/></svg>';
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          this.deleteItemById(blk.id);
        });

        chip.addEventListener('mouseenter', () => {
          this.state.hoveredId = blk.id;
          this._syncHighlightClasses(false);
          this.engine.render();
        });
        chip.addEventListener('mouseleave', () => {
          if (this.state.hoveredId === blk.id) {
            this.state.hoveredId = null;
            this._syncHighlightClasses(false);
            this.engine.render();
          }
        });

        chip.appendChild(btn);
        chip.appendChild(del);
        frag.appendChild(chip);
      });
      this.el.ledgerEl.innerHTML = '';
      this.el.ledgerEl.appendChild(frag);
    }

    const codeFrag = document.createDocumentFragment();

    const headerEl = document.createElement('div');
    headerEl.className = 'ps-section ps-header';
    headerEl.innerHTML = compiled.headerLines.map(highlightPsLine).join('\n');
    codeFrag.appendChild(headerEl);

    if (compiled.itemBlocks.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'ps-section ps-placeholder';
      emptyEl.innerHTML = highlightPsLine(
        '% キャンバスに線や図形を描くと、ここにPostScript命令が生成されます'
      );
      codeFrag.appendChild(emptyEl);
    } else {
      compiled.itemBlocks.forEach((blk) => {
        const blockEl = document.createElement('div');
        blockEl.className = 'ps-block';
        blockEl.dataset.id = blk.id;
        if (this.draftItem && blk.id === this.draftItem.id) {
          blockEl.classList.add('is-draft');
        }
        if (blk.id === this.state.selectedId) blockEl.classList.add('is-selected');
        if (blk.id === this.state.hoveredId) blockEl.classList.add('is-hovered');

        blockEl.innerHTML = blk.lines.map(highlightPsLine).join('\n');

        blockEl.addEventListener('mouseenter', () => {
          this.state.hoveredId = blk.id;
          this._syncHighlightClasses(false);
          this.engine.render();
        });
        blockEl.addEventListener('mouseleave', () => {
          if (this.state.hoveredId === blk.id) {
            this.state.hoveredId = null;
            this._syncHighlightClasses(false);
            this.engine.render();
          }
        });
        blockEl.addEventListener('click', () => {
          this.state.selectedId = this.state.selectedId === blk.id ? null : blk.id;
          this._syncHighlightClasses(false);
          this.engine.render();
        });

        codeFrag.appendChild(blockEl);
      });
    }

    const footerEl = document.createElement('div');
    footerEl.className = 'ps-section ps-footer';
    footerEl.innerHTML = compiled.footerLines.map(highlightPsLine).join('\n');
    codeFrag.appendChild(footerEl);

    this.el.codePre.innerHTML = '';
    this.el.codePre.appendChild(codeFrag);

    const bb = compiled.bbox;
    this.el.statusBbox.textContent = `BBox ${bb.llx} ${bb.lly} ${bb.urx} ${bb.ury}`;
    const formatTag = this.state.format === 'eps' ? 'EPSF-3.0' : 'PS-3.0';
    this.el.statusStats.innerHTML =
      `パス ${compiled.stats.pathCount} <span class="hide-mobile">· 命令 ${compiled.stats.operatorCount} </span>· ${compiled.stats.byteSize} B<span class="hide-mobile"> · ${formatTag}</span>`;
  }

  _syncHighlightClasses(scrollToSelected = false) {
    const sel = this.state.selectedId;
    const hov = this.state.hoveredId;

    this.el.ledgerEl.querySelectorAll('.ledger-chip').forEach((el) => {
      el.classList.toggle('is-selected', el.dataset.id === sel);
      el.classList.toggle('is-hovered', el.dataset.id === hov);
    });

    this.el.codePre.querySelectorAll('.ps-block').forEach((el) => {
      const isSel = el.dataset.id === sel;
      el.classList.toggle('is-selected', isSel);
      el.classList.toggle('is-hovered', el.dataset.id === hov);
      if (scrollToSelected && isSel) {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
  }

  _syncAll() {
    this._syncControls();
    this._renderPostScript(false);
    this._updateEmptyState();
    this.engine.setState(this.state);
  }

  _saveDraft() {
    try {
      const payload = {
        presetKey: this.state.presetKey,
        curveMode: this.state.curveMode,
        sampleStep: this.state.sampleStep,
        snapEnabled: this.state.snapEnabled,
        format: this.state.format,
        integerOutput: this.state.integerOutput,
        includeComments: this.state.includeComments,
        lineCap: this.state.lineCap,
        hintDismissed: this.state.hintDismissed,
        items: this.state.items,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  _loadDraft() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.presetKey && PAPER_PRESETS[saved.presetKey]) {
        this.state.presetKey = saved.presetKey;
        this.state.widthPt = PAPER_PRESETS[saved.presetKey].widthPt;
        this.state.heightPt = PAPER_PRESETS[saved.presetKey].heightPt;
      }
      if (saved.curveMode === 'curveto' || saved.curveMode === 'lineto') {
        this.state.curveMode = saved.curveMode;
      }
      if (typeof saved.sampleStep === 'number') {
        this.state.sampleStep = Math.max(0, Math.min(40, Math.round(saved.sampleStep)));
      } else if (typeof saved.simplifyTolerance === 'number') {
        this.state.sampleStep = Math.max(0, Math.min(40, Math.round(saved.simplifyTolerance)));
      }
      if (typeof saved.snapEnabled === 'boolean') {
        this.state.snapEnabled = saved.snapEnabled;
      }
      if (saved.format === 'ps' || saved.format === 'eps') {
        this.state.format = saved.format;
      }
      if (typeof saved.integerOutput === 'boolean') {
        this.state.integerOutput = saved.integerOutput;
      }
      if (typeof saved.includeComments === 'boolean') {
        this.state.includeComments = saved.includeComments;
      }
      if ([0, 1, 2].includes(saved.lineCap)) {
        this.state.lineCap = saved.lineCap;
        this.state.lineJoin = saved.lineCap;
      }
      if (typeof saved.hintDismissed === 'boolean') {
        this.state.hintDismissed = saved.hintDismissed;
      }
      if (Array.isArray(saved.items)) {
        this.state.items = saved.items;
      }
    } catch {
      // Start fresh on invalid saved data
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__p2ps = new P2PSApp();
});
