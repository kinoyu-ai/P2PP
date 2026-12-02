/**
 * P2PS application controller — state management, history (Undo/Redo),
 * magnetic point snapping, continuous polylines, live freehand sampling control,
 * syntax-tinted PostScript output, keyboard shortcuts, and file export.
 */

import { PlateCanvasEngine } from './canvas-engine.js';
import { compilePostScript } from './postscript.js';
import { interpretPostScript } from './ps-interpreter.js';
import { SAMPLE_PLATES } from './samples.js';
import { PS_CODE_SAMPLES } from './ps-samples.js';
import { PS_FONTS, getFontSpec } from './fonts.js';
import {
  buildSnapshotFromState,
  captureCanvasThumbnail,
  saveActiveSnapshot,
  loadActiveSnapshot,
  listSavedProjects,
  upsertSavedProject,
  deleteSavedProject,
  serializeProjectFile,
  parseProjectFile,
  formatTimeShort,
  formatDateTimeCompact,
  defaultProjectTitle,
} from './storage.js';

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
  'arcn',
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
  'findfont',
  'scalefont',
  'setfont',
  'show',
  'dup',
  'stringwidth',
  'pop',
  'div',
  'neg',
  'rmoveto',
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
  const tokenRegex = /\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f]+>|\/[^\s]+|\s+|\S+/g;
  const tokens = rest.match(tokenRegex) || [];
  const rendered = tokens
    .map((tok) => {
      if (!tok || /^\s+$/.test(tok)) return tok;
      if ((tok.startsWith('(') && tok.endsWith(')')) || (tok.startsWith('<') && tok.endsWith('>'))) {
        return `<span class="tok-str">${escapeHtml(tok)}</span>`;
      }
      if (tok.startsWith('/') && tok.length > 1) {
        return `<span class="tok-dsc">${escapeHtml(tok)}</span>`;
      }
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
      mode: 'paint',        // 'paint' | 'preview'
      presetKey: 'plate43',
      widthPt: 640,
      heightPt: 480,
      tool: 'pen', // 'pen' | 'line' | 'polyline' | 'arc' | 'rect' | 'ellipse' | 'text' | 'eraser'
      strokeColor: '#1b2a3d',
      strokeEnabled: true,
      fillEnabled: false,
      lineWidth: 2.5,
      lineCap: 1,
      lineJoin: 1,
      fontFamily: 'Helvetica',
      fontSize: 24,
      textAlign: 'left',    // 'left' | 'center' | 'right'
      curveMode: 'curveto', // 'curveto' | 'lineto'
      sampleStep: 2,        // 0..40 pt freehand sampling interval
      showSampleNodes: false,
      snapEnabled: true,
      orthoSnapEnabled: true,
      format: 'ps',         // 'ps' | 'eps'
      integerOutput: false,
      includeComments: true,
      showGrid: true,
      showBBox: false,
      items: [],
      selectedId: null,
      hoveredId: null,
      editingItemId: null,
      lastCompile: null,
      psEditorText: '',
      previewResult: null,
      hintDismissed: false,
      mobileTab: 'canvas',  // 'canvas' | 'code'
      projectId: null,
      projectTitle: '',
      lastSavedAt: null,
      saveStatus: 'idle',   // 'idle' | 'saving' | 'saved' | 'error'
      savedProjects: [],
    };

    this.undoStack = [];
    this.redoStack = [];
    this.draftItem = null;
    this.activeTextAnchor = null; // { psPt, canvasPt, scale }
    this.editingTextId = null;
    this.lastValidPreviewResult = null;
    this.previewTimer = null;
    this.autoSaveTimer = null;
    this.saveBadgeTimer = null;
    this.clearConfirmTimer = null;
    this.clearConfirmArmed = false;
    this.toastTimer = null;
    this.projectDrawerOpen = false;

    this._queryDom();
    this._populateFonts();
    this._populatePsSamples();
    const restored = this._loadDraft();
    this.state.savedProjects = listSavedProjects();
    if (this.state.projectId && !this.state.savedProjects.some((p) => p.id === this.state.projectId)) {
      this.state.projectId = null;
    }
    this._initEngine();
    this._bindUi();
    this._bindKeyboard();
    this._bindLifecycleSave();
    if (this.el.psCodeEditor && this.state.psEditorText) {
      this.el.psCodeEditor.value = this.state.psEditorText;
    }
    this._syncAll();
    if (this.state.mode === 'preview') {
      this._runPostScriptPreview(true);
    }
    this._syncProjectUi();

    if (restored?.hasWork) {
      const msg = this.state.projectTitle
        ? `「${this.state.projectTitle}」の進捗を復元しました`
        : this.state.mode === 'preview'
          ? '前回の PostScript コードを復元しました'
          : `前回の進捗を復元しました（パス ${this.state.items.length} 件）`;
      this._showToast(msg);
    }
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
      emptyPsPreviewBtn: $('emptyPsPreviewBtn'),
      emptyCloseBtn: $('emptyCloseBtn'),
      emptyDismissBtn: $('emptyDismissBtn'),

      // Header controls
      paperSelect: $('paperPreset'),
      sampleSelect: $('sampleSelect'),
      undoBtn: $('undoBtn'),
      redoBtn: $('redoBtn'),
      projectsBtn: $('projectsBtn'),
      projectsCountBadge: $('projectsCountBadge'),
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

      // Parameter strip
      strokeWidthItem: $('strokeWidthItem'),
      paramDividerLeft: $('paramDividerLeft'),
      paramDividerRight: $('paramDividerRight'),
      lineCapItem: $('lineCapItem'),
      widthSlider: $('lineWidthSlider'),
      widthLabel: $('lineWidthLabel'),
      widthReadout: $('lineWidthReadout'),
      penSamplingGroup: $('penSamplingGroup'),
      curveBtns: Array.from(document.querySelectorAll('[data-curve]')),
      sampleSlider: $('sampleSlider'),
      sampleReadout: $('sampleReadout'),
      sampleCountBadge: $('sampleCountBadge'),
      capSelect: $('lineCapSelect'),
      textControlsGroup: $('textControlsGroup'),
      fontFamilySelect: $('fontFamilySelect'),
      fontSizeSlider: $('fontSizeSlider'),
      fontSizeReadout: $('fontSizeReadout'),
      textAlignBtns: Array.from(document.querySelectorAll('[data-text-align]')),
      previewBannerGroup: $('previewBannerGroup'),
      previewPageMeta: $('previewPageMeta'),
      exitPreviewBtn: $('exitPreviewBtn'),
      snapToggle: $('snapToggle'),
      orthoToggle: $('orthoToggle'),
      gridToggle: $('gridToggle'),
      bboxToggle: $('bboxToggle'),

      // Inline text composer
      textComposer: $('textComposer'),
      textComposerInput: $('textComposerInput'),
      textCommitBtn: $('textCommitBtn'),
      textCancelBtn: $('textCancelBtn'),

      // Floating polyline bar
      polylineBar: $('polylineBar'),
      polylineCount: $('polylineCount'),
      polyCommitBtn: $('polyCommitBtn'),
      polyCloseBtn: $('polyCloseBtn'),
      polyUndoBtn: $('polyUndoBtn'),
      polyCancelBtn: $('polyCancelBtn'),

      // Floating arc bar
      arcBar: $('arcBar'),
      arcStepHint: $('arcStepHint'),
      arcCancelBtn: $('arcCancelBtn'),

      // Inspector & Code-to-Preview Editor
      modeBtns: Array.from(document.querySelectorAll('[data-app-mode]')),
      paintModeControls: $('paintModeControls'),
      previewModeControls: $('previewModeControls'),
      psSampleSelect: $('psSampleSelect'),
      psImportBtn: $('psImportBtn'),
      psFileInput: $('psFileInput'),
      formatBtns: Array.from(document.querySelectorAll('[data-format]')),
      integerToggle: $('integerToggle'),
      commentsToggle: $('commentsToggle'),
      ledgerEl: $('plateLedger'),
      psPreviewBar: $('psPreviewBar'),
      psRunDot: $('psRunDot'),
      psRunSummary: $('psRunSummary'),
      psPullCanvasBtn: $('psPullCanvasBtn'),
      codeScroll: $('codeScroll'),
      codePre: $('psCodeOutput'),
      psEditorWrap: $('psEditorWrap'),
      psLineNumbers: $('psLineNumbers'),
      psCodeEditor: $('psCodeEditor'),

      // Status bar
      statusCursor: $('statusCursor'),
      statusSnap: $('statusSnap'),
      statusAutosave: $('statusAutosave'),
      statusAutosaveText: $('statusAutosaveText'),
      statusBbox: $('statusBbox'),
      statusStats: $('statusStats'),
      statusToast: $('statusToast'),

      // Project save & autosave drawer
      projectModal: $('projectModal'),
      projectBackdrop: $('projectBackdrop'),
      projectDrawer: $('projectDrawer'),
      projectCloseBtn: $('projectCloseBtn'),
      drawerAutosaveBadge: $('drawerAutosaveBadge'),
      drawerAutosaveText: $('drawerAutosaveText'),
      projectLinkStatus: $('projectLinkStatus'),
      projectTitleInput: $('projectTitleInput'),
      projectSaveBtn: $('projectSaveBtn'),
      projectSaveAsBtn: $('projectSaveAsBtn'),
      projectNewBtn: $('projectNewBtn'),
      projectExportFileBtn: $('projectExportFileBtn'),
      projectImportFileBtn: $('projectImportFileBtn'),
      projectFileInput: $('projectFileInput'),
      projectListCount: $('projectListCount'),
      projectList: $('projectList'),

      // Mobile view switch
      mobileTabBtns: Array.from(document.querySelectorAll('[data-mobile-tab]')),
      mobileTabCanvasLabel: $('mobileTabCanvasLabel'),
      mobileTabCodeLabel: $('mobileTabCodeLabel'),
      mobileCodeBadge: $('mobileCodeBadge'),
    };
  }

  _populateFonts() {
    if (!this.el.fontFamilySelect) return;
    this.el.fontFamilySelect.innerHTML = '';
    for (const font of PS_FONTS) {
      const opt = document.createElement('option');
      opt.value = font.id;
      opt.textContent = font.label;
      this.el.fontFamilySelect.appendChild(opt);
    }
  }

  _populatePsSamples() {
    if (!this.el.psSampleSelect) return;
    this.el.psSampleSelect.innerHTML = '<option value="">コード例…</option>';
    for (const sample of PS_CODE_SAMPLES) {
      const opt = document.createElement('option');
      opt.value = sample.id;
      opt.textContent = sample.name;
      this.el.psSampleSelect.appendChild(opt);
    }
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
        onCursorMove: (pt, snap, axisSnap) => this._updateCursorReadout(pt, snap, axisSnap),
        onPolylineStateChange: (poly) => this._syncPolylineBar(poly),
        onArcStateChange: (arc) => this._syncArcBar(arc),
        onSelectItem: (id) => {
          if (this.activeTextAnchor) {
            this._commitTextComposer();
          }
          this.state.selectedId = id;
          this._syncHighlightClasses(true);
        },
        onTextHover: (id) => {
          if (this.state.hoveredId !== id) {
            this.state.hoveredId = id;
            this._syncHighlightClasses(false);
          }
        },
        onTextMoveStart: () => {
          this._clearToast();
          this._pushUndo();
        },
        onTextMoveLive: () => {
          this._renderPostScript(false);
          this._syncHighlightClasses(false);
        },
        onTextMoveEnd: () => {
          this._syncAll();
          this._saveDraft({ captureThumb: true });
        },
        onTextEdit: (item) => this._openTextEditor(item),
        onTextPlace: (psPt, canvasPt, scale) => this._openTextComposer(psPt, canvasPt, scale),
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
          this._syncAll();
          this._saveDraft({ captureThumb: true });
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
          this._syncAll();
          this._saveDraft({ captureThumb: true });
        },
      },
    });
  }

  _finalizeActivePolylineIfAny() {
    if (this.activeTextAnchor) {
      this._commitTextComposer();
    }
    if (this.engine?.hasActiveArc()) {
      this.engine.cancelArc();
    }
    if (!this.engine || !this.engine.hasActivePolyline()) return;
    if (this.engine.getActivePolylineCount() >= 2) {
      this.engine.commitPolyline(false);
    } else {
      this.engine.cancelPolyline();
    }
  }

  _openTextComposer(psPt, canvasPt, scale) {
    if (this.activeTextAnchor) {
      this._commitTextComposer();
    }
    this.editingTextId = null;
    this.state.editingItemId = null;
    this.activeTextAnchor = { psPt: { ...psPt }, canvasPt: { ...canvasPt }, scale };
    const box = this.el.textComposer;
    const input = this.el.textComposerInput;
    if (!box || !input) return;

    input.value = '';
    if (this.el.textCommitBtn) this.el.textCommitBtn.textContent = '配置';
    box.classList.remove('is-hidden');
    this._styleTextComposer();
    this._positionTextComposer();
    requestAnimationFrame(() => input.focus());
  }

  _openTextEditor(item) {
    if (!item || item.type !== 'text') return;
    if (this.activeTextAnchor) {
      this._commitTextComposer();
    }
    this.editingTextId = item.id;
    this.state.editingItemId = item.id;
    this.state.selectedId = item.id;
    this.state.fontFamily = item.fontFamily || this.state.fontFamily;
    this.state.fontSize = item.fontSize || this.state.fontSize;
    this.state.textAlign = item.align || 'left';
    this.state.strokeColor = item.color || this.state.strokeColor;
    this._syncControls();

    const psPt = { x: item.x, y: item.y };
    const canvasPt = this.engine.psToCanvas(psPt);
    this.activeTextAnchor = { psPt, canvasPt, scale: this.engine.scale };

    const box = this.el.textComposer;
    const input = this.el.textComposerInput;
    if (!box || !input) return;

    input.value = item.text || '';
    if (this.el.textCommitBtn) this.el.textCommitBtn.textContent = '更新';
    box.classList.remove('is-hidden');
    this._styleTextComposer();
    this._positionTextComposer();
    this.engine.setState(this.state);
    this._updateTextDraft();
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }

  _styleTextComposer() {
    if (!this.activeTextAnchor || !this.el.textComposerInput) return;
    const spec = getFontSpec(this.state.fontFamily);
    const input = this.el.textComposerInput;
    const scale = this.engine?.scale || this.activeTextAnchor.scale || 1;
    const fsPx = Math.max(10, Math.round(this.state.fontSize * scale));

    input.style.fontFamily = spec.cssFamily;
    input.style.fontWeight = spec.weight;
    input.style.fontStyle = spec.style;
    input.style.fontSize = `${fsPx}px`;
    input.style.color = this.state.strokeColor;
    input.style.textAlign = this.state.textAlign;

    // Auto-size textarea cleanly to its lines
    const lines = (input.value || ' ').split('\n');
    input.rows = Math.max(1, Math.min(8, lines.length));
    const maxCols = Math.max(10, ...lines.map((l) => l.length + 2));
    input.style.width = `${Math.min(this.engine.cssWidth - 16, Math.max(150, maxCols * fsPx * 0.72))}px`;
  }

  _positionTextComposer() {
    if (!this.activeTextAnchor || !this.el.textComposer) return;
    const box = this.el.textComposer;
    const scale = this.engine?.scale || this.activeTextAnchor.scale || 1;
    const cPt = this.engine.psToCanvas(this.activeTextAnchor.psPt);
    const fsPx = Math.max(10, this.state.fontSize * scale);

    const estW = parseFloat(this.el.textComposerInput.style.width) || 160;
    let left = cPt.x;
    if (this.state.textAlign === 'center') left = cPt.x - estW / 2;
    else if (this.state.textAlign === 'right') left = cPt.x - estW;

    const top = cPt.y - fsPx * 0.92;
    const clampedLeft = Math.max(4, Math.min(Math.max(4, this.engine.cssWidth - estW - 6), left));
    const clampedTop = Math.max(4, Math.min(Math.max(4, this.engine.cssHeight - 68), top));

    box.style.left = `${Math.round(clampedLeft)}px`;
    box.style.top = `${Math.round(clampedTop)}px`;
  }

  _updateTextDraft() {
    if (!this.activeTextAnchor || !this.el.textComposerInput) return;
    this._styleTextComposer();
    this._positionTextComposer();
    const val = this.el.textComposerInput.value;
    if (val.trim()) {
      this.draftItem = {
        id: this.editingTextId || 'draft-text',
        type: 'text',
        x: this.activeTextAnchor.psPt.x,
        y: this.activeTextAnchor.psPt.y,
        text: val,
        fontFamily: this.state.fontFamily,
        fontSize: this.state.fontSize,
        align: this.state.textAlign,
        color: this.state.strokeColor,
        strokeEnabled: false,
        fillEnabled: false,
      };
    } else {
      this.draftItem = null;
    }
    this._renderPostScript(true);
    this._updateEmptyState();
  }

  _commitTextComposer() {
    if (!this.activeTextAnchor || !this.el.textComposerInput) return;
    const val = this.el.textComposerInput.value;
    const anchor = this.activeTextAnchor;
    const editId = this.editingTextId;
    this.activeTextAnchor = null;
    this.editingTextId = null;
    this.state.editingItemId = null;
    this.draftItem = null;
    this.el.textComposer.classList.add('is-hidden');
    this.el.textComposerInput.value = '';

    if (editId) {
      const existing = this.state.items.find((it) => it.id === editId);
      if (existing) {
        if (val.trim()) {
          const changed =
            existing.text !== val ||
            existing.fontFamily !== this.state.fontFamily ||
            existing.fontSize !== this.state.fontSize ||
            existing.align !== this.state.textAlign ||
            existing.color !== this.state.strokeColor;
          if (changed) {
            this._clearToast();
            this._pushUndo();
            existing.text = val;
            existing.fontFamily = this.state.fontFamily;
            existing.fontSize = this.state.fontSize;
            existing.align = this.state.textAlign;
            existing.color = this.state.strokeColor;
            this.state.selectedId = existing.id;
            this._syncAll();
            this._saveDraft({ captureThumb: true });
            return;
          }
          this._syncAll();
        } else {
          this.deleteItemById(editId);
        }
        return;
      }
      this._syncAll();
      return;
    }

    if (val.trim()) {
      const item = {
        id: `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'text',
        x: anchor.psPt.x,
        y: anchor.psPt.y,
        text: val,
        fontFamily: this.state.fontFamily,
        fontSize: this.state.fontSize,
        align: this.state.textAlign,
        color: this.state.strokeColor,
        strokeEnabled: false,
        fillEnabled: false,
      };
      this._clearToast();
      this._pushUndo();
      this.state.items.push(item);
      this.state.selectedId = item.id;
      this.state.hintDismissed = true;
      this._syncAll();
      this._saveDraft({ captureThumb: true });
    } else {
      this._syncAll();
    }
  }

  _cancelTextComposer() {
    if (!this.activeTextAnchor) return;
    this.activeTextAnchor = null;
    this.editingTextId = null;
    this.state.editingItemId = null;
    this.draftItem = null;
    this.el.textComposer?.classList.add('is-hidden');
    if (this.el.textComposerInput) this.el.textComposerInput.value = '';
    this._syncAll();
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

  _syncArcBar(arc) {
    if (!this.el.arcBar) return;
    const visible = Boolean(arc);
    this.el.arcBar.classList.toggle('is-hidden', !visible);
    if (!visible) return;
    if (this.el.arcStepHint) {
      this.el.arcStepHint.textContent =
        arc.step === 1
          ? '円弧: 終点をクリック（またはドラッグ）'
          : '円弧: 膨らみ位置をクリックして確定';
    }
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
    if (this.engine?.hasActiveArc()) {
      this.engine.cancelArc();
      return;
    }
    if (this.undoStack.length === 0) return;
    this._clearToast();
    this.engine?.clearSnap();
    this.redoStack.push(cloneItems(this.state.items));
    this.state.items = this.undoStack.pop();
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this._syncAll();
    this._saveDraft({ captureThumb: true });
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
    this._syncAll();
    this._saveDraft({ captureThumb: true });
  }

  deleteItemById(id) {
    const idx = this.state.items.findIndex((item) => item.id === id);
    if (idx === -1) return;
    this._clearToast();
    this._pushUndo();
    this.state.items.splice(idx, 1);
    if (this.state.selectedId === id) this.state.selectedId = null;
    if (this.state.hoveredId === id) this.state.hoveredId = null;
    this._syncAll();
    this._saveDraft({ captureThumb: true });
  }

  clearAll() {
    this._cancelTextComposer();
    this.engine?.cancelPolyline();
    this.engine?.cancelArc();
    this.engine?.clearSnap();
    if (this.state.items.length === 0) return;
    this._pushUndo();
    this.state.items = [];
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this.state.hintDismissed = true;
    this._disarmClear();
    this._syncAll();
    this._saveDraft({ captureThumb: true });
    this._showToast('プレートを消去しました（元に戻すで復元可）');
  }

  loadSample(sampleId) {
    if (this.state.mode === 'preview') {
      this.state.mode = 'paint';
    }
    this._cancelTextComposer();
    this.engine?.cancelPolyline();
    this.engine?.cancelArc();
    this.engine?.clearSnap();
    const sample = SAMPLE_PLATES.find((s) => s.id === sampleId) || SAMPLE_PLATES[0];
    if (!sample) return;
    this._pushUndo();
    this.state.items = sample.build(this.state.widthPt, this.state.heightPt);
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this.state.hintDismissed = true;
    this._syncAll();
    this._saveDraft({ captureThumb: true });
    this._showToast(`サンプル「${sample.name}」を読み込みました`);
  }

  _setMode(nextMode, { loadDefaultSample = false } = {}) {
    if (nextMode !== 'paint' && nextMode !== 'preview') return;
    if (nextMode === 'preview') {
      this._finalizeActivePolylineIfAny();
      this.engine?.clearSnap();
      this.state.mode = 'preview';
      this.state.hintDismissed = true;

      if (loadDefaultSample || !this.state.psEditorText.trim()) {
        if (!loadDefaultSample && this.state.items.length > 0 && this.state.lastCompile?.plainText) {
          this.state.psEditorText = this.state.lastCompile.plainText;
        } else {
          this.state.psEditorText = PS_CODE_SAMPLES[0].code;
        }
        this.lastValidPreviewResult = null;
      }

      if (this.el.psCodeEditor) {
        this.el.psCodeEditor.value = this.state.psEditorText;
      }
      this._saveDraft();
      this._syncControls();
      this._updateEmptyState();
      this._runPostScriptPreview(true);
      requestAnimationFrame(() => this.engine.resize());
      return;
    }

    this.state.mode = 'paint';
    this._saveDraft();
    this._syncAll();
    requestAnimationFrame(() => this.engine.resize());
  }

  _runPostScriptPreview(immediate = false) {
    clearTimeout(this.previewTimer);
    if (!immediate) {
      this.previewTimer = setTimeout(() => this._runPostScriptPreview(true), 55);
      return;
    }

    const code = this.state.psEditorText || '';
    const res = interpretPostScript(code, {
      widthPt: this.state.widthPt,
      heightPt: this.state.heightPt,
    });

    if (res.ok) {
      this.lastValidPreviewResult = res;
      this.state.previewResult = res;
    } else if (!code.trim()) {
      this.lastValidPreviewResult = null;
      this.state.previewResult = res;
    } else if (res.commands.length === 0 && this.lastValidPreviewResult) {
      // Keep last valid visual preview on canvas while displaying inline error mid-typing
      this.state.previewResult = {
        ...this.lastValidPreviewResult,
        ok: false,
        error: res.error,
        stats: res.stats,
      };
    } else {
      this.state.previewResult = res;
    }

    this._syncPreviewDiagnostics(res);
    this._syncEditorLineNumbers(res.error?.line || null);
    this.engine.setState(this.state);
    this._saveDraft({ captureThumb: true });
  }

  _syncPreviewDiagnostics(res) {
    if (!res) return;
    const isErr = !res.ok && Boolean(res.error);
    this.el.psPreviewBar?.classList.toggle('is-error', isErr);
    if (this.el.psRunDot) {
      this.el.psRunDot.classList.toggle('is-ok', !isErr);
      this.el.psRunDot.classList.toggle('is-error', isErr);
    }
    if (this.el.psRunSummary) {
      if (isErr) {
        const prefix = res.error.line ? `行 ${res.error.line}: ` : '';
        this.el.psRunSummary.textContent = `${prefix}${res.error.message}`;
        this.el.psRunSummary.title = this.el.psRunSummary.textContent;
      } else {
        const ms = res.stats.elapsedMs < 10 ? res.stats.elapsedMs.toFixed(1) : Math.round(res.stats.elapsedMs);
        this.el.psRunSummary.textContent =
          `実行 OK · 描画 ${res.stats.paintCount} · スタック ${res.stats.stackDepth} · ${ms} ms`;
        this.el.psRunSummary.title = this.el.psRunSummary.textContent;
      }
    }

    const pg = this.state.previewResult?.page || res.page;
    if (this.el.previewPageMeta && pg) {
      const originNote =
        pg.originX !== 0 || pg.originY !== 0 ? ` (${pg.originX}, ${pg.originY})` : '';
      this.el.previewPageMeta.textContent =
        `${Math.round(pg.widthPt)}×${Math.round(pg.heightPt)} pt${originNote}`;
    }

    const bb = this.state.previewResult?.bbox || res.bbox;
    if (this.el.statusBbox && bb) {
      this.el.statusBbox.textContent = `BBox ${bb.llx} ${bb.lly} ${bb.urx} ${bb.ury}`;
    }
    if (this.el.statusStats) {
      const paintN = this.state.previewResult?.stats?.paintCount ?? res.stats.paintCount;
      this.el.statusStats.innerHTML =
        `描画 ${paintN} <span class="hide-mobile">· ステップ ${res.stats.stepCount} </span>· ${res.stats.byteSize} B<span class="hide-mobile"> · PS Preview</span>`;
    }
    if (this.el.mobileCodeBadge && this.state.mode === 'preview') {
      this.el.mobileCodeBadge.textContent = String(
        this.state.previewResult?.stats?.paintCount ?? res.stats.paintCount
      );
    }
  }

  _syncEditorLineNumbers(errorLine = null) {
    if (!this.el.psLineNumbers) return;
    const text = this.state.psEditorText || '';
    const lineCount = Math.max(1, text.split('\n').length);
    let html = '';
    for (let i = 1; i <= lineCount; i++) {
      if (errorLine === i) {
        html += `<span class="ps-gutter-line is-error">${i}</span>`;
      } else {
        html += `<span class="ps-gutter-line">${i}</span>`;
      }
    }
    this.el.psLineNumbers.innerHTML = html;
    if (this.el.psCodeEditor) {
      this.el.psLineNumbers.scrollTop = this.el.psCodeEditor.scrollTop;
    }
  }

  _loadPsSample(sampleId) {
    const sample = PS_CODE_SAMPLES.find((s) => s.id === sampleId);
    if (!sample) return;
    this.state.psEditorText = sample.code;
    this.lastValidPreviewResult = null;
    if (this.el.psCodeEditor) {
      this.el.psCodeEditor.value = sample.code;
      this.el.psCodeEditor.scrollTop = 0;
    }
    this._runPostScriptPreview(true);
    this._showToast(`PS サンプル「${sample.name}」を読み込みました`);
  }

  _pullCanvasIntoEditor() {
    if (this.state.items.length === 0) {
      this._showToast('キャンバスに描画がありません');
      return;
    }
    const compiled = compilePostScript(this.state.items, {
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
    this.state.psEditorText = compiled.plainText;
    this.lastValidPreviewResult = null;
    if (this.el.psCodeEditor) {
      this.el.psCodeEditor.value = compiled.plainText;
      this.el.psCodeEditor.scrollTop = 0;
    }
    this._runPostScriptPreview(true);
    this._showToast('現在の描画コードをエディタへ取り込みました');
  }

  async _importPsFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      this.state.psEditorText = text;
      this.lastValidPreviewResult = null;
      if (this.el.psCodeEditor) {
        this.el.psCodeEditor.value = text;
        this.el.psCodeEditor.scrollTop = 0;
      }
      if (this.state.mode !== 'preview') {
        this._setMode('preview');
      } else {
        this._runPostScriptPreview(true);
      }
      this._showToast(`「${file.name}」を読み込みました`);
    } catch {
      this._showToast('ファイルの読み込みに失敗しました');
    }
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
    const textToCopy =
      this.state.mode === 'preview'
        ? this.state.psEditorText || ''
        : this.state.lastCompile?.plainText || '';
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      this._showToast('PostScript コードをコピーしました');
      this._flashButtonText(this.el.copyBtn, 'コピー済み');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = textToCopy;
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
    let plainText;
    let byteSize;
    let prefix = 'p2ps-plate';
    if (this.state.mode === 'preview') {
      plainText = this.state.psEditorText || '';
      byteSize = new TextEncoder().encode(plainText).length;
      prefix = 'p2ps-preview';
    } else {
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
      plainText = compiled.plainText;
      byteSize = compiled.stats.byteSize;
    }

    const blob = new Blob([plainText], { type: 'application/postscript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.href = url;
    a.download = `${prefix}-${stamp}.${format}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    this._showToast(`.${format} ファイルを書き出しました（${byteSize} B）`);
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
      if (this.state.mode === 'preview') {
        this._runPostScriptPreview(true);
      } else {
        this._syncAll();
        this._saveDraft({ captureThumb: true });
      }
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
    this.el.emptyPsPreviewBtn?.addEventListener('click', () => {
      this._setMode('preview', { loadDefaultSample: true });
    });
    this.el.emptyCloseBtn?.addEventListener('click', () => this._dismissEmptyHint());
    this.el.emptyDismissBtn?.addEventListener('click', () => this._dismissEmptyHint());

    // Bidirectional mode switch (Paint -> PS vs PS -> Preview)
    this.el.modeBtns.forEach((btn) => {
      btn.addEventListener('click', () => this._setMode(btn.dataset.appMode));
    });
    this.el.exitPreviewBtn?.addEventListener('click', () => this._setMode('paint'));

    // Preview editor controls
    this.el.psSampleSelect?.addEventListener('change', (e) => {
      const val = e.target.value;
      if (!val) return;
      this._loadPsSample(val);
      e.target.value = '';
    });
    this.el.psPullCanvasBtn?.addEventListener('click', () => this._pullCanvasIntoEditor());
    this.el.psImportBtn?.addEventListener('click', () => this.el.psFileInput?.click());
    this.el.psFileInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this._importPsFile(file);
      e.target.value = '';
    });

    this.el.psCodeEditor?.addEventListener('input', () => {
      this.state.psEditorText = this.el.psCodeEditor.value;
      this._syncEditorLineNumbers(null);
      this._runPostScriptPreview(false);
      this._scheduleAutoSave(260);
    });
    this.el.psCodeEditor?.addEventListener('scroll', () => {
      if (this.el.psLineNumbers) {
        this.el.psLineNumbers.scrollTop = this.el.psCodeEditor.scrollTop;
      }
    });
    this.el.psCodeEditor?.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const ta = this.el.psCodeEditor;
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = `${ta.value.slice(0, start)}  ${ta.value.slice(end)}`;
        ta.selectionStart = ta.selectionEnd = start + 2;
        this.state.psEditorText = ta.value;
        this._syncEditorLineNumbers(null);
        this._runPostScriptPreview(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        this._runPostScriptPreview(true);
      }
    });

    // Drag & drop .ps / .eps files directly into the code editor
    this.el.psEditorWrap?.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.el.psEditorWrap.classList.add('is-dragover');
    });
    this.el.psEditorWrap?.addEventListener('dragleave', () => {
      this.el.psEditorWrap.classList.remove('is-dragover');
    });
    this.el.psEditorWrap?.addEventListener('drop', (e) => {
      e.preventDefault();
      this.el.psEditorWrap.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) this._importPsFile(file);
    });

    // Header actions
    this.el.undoBtn.addEventListener('click', () => this.undo());
    this.el.redoBtn.addEventListener('click', () => this.redo());
    this.el.projectsBtn?.addEventListener('click', () => this._openProjectDrawer());
    this.el.statusAutosave?.addEventListener('click', () => this._openProjectDrawer());
    this.el.clearBtn.addEventListener('click', () => this._armOrExecuteClear());
    this.el.copyBtn.addEventListener('click', () => this._copyCode());
    this.el.downloadPsBtn.addEventListener('click', () => this._downloadFile('ps'));
    this.el.downloadEpsBtn.addEventListener('click', () => this._downloadFile('eps'));

    // Project save / load / backup drawer controls
    this.el.projectCloseBtn?.addEventListener('click', () => this._closeProjectDrawer());
    this.el.projectBackdrop?.addEventListener('click', () => this._closeProjectDrawer());
    this.el.projectSaveBtn?.addEventListener('click', () => this._saveCurrentAsProject({ saveAs: false }));
    this.el.projectSaveAsBtn?.addEventListener('click', () => this._saveCurrentAsProject({ saveAs: true }));
    this.el.projectNewBtn?.addEventListener('click', () => this._startNewPlate());
    this.el.projectExportFileBtn?.addEventListener('click', () => this._exportProjectFile());
    this.el.projectImportFileBtn?.addEventListener('click', () => this.el.projectFileInput?.click());
    this.el.projectFileInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this._importProjectFile(file);
      e.target.value = '';
    });
    this.el.projectTitleInput?.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        this._saveCurrentAsProject({ saveAs: false });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this._closeProjectDrawer();
      }
    });
    this.el.projectDrawer?.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.el.projectDrawer.classList.add('is-dragover');
    });
    this.el.projectDrawer?.addEventListener('dragleave', () => {
      this.el.projectDrawer.classList.remove('is-dragover');
    });
    this.el.projectDrawer?.addEventListener('drop', (e) => {
      e.preventDefault();
      this.el.projectDrawer.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) this._importProjectFile(file);
    });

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
        if (this.activeTextAnchor) this._updateTextDraft();
        this.engine.setState(this.state);
        this._saveDraft();
      });
    });

    this.el.customStrokeColor.addEventListener('input', (e) => {
      this.state.strokeColor = e.target.value;
      if (this.state.tool === 'eraser') {
        this.state.tool = 'pen';
      }
      this._syncControls();
      if (this.activeTextAnchor) this._updateTextDraft();
      this.engine.setState(this.state);
      this._scheduleAutoSave(220);
    });

    this.el.fillToggleBtn.addEventListener('click', () => {
      this.state.fillEnabled = !this.state.fillEnabled;
      this._syncControls();
      this.engine.setState(this.state);
      this._saveDraft();
    });

    // Stroke width slider
    this.el.widthSlider.addEventListener('input', (e) => {
      this.state.lineWidth = parseFloat(e.target.value);
      this._syncControls();
      this.engine.setState(this.state);
      this._scheduleAutoSave(220);
    });
    this.el.widthSlider.addEventListener('change', () => this._saveDraft());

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

    // Text tool controls (font family, size, align)
    this.el.fontFamilySelect?.addEventListener('change', (e) => {
      this.state.fontFamily = e.target.value;
      this._saveDraft();
      this._syncControls();
      if (this.activeTextAnchor) this._updateTextDraft();
    });

    this.el.fontSizeSlider?.addEventListener('input', (e) => {
      this.state.fontSize = parseInt(e.target.value, 10);
      this._syncControls();
      if (this.activeTextAnchor) this._updateTextDraft();
    });
    this.el.fontSizeSlider?.addEventListener('change', () => this._saveDraft());

    this.el.textAlignBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.textAlign = btn.dataset.textAlign;
        this._saveDraft();
        this._syncControls();
        if (this.activeTextAnchor) this._updateTextDraft();
      });
    });

    // Inline on-canvas text composer events (Japanese IME-safe Enter commit)
    this.el.textComposerInput?.addEventListener('input', () => this._updateTextDraft());
    this.el.textComposerInput?.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this._commitTextComposer();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this._cancelTextComposer();
      }
    });
    this.el.textCommitBtn?.addEventListener('click', () => this._commitTextComposer());
    this.el.textCancelBtn?.addEventListener('click', () => this._cancelTextComposer());

    // Snap / Ortho / Grid / BBox toggles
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

    this.el.orthoToggle?.addEventListener('click', () => {
      this.state.orthoSnapEnabled = !this.state.orthoSnapEnabled;
      if (!this.state.orthoSnapEnabled) {
        this.engine?.clearSnap();
      }
      this._saveDraft();
      this._syncControls();
      this.engine.setState(this.state);
      this._showToast(
        this.state.orthoSnapEnabled
          ? '水平・垂直スナップ ON（ほぼ縦横を自動補正）'
          : '水平・垂直スナップ OFF'
      );
    });

    this.el.gridToggle.addEventListener('click', () => {
      this.state.showGrid = !this.state.showGrid;
      this._syncControls();
      this.engine.setState(this.state);
      this._saveDraft();
    });

    this.el.bboxToggle.addEventListener('click', () => {
      this.state.showBBox = !this.state.showBBox;
      this._syncControls();
      this.engine.setState(this.state);
      this._saveDraft();
    });

    // Floating polyline bar controls
    this.el.polyCommitBtn?.addEventListener('click', () => this.engine.commitPolyline(false));
    this.el.polyCloseBtn?.addEventListener('click', () => this.engine.commitPolyline(true));
    this.el.polyUndoBtn?.addEventListener('click', () => this.engine.undoPolylineVertex());
    this.el.polyCancelBtn?.addEventListener('click', () => this.engine.cancelPolyline());
    this.el.arcCancelBtn?.addEventListener('click', () => this.engine.cancelArc());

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
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        this._quickSaveProject();
        return;
      }

      if (e.key === 'Escape' && this.projectDrawerOpen) {
        e.preventDefault();
        this._closeProjectDrawer();
        return;
      }

      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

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
      if (
        ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key) &&
        this.state.selectedId
      ) {
        const selItem = this.state.items.find((it) => it.id === this.state.selectedId);
        if (selItem && selItem.type === 'text') {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
          const dy = key === 'arrowup' ? step : key === 'arrowdown' ? -step : 0;
          const nx = Math.max(0, Math.min(this.state.widthPt, selItem.x + dx));
          const ny = Math.max(0, Math.min(this.state.heightPt, selItem.y + dy));
          if (nx !== selItem.x || ny !== selItem.y) {
            this._clearToast();
            this._pushUndo();
            selItem.x = nx;
            selItem.y = ny;
            this._syncAll();
            this._saveDraft({ captureThumb: true });
          }
          return;
        }
      }
      if (key === 'p') this._setTool('pen');
      else if (key === 'l') this._setTool('line');
      else if (key === 'k') this._setTool('polyline');
      else if (key === 'a') this._setTool('arc');
      else if (key === 'r') this._setTool('rect');
      else if (key === 'o') this._setTool('ellipse');
      else if (key === 't') this._setTool('text');
      else if (key === 'e') this._setTool('eraser');
      else if (key === 's') {
        this.state.snapEnabled = !this.state.snapEnabled;
        this._saveDraft();
        this._syncControls();
        this.engine.setState(this.state);
      } else if (key === 'h') {
        this.state.orthoSnapEnabled = !this.state.orthoSnapEnabled;
        if (!this.state.orthoSnapEnabled) {
          this.engine?.clearSnap();
        }
        this._saveDraft();
        this._syncControls();
        this.engine.setState(this.state);
        this._showToast(
          this.state.orthoSnapEnabled
            ? '水平・垂直スナップ ON（ほぼ縦横を自動補正）'
            : '水平・垂直スナップ OFF'
        );
      } else if (key === 'g') {
        this.state.showGrid = !this.state.showGrid;
        this._syncControls();
        this.engine.setState(this.state);
        this._saveDraft();
      } else if (key === '[') {
        if (this.state.tool === 'text') {
          this.state.fontSize = Math.max(8, this.state.fontSize - 2);
        } else {
          this.state.lineWidth = Math.max(0.5, Math.round((this.state.lineWidth - 0.5) * 10) / 10);
        }
        this._syncControls();
        this.engine.setState(this.state);
        this._scheduleAutoSave(220);
      } else if (key === ']') {
        if (this.state.tool === 'text') {
          this.state.fontSize = Math.min(96, this.state.fontSize + 2);
        } else {
          this.state.lineWidth = Math.min(24, Math.round((this.state.lineWidth + 0.5) * 10) / 10);
        }
        this._syncControls();
        this.engine.setState(this.state);
        this._scheduleAutoSave(220);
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
        if (this.engine.hasActiveArc()) {
          this.engine.cancelArc();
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
    if (this.state.mode === 'preview') {
      this.state.mode = 'paint';
      this._saveDraft();
    }
    if (this.state.tool !== tool) {
      this._finalizeActivePolylineIfAny();
      this.engine?.clearSnap();
      if (this.el.canvas?.dataset.textHover) {
        this.el.canvas.dataset.textHover = '';
      }
    }
    this.state.tool = tool;
    this._syncAll();
    this._saveDraft();
    requestAnimationFrame(() => this.engine.resize());
  }

  _updateCursorReadout(pt, snap = null, axisSnap = null) {
    if (this.el.statusCursor) {
      if (!pt) {
        this.el.statusCursor.textContent = 'X — pt  Y — pt';
      } else {
        const digits = this.state.integerOutput ? 0 : 1;
        this.el.statusCursor.textContent = `X ${pt.x.toFixed(digits)} pt  Y ${pt.y.toFixed(digits)} pt`;
      }
    }
    if (this.el.statusSnap) {
      if (snap && axisSnap) {
        this.el.statusSnap.textContent = `吸着: ${snap.label} · ${axisSnap.label}`;
        this.el.statusSnap.classList.remove('is-hidden');
      } else if (snap) {
        this.el.statusSnap.textContent = `吸着: ${snap.label}`;
        this.el.statusSnap.classList.remove('is-hidden');
      } else if (axisSnap) {
        this.el.statusSnap.textContent = axisSnap.fromFreehand
          ? `補正: ${axisSnap.label}`
          : `吸着: ${axisSnap.label}`;
        this.el.statusSnap.classList.remove('is-hidden');
      } else {
        this.el.statusSnap.classList.add('is-hidden');
      }
    }
  }

  _updateEmptyState() {
    const showHint =
      this.state.mode !== 'preview' &&
      !this.state.hintDismissed &&
      this.state.items.length === 0 &&
      !this.draftItem;
    this.el.emptyHint.classList.toggle('is-hidden', !showHint);
  }

  _syncControls() {
    const isPreview = this.state.mode === 'preview';
    if (this.el.app) {
      this.el.app.dataset.mode = this.state.mode;
    }

    this.el.modeBtns.forEach((btn) => {
      const active = btn.dataset.appMode === this.state.mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    this.el.paintModeControls?.classList.toggle('is-hidden', isPreview);
    this.el.previewModeControls?.classList.toggle('is-hidden', !isPreview);
    this.el.ledgerEl?.classList.toggle('is-hidden', isPreview);
    this.el.psPreviewBar?.classList.toggle('is-hidden', !isPreview);
    this.el.codeScroll?.classList.toggle('is-hidden', isPreview);
    this.el.psEditorWrap?.classList.toggle('is-hidden', !isPreview);

    if (this.el.mobileTabCanvasLabel) {
      this.el.mobileTabCanvasLabel.textContent = isPreview ? 'PS プレビュー' : 'キャンバス描画';
    }
    if (this.el.mobileTabCodeLabel) {
      this.el.mobileTabCodeLabel.textContent = isPreview ? 'PS エディタ' : 'PostScript 出力';
    }

    this.el.paperSelect.value = this.state.presetKey;

    this.el.undoBtn.disabled =
      isPreview ||
      (this.undoStack.length === 0 &&
        !this.engine?.hasActivePolyline() &&
        !this.engine?.hasActiveArc());
    this.el.redoBtn.disabled = isPreview || this.redoStack.length === 0;
    this.el.clearBtn.disabled = isPreview || this.state.items.length === 0;
    if ((isPreview || this.state.items.length === 0) && this.clearConfirmArmed) {
      this._disarmClear();
    }

    this.el.toolBtns.forEach((btn) => {
      const active = !isPreview && btn.dataset.tool === this.state.tool;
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
      this.state.tool === 'arc' ||
      this.state.tool === 'polyline';
    this.el.fillControls.classList.toggle('is-relevant', isFillable);
    this.el.fillToggleBtn.classList.toggle('is-active', this.state.fillEnabled);
    this.el.fillToggleBtn.setAttribute('aria-pressed', String(this.state.fillEnabled));

    this.el.widthSlider.value = String(this.state.lineWidth);
    if (this.state.tool === 'eraser') {
      const r = Math.max(7, this.state.lineWidth * 2.2 + 5);
      this.el.widthLabel.textContent = '消去径';
      this.el.widthReadout.textContent = `${r.toFixed(0)} pt`;
    } else {
      this.el.widthLabel.textContent = '線幅';
      this.el.widthReadout.textContent = `${this.state.lineWidth.toFixed(1)} pt`;
    }

    // Contextual parameter strip swap: Preview bar vs Text controls vs Stroke/Pen controls
    const isTextTool = this.state.tool === 'text';
    this.el.strokeWidthItem?.classList.toggle('is-hidden', isPreview || isTextTool);
    this.el.paramDividerLeft?.classList.toggle('is-hidden', isPreview || isTextTool);
    this.el.penSamplingGroup?.classList.toggle('is-hidden', isPreview || isTextTool);
    this.el.paramDividerRight?.classList.toggle('is-hidden', isPreview || isTextTool);
    this.el.lineCapItem?.classList.toggle('is-hidden', isPreview || isTextTool);
    this.el.textControlsGroup?.classList.toggle('is-hidden', isPreview || !isTextTool);
    this.el.previewBannerGroup?.classList.toggle('is-hidden', !isPreview);
    this.el.snapToggle?.classList.toggle('is-hidden', isPreview);
    this.el.orthoToggle?.classList.toggle('is-hidden', isPreview);

    // Highlight freehand sampling controls cleanly when Pen tool is active
    this.el.penSamplingGroup?.classList.toggle('is-active', !isPreview && this.state.tool === 'pen');

    if (this.el.fontFamilySelect) {
      this.el.fontFamilySelect.value = this.state.fontFamily;
    }
    if (this.el.fontSizeSlider) {
      this.el.fontSizeSlider.value = String(this.state.fontSize);
    }
    if (this.el.fontSizeReadout) {
      this.el.fontSizeReadout.textContent = `${this.state.fontSize} pt`;
    }
    this.el.textAlignBtns.forEach((btn) => {
      const active = btn.dataset.textAlign === this.state.textAlign;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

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
    if (this.el.orthoToggle) {
      this.el.orthoToggle.classList.toggle('is-active', this.state.orthoSnapEnabled);
      this.el.orthoToggle.setAttribute('aria-pressed', String(this.state.orthoSnapEnabled));
    }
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

    if (this.el.mobileCodeBadge && this.state.mode !== 'preview') {
      this.el.mobileCodeBadge.textContent = String(this.state.items.length);
    }
  }

  _renderPostScript(includeDraft = false) {
    let items = this.state.items;
    if (includeDraft && this.draftItem) {
      if (this.editingTextId) {
        items = this.state.items.map((it) =>
          it.id === this.editingTextId ? this.draftItem : it
        );
      } else {
        items = [...this.state.items, this.draftItem];
      }
    }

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
        if (this.draftItem && !this.editingTextId && blk.id === this.draftItem.id) return;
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
        btn.addEventListener('dblclick', () => {
          const item = this.state.items.find((it) => it.id === blk.id);
          if (item && item.type === 'text') {
            this._setTool('text');
            this._openTextEditor(item);
          }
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
    if (this.state.mode === 'preview') {
      if (this.state.previewResult) {
        this._syncPreviewDiagnostics(this.state.previewResult);
      }
      this._syncEditorLineNumbers(this.state.previewResult?.error?.line || null);
    } else {
      this._renderPostScript(false);
    }
    this._updateEmptyState();
    this.engine.setState(this.state);
  }

  _bindLifecycleSave() {
    const flush = () => {
      if (this.autoSaveTimer) {
        clearTimeout(this.autoSaveTimer);
        this.autoSaveTimer = null;
      }
      if (this.el.psCodeEditor && this.state.mode === 'preview') {
        this.state.psEditorText = this.el.psCodeEditor.value;
      }
      this._saveDraft({ updateProject: true, captureThumb: false, silentUi: true });
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) flush();
    });
  }

  _scheduleAutoSave(delayMs = 260) {
    this.state.saveStatus = 'saving';
    this._syncProjectUi();
    clearTimeout(this.autoSaveTimer);
    this.autoSaveTimer = setTimeout(() => {
      this.autoSaveTimer = null;
      this._saveDraft({ updateProject: true, captureThumb: true });
    }, delayMs);
  }

  _saveDraft({ updateProject = true, captureThumb = false, silentUi = false } = {}) {
    clearTimeout(this.autoSaveTimer);
    this.autoSaveTimer = null;

    const now = Date.now();
    const snapshot = buildSnapshotFromState(this.state, now);
    const activeRes = saveActiveSnapshot(snapshot);

    let projectOk = true;
    if (activeRes.ok && updateProject && this.state.projectId) {
      const thumb = captureThumb ? captureCanvasThumbnail(this.el.canvas) : null;
      const projRes = upsertSavedProject({
        id: this.state.projectId,
        title: this.state.projectTitle,
        snapshot,
        thumbnail: thumb,
      });
      projectOk = projRes.ok;
      if (projRes.projects) {
        this.state.savedProjects = projRes.projects;
      }
    }

    if (activeRes.ok && projectOk) {
      this.state.lastSavedAt = now;
      this.state.saveStatus = 'saved';
      if (!silentUi) {
        this._syncProjectUi();
        if (this.projectDrawerOpen) {
          this._renderProjectList();
        }
      }
      return true;
    }

    this.state.saveStatus = 'error';
    if (!silentUi) {
      this._syncProjectUi();
      if (activeRes.error === 'quota' || !projectOk) {
        this._showToast('ブラウザの保存容量が上限です。.p2ps 書出でバックアップしてください');
      }
    }
    return false;
  }

  _applySnapshot(saved, { preserveProjectLink = true } = {}) {
    if (!saved || typeof saved !== 'object') return { hasWork: false };

    this.state.mode = saved.mode === 'preview' ? 'preview' : 'paint';
    this.state.psEditorText = typeof saved.psEditorText === 'string' ? saved.psEditorText : '';

    if (saved.presetKey && PAPER_PRESETS[saved.presetKey]) {
      this.state.presetKey = saved.presetKey;
      this.state.widthPt = PAPER_PRESETS[saved.presetKey].widthPt;
      this.state.heightPt = PAPER_PRESETS[saved.presetKey].heightPt;
    } else {
      this.state.presetKey = 'plate43';
      this.state.widthPt = PAPER_PRESETS.plate43.widthPt;
      this.state.heightPt = PAPER_PRESETS.plate43.heightPt;
    }

    const validTools = ['pen', 'line', 'polyline', 'arc', 'rect', 'ellipse', 'text', 'eraser'];
    this.state.tool = validTools.includes(saved.tool) ? saved.tool : 'pen';
    this.state.strokeColor =
      typeof saved.strokeColor === 'string' && /^#[0-9a-f]{3,6}$/i.test(saved.strokeColor)
        ? saved.strokeColor
        : '#1b2a3d';
    this.state.fillEnabled = Boolean(saved.fillEnabled);
    this.state.lineWidth =
      typeof saved.lineWidth === 'number' && Number.isFinite(saved.lineWidth)
        ? Math.max(0.5, Math.min(24, saved.lineWidth))
        : 2.5;

    this.state.curveMode = saved.curveMode === 'lineto' ? 'lineto' : 'curveto';
    if (typeof saved.sampleStep === 'number') {
      this.state.sampleStep = Math.max(0, Math.min(40, Math.round(saved.sampleStep)));
    } else if (typeof saved.simplifyTolerance === 'number') {
      this.state.sampleStep = Math.max(0, Math.min(40, Math.round(saved.simplifyTolerance)));
    } else {
      this.state.sampleStep = 2;
    }

    this.state.snapEnabled = typeof saved.snapEnabled === 'boolean' ? saved.snapEnabled : true;
    this.state.orthoSnapEnabled =
      typeof saved.orthoSnapEnabled === 'boolean' ? saved.orthoSnapEnabled : true;
    this.state.format = saved.format === 'eps' ? 'eps' : 'ps';
    this.state.integerOutput = Boolean(saved.integerOutput);
    this.state.includeComments =
      typeof saved.includeComments === 'boolean' ? saved.includeComments : true;
    this.state.showGrid = typeof saved.showGrid === 'boolean' ? saved.showGrid : true;
    this.state.showBBox = Boolean(saved.showBBox);

    if ([0, 1, 2].includes(saved.lineCap)) {
      this.state.lineCap = saved.lineCap;
      this.state.lineJoin = saved.lineCap;
    } else {
      this.state.lineCap = 1;
      this.state.lineJoin = 1;
    }

    if (typeof saved.fontFamily === 'string' && PS_FONTS.some((f) => f.id === saved.fontFamily)) {
      this.state.fontFamily = saved.fontFamily;
    } else {
      this.state.fontFamily = 'Helvetica';
    }
    this.state.fontSize =
      typeof saved.fontSize === 'number' ? Math.max(8, Math.min(96, Math.round(saved.fontSize))) : 24;
    this.state.textAlign = ['left', 'center', 'right'].includes(saved.textAlign)
      ? saved.textAlign
      : 'left';
    this.state.hintDismissed = Boolean(saved.hintDismissed);
    this.state.items = Array.isArray(saved.items) ? cloneItems(saved.items) : [];
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this.state.editingItemId = null;

    if (preserveProjectLink) {
      this.state.projectId = typeof saved.projectId === 'string' ? saved.projectId : null;
      this.state.projectTitle = typeof saved.projectTitle === 'string' ? saved.projectTitle : '';
    }
    if (typeof saved.savedAt === 'number' && Number.isFinite(saved.savedAt)) {
      this.state.lastSavedAt = saved.savedAt;
      this.state.saveStatus = 'saved';
    }

    const hasWork =
      this.state.items.length > 0 ||
      (this.state.mode === 'preview' && Boolean(this.state.psEditorText.trim()));
    return { hasWork };
  }

  _loadDraft() {
    const saved = loadActiveSnapshot();
    if (!saved) return { hasWork: false };
    return this._applySnapshot(saved, { preserveProjectLink: true });
  }

  _hasSubstantialWork() {
    return (
      this.state.items.length > 0 ||
      Boolean(this.state.psEditorText && this.state.psEditorText.trim())
    );
  }

  _archiveUnlinkedWorkIfNeeded() {
    if (!this._hasSubstantialWork()) return;
    if (this.state.projectId) {
      this._saveDraft({ updateProject: true, captureThumb: true, silentUi: true });
      return;
    }
    const now = Date.now();
    const title = this.state.projectTitle.trim() || `自動退避 ${formatDateTimeCompact(now)}`;
    const snapshot = buildSnapshotFromState(this.state, now);
    const thumb = captureCanvasThumbnail(this.el.canvas);
    const res = upsertSavedProject({ title, snapshot, thumbnail: thumb });
    if (res.ok && res.projects) {
      this.state.savedProjects = res.projects;
    }
  }

  _syncProjectUi() {
    const count = this.state.savedProjects.length;
    const isLinked = Boolean(this.state.projectId);
    const timeStr = this.state.lastSavedAt ? formatTimeShort(this.state.lastSavedAt) : '';

    if (this.el.projectsBtn) {
      this.el.projectsBtn.classList.toggle('is-linked', isLinked);
      this.el.projectsBtn.setAttribute('aria-expanded', String(this.projectDrawerOpen));
      this.el.projectsBtn.title = isLinked
        ? `保存中: 「${this.state.projectTitle}」（クリックで一覧 / Ctrl+Sで上書き保存）`
        : 'プロジェクト保存・保存済み一覧 (Ctrl+Sで即保存)';
    }
    if (this.el.projectsCountBadge) {
      this.el.projectsCountBadge.classList.toggle('is-hidden', count === 0);
      this.el.projectsCountBadge.textContent = String(count);
    }

    const status = this.state.saveStatus;
    const isSaving = status === 'saving';
    const isError = status === 'error';

    if (this.el.statusAutosave && this.el.statusAutosaveText) {
      this.el.statusAutosave.classList.toggle('is-saving', isSaving);
      this.el.statusAutosave.classList.toggle('is-error', isError);
      if (isSaving) {
        this.el.statusAutosaveText.textContent = '保存中…';
      } else if (isError) {
        this.el.statusAutosaveText.textContent = '保存エラー';
      } else if (timeStr) {
        this.el.statusAutosaveText.textContent = `自動保存 ${timeStr}`;
      } else {
        this.el.statusAutosaveText.textContent = '自動保存 ON';
      }
      this.el.statusAutosave.title = isLinked
        ? `「${this.state.projectTitle}」へ自動保存中${timeStr ? ` (${timeStr})` : ''} — クリックで一覧を開く`
        : `作業の進捗はブラウザへ自動保存されます${timeStr ? ` (${timeStr})` : ''} — クリックで保存一覧を開く`;
    }

    if (this.el.drawerAutosaveBadge && this.el.drawerAutosaveText) {
      this.el.drawerAutosaveBadge.classList.toggle('is-saving', isSaving);
      this.el.drawerAutosaveBadge.classList.toggle('is-error', isError);
      if (isSaving) {
        this.el.drawerAutosaveText.textContent = '保存中…';
      } else if (isError) {
        this.el.drawerAutosaveText.textContent = '容量上限';
      } else if (timeStr) {
        this.el.drawerAutosaveText.textContent = `自動保存 ${timeStr}`;
      } else {
        this.el.drawerAutosaveText.textContent = '自動保存 ON';
      }
    }

    if (this.el.projectLinkStatus) {
      this.el.projectLinkStatus.classList.toggle('is-linked', isLinked);
      this.el.projectLinkStatus.textContent = isLinked
        ? `自動保存先: 「${this.state.projectTitle}」`
        : '現在の作業ドラフト（ブラウザへ自動保存中）';
    }
    if (this.el.projectSaveBtn) {
      this.el.projectSaveBtn.textContent = isLinked ? '上書き保存' : '保存';
    }
    if (this.el.projectListCount) {
      this.el.projectListCount.textContent = `${count}件`;
    }
  }

  _openProjectDrawer() {
    this._finalizeActivePolylineIfAny();
    this.state.savedProjects = listSavedProjects();
    this.projectDrawerOpen = true;
    this.el.projectModal?.classList.remove('is-hidden');
    if (this.el.projectTitleInput) {
      this.el.projectTitleInput.value = this.state.projectTitle || '';
    }
    this._syncProjectUi();
    this._renderProjectList();
    requestAnimationFrame(() => this.el.projectTitleInput?.focus());
  }

  _closeProjectDrawer() {
    if (!this.projectDrawerOpen) return;
    this.projectDrawerOpen = false;
    this.el.projectModal?.classList.add('is-hidden');
    this.el.projectDrawer?.classList.remove('is-dragover');
    this._syncProjectUi();
  }

  _quickSaveProject() {
    this._finalizeActivePolylineIfAny();
    if (this.el.psCodeEditor && this.state.mode === 'preview') {
      this.state.psEditorText = this.el.psCodeEditor.value;
    }
    const inputTitle = this.projectDrawerOpen ? this.el.projectTitleInput?.value?.trim() : '';
    const title = inputTitle || this.state.projectTitle.trim() || defaultProjectTitle();
    const res = this._persistNamedProject({ title, forceNew: false });
    if (res.ok) {
      this._flashButtonText(this.el.projectsBtn, '保存済み');
      this._showToast(`「${res.record.title}」を保存しました（進捗は自動保存されます）`);
    }
  }

  _saveCurrentAsProject({ saveAs = false } = {}) {
    this._finalizeActivePolylineIfAny();
    if (this.el.psCodeEditor && this.state.mode === 'preview') {
      this.state.psEditorText = this.el.psCodeEditor.value;
    }
    let title = (this.el.projectTitleInput?.value || '').trim();
    if (!title) {
      title =
        !saveAs && this.state.projectTitle.trim()
          ? this.state.projectTitle.trim()
          : defaultProjectTitle();
    } else if (saveAs && this.state.projectId && title === this.state.projectTitle.trim()) {
      title = `${title} (コピー)`;
    }

    const res = this._persistNamedProject({ title, forceNew: saveAs });
    if (res.ok) {
      if (this.el.projectTitleInput) {
        this.el.projectTitleInput.value = res.record.title;
      }
      this._flashButtonText(this.el.projectsBtn, '保存済み');
      this._showToast(
        saveAs
          ? `別名「${res.record.title}」として保存しました`
          : `「${res.record.title}」を保存しました`
      );
    }
  }

  _persistNamedProject({ title, forceNew = false }) {
    const now = Date.now();
    const snapshot = buildSnapshotFromState(this.state, now);
    const thumb = captureCanvasThumbnail(this.el.canvas);
    const res = upsertSavedProject({
      id: forceNew ? null : this.state.projectId,
      title,
      snapshot,
      thumbnail: thumb,
    });

    if (!res.ok) {
      this.state.saveStatus = 'error';
      this._syncProjectUi();
      this._showToast('保存容量が上限に達しました。.p2ps 書出をご利用ください');
      return res;
    }

    this.state.projectId = res.record.id;
    this.state.projectTitle = res.record.title;
    this.state.lastSavedAt = now;
    this.state.saveStatus = 'saved';
    this.state.savedProjects = res.projects;
    saveActiveSnapshot(res.record.snapshot);
    this._syncProjectUi();
    this._renderProjectList();
    return res;
  }

  _startNewPlate() {
    this._finalizeActivePolylineIfAny();
    const hadUnlinkedWork = this._hasSubstantialWork() && !this.state.projectId;
    this._archiveUnlinkedWorkIfNeeded();

    this.undoStack = [];
    this.redoStack = [];
    this.draftItem = null;
    this.lastValidPreviewResult = null;
    this.state.mode = 'paint';
    this.state.items = [];
    this.state.psEditorText = '';
    this.state.previewResult = null;
    this.state.selectedId = null;
    this.state.hoveredId = null;
    this.state.editingItemId = null;
    this.state.projectId = null;
    this.state.projectTitle = '';
    this.state.hintDismissed = true;
    if (this.el.psCodeEditor) this.el.psCodeEditor.value = '';
    if (this.el.projectTitleInput) this.el.projectTitleInput.value = '';

    this._syncAll();
    this._saveDraft({ updateProject: false, captureThumb: false });
    this._closeProjectDrawer();
    this._showToast(
      hadUnlinkedWork
        ? '直前の作業を自動退避し、新規プレートを作成しました'
        : '新規プレートを作成しました'
    );
  }

  _openSavedProject(id) {
    const target = this.state.savedProjects.find((p) => p.id === id);
    if (!target || !target.snapshot) return;

    this._finalizeActivePolylineIfAny();
    if (this.state.projectId !== target.id) {
      this._archiveUnlinkedWorkIfNeeded();
    }

    this.undoStack = [];
    this.redoStack = [];
    this.draftItem = null;
    this.lastValidPreviewResult = null;

    this._applySnapshot(target.snapshot, { preserveProjectLink: false });
    this.state.projectId = target.id;
    this.state.projectTitle = target.title;
    this.state.hintDismissed = true;

    if (this.el.psCodeEditor) {
      this.el.psCodeEditor.value = this.state.psEditorText || '';
    }
    this._syncAll();
    if (this.state.mode === 'preview') {
      this._runPostScriptPreview(true);
    }
    this._saveDraft({ updateProject: false, captureThumb: false });
    this._closeProjectDrawer();
    this._showToast(`「${target.title}」を開きました（進捗は自動保存されます）`);
    requestAnimationFrame(() => this.engine.resize());
  }

  _deleteSavedProjectById(id) {
    const target = this.state.savedProjects.find((p) => p.id === id);
    const res = deleteSavedProject(id);
    if (res.projects) {
      this.state.savedProjects = res.projects;
    }
    if (this.state.projectId === id) {
      this.state.projectId = null;
      this._saveDraft({ updateProject: false, captureThumb: false });
    }
    this._syncProjectUi();
    this._renderProjectList();
    if (target) {
      this._showToast(`「${target.title}」を削除しました`);
    }
  }

  _exportProjectFile() {
    this._finalizeActivePolylineIfAny();
    if (this.el.psCodeEditor && this.state.mode === 'preview') {
      this.state.psEditorText = this.el.psCodeEditor.value;
    }
    const title =
      (this.el.projectTitleInput?.value || '').trim() ||
      this.state.projectTitle.trim() ||
      defaultProjectTitle();
    const snapshot = buildSnapshotFromState(this.state, Date.now());
    const content = serializeProjectFile(title, snapshot);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = title.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '-').slice(0, 48) || 'p2ps-project';
    a.href = url;
    a.download = `${safeName}.p2ps`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    this._showToast(`「${safeName}.p2ps」を書き出しました`);
  }

  async _importProjectFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const { title, snapshot } = parseProjectFile(text);
      this._finalizeActivePolylineIfAny();
      this._archiveUnlinkedWorkIfNeeded();

      this.undoStack = [];
      this.redoStack = [];
      this.draftItem = null;
      this.lastValidPreviewResult = null;

      this._applySnapshot(snapshot, { preserveProjectLink: false });
      this.state.projectId = null;
      this.state.projectTitle = title;
      this.state.hintDismissed = true;
      if (this.el.psCodeEditor) {
        this.el.psCodeEditor.value = this.state.psEditorText || '';
      }
      this._syncAll();
      if (this.state.mode === 'preview') {
        this._runPostScriptPreview(true);
      }

      const saved = this._persistNamedProject({ title, forceNew: true });
      this._closeProjectDrawer();
      this._showToast(
        saved.ok
          ? `「${title}」を読み込み、保存一覧へ追加しました`
          : `「${title}」を読み込みました`
      );
      requestAnimationFrame(() => this.engine.resize());
    } catch (err) {
      this._showToast(err?.message || 'プロジェクトファイルの読み込みに失敗しました');
    }
  }

  _renderProjectList() {
    const container = this.el.projectList;
    if (!container) return;

    const projects = this.state.savedProjects || [];
    if (this.el.projectListCount) {
      this.el.projectListCount.textContent = `${projects.length}件`;
    }

    if (projects.length === 0) {
      container.innerHTML =
        '<div class="project-list-empty">現在の進捗は自動で保存されています。<br />上の「保存」を押すと、複数のプレートを名前付きで切り替え・管理できます。</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const proj of projects) {
      const isCurrent = proj.id === this.state.projectId;
      const card = document.createElement('div');
      card.className = `project-item-card${isCurrent ? ' is-active' : ''}`;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'project-thumb';
      if (proj.thumbnail) {
        const img = document.createElement('img');
        img.src = proj.thumbnail;
        img.alt = `${proj.title} のプレビュー`;
        thumbWrap.appendChild(img);
      } else {
        const empty = document.createElement('span');
        empty.className = 'project-thumb-empty';
        empty.textContent = proj.mode === 'preview' ? 'PS' : 'PLATE';
        thumbWrap.appendChild(empty);
      }

      const info = document.createElement('div');
      info.className = 'project-item-info';

      const titleLine = document.createElement('div');
      titleLine.className = 'project-item-title-line';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'project-item-title';
      titleSpan.textContent = proj.title;
      titleSpan.title = proj.title;
      titleLine.appendChild(titleSpan);
      if (isCurrent) {
        const badge = document.createElement('span');
        badge.className = 'project-active-tag';
        badge.textContent = '自動保存中';
        titleLine.appendChild(badge);
      }

      const presetShortMap = {
        plate43: '4:3',
        postcardPortrait: 'はがき縦',
        postcardLandscape: 'はがき横',
        a4Landscape: 'A4横',
        a4Portrait: 'A4縦',
        square: '正方形',
      };
      const presetLabel = presetShortMap[proj.presetKey] || '4:3';
      const meta = document.createElement('div');
      meta.className = 'project-item-meta';
      const detail = proj.mode === 'preview' ? 'PSコード' : `パス${proj.itemCount ?? 0}`;
      meta.textContent = `${presetLabel} · ${detail} · ${formatDateTimeCompact(proj.updatedAt)}`;

      info.appendChild(titleLine);
      info.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'project-item-actions';

      if (!isCurrent) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'project-open-btn';
        openBtn.textContent = '開く';
        openBtn.addEventListener('click', () => this._openSavedProject(proj.id));
        actions.appendChild(openBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'project-del-btn';
      delBtn.setAttribute('aria-label', `${proj.title} を削除`);
      delBtn.title = '削除';
      delBtn.innerHTML =
        '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4L4 12"/></svg>';
      delBtn.addEventListener('click', () => this._deleteSavedProjectById(proj.id));
      actions.appendChild(delBtn);

      card.appendChild(thumbWrap);
      card.appendChild(info);
      card.appendChild(actions);
      frag.appendChild(card);
    }

    container.innerHTML = '';
    container.appendChild(frag);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__p2ps = new P2PSApp();
});
