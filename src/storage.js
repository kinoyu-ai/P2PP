/**
 * Persistent storage & project library manager for P2PS.
 *
 * Handles:
 *  - Continuous automatic saving of the active session (draft + all settings + PS editor)
 *  - Named saved project slots with miniature plate thumbnails
 *  - Portable .p2ps project file export & import validation
 *  - Graceful localStorage quota fallback (strips older thumbnails before failing)
 */

export const ACTIVE_STORAGE_KEY = 'p2ps-studio-v1';
export const LEGACY_STORAGE_KEY = 'p2pp-studio-v1';
export const PROJECTS_STORAGE_KEY = 'p2ps-projects-v1';
export const PROJECT_FILE_FORMAT = 'p2ps-project';
export const PROJECT_SCHEMA_VERSION = 2;
export const MAX_SAVED_PROJECTS = 30;
const MAX_PS_TEXT_LEN = 120000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatTimeShort(ts) {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDateTimeCompact(ts) {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function defaultProjectTitle(ts = Date.now()) {
  return `プレート ${formatDateTimeCompact(ts)}`;
}

export function generateProjectId() {
  return `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function cloneItemsSafe(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item === 'object' && typeof item.type === 'string')
    .map((item) =>
      item.type === 'freehand' || item.type === 'polyline'
        ? {
            ...item,
            points: Array.isArray(item.points)
              ? item.points
                  .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
                  .map((p) => ({ x: p.x, y: p.y }))
              : [],
          }
        : { ...item }
    );
}

/**
 * Serialize full application progress into a clean, self-contained snapshot.
 */
export function buildSnapshotFromState(state, savedAt = Date.now()) {
  return {
    version: PROJECT_SCHEMA_VERSION,
    savedAt,
    projectId: state.projectId || null,
    projectTitle: typeof state.projectTitle === 'string' ? state.projectTitle.trim() : '',
    mode: state.mode === 'preview' ? 'preview' : 'paint',
    presetKey: state.presetKey || 'plate43',
    widthPt: Number.isFinite(state.widthPt) ? state.widthPt : 640,
    heightPt: Number.isFinite(state.heightPt) ? state.heightPt : 480,
    tool: state.tool || 'pen',
    strokeColor: state.strokeColor || '#1b2a3d',
    fillEnabled: Boolean(state.fillEnabled),
    lineWidth: Number.isFinite(state.lineWidth) ? state.lineWidth : 2.5,
    lineCap: [0, 1, 2].includes(state.lineCap) ? state.lineCap : 1,
    fontFamily: state.fontFamily || 'Helvetica',
    fontSize: Number.isFinite(state.fontSize) ? state.fontSize : 24,
    textAlign: ['left', 'center', 'right'].includes(state.textAlign) ? state.textAlign : 'left',
    curveMode: state.curveMode === 'lineto' ? 'lineto' : 'curveto',
    sampleStep: Number.isFinite(state.sampleStep) ? state.sampleStep : 2,
    snapEnabled: state.snapEnabled !== false,
    orthoSnapEnabled: state.orthoSnapEnabled !== false,
    format: state.format === 'eps' ? 'eps' : 'ps',
    integerOutput: Boolean(state.integerOutput),
    includeComments: state.includeComments !== false,
    showGrid: state.showGrid !== false,
    showBBox: Boolean(state.showBBox),
    hintDismissed: Boolean(state.hintDismissed),
    psEditorText: typeof state.psEditorText === 'string' ? state.psEditorText.slice(0, MAX_PS_TEXT_LEN) : '',
    items: cloneItemsSafe(state.items),
  };
}

/**
 * Capture a lightweight miniature PNG thumbnail from the live drawing canvas.
 */
export function captureCanvasThumbnail(sourceCanvas, maxW = 160, maxH = 112) {
  if (!sourceCanvas || sourceCanvas.width === 0 || sourceCanvas.height === 0) return null;
  try {
    const ratio = Math.min(maxW / sourceCanvas.width, maxH / sourceCanvas.height, 1);
    const w = Math.max(24, Math.round(sourceCanvas.width * ratio));
    const h = Math.max(24, Math.round(sourceCanvas.height * ratio));
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(sourceCanvas, 0, 0, w, h);
    return off.toDataURL('image/jpeg', 0.78);
  } catch {
    return null;
  }
}

/**
 * Persist the active session snapshot to localStorage.
 */
export function saveActiveSnapshot(snapshot) {
  try {
    localStorage.setItem(ACTIVE_STORAGE_KEY, JSON.stringify(snapshot));
    return { ok: true, savedAt: snapshot.savedAt };
  } catch (err) {
    return { ok: false, error: err?.name === 'QuotaExceededError' ? 'quota' : 'storage' };
  }
}

/**
 * Load the last auto-saved session snapshot from localStorage.
 */
export function loadActiveSnapshot() {
  try {
    const raw = localStorage.getItem(ACTIVE_STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Read saved projects list ordered by updatedAt descending.
 */
export function listSavedProjects() {
  try {
    const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.snapshot)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

function writeSavedProjects(projects) {
  const trimmed = projects.slice(0, MAX_SAVED_PROJECTS);
  try {
    localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(trimmed));
    return { ok: true, projects: trimmed };
  } catch (err) {
    if (err?.name === 'QuotaExceededError') {
      // Retry without thumbnails on older entries to keep vector work intact
      const stripped = trimmed.map((p, idx) => (idx >= 3 ? { ...p, thumbnail: null } : p));
      try {
        localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(stripped));
        return { ok: true, projects: stripped, strippedThumbnails: true };
      } catch {
        const noThumbs = trimmed.map((p) => ({ ...p, thumbnail: null }));
        try {
          localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(noThumbs));
          return { ok: true, projects: noThumbs, strippedThumbnails: true };
        } catch {
          return { ok: false, error: 'quota', projects: trimmed };
        }
      }
    }
    return { ok: false, error: 'storage', projects: trimmed };
  }
}

/**
 * Create or update a saved project slot in localStorage.
 */
export function upsertSavedProject({ id = null, title = '', snapshot, thumbnail = null }) {
  const now = snapshot.savedAt || Date.now();
  const projects = listSavedProjects();
  const existingIdx = id ? projects.findIndex((p) => p.id === id) : -1;
  const projectId = existingIdx >= 0 ? projects[existingIdx].id : id || generateProjectId();
  const cleanTitle = (title || '').trim() || (existingIdx >= 0 ? projects[existingIdx].title : defaultProjectTitle(now));

  const nextSnapshot = {
    ...snapshot,
    savedAt: now,
    projectId,
    projectTitle: cleanTitle,
  };

  const record = {
    id: projectId,
    title: cleanTitle,
    createdAt: existingIdx >= 0 ? projects[existingIdx].createdAt || now : now,
    updatedAt: now,
    itemCount: Array.isArray(nextSnapshot.items) ? nextSnapshot.items.length : 0,
    presetKey: nextSnapshot.presetKey || 'plate43',
    mode: nextSnapshot.mode === 'preview' ? 'preview' : 'paint',
    thumbnail: thumbnail ?? (existingIdx >= 0 ? projects[existingIdx].thumbnail : null),
    snapshot: nextSnapshot,
  };

  const nextList = existingIdx >= 0 ? projects.filter((_, i) => i !== existingIdx) : projects.slice();
  nextList.unshift(record);

  const res = writeSavedProjects(nextList);
  return { ...res, record };
}

/**
 * Delete a saved project by id.
 */
export function deleteSavedProject(id) {
  const projects = listSavedProjects().filter((p) => p.id !== id);
  return writeSavedProjects(projects);
}

/**
 * Serialize a project into a portable .p2ps JSON string.
 */
export function serializeProjectFile(title, snapshot) {
  const now = Date.now();
  const cleanTitle = (title || '').trim() || defaultProjectTitle(now);
  return JSON.stringify(
    {
      format: PROJECT_FILE_FORMAT,
      version: PROJECT_SCHEMA_VERSION,
      title: cleanTitle,
      exportedAt: new Date(now).toISOString(),
      snapshot: {
        ...snapshot,
        projectTitle: cleanTitle,
        savedAt: now,
      },
    },
    null,
    2
  );
}

/**
 * Parse and validate an imported .p2ps or JSON project file.
 */
export function parseProjectFile(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('JSON 形式として読み込めませんでした');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('有効な P2PS プロジェクトファイルではありません');
  }

  // Accept wrapped .p2ps format or raw snapshot
  const snapshot =
    parsed.format === PROJECT_FILE_FORMAT && parsed.snapshot && typeof parsed.snapshot === 'object'
      ? parsed.snapshot
      : Array.isArray(parsed.items) || typeof parsed.psEditorText === 'string'
        ? parsed
        : null;

  if (!snapshot) {
    throw new Error('P2PS プロジェクトデータが見つかりません');
  }

  const title =
    (typeof parsed.title === 'string' && parsed.title.trim()) ||
    (typeof snapshot.projectTitle === 'string' && snapshot.projectTitle.trim()) ||
    defaultProjectTitle();

  return {
    title,
    snapshot: {
      ...snapshot,
      items: cloneItemsSafe(snapshot.items),
    },
  };
}
