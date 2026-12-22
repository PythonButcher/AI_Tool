import React, { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  FaArrowRight,
  FaBell,
  FaBookmark,
  FaBookOpen,
  FaBrain,
  FaCalculator,
  FaChartBar,
  FaCheck,
  FaCheckSquare,
  FaChevronLeft,
  FaChevronRight,
  FaClipboard,
  FaCompass,
  FaCubes,
  FaExternalLinkSquareAlt,
  FaInfoCircle,
  FaLayerGroup,
  FaLightbulb,
  FaLock,
  FaMoon,
  FaPlus,
  FaProjectDiagram,
  FaRegFileAlt,
  FaRegSquare,
  FaSearch,
  FaShieldAlt,
  FaSnowflake,
  FaStickyNote,
  FaSun,
  FaTasks,
  FaThLarge,
  FaThumbtack,
  FaTimes,
  FaTrashAlt,
} from 'react-icons/fa';
import { AccountGlyph } from './ModernActionIcons';
import { ThemeContext } from '../../context/ThemeContext';
import DatastreamAccount, { isReader, useDatastreamAccount } from './DatastreamAccount';
import {
  ACCOUNT_PREVIEW,
  CONTEXT_TOPICS,
  FUTURE_CAPABILITIES,
  GUIDANCE_PLAYBOOKS,
  HUB_COLOR_THEMES,
  HUB_PALETTE_STORAGE_KEY,
  PLATFORM_APPLICATIONS,
  PLATFORM_VISUALS,
  READER_APP_SPECS,
  READER_ARCHITECTURE_SPECS,
  READER_NOTE_CATEGORIES,
  READER_NOTES_STORAGE_PREFIX,
  READER_REPORT_ROWS,
  READER_TASK_PRIORITIES,
  READER_TASK_SOURCES,
  READER_TASKS_STORAGE_PREFIX,
  READER_TOOL_CATALOG,
  READER_TOOL_PREFS_STORAGE_PREFIX,
} from './platformHubData';
import './PlatformHub.css';

const APP_ICONS = {
  admin: FaShieldAlt,
  devstream: FaChartBar,
  slipstream: FaRegFileAlt,
  'context-ledger': FaLayerGroup,
  'publishing-portal': FaExternalLinkSquareAlt,
};

const ROADMAP_ICONS = {
  identity: FaLock,
  memory: FaBrain,
  entities: FaProjectDiagram,
  products: FaCubes,
  investigations: FaCompass,
  monitoring: FaBell,
};

const VALID_PALETTES = new Set(HUB_COLOR_THEMES.map(item => item.id));

const DOCK_TABS = [
  { id: 'context', label: 'Topic Context' },
  { id: 'guides', label: 'How-To Guides' },
  { id: 'roadmap', label: 'Planned Roadmap' },
];

const LANDING_PILLARS = [
  {
    index: '01',
    title: 'Data Analysis',
    detail: 'Prepare tables, build governed semantic models, and explore structured metrics.',
  },
  {
    index: '02',
    title: 'Source Evidence',
    detail: 'Inspect supporting documents and trace extracted values back to original records.',
  },
  {
    index: '03',
    title: 'Published Reports',
    detail: 'Open versioned snapshots and role-governed tables from one environment.',
  },
];

const LANDING_STAGES = [
  { index: '01', label: 'Ingest', x: 74, primaryY: 118, lineageY: 134, bars: [26, 44, 34] },
  { index: '02', label: 'Model', x: 202, primaryY: 82, lineageY: 104, bars: [54, 76, 60] },
  { index: '03', label: 'Verify', x: 330, primaryY: 70, lineageY: 90, bars: [64, 84, 74] },
  { index: '04', label: 'Publish', x: 458, primaryY: 34, lineageY: 54, bars: [86, 114, 100] },
];

const LANDING_GRID_Y = [
  { y: 26, label: '100%' },
  { y: 58, label: '75%' },
  { y: 90, label: '50%' },
  { y: 122, label: '25%' },
];

const LANDING_SPECS = [
  { label: 'Workflow', value: 'End-to-end governed' },
  { label: 'Traceability', value: 'Row & source linked' },
  { label: 'Access model', value: 'Role-scoped workspaces' },
];

const LANDING_SNOW_STORAGE_KEY = 'platform_landing_night_snow';

const LANDING_SNOW_FLAKES = Array.from({ length: 46 }, (_, index) => {
  const depth = index < 20 ? 'far' : index < 38 ? 'mid' : 'near';
  const seed = (index * 37 + 13) % 100;
  const seedB = (index * 53 + 29) % 100;
  const seedC = (index * 19 + 7) % 100;
  const x = ((index * 23.7 + seed * 0.41) % 98) + 1;
  const size = depth === 'far'
    ? 1.6 + (seed % 8) * 0.1
    : depth === 'mid'
      ? 2.7 + (seed % 11) * 0.11
      : 4.6 + (seed % 14) * 0.13;
  const opacity = depth === 'far'
    ? 0.24 + (seedB % 20) * 0.01
    : depth === 'mid'
      ? 0.44 + (seedB % 24) * 0.01
      : 0.3 + (seedB % 18) * 0.01;
  const duration = depth === 'far'
    ? 17 + (seedC % 9)
    : depth === 'mid'
      ? 11 + (seedC % 6)
      : 7.8 + (seedC % 4) * 0.9;
  const delay = -((seedB / 100) * duration);
  const driftMagnitude = depth === 'far' ? 16 : depth === 'mid' ? 32 : 44;
  const drift = (index % 2 === 0 ? 1 : -1) * (driftMagnitude * (0.45 + (seedC % 55) / 100));

  return {
    id: `flake-${index}`,
    depth,
    style: {
      '--snow-x': `${x.toFixed(2)}%`,
      '--snow-size': `${size.toFixed(2)}px`,
      '--snow-opacity': opacity.toFixed(2),
      '--snow-duration': `${duration.toFixed(2)}s`,
      '--snow-delay': `${delay.toFixed(2)}s`,
      '--snow-drift': `${drift.toFixed(1)}px`,
    },
  };
});

function readStoredNightSnow() {
  try {
    return localStorage.getItem(LANDING_SNOW_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

function LandingNightSnow() {
  return (
    <div className="platform-landing__snow-field" aria-hidden="true">
      <div className="platform-landing__nightlight" />
      <div className="platform-landing__snow-layer">
        {LANDING_SNOW_FLAKES.map(flake => (
          <span
            key={flake.id}
            className={`platform-landing__flake platform-landing__flake--${flake.depth}`}
            style={flake.style}
          />
        ))}
      </div>
    </div>
  );
}

function readStoredPalette() {
  try {
    const saved = localStorage.getItem(HUB_PALETTE_STORAGE_KEY);
    return VALID_PALETTES.has(saved) ? saved : 'mineral';
  } catch {
    return 'mineral';
  }
}

function readFallbackTheme() {
  try {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') return attr;
    return localStorage.getItem('theme') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function useHubTheme() {
  const themeContext = useContext(ThemeContext);
  const [fallbackTheme, setFallbackTheme] = useState(readFallbackTheme);
  const [palette, setPalette] = useState(readStoredPalette);

  const currentTheme = themeContext?.theme ?? fallbackTheme;
  const isDark = currentTheme === 'dark';

  const handleToggleTheme = () => {
    if (themeContext?.toggleTheme) {
      themeContext.toggleTheme();
      return;
    }
    const next = currentTheme === 'dark' ? 'light' : 'dark';
    setFallbackTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('theme', next);
    } catch {
      // Ignore storage errors in restricted environments.
    }
  };

  const handleSelectPalette = (nextPalette) => {
    if (!VALID_PALETTES.has(nextPalette)) return;
    setPalette(nextPalette);
    try {
      localStorage.setItem(HUB_PALETTE_STORAGE_KEY, nextPalette);
    } catch {
      // Ignore storage errors in restricted environments.
    }
  };

  return { isDark, palette, handleToggleTheme, handleSelectPalette };
}

function LandingSignalGraphic() {
  const svgUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const areaGradId = `${svgUid}-area`;
  const bandGradId = `${svgUid}-band`;
  const barGradId = `${svgUid}-bar`;
  const barAccentGradId = `${svgUid}-bar-accent`;

  return (
    <div className="platform-landing__signal" aria-hidden="true">
      <div className="platform-landing__signal-head">
        <span className="platform-landing__signal-title">Workspace Data Architecture</span>
        <div className="platform-landing__signal-legend">
          <span className="platform-landing__legend-item">
            <span className="platform-landing__legend-rule platform-landing__legend-rule--primary" />
            Analysis stream
          </span>
          <span className="platform-landing__legend-item">
            <span className="platform-landing__legend-rule platform-landing__legend-rule--secondary" />
            Source lineage
          </span>
        </div>
      </div>

      <svg
        className="platform-landing__chart"
        viewBox="0 0 560 186"
        role="presentation"
        focusable="false"
      >
        <defs>
          <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--hub-accent)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--hub-accent)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={bandGradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--hub-accent-2)" stopOpacity="0.06" />
            <stop offset="100%" stopColor="var(--hub-accent-2)" stopOpacity="0.16" />
          </linearGradient>
          <linearGradient id={barGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--text-primary)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--text-primary)" stopOpacity="0.03" />
          </linearGradient>
          <linearGradient id={barAccentGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--hub-accent)" stopOpacity="0.34" />
            <stop offset="100%" stopColor="var(--hub-accent)" stopOpacity="0.05" />
          </linearGradient>
        </defs>

        {/* Horizontal precision coordinate rules */}
        {LANDING_GRID_Y.map(tick => (
          <g key={tick.label}>
            <line
              x1="12"
              y1={tick.y}
              x2="516"
              y2={tick.y}
              className="platform-landing__grid-line"
            />
            <text
              x="548"
              y={tick.y + 3}
              textAnchor="end"
              className="platform-landing__axis-tick"
            >
              {tick.label}
            </text>
          </g>
        ))}

        {/* Baseline axis */}
        <line x1="12" y1="154" x2="516" y2="154" className="platform-landing__baseline" />

        {/* Architectural bar clusters echoing Datastream's ascending mark */}
        {LANDING_STAGES.map((stage, stageIdx) => (
          <g key={stage.index}>
            {stage.bars.map((height, barIdx) => {
              const barX = stage.x - 19 + barIdx * 14;
              const isPeak = barIdx === 1;
              return (
                <rect
                  key={`${stage.index}-${barIdx}`}
                  x={barX}
                  y={154 - height}
                  width="10"
                  height={height}
                  rx="1.5"
                  fill={isPeak && stageIdx >= 2 ? `url(#${barAccentGradId})` : `url(#${barGradId})`}
                />
              );
            })}
          </g>
        ))}

        {/* Translucent lineage confidence band between primary and secondary streams */}
        <path
          d="M 18 136 C 42 132, 54 122, 74 118 C 118 109, 154 90, 202 82 C 248 74, 286 79, 330 70 C 378 60, 412 43, 458 34 C 480 30, 496 29, 512 27 L 512 46 C 496 48, 480 50, 458 54 C 412 63, 378 81, 330 90 C 286 98, 248 96, 202 104 C 154 112, 118 126, 74 134 C 54 138, 42 142, 18 145 Z"
          fill={`url(#${bandGradId})`}
        />

        {/* Subtle area wash under primary stream */}
        <path
          d="M 18 136 C 42 132, 54 122, 74 118 C 118 109, 154 90, 202 82 C 248 74, 286 79, 330 70 C 378 60, 412 43, 458 34 C 480 30, 496 29, 512 27 L 512 154 L 18 154 Z"
          fill={`url(#${areaGradId})`}
        />

        {/* Primary analytical stream curve */}
        <path
          d="M 18 136 C 42 132, 54 122, 74 118 C 118 109, 154 90, 202 82 C 248 74, 286 79, 330 70 C 378 60, 412 43, 458 34 C 480 30, 496 29, 512 27"
          fill="none"
          stroke="var(--hub-accent)"
          strokeWidth="2"
          strokeLinecap="round"
        />

        {/* Secondary source-lineage trajectory */}
        <path
          d="M 18 145 C 42 142, 54 138, 74 134 C 118 126, 154 112, 202 104 C 248 96, 286 98, 330 90 C 378 81, 412 63, 458 54 C 480 50, 496 48, 512 46"
          fill="none"
          stroke="var(--hub-accent-2)"
          strokeWidth="1.5"
          strokeDasharray="4 4"
          strokeLinecap="round"
        />

        {/* Stage projection hairlines, precision square nodes, and x-axis labels */}
        {LANDING_STAGES.map(stage => (
          <g key={`node-${stage.index}`}>
            <line
              x1={stage.x}
              y1={stage.primaryY + 4}
              x2={stage.x}
              y2="154"
              className="platform-landing__drop-line"
            />
            <rect
              x={stage.x - 3}
              y={stage.primaryY - 3}
              width="6"
              height="6"
              className="platform-landing__node-primary"
            />
            <rect
              x={stage.x - 2.5}
              y={stage.lineageY - 2.5}
              width="5"
              height="5"
              className="platform-landing__node-secondary"
            />
            <text
              x={stage.x}
              y="174"
              textAnchor="middle"
              className="platform-landing__stage-label"
            >
              <tspan className="platform-landing__stage-idx">{stage.index}</tspan>
              {` ${stage.label.toUpperCase()}`}
            </text>
          </g>
        ))}
      </svg>

      <div className="platform-landing__specs">
        {LANDING_SPECS.map(spec => (
          <div key={spec.label} className="platform-landing__spec">
            <span className="platform-landing__spec-label">{spec.label}</span>
            <span className="platform-landing__spec-value">{spec.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PlatformLanding({ headingRef }) {
  const { isDark, palette, handleToggleTheme } = useHubTheme();
  const [nightSnow, setNightSnow] = useState(readStoredNightSnow);
  const showNightSnow = isDark && nightSnow;

  const handleToggleNightSnow = () => {
    setNightSnow(prev => {
      const next = !prev;
      try {
        localStorage.setItem(LANDING_SNOW_STORAGE_KEY, next ? 'on' : 'off');
      } catch {
        // Ignore storage errors in restricted environments.
      }
      return next;
    });
  };

  return (
    <main
      className="platform-landing"
      data-hub-palette={palette}
      data-night-snow={showNightSnow ? 'on' : undefined}
      aria-labelledby="platform-landing-title"
    >
      {showNightSnow && <LandingNightSnow />}

      <header className="platform-landing__topbar" aria-label="Workspace utility bar">
        <div className="platform-landing__brand">
          <img
            className="platform-landing__brand-mark"
            src={`${process.env.PUBLIC_URL || ''}/stream-mark.png`}
            alt=""
            width="22"
            height="22"
          />
          <span className="platform-landing__brand-name">Datastream</span>
          <span className="platform-landing__brand-sep" aria-hidden="true" />
          <span className="platform-landing__brand-env">Local workspace</span>
        </div>

        <div className="platform-landing__topbar-actions">
          {isDark && (
            <>
              <button
                type="button"
                className={`platform-hub__mode-toggle platform-landing__snow-toggle ${nightSnow ? 'is-active' : ''}`}
                onClick={handleToggleNightSnow}
                aria-pressed={nightSnow}
                aria-label={nightSnow ? 'Turn off night snow effect' : 'Turn on night snow effect'}
                title={nightSnow ? 'Turn off night light snowfall' : 'Turn on night light snowfall'}
              >
                <FaSnowflake aria-hidden="true" />
                <span>Night snow</span>
              </button>
              <span className="platform-landing__action-sep" aria-hidden="true" />
            </>
          )}

          <button
            type="button"
            className="platform-hub__mode-toggle platform-landing__mode-toggle"
            onClick={handleToggleTheme}
            aria-pressed={!isDark}
            aria-label={`Switch to ${isDark ? 'light' : 'dark'} mode`}
            title={`Switch to ${isDark ? 'light' : 'dark'} mode`}
          >
            {isDark ? <FaSun aria-hidden="true" /> : <FaMoon aria-hidden="true" />}
            <span>{isDark ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </header>

      <div className="platform-landing__viewport">
        <div className="platform-landing__grid">
          <div className="platform-landing__intro">
            <p className="platform-landing__eyebrow">
              <span className="platform-landing__eyebrow-rule" aria-hidden="true" />
              Analytics · Evidence · Reporting
            </p>
            <h1 id="platform-landing-title" ref={headingRef} tabIndex={-1}>Datastream</h1>
            <p className="platform-landing__lead">
              Datastream connects data analysis, source documents, and published reports in one workspace. Sign in to open the apps available to you.
            </p>
          </div>

          <div className="platform-landing__auth">
            <DatastreamAccount inline />
          </div>

          <div className="platform-landing__showcase">
            <LandingSignalGraphic />

            <dl className="platform-landing__pillars">
              {LANDING_PILLARS.map(pillar => (
                <div key={pillar.index} className="platform-landing__pillar">
                  <dt>
                    <span className="platform-landing__pillar-idx" aria-hidden="true">{pillar.index}</span>
                    {pillar.title}
                  </dt>
                  <dd>{pillar.detail}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>
    </main>
  );
}

const READER_TOOL_ICONS = {
  notes: FaStickyNote,
  tasks: FaTasks,
  bookmark: FaBookmark,
  calculator: FaCalculator,
  'check-square': FaCheckSquare,
};

const AVAILABLE_READER_TOOL_IDS = new Set(
  READER_TOOL_CATALOG.filter(tool => tool.available).map(tool => tool.id)
);

const DEFAULT_PINNED_READER_TOOLS = READER_TOOL_CATALOG
  .filter(tool => tool.available && tool.defaultPinned)
  .map(tool => tool.id);

function createDefaultReaderTasks() {
  const now = new Date().toISOString();
  return [
    {
      id: 'task-welcome-1',
      title: 'Confirm published control totals against prior snapshot',
      source: 'Publishing Portal',
      priority: 'high',
      owner: 'Finance Review',
      done: false,
      createdAt: now,
    },
    {
      id: 'task-welcome-2',
      title: 'Trace flagged ledger line items back to source pages',
      source: 'Slipstream',
      priority: 'normal',
      owner: 'Source Audit',
      done: false,
      createdAt: now,
    },
  ];
}

function getSafeReaderActor(actorId) {
  return String(actorId || 'reader').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function getReaderTasksStorageKey(actorId) {
  return `${READER_TASKS_STORAGE_PREFIX}${getSafeReaderActor(actorId)}`;
}

function loadReaderTasks(actorId) {
  try {
    const raw = localStorage.getItem(getReaderTasksStorageKey(actorId));
    if (!raw) return createDefaultReaderTasks();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return createDefaultReaderTasks();
    return parsed.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string');
  } catch {
    return createDefaultReaderTasks();
  }
}

function saveReaderTasks(actorId, tasks) {
  try {
    localStorage.setItem(getReaderTasksStorageKey(actorId), JSON.stringify(tasks));
  } catch {
    // Ignore storage quota or restricted-mode errors gracefully.
  }
}

function getReaderToolPrefsStorageKey(actorId) {
  return `${READER_TOOL_PREFS_STORAGE_PREFIX}${getSafeReaderActor(actorId)}`;
}

function loadReaderToolPrefs(actorId) {
  const fallback = {
    collapsed: false,
    activeToolId: 'notes',
    pinnedToolIds: DEFAULT_PINNED_READER_TOOLS,
  };
  try {
    const raw = localStorage.getItem(getReaderToolPrefsStorageKey(actorId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    const pinnedToolIds = Array.isArray(parsed.pinnedToolIds)
      ? parsed.pinnedToolIds.filter(id => AVAILABLE_READER_TOOL_IDS.has(id))
      : DEFAULT_PINNED_READER_TOOLS;
    const activeToolId = parsed.activeToolId === 'directory' || AVAILABLE_READER_TOOL_IDS.has(parsed.activeToolId)
      ? parsed.activeToolId
      : 'notes';
    return {
      collapsed: Boolean(parsed.collapsed),
      activeToolId,
      pinnedToolIds,
    };
  } catch {
    return fallback;
  }
}

function saveReaderToolPrefs(actorId, prefs) {
  try {
    localStorage.setItem(getReaderToolPrefsStorageKey(actorId), JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or restricted-mode errors gracefully.
  }
}

function createDefaultReaderNote() {
  const now = new Date().toISOString();
  return {
    id: 'note-welcome',
    title: 'Review checklist',
    category: 'Report Review',
    body: [
      '- Compare published totals in Publishing Portal against prior period snapshots.',
      '- Cross-check flagged line items and source pages inside Slipstream.',
      '- Capture follow-up questions here before sending feedback to the report owner.',
    ].join('\n'),
    pinned: true,
    updatedAt: now,
  };
}

function getReaderNotesStorageKey(actorId) {
  const safeActor = String(actorId || 'reader').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${READER_NOTES_STORAGE_PREFIX}${safeActor}`;
}

function loadReaderNotes(actorId) {
  try {
    const raw = localStorage.getItem(getReaderNotesStorageKey(actorId));
    if (!raw) return [createDefaultReaderNote()];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [createDefaultReaderNote()];
    return parsed.filter(
      item => item && typeof item.id === 'string' && typeof item.title === 'string' && typeof item.body === 'string'
    );
  } catch {
    return [createDefaultReaderNote()];
  }
}

function saveReaderNotes(actorId, notes) {
  try {
    localStorage.setItem(getReaderNotesStorageKey(actorId), JSON.stringify(notes));
  } catch {
    // Ignore storage quota or restricted-mode errors gracefully.
  }
}

function sortReaderNotes(notes) {
  return [...notes].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

function formatReaderNoteTime(isoString) {
  if (!isoString) return 'Just now';
  try {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return 'Just now';
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return 'Just now';
  }
}

function countNoteWords(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function ReaderReviewGraphic() {
  const svgUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const docWashId = `${svgUid}-doc-wash`;
  const reportWashId = `${svgUid}-report-wash`;
  const highlightGradId = `${svgUid}-highlight`;
  const traceGradId = `${svgUid}-trace`;

  return (
    <section className="reader-specimen" aria-label="Document and report structure overview">
      <div className="reader-specimen__head">
        <span className="reader-specimen__title">Document &amp; Report Preview</span>
        <div className="reader-specimen__legend" aria-hidden="true">
          <span className="reader-specimen__legend-item">
            <span className="reader-specimen__legend-rule reader-specimen__legend-rule--secondary" />
            Source excerpt
          </span>
          <span className="reader-specimen__legend-item">
            <span className="reader-specimen__legend-rule reader-specimen__legend-rule--primary" />
            Reconciled report row
          </span>
        </div>
      </div>

      <svg
        className="reader-specimen__svg"
        viewBox="0 0 600 208"
        role="presentation"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient id={docWashId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--hub-accent-2)" stopOpacity="0.1" />
            <stop offset="100%" stopColor="var(--hub-accent-2)" stopOpacity="0.015" />
          </linearGradient>
          <linearGradient id={reportWashId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--hub-accent)" stopOpacity="0.09" />
            <stop offset="100%" stopColor="var(--hub-accent)" stopOpacity="0.015" />
          </linearGradient>
          <linearGradient id={highlightGradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--hub-accent)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--hub-accent)" stopOpacity="0.04" />
          </linearGradient>
          <linearGradient id={traceGradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--hub-accent-2)" stopOpacity="0.85" />
            <stop offset="100%" stopColor="var(--hub-accent)" stopOpacity="0.95" />
          </linearGradient>
        </defs>

        {/* Left Multi-Page Source Document (Slipstream style) */}
        <g className="reader-specimen__doc">
          {/* Subtle second backing page */}
          <rect x="18" y="18" width="186" height="176" rx="2" className="reader-specimen__sheet-back" />
          {/* Primary document page */}
          <rect x="10" y="10" width="186" height="176" rx="2" className="reader-specimen__sheet" />
          <rect x="10" y="10" width="186" height="176" rx="2" fill={`url(#${docWashId})`} />
          {/* Crisp top accent rule */}
          <rect x="10" y="10" width="186" height="2.5" fill="var(--hub-accent-2)" />

          {/* Document Header Metadata */}
          <text x="24" y="30" className="reader-specimen__kicker-secondary">SOURCE DOCUMENT</text>
          <text x="182" y="30" textAnchor="end" className="reader-specimen__meta-mono">PAGE 02</text>
          <line x1="24" y1="38" x2="182" y2="38" className="reader-specimen__rule" />

          {/* Document Title & Body Skeleton Lines */}
          <rect x="24" y="48" width="94" height="6" rx="1" className="reader-specimen__text-strong" />
          <rect x="24" y="61" width="142" height="3.5" rx="0.5" className="reader-specimen__text-muted" />
          <rect x="24" y="70" width="124" height="3.5" rx="0.5" className="reader-specimen__text-muted" />
          <rect x="24" y="79" width="136" height="3.5" rx="0.5" className="reader-specimen__text-muted" />

          {/* Highlighted Source Evidence Passage */}
          <rect x="20" y="92" width="166" height="34" rx="1" className="reader-specimen__excerpt-bg" />
          <rect x="20" y="92" width="2.5" height="34" fill="var(--hub-accent-2)" />
          <text x="30" y="105" className="reader-specimen__excerpt-label">LINE 14 · EXTRACTED ENTRY</text>
          <rect x="30" y="112" width="108" height="4" rx="0.5" className="reader-specimen__excerpt-bar" />
          <rect x="148" y="112" width="28" height="4" rx="0.5" className="reader-specimen__excerpt-bar-strong" />

          {/* Lower Document Lines */}
          <rect x="24" y="137" width="130" height="3.5" rx="0.5" className="reader-specimen__text-muted" />
          <rect x="24" y="146" width="112" height="3.5" rx="0.5" className="reader-specimen__text-muted" />

          {/* Footer Verification Stamp Line */}
          <line x1="24" y1="162" x2="182" y2="162" className="reader-specimen__rule" />
          <rect x="24" y="170" width="5" height="5" fill="var(--hub-accent-2)" />
          <text x="35" y="175.5" className="reader-specimen__footer-label">SOURCE PAGE INDEXED</text>
        </g>

        {/* Precision Trace Conduit Connecting Source Excerpt to Published Report Row */}
        <g className="reader-specimen__conduit">
          <path
            d="M 196 109 L 222 109 L 222 106 L 248 106"
            fill="none"
            stroke={`url(#${traceGradId})`}
            strokeWidth="1.75"
          />
          <rect x="193" y="106" width="6" height="6" className="reader-specimen__node-secondary" />
          <rect x="245" y="103" width="6" height="6" className="reader-specimen__node-primary" />
          <text x="222" y="95" textAnchor="middle" className="reader-specimen__trace-tag">TRACE</text>
        </g>

        {/* Right Structured Published Report Sheet (Publishing Portal style) */}
        <g className="reader-specimen__report">
          <rect x="248" y="10" width="342" height="184" rx="2" className="reader-specimen__sheet" />
          <rect x="248" y="10" width="342" height="184" rx="2" fill={`url(#${reportWashId})`} />
          <rect x="248" y="10" width="342" height="2.5" fill="var(--hub-accent)" />

          {/* Report Masthead */}
          <text x="266" y="30" className="reader-specimen__kicker-primary">PUBLISHED REPORT SNAPSHOT</text>
          <text x="572" y="30" textAnchor="end" className="reader-specimen__meta-mono">VERSIONED</text>

          {/* Report Summary Strip */}
          <line x1="266" y1="38" x2="572" y2="38" className="reader-specimen__rule" />
          <text x="266" y="53" className="reader-specimen__col-head">LINE ITEM</text>
          <text x="444" y="53" className="reader-specimen__col-head">SOURCE</text>
          <text x="572" y="53" textAnchor="end" className="reader-specimen__col-head">AMOUNT</text>
          <line x1="266" y1="60" x2="572" y2="60" className="reader-specimen__rule-strong" />

          {/* Structured Tabular Rows */}
          {READER_REPORT_ROWS.map((row, idx) => {
            const rowTop = 64 + idx * 29;
            const rowMid = rowTop + 17;
            return (
              <g key={row.id}>
                {row.highlighted && (
                  <>
                    <rect
                      x="258"
                      y={rowTop}
                      width="324"
                      height="26"
                      rx="1"
                      fill={`url(#${highlightGradId})`}
                    />
                    <rect x="258" y={rowTop} width="2.5" height="26" fill="var(--hub-accent)" />
                  </>
                )}
                <text
                  x="266"
                  y={rowMid}
                  className={row.highlighted ? 'reader-specimen__row-label is-active' : 'reader-specimen__row-label'}
                >
                  {row.label}
                </text>
                <text
                  x="444"
                  y={rowMid}
                  className={row.highlighted ? 'reader-specimen__row-ref is-active' : 'reader-specimen__row-ref'}
                >
                  {row.ref}
                </text>
                <rect
                  x={572 - row.barWidth}
                  y={rowMid - 6}
                  width={row.barWidth}
                  height="6"
                  rx="1"
                  className={row.highlighted ? 'reader-specimen__value-bar is-active' : 'reader-specimen__value-bar'}
                />
                {idx < READER_REPORT_ROWS.length - 1 && (
                  <line x1="266" y1={rowTop + 28} x2="572" y2={rowTop + 28} className="reader-specimen__rule" />
                )}
              </g>
            );
          })}

          {/* Accounting Double-Rule Total Band */}
          <line x1="266" y1="154" x2="572" y2="154" className="reader-specimen__rule-strong" />
          <text x="266" y="170" className="reader-specimen__total-label">RECONCILED CONTROL TOTAL</text>
          <rect x="492" y="162" width="80" height="8" rx="1" className="reader-specimen__total-bar" />
          <line x1="266" y1="179" x2="572" y2="179" className="reader-specimen__rule-strong" />
          <line x1="266" y1="182" x2="572" y2="182" className="reader-specimen__rule" />
        </g>
      </svg>

      <div className="reader-specimen__specs">
        {READER_ARCHITECTURE_SPECS.map(spec => (
          <div key={spec.label} className="reader-specimen__spec">
            <span className="reader-specimen__spec-label">{spec.label}</span>
            <span className="reader-specimen__spec-value">{spec.value}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function ReaderNotesPanel({
  notes,
  activeNoteId,
  onSelectNote,
  onCreateNote,
  onUpdateNote,
  onTogglePin,
  onDeleteNote,
}) {
  const [copiedId, setCopiedId] = useState(null);
  const titleInputRef = useRef(null);
  const copyTimerRef = useRef(null);
  const titleId = useId();
  const categoryId = useId();
  const bodyId = useId();

  const orderedNotes = useMemo(() => sortReaderNotes(notes), [notes]);
  const activeNote = orderedNotes.find(item => item.id === activeNoteId) || orderedNotes[0] || null;

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const handleCreate = () => {
    onCreateNote();
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    });
  };

  const handleCopy = async () => {
    if (!activeNote) return;
    const formatted = `${activeNote.title || 'Untitled note'}\n[${activeNote.category}]\n\n${activeNote.body}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(formatted);
      }
      setCopiedId(activeNote.id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard permission denials cleanly.
    }
  };

  return (
    <section className="reader-notes" aria-label="Working Notes">
      <div className="reader-notes__bar">
        <span className="reader-notes__count">{orderedNotes.length} {orderedNotes.length === 1 ? 'note' : 'notes'}</span>
        <button type="button" className="reader-notes__new-btn" onClick={handleCreate}>
          <FaPlus aria-hidden="true" />
          <span>New note</span>
        </button>
      </div>

      {orderedNotes.length > 0 && (
        <div className="reader-notes__list" role="listbox" aria-label="Saved notes">
          {orderedNotes.map(note => {
            const selected = activeNote && note.id === activeNote.id;
            return (
              <button
                key={note.id}
                type="button"
                role="option"
                aria-selected={selected}
                className={`reader-notes__item ${selected ? 'is-active' : ''}`}
                onClick={() => onSelectNote(note.id)}
              >
                <div className="reader-notes__item-top">
                  <span className="reader-notes__item-title">
                    {note.pinned && <FaThumbtack className="reader-notes__pin-mark" aria-hidden="true" />}
                    {note.title.trim() || 'Untitled note'}
                  </span>
                  <span className="reader-notes__item-time">{formatReaderNoteTime(note.updatedAt)}</span>
                </div>
                <span className="reader-notes__item-meta">{note.category}</span>
              </button>
            );
          })}
        </div>
      )}

      {activeNote ? (
        <div className="reader-notes__editor">
          <div className="reader-notes__editor-top">
            <label htmlFor={titleId} className="reader-sr-only">Note title</label>
            <input
              id={titleId}
              ref={titleInputRef}
              type="text"
              className="reader-notes__title-input"
              value={activeNote.title}
              placeholder="Note title"
              onChange={event => onUpdateNote(activeNote.id, { title: event.target.value })}
            />
          </div>

          <div className="reader-notes__toolbar">
            <div className="reader-notes__category-wrap">
              <label htmlFor={categoryId} className="reader-sr-only">Note category</label>
              <select
                id={categoryId}
                className="reader-notes__category-select"
                value={activeNote.category}
                onChange={event => onUpdateNote(activeNote.id, { category: event.target.value })}
              >
                {READER_NOTE_CATEGORIES.map(category => (
                  <option key={category} value={category}>{category}</option>
                ))}
              </select>
            </div>

            <div className="reader-notes__actions">
              <button
                type="button"
                className={`reader-notes__icon-btn ${activeNote.pinned ? 'is-pinned' : ''}`}
                aria-pressed={Boolean(activeNote.pinned)}
                aria-label={activeNote.pinned ? 'Unpin note' : 'Pin note'}
                title={activeNote.pinned ? 'Unpin note' : 'Pin note'}
                onClick={() => onTogglePin(activeNote.id)}
              >
                <FaThumbtack aria-hidden="true" />
              </button>

              <button
                type="button"
                className="reader-notes__icon-btn"
                aria-label="Copy note text"
                title={copiedId === activeNote.id ? 'Copied' : 'Copy note'}
                onClick={handleCopy}
              >
                {copiedId === activeNote.id ? <FaCheck aria-hidden="true" /> : <FaClipboard aria-hidden="true" />}
              </button>

              <button
                type="button"
                className="reader-notes__icon-btn reader-notes__icon-btn--danger"
                aria-label="Delete note"
                title="Delete note"
                onClick={() => onDeleteNote(activeNote.id)}
              >
                <FaTrashAlt aria-hidden="true" />
              </button>
            </div>
          </div>

          <label htmlFor={bodyId} className="reader-sr-only">Note content</label>
          <textarea
            id={bodyId}
            className="reader-notes__textarea"
            value={activeNote.body}
            placeholder="Record report observations, figure checks, or follow-up questions..."
            rows={7}
            onChange={event => onUpdateNote(activeNote.id, { body: event.target.value })}
          />

          <div className="reader-notes__footer">
            <span>{countNoteWords(activeNote.body)} words</span>
            <span>
              {copiedId === activeNote.id
                ? 'Copied to clipboard'
                : `Saved locally · ${formatReaderNoteTime(activeNote.updatedAt)}`}
            </span>
          </div>
        </div>
      ) : (
        <div className="reader-notes__empty">
          <p>No notes yet. Capture report observations, source references, or follow-ups for this session.</p>
          <button type="button" className="reader-notes__empty-btn" onClick={handleCreate}>
            <FaPlus aria-hidden="true" /> Create first note
          </button>
        </div>
      )}
    </section>
  );
}

function ReaderTasksPanel({
  tasks,
  onAddTask,
  onToggleTask,
  onDeleteTask,
  onClearCompleted,
}) {
  const [title, setTitle] = useState('');
  const [source, setSource] = useState(READER_TASK_SOURCES[0]);
  const [priority, setPriority] = useState('normal');
  const [owner, setOwner] = useState('');
  const [filter, setFilter] = useState('open');
  const [copiedSummary, setCopiedSummary] = useState(false);

  const titleInputId = useId();
  const sourceId = useId();
  const priorityId = useId();
  const ownerId = useId();
  const copyTimerRef = useRef(null);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const openTasks = useMemo(() => tasks.filter(item => !item.done), [tasks]);
  const doneTasks = useMemo(() => tasks.filter(item => item.done), [tasks]);
  const visibleTasks = filter === 'open' ? openTasks : filter === 'done' ? doneTasks : tasks;

  const handleSubmit = (event) => {
    event.preventDefault();
    const cleanedTitle = title.trim();
    if (!cleanedTitle) return;
    onAddTask({
      title: cleanedTitle,
      source,
      priority,
      owner: owner.trim(),
    });
    setTitle('');
    setOwner('');
    if (filter === 'done') setFilter('open');
  };

  const handleCopyOpen = async () => {
    if (openTasks.length === 0) return;
    const lines = openTasks.map(item => {
      const refText = item.owner ? ` · ${item.owner}` : '';
      return `[ ] (${item.priority.toUpperCase()}) ${item.title} — ${item.source}${refText}`;
    });
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(lines.join('\n'));
      }
      setCopiedSummary(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedSummary(false), 1800);
    } catch {
      // Ignore clipboard permission denials cleanly.
    }
  };

  return (
    <section className="reader-tasks" aria-label="Follow-Up Tracker">
      <form className="reader-tasks__composer" onSubmit={handleSubmit}>
        <label htmlFor={titleInputId} className="reader-sr-only">Follow-up item</label>
        <input
          id={titleInputId}
          type="text"
          className="reader-tasks__input"
          value={title}
          placeholder="Add a review follow-up or sign-off..."
          onChange={event => setTitle(event.target.value)}
        />

        <div className="reader-tasks__composer-row">
          <label htmlFor={sourceId} className="reader-sr-only">Follow-up source</label>
          <select
            id={sourceId}
            className="reader-tasks__select"
            value={source}
            onChange={event => setSource(event.target.value)}
          >
            {READER_TASK_SOURCES.map(option => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>

          <label htmlFor={priorityId} className="reader-sr-only">Follow-up priority</label>
          <select
            id={priorityId}
            className="reader-tasks__select"
            value={priority}
            onChange={event => setPriority(event.target.value)}
          >
            {READER_TASK_PRIORITIES.map(option => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
        </div>

        <div className="reader-tasks__composer-footer">
          <label htmlFor={ownerId} className="reader-sr-only">Owner or reference</label>
          <input
            id={ownerId}
            type="text"
            className="reader-tasks__owner-input"
            value={owner}
            placeholder="Owner or ref (optional)"
            onChange={event => setOwner(event.target.value)}
          />
          <button type="submit" className="reader-tasks__add-btn" disabled={!title.trim()}>
            <FaPlus aria-hidden="true" />
            <span>Add</span>
          </button>
        </div>
      </form>

      <div className="reader-tasks__bar">
        <div className="reader-tasks__filters" role="group" aria-label="Filter follow-ups">
          {[
            { id: 'open', label: `Open (${openTasks.length})` },
            { id: 'done', label: `Done (${doneTasks.length})` },
            { id: 'all', label: `All (${tasks.length})` },
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              className={`reader-tasks__filter-btn ${filter === tab.id ? 'is-active' : ''}`}
              aria-pressed={filter === tab.id}
              onClick={() => setFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="reader-tasks__bar-actions">
          {openTasks.length > 0 && (
            <button
              type="button"
              className="reader-tasks__text-btn"
              onClick={handleCopyOpen}
            >
              {copiedSummary ? 'Copied' : 'Copy open'}
            </button>
          )}
          {doneTasks.length > 0 && (
            <button
              type="button"
              className="reader-tasks__text-btn"
              onClick={onClearCompleted}
            >
              Clear done
            </button>
          )}
        </div>
      </div>

      {visibleTasks.length > 0 ? (
        <ul className="reader-tasks__list">
          {visibleTasks.map(task => (
            <li
              key={task.id}
              className={`reader-tasks__item reader-tasks__item--${task.priority} ${task.done ? 'is-done' : ''}`}
            >
              <button
                type="button"
                className="reader-tasks__check"
                aria-pressed={Boolean(task.done)}
                aria-label={task.done ? `Mark ${task.title} open` : `Mark ${task.title} complete`}
                onClick={() => onToggleTask(task.id)}
              >
                {task.done ? <FaCheckSquare aria-hidden="true" /> : <FaRegSquare aria-hidden="true" />}
              </button>

              <div className="reader-tasks__copy">
                <span className="reader-tasks__title">{task.title}</span>
                <span className="reader-tasks__meta">
                  {task.source}
                  {' · '}
                  <span className={`reader-tasks__priority reader-tasks__priority--${task.priority}`}>
                    {task.priority}
                  </span>
                  {task.owner ? ` · ${task.owner}` : ''}
                </span>
              </div>

              <button
                type="button"
                className="reader-notes__icon-btn reader-notes__icon-btn--danger"
                aria-label={`Delete ${task.title}`}
                title="Delete follow-up"
                onClick={() => onDeleteTask(task.id)}
              >
                <FaTrashAlt aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="reader-tasks__empty">
          <p>
            {filter === 'done'
              ? 'No completed follow-ups yet.'
              : 'All clear. Add a follow-up item above to track report checks or sign-offs.'}
          </p>
        </div>
      )}
    </section>
  );
}

function ReaderToolDirectory({
  pinnedToolIds,
  activeToolCounts,
  onOpenTool,
  onTogglePinTool,
}) {
  const [query, setQuery] = useState('');
  const searchId = useId();

  const normalizedQuery = query.trim().toLowerCase();
  const matches = (tool) => {
    if (!normalizedQuery) return true;
    return (
      tool.title.toLowerCase().includes(normalizedQuery)
      || tool.description.toLowerCase().includes(normalizedQuery)
      || tool.category.toLowerCase().includes(normalizedQuery)
    );
  };

  const activeTools = READER_TOOL_CATALOG.filter(tool => tool.available && matches(tool));
  const upcomingTools = READER_TOOL_CATALOG.filter(tool => !tool.available && matches(tool));

  return (
    <section className="reader-directory" aria-label="Tool Directory">
      <p className="reader-directory__intro">
        Open any tool below or pin your favorites to the dock rail to keep the sidebar focused.
      </p>

      <div className="reader-directory__search">
        <FaSearch className="reader-directory__search-icon" aria-hidden="true" />
        <label htmlFor={searchId} className="reader-sr-only">Filter workspace tools</label>
        <input
          id={searchId}
          type="search"
          className="reader-directory__search-input"
          value={query}
          placeholder="Filter tools by name or category..."
          onChange={event => setQuery(event.target.value)}
        />
      </div>

      <div className="reader-directory__group">
        <div className="reader-directory__group-head">
          <h3>Available Tools</h3>
          <span>{activeTools.length} active</span>
        </div>

        {activeTools.length > 0 ? (
          <ul className="reader-directory__list">
            {activeTools.map(tool => {
              const Icon = READER_TOOL_ICONS[tool.iconKey] || FaStickyNote;
              const pinned = pinnedToolIds.includes(tool.id);
              const countText = activeToolCounts[tool.id];
              return (
                <li key={tool.id} className="reader-directory__item">
                  <div className="reader-directory__item-top">
                    <div className="reader-directory__identity">
                      <span className="reader-directory__icon reader-directory__icon--active" aria-hidden="true">
                        <Icon />
                      </span>
                      <div className="reader-directory__titles">
                        <h4>{tool.title}</h4>
                        <span className="reader-directory__cat">
                          {tool.category}{countText ? ` · ${countText}` : ''}
                        </span>
                      </div>
                    </div>

                    <div className="reader-directory__controls">
                      <button
                        type="button"
                        className={`reader-notes__icon-btn ${pinned ? 'is-pinned' : ''}`}
                        aria-pressed={pinned}
                        aria-label={pinned ? `Unpin ${tool.title} from dock` : `Pin ${tool.title} to dock`}
                        title={pinned ? 'Pinned to dock' : 'Pin to dock'}
                        onClick={() => onTogglePinTool(tool.id)}
                      >
                        <FaThumbtack aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="reader-directory__open-btn"
                        onClick={() => onOpenTool(tool.id)}
                      >
                        Open
                      </button>
                    </div>
                  </div>
                  <p className="reader-directory__desc">{tool.description}</p>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="reader-directory__empty">No active tools match “{query}”.</p>
        )}
      </div>

      <div className="reader-directory__group">
        <div className="reader-directory__group-head">
          <h3>Upcoming Tools</h3>
          <span>Planned</span>
        </div>

        {upcomingTools.length > 0 ? (
          <ul className="reader-upcoming__list">
            {upcomingTools.map(tool => {
              const Icon = READER_TOOL_ICONS[tool.iconKey] || FaBookmark;
              return (
                <li key={tool.id} className="reader-upcoming__item">
                  <span className="reader-upcoming__icon" aria-hidden="true">
                    <Icon />
                  </span>
                  <div className="reader-upcoming__copy">
                    <div className="reader-upcoming__row">
                      <h4>{tool.title}</h4>
                      <span className="reader-upcoming__status">{tool.category} · Planned</span>
                    </div>
                    <p>{tool.description}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="reader-directory__empty">No upcoming tools match “{query}”.</p>
        )}
      </div>
    </section>
  );
}

function ReaderWorkspace({ session, companionApps, links, hubId, headingRef }) {
  const actorId = session?.actor_id || 'user';
  const tenantId = session?.tenant_id || 'Local workspace';

  const [notes, setNotes] = useState(() => loadReaderNotes(actorId));
  const [activeNoteId, setActiveNoteId] = useState(() => {
    const initial = sortReaderNotes(loadReaderNotes(actorId));
    return initial[0]?.id || null;
  });
  const [tasks, setTasks] = useState(() => loadReaderTasks(actorId));
  const [toolPrefs, setToolPrefs] = useState(() => loadReaderToolPrefs(actorId));

  useEffect(() => {
    const loadedNotes = loadReaderNotes(actorId);
    const orderedNotes = sortReaderNotes(loadedNotes);
    setNotes(loadedNotes);
    setActiveNoteId(orderedNotes[0]?.id || null);
    setTasks(loadReaderTasks(actorId));
    setToolPrefs(loadReaderToolPrefs(actorId));
  }, [actorId]);

  useEffect(() => {
    saveReaderNotes(actorId, notes);
  }, [actorId, notes]);

  useEffect(() => {
    saveReaderTasks(actorId, tasks);
  }, [actorId, tasks]);

  useEffect(() => {
    saveReaderToolPrefs(actorId, toolPrefs);
  }, [actorId, toolPrefs]);

  const handleCreateNote = () => {
    const now = new Date().toISOString();
    const nextNote = {
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: 'Untitled note',
      category: 'Report Review',
      body: '',
      pinned: false,
      updatedAt: now,
    };
    setNotes(prev => [nextNote, ...prev]);
    setActiveNoteId(nextNote.id);
  };

  const handleUpdateNote = (noteId, patch) => {
    const now = new Date().toISOString();
    setNotes(prev => prev.map(item => (
      item.id === noteId ? { ...item, ...patch, updatedAt: now } : item
    )));
  };

  const handleTogglePinNote = (noteId) => {
    setNotes(prev => prev.map(item => (
      item.id === noteId ? { ...item, pinned: !item.pinned } : item
    )));
  };

  const handleDeleteNote = (noteId) => {
    setNotes(prev => {
      const remaining = prev.filter(item => item.id !== noteId);
      if (activeNoteId === noteId) {
        const nextOrdered = sortReaderNotes(remaining);
        setActiveNoteId(nextOrdered[0]?.id || null);
      }
      return remaining;
    });
  };

  const handleAddTask = ({ title, source, priority, owner }) => {
    const nextTask = {
      id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      source,
      priority,
      owner,
      done: false,
      createdAt: new Date().toISOString(),
    };
    setTasks(prev => [nextTask, ...prev]);
  };

  const handleToggleTask = (taskId) => {
    setTasks(prev => prev.map(item => (
      item.id === taskId ? { ...item, done: !item.done } : item
    )));
  };

  const handleDeleteTask = (taskId) => {
    setTasks(prev => prev.filter(item => item.id !== taskId));
  };

  const handleClearCompletedTasks = () => {
    setTasks(prev => prev.filter(item => !item.done));
  };

  const handleToggleCollapse = () => {
    setToolPrefs(prev => ({ ...prev, collapsed: !prev.collapsed }));
  };

  const handleSelectDockTool = (toolId) => {
    setToolPrefs(prev => {
      if (!prev.collapsed && prev.activeToolId === toolId) {
        return { ...prev, collapsed: true };
      }
      return { ...prev, collapsed: false, activeToolId: toolId };
    });
  };

  const handleOpenToolFromDirectory = (toolId) => {
    setToolPrefs(prev => ({ ...prev, collapsed: false, activeToolId: toolId }));
  };

  const handleTogglePinTool = (toolId) => {
    setToolPrefs(prev => {
      const exists = prev.pinnedToolIds.includes(toolId);
      const nextPinned = exists
        ? prev.pinnedToolIds.filter(id => id !== toolId)
        : [...prev.pinnedToolIds, toolId];
      return { ...prev, pinnedToolIds: nextPinned };
    });
  };

  const enabledAppsCount = companionApps.filter(app => app.localLaunch && links[app.id]).length;
  const openTasksCount = tasks.filter(item => !item.done).length;
  const pinnedTools = READER_TOOL_CATALOG.filter(
    tool => tool.available && toolPrefs.pinnedToolIds.includes(tool.id)
  );
  const activeToolMeta = READER_TOOL_CATALOG.find(tool => tool.id === toolPrefs.activeToolId);
  const drawerHeading = toolPrefs.activeToolId === 'directory'
    ? 'Tool Directory'
    : activeToolMeta?.title || 'Working Notes';
  const drawerKicker = toolPrefs.activeToolId === 'directory'
    ? 'Organize Tools'
    : activeToolMeta?.category || 'Workspace Tool';

  const activeToolCounts = {
    notes: `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`,
    tasks: `${openTasksCount} open`,
  };
  const railBadgeCount = {
    notes: notes.length,
    tasks: openTasksCount,
  };

  return (
    <div
      className="reader-workspace"
      data-tools-collapsed={toolPrefs.collapsed ? '' : undefined}
    >
      <div className="reader-workspace__stage">
        <section className="reader-hero" aria-label="Account overview">
          <p className="reader-hero__eyebrow">
            <span className="reader-hero__eyebrow-rule" aria-hidden="true" />
            Account Workspace · Reader Access
          </p>
          <h1 id="platform-hub-title" ref={headingRef} tabIndex={-1}>
            Datastream
          </h1>
          <p className="reader-hero__lead">
            Open documents in Slipstream or read the reports shared with you in Publishing Portal. Keep structured working notes and review follow-ups in the collapsible side dock.
          </p>

          <dl className="reader-ledger" aria-label="Session summary">
            <div className="reader-ledger__item">
              <dt>Account</dt>
              <dd>{actorId}</dd>
            </div>
            <div className="reader-ledger__item">
              <dt>Access tier</dt>
              <dd>Reader</dd>
            </div>
            <div className="reader-ledger__item">
              <dt>Environment</dt>
              <dd>{tenantId}</dd>
            </div>
            <div className="reader-ledger__item">
              <dt>Enabled apps</dt>
              <dd>{enabledAppsCount} of {companionApps.length}</dd>
            </div>
            <div className="reader-ledger__item">
              <dt>Notes · Open</dt>
              <dd>{notes.length} · {openTasksCount}</dd>
            </div>
          </dl>
        </section>

        <section className="platform-hub__apps-section reader-apps" aria-label="Platform applications">
          <div className="reader-section-head">
            <span className="reader-section-head__title">Assigned Applications</span>
            <span className="reader-section-head__meta">Role-scoped access</span>
          </div>

          <div className="reader-apps__grid">
            {companionApps.map(app => {
              const Icon = APP_ICONS[app.iconKey] || FaRegFileAlt;
              const specs = READER_APP_SPECS[app.id];
              const localLaunch = app.localLaunch && links[app.id];
              return (
                <article
                  key={app.id}
                  aria-labelledby={`platform-app-${app.id}`}
                  className="reader-app-card"
                >
                  <div className="reader-app-card__top">
                    <div className="reader-app-card__identity">
                      <span className="reader-app-card__icon">
                        <Icon aria-hidden="true" />
                      </span>
                      <span className="reader-app-card__eyebrow">{app.eyebrow}</span>
                    </div>
                    <span
                      className="reader-app-card__status"
                      data-available={localLaunch ? '' : undefined}
                    >
                      {localLaunch ? 'Local' : 'Planned'}
                    </span>
                  </div>

                  <div className="reader-app-card__body">
                    <h2 id={`platform-app-${app.id}`}>{app.name}</h2>
                    <p className="reader-app-card__desc">{app.description}</p>
                  </div>

                  {specs && (
                    <p className="reader-app-card__specs" aria-label={`${app.name} capabilities`}>
                      {specs.join('  ·  ')}
                    </p>
                  )}

                  {localLaunch && (
                    <div className="reader-app-card__footer">
                      <a
                        className="reader-app-card__launch"
                        href={localLaunch.href}
                        rel="noreferrer"
                        aria-describedby={`${hubId}-${app.id}-startup`}
                      >
                        <span>Open local {app.name}</span>
                        <FaArrowRight aria-hidden="true" />
                      </a>
                      <p id={`${hubId}-${app.id}-startup`} className="reader-app-card__startup">
                        {app.localLaunch.startup}
                      </p>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>

        <ReaderReviewGraphic />
      </div>

      {/* Collapsible Side Tool Dock + Organized Activity Rail */}
      <aside
        className="reader-tools"
        data-collapsed={toolPrefs.collapsed ? '' : undefined}
        aria-label="Workspace tools"
      >
        {!toolPrefs.collapsed && (
          <div className="reader-tools__drawer">
            <div className="reader-tools__drawer-head">
              <div className="reader-tools__title-group">
                <span className="reader-tools__kicker">
                  <span className="reader-tools__kicker-rule" aria-hidden="true" />
                  {drawerKicker}
                </span>
                <h2>{drawerHeading}</h2>
              </div>

              <button
                type="button"
                className="reader-tools__collapse-btn"
                onClick={handleToggleCollapse}
                aria-label="Hide tool panel"
                title="Hide tool panel"
              >
                <FaChevronRight aria-hidden="true" />
              </button>
            </div>

            <div className="reader-tools__drawer-body">
              {toolPrefs.activeToolId === 'notes' && (
                <ReaderNotesPanel
                  notes={notes}
                  activeNoteId={activeNoteId}
                  onSelectNote={setActiveNoteId}
                  onCreateNote={handleCreateNote}
                  onUpdateNote={handleUpdateNote}
                  onTogglePin={handleTogglePinNote}
                  onDeleteNote={handleDeleteNote}
                />
              )}

              {toolPrefs.activeToolId === 'tasks' && (
                <ReaderTasksPanel
                  tasks={tasks}
                  onAddTask={handleAddTask}
                  onToggleTask={handleToggleTask}
                  onDeleteTask={handleDeleteTask}
                  onClearCompleted={handleClearCompletedTasks}
                />
              )}

              {toolPrefs.activeToolId === 'directory' && (
                <ReaderToolDirectory
                  pinnedToolIds={toolPrefs.pinnedToolIds}
                  activeToolCounts={activeToolCounts}
                  onOpenTool={handleOpenToolFromDirectory}
                  onTogglePinTool={handleTogglePinTool}
                />
              )}
            </div>
          </div>
        )}

        <nav className="reader-tools__rail" aria-label="Tool dock">
          <button
            type="button"
            className="reader-rail__toggle"
            aria-expanded={!toolPrefs.collapsed}
            aria-label={toolPrefs.collapsed ? 'Expand workspace tools' : 'Collapse workspace tools'}
            title={toolPrefs.collapsed ? 'Expand tools sidebar' : 'Collapse tools sidebar'}
            onClick={handleToggleCollapse}
          >
            {toolPrefs.collapsed ? <FaChevronLeft aria-hidden="true" /> : <FaChevronRight aria-hidden="true" />}
          </button>

          <span className="reader-rail__sep" aria-hidden="true" />

          <div className="reader-rail__tools">
            {pinnedTools.map(tool => {
              const Icon = READER_TOOL_ICONS[tool.iconKey] || FaStickyNote;
              const isSelected = !toolPrefs.collapsed && toolPrefs.activeToolId === tool.id;
              const badge = railBadgeCount[tool.id];
              return (
                <button
                  key={tool.id}
                  type="button"
                  className={`reader-rail__btn ${isSelected ? 'is-active' : ''}`}
                  aria-pressed={isSelected}
                  aria-label={tool.title}
                  title={tool.title}
                  onClick={() => handleSelectDockTool(tool.id)}
                >
                  <Icon aria-hidden="true" />
                  <span className="reader-rail__btn-label">{tool.shortLabel}</span>
                  {badge > 0 && (
                    <span className="reader-rail__count" aria-hidden="true">{badge}</span>
                  )}
                </button>
              );
            })}
          </div>

          <span className="reader-rail__sep reader-rail__sep--bottom" aria-hidden="true" />

          <button
            type="button"
            className={`reader-rail__btn reader-rail__btn--directory ${!toolPrefs.collapsed && toolPrefs.activeToolId === 'directory' ? 'is-active' : ''}`}
            aria-pressed={!toolPrefs.collapsed && toolPrefs.activeToolId === 'directory'}
            aria-label="Tool Directory"
            title="Organize & browse tools"
            onClick={() => handleSelectDockTool('directory')}
          >
            <FaThLarge aria-hidden="true" />
            <span className="reader-rail__btn-label">All tools</span>
          </button>
        </nav>
      </aside>
    </div>
  );
}

const COMPANION_FILTER_THRESHOLD = 6;

const APP_TONES = {
  slipstream: 'teal',
  'context-ledger': 'cobalt',
  'publishing-portal': 'emerald',
};

const FALLBACK_TONES = ['teal', 'cobalt', 'emerald', 'amber'];

const GUIDE_ICONS = {
  'first-dataset': FaRegFileAlt,
  'model-analytics': FaChartBar,
  'ai-chat-bi': FaLightbulb,
  'ml-experiment': FaBrain,
};

const WORKFLOW = [
  { label: 'Prepare', Icon: FaLayerGroup },
  { label: 'Analyze', Icon: FaChartBar },
  { label: 'Verify', Icon: FaShieldAlt },
  { label: 'Publish', Icon: FaRegFileAlt },
];

function GuideSteps({ guide }) {
  return (
    <ol className="platform-hub__steps">
      {guide.steps.map(step => (
        <li key={step.number} className="platform-hub__step">
          <span className="platform-hub__step-num" aria-hidden="true">{step.number}</span>
          <h4>{step.title}</h4>
          <p>{step.detail}</p>
        </li>
      ))}
    </ol>
  );
}

function PlatformApplicationsSection({ featuredApp, companionApps, links, hubId }) {
  const [appQuery, setAppQuery] = useState('');
  const [openHintId, setOpenHintId] = useState(null);
  const [dismissedHintId, setDismissedHintId] = useState(null);
  const searchInputId = useId();
  const sectionRef = useRef(null);

  const devstreamLink = links.devstream;
  const showFilter = companionApps.length > COMPANION_FILTER_THRESHOLD;
  const normalizedQuery = showFilter ? appQuery.trim().toLowerCase() : '';

  const visibleCompanions = useMemo(() => {
    if (!normalizedQuery) return companionApps;
    return companionApps.filter(app => (
      app.name.toLowerCase().includes(normalizedQuery)
      || (app.eyebrow && app.eyebrow.toLowerCase().includes(normalizedQuery))
      || app.launchHint?.toLowerCase().includes(normalizedQuery)
      || (app.description && app.description.toLowerCase().includes(normalizedQuery))
    ));
  }, [companionApps, normalizedQuery]);

  useEffect(() => {
    if (!openHintId) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpenHintId(null);
        setDismissedHintId(openHintId);
      }
    };

    const handlePointerDown = (event) => {
      const openHintEl = sectionRef.current?.querySelector(`[data-hint-app="${openHintId}"]`);
      if (openHintEl && !openHintEl.contains(event.target)) {
        setOpenHintId(null);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [openHintId]);

  useEffect(() => {
    if (openHintId && !visibleCompanions.some(app => app.id === openHintId)) {
      setOpenHintId(null);
    }
  }, [openHintId, visibleCompanions]);

  return (
    <section
      ref={sectionRef}
      className="platform-hub__apps-section platform-hub__dock"
      aria-label="Platform applications"
    >
      {featuredApp && (() => {
        const Icon = APP_ICONS[featuredApp.iconKey] || FaChartBar;
        const isAvailable = Boolean(devstreamLink);
        return (
          <article
            key={featuredApp.id}
            aria-labelledby={`platform-app-${featuredApp.id}`}
            className="platform-hub__studio"
            data-featured=""
            data-available={isAvailable ? '' : undefined}
          >
            <div className="platform-hub__studio-top">
              <div className="platform-hub__studio-lead">
                <span className="platform-hub__studio-icon">
                  <Icon aria-hidden="true" />
                </span>

                <div className="platform-hub__studio-copy">
                  <div className="platform-hub__studio-title-line">
                    <h2 id={`platform-app-${featuredApp.id}`}>{featuredApp.name}</h2>
                    {featuredApp.eyebrow && (
                      <span className="platform-hub__studio-eyebrow">{featuredApp.eyebrow}</span>
                    )}
                    <span
                      className="platform-hub__status"
                      data-available={isAvailable ? '' : undefined}
                    >
                      {isAvailable ? 'Available' : 'Planned'}
                    </span>
                  </div>
                  <p className="platform-hub__studio-desc">{featuredApp.description}</p>
                </div>
              </div>

              {devstreamLink && (
                <div className="platform-hub__studio-action">
                  <a className="platform-hub__launch" {...devstreamLink}>
                    <span>Open {featuredApp.name}</span>
                    <FaArrowRight className="platform-hub__launch-arrow" aria-hidden="true" />
                  </a>
                </div>
              )}
            </div>

            {Array.isArray(featuredApp.capabilities) && featuredApp.capabilities.length > 0 && (
              <details className="platform-hub__tools">
                <summary>Studio tools</summary>
                <ul className="platform-hub__studio-caps" aria-label={`${featuredApp.name} capabilities`}>
                  {featuredApp.capabilities.map(capability => (
                    <li key={capability}>{capability}</li>
                  ))}
                </ul>
              </details>
            )}
          </article>
        );
      })()}

      {showFilter && (
        <div className="platform-hub__dock-toolbar">
          <span className="platform-hub__dock-label" aria-live="polite">
            {normalizedQuery
              ? `Applications · ${visibleCompanions.length} of ${companionApps.length}`
              : `Applications · ${companionApps.length}`}
          </span>
          <div className="platform-hub__apps-filter">
            <FaSearch className="platform-hub__apps-filter-icon" aria-hidden="true" />
            <label htmlFor={searchInputId} className="platform-hub__sr-only">
              Filter applications
            </label>
            <input
              id={searchInputId}
              type="search"
              className="platform-hub__apps-filter-input"
              value={appQuery}
              placeholder="Filter apps..."
              onChange={event => setAppQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape' && appQuery) {
                  event.preventDefault();
                  setAppQuery('');
                }
              }}
            />
          </div>
        </div>
      )}

      {visibleCompanions.length > 0 ? (
        <div className="platform-hub__companions">
          {visibleCompanions.map((app, index) => {
            const Icon = APP_ICONS[app.iconKey] || FaLayerGroup;
            const localLaunch = app.localLaunch && links[app.id];
            const isLocal = Boolean(localLaunch);
            const startupId = `${hubId}-${app.id}-startup`;
            const tone = APP_TONES[app.id] || FALLBACK_TONES[index % FALLBACK_TONES.length];
            const isHintOpen = openHintId === app.id;
            const isHintDismissed = dismissedHintId === app.id;
            return (
              <article
                key={app.id}
                aria-labelledby={`platform-app-${app.id}`}
                className="platform-hub__companion"
                data-available={isLocal ? '' : undefined}
                data-tone={tone}
                data-hint-open={isHintOpen ? '' : undefined}
              >
                <div className="platform-hub__tile-head">
                  <span className="platform-hub__tile-icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <div className="platform-hub__tile-titles">
                    <h2 id={`platform-app-${app.id}`}>{app.name}</h2>
                    {app.eyebrow && (
                      <span className="platform-hub__tile-eyebrow">{app.eyebrow}</span>
                    )}
                  </div>
                </div>

                <p className="platform-hub__tile-desc">
                  {isLocal && app.launchHint ? app.launchHint : app.description}
                </p>

                {isLocal ? (
                  <div
                    className="platform-hub__tile-foot"
                    data-hint-dismissed={isHintDismissed ? '' : undefined}
                    onMouseLeave={() => {
                      if (dismissedHintId === app.id) setDismissedHintId(null);
                    }}
                    onBlur={event => {
                      if (!event.currentTarget.contains(event.relatedTarget) && dismissedHintId === app.id) {
                        setDismissedHintId(null);
                      }
                    }}
                    onKeyDown={event => {
                      if (event.key === 'Escape') {
                        setOpenHintId(null);
                        setDismissedHintId(app.id);
                      }
                    }}
                  >
                    <span className="platform-hub__status" data-available="">Local</span>
                    <div
                      className="platform-hub__tile-hint"
                      data-hint-app={app.id}
                      data-open={isHintOpen ? '' : undefined}
                    >
                      <button
                        type="button"
                        className="platform-hub__tile-hint-label"
                        aria-expanded={isHintOpen}
                        aria-controls={startupId}
                        onClick={() => {
                          setDismissedHintId(isHintOpen ? app.id : null);
                          setOpenHintId(isHintOpen ? null : app.id);
                        }}
                      >
                        <FaInfoCircle aria-hidden="true" />
                        <span className="platform-hub__sr-only">Startup note for {app.name}</span>
                      </button>
                      <p id={startupId} className="platform-hub__tile-tip">
                        {app.localLaunch.startup}
                      </p>
                    </div>

                    <a
                      className="platform-hub__tile-launch"
                      href={localLaunch.href}
                      onClick={localLaunch.onClick}
                      rel="noreferrer"
                      aria-describedby={startupId}
                    >
                      <span>
                        Open<span className="platform-hub__sr-only"> local {app.name}</span>
                      </span>
                      <FaArrowRight className="platform-hub__launch-arrow" aria-hidden="true" />
                    </a>
                  </div>
                ) : (
                  <div className="platform-hub__tile-foot">
                    <span className="platform-hub__status">Planned</span>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : showFilter && normalizedQuery ? (
        <div className="platform-hub__apps-empty">
          <p>No applications match “{appQuery}”.</p>
          <button
            type="button"
            className="platform-hub__text-btn"
            onClick={() => setAppQuery('')}
          >
            Clear filter
          </button>
        </div>
      ) : null}
    </section>
  );
}

export default function PlatformHub({ links = {}, headingRef, applications = PLATFORM_APPLICATIONS }) {
  const account = useDatastreamAccount();
  const reader = isReader(account?.session);
  const { isDark, palette, handleToggleTheme, handleSelectPalette } = useHubTheme();
  const [activeVisualId, setActiveVisualId] = useState(PLATFORM_VISUALS[0].id);
  const [activeDockTab, setActiveDockTab] = useState('context');
  const [activeTopicId, setActiveTopicId] = useState(CONTEXT_TOPICS[0].id);
  const [activeGuideId, setActiveGuideId] = useState(GUIDANCE_PLAYBOOKS[0].id);
  const [accountOpen, setAccountOpen] = useState(false);

  const hubId = useId();
  const accountPanelRef = useRef(null);
  const accountTriggerRef = useRef(null);
  const dockTabRefs = useRef({});

  useEffect(() => {
    if (!accountOpen) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setAccountOpen(false);
        accountTriggerRef.current?.focus();
      }
    };

    const handlePointerDown = (event) => {
      if (
        accountPanelRef.current
        && !accountPanelRef.current.contains(event.target)
        && accountTriggerRef.current
        && !accountTriggerRef.current.contains(event.target)
      ) {
        setAccountOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [accountOpen]);

  const openTopic = (topicId) => {
    setActiveTopicId(topicId);
    setActiveDockTab('context');
    setAccountOpen(false);
  };

  const openGuide = (guideId) => {
    setActiveGuideId(guideId);
    setActiveDockTab('guides');
  };

  const activeVisual = PLATFORM_VISUALS.find(item => item.id === activeVisualId) || PLATFORM_VISUALS[0];
  const activeTopic = CONTEXT_TOPICS.find(item => item.id === activeTopicId) || CONTEXT_TOPICS[0];
  const activeGuide = GUIDANCE_PLAYBOOKS.find(item => item.id === activeGuideId) || GUIDANCE_PLAYBOOKS[0];
  const featuredApp = !reader && applications.find(item => item.featured);
  const companionApps = applications.filter(item => reader
    ? ['slipstream', 'publishing-portal'].includes(item.id) || (item.id === 'context-ledger' && links[item.id])
    : !item.featured && (item.id !== 'admin' || (account?.session?.can_admin && links.admin)));

  return (
    <main
      className="platform-hub"
      data-reader={reader ? '' : undefined}
      data-hub-palette={palette}
      aria-labelledby="platform-hub-title"
    >
      {/* Full-Bleed Borderless Top Bar */}
      <header className="platform-hub__topbar" aria-label="Platform controls">
        <div className="platform-hub__brand">
          <img className="platform-hub__brand-mark" src={`${process.env.PUBLIC_URL || ''}/stream-mark.png`} alt="" />
          <span className="platform-hub__brand-name">Datastream</span>
          <span className="platform-hub__session-note">
            <span className="platform-hub__session-dot" aria-hidden="true" />
            Local workspace
          </span>
        </div>

        <div className="platform-hub__controls">
          <div className="platform-hub__palette-group" role="group" aria-label="Color theme">
            {HUB_COLOR_THEMES.map(themeOption => {
              const selected = palette === themeOption.id;
              return (
                <button
                  key={themeOption.id}
                  type="button"
                  className={`platform-hub__swatch ${selected ? 'is-selected' : ''}`}
                  aria-pressed={selected}
                  aria-label={`${themeOption.label} color theme`}
                  title={themeOption.label}
                  onClick={() => handleSelectPalette(themeOption.id)}
                >
                  <span
                    className="platform-hub__swatch-dot"
                    style={{
                      background: `linear-gradient(135deg, ${themeOption.swatches[0]} 50%, ${themeOption.swatches[1]} 50%)`,
                    }}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>

          <span className="platform-hub__control-sep" aria-hidden="true" />

          <button
            type="button"
            className="platform-hub__mode-toggle"
            onClick={handleToggleTheme}
            aria-pressed={!isDark}
            aria-label={`Switch to ${isDark ? 'light' : 'dark'} mode`}
            title={`Switch to ${isDark ? 'light' : 'dark'} mode`}
          >
            {isDark ? <FaSun aria-hidden="true" /> : <FaMoon aria-hidden="true" />}
            <span>{isDark ? 'Light' : 'Dark'}</span>
          </button>

          {account ? <DatastreamAccount /> : <div className="platform-hub__account-wrap">
            <button
              ref={accountTriggerRef}
              type="button"
              className={`platform-hub__account-btn ${accountOpen ? 'is-open' : ''}`}
              aria-expanded={accountOpen}
              aria-controls={`${hubId}-account-panel`}
              onClick={() => setAccountOpen(open => !open)}
            >
              <AccountGlyph size={16} />
              <span>Sign-in preview</span>
              <span className="platform-hub__mini-tag">Planned</span>
            </button>

            {accountOpen && (
              <div
                id={`${hubId}-account-panel`}
                ref={accountPanelRef}
                className="platform-hub__account-panel"
                role="region"
                aria-label="Account and identity preview"
              >
                <div className="platform-hub__account-head">
                  <div>
                    <span className="platform-hub__kicker-inline">Identity roadmap</span>
                    <h2>Sign-in &amp; Identity</h2>
                  </div>
                  <button
                    type="button"
                    className="platform-hub__icon-close"
                    aria-label="Close sign-in preview"
                    onClick={() => {
                      setAccountOpen(false);
                      accountTriggerRef.current?.focus();
                    }}
                  >
                    <FaTimes aria-hidden="true" />
                  </button>
                </div>

                <div className="platform-hub__account-current">
                  <span className="platform-hub__status" data-available="">
                    {ACCOUNT_PREVIEW.currentMode}
                  </span>
                  <p>{ACCOUNT_PREVIEW.currentDescription}</p>
                </div>

                <ul className="platform-hub__account-list">
                  {ACCOUNT_PREVIEW.plannedItems.map(item => (
                    <li key={item.title}>
                      <strong>{item.title}</strong>
                      <span>{item.detail}</span>
                    </li>
                  ))}
                </ul>

                <div className="platform-hub__account-actions">
                  <button type="button" className="platform-hub__ghost-disabled" disabled>
                    <FaLock aria-hidden="true" /> Continue with Google / SSO (Planned)
                  </button>
                  <button
                    type="button"
                    className="platform-hub__text-btn"
                    onClick={() => openTopic('identity-memory')}
                  >
                    Read Login &amp; Memory context <FaArrowRight aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>}
        </div>
      </header>

      {/* Dedicated Business-User Reader Workspace vs. Full Developer Platform Hub */}
      {reader ? (
        <ReaderWorkspace
          session={account?.session}
          companionApps={companionApps}
          links={links}
          hubId={hubId}
          headingRef={headingRef}
        />
      ) : (
      <div className="platform-hub__canvas">
        {/* Left Main Stage (~62%): Open Hero, Applications, and Borderless Knowledge Band */}
        <div className="platform-hub__stage">
          <section className="platform-hub__hero" aria-label="Platform introduction">
            <h1 id="platform-hub-title" ref={headingRef} tabIndex={-1}>
              Datastream
            </h1>
          </section>

          {/* Applications Suite */}
          <PlatformApplicationsSection
            featuredApp={featuredApp}
            companionApps={companionApps}
            links={links}
            hubId={hubId}
          />

          {/* Open, Borderless Knowledge & Roadmap Band */}
          {!reader && <section className="platform-hub__knowledge" aria-label="Context, guidance, and roadmap">
            <div className="platform-hub__knowledge-bar">
              <div className="platform-hub__tabs" role="tablist" aria-label="Platform information views">
                {DOCK_TABS.map((tab, index) => {
                  const selected = activeDockTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={node => { dockTabRefs.current[tab.id] = node; }}
                      type="button"
                      role="tab"
                      id={`${hubId}-tab-${tab.id}`}
                      tabIndex={selected ? 0 : -1}
                      aria-selected={selected}
                      aria-controls={`${hubId}-panel-${tab.id}`}
                      className={`platform-hub__tab ${selected ? 'is-active' : ''}`}
                      onClick={() => setActiveDockTab(tab.id)}
                      onKeyDown={event => {
                        let nextIndex = null;
                        if (event.key === 'ArrowRight') nextIndex = (index + 1) % DOCK_TABS.length;
                        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + DOCK_TABS.length) % DOCK_TABS.length;
                        else if (event.key === 'Home') nextIndex = 0;
                        else if (event.key === 'End') nextIndex = DOCK_TABS.length - 1;
                        if (nextIndex === null) return;
                        event.preventDefault();
                        const nextTab = DOCK_TABS[nextIndex];
                        setActiveDockTab(nextTab.id);
                        dockTabRefs.current[nextTab.id]?.focus();
                      }}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tab 1: Topic Context */}
            {activeDockTab === 'context' && (
              <div
                id={`${hubId}-panel-context`}
                role="tabpanel"
                aria-labelledby={`${hubId}-tab-context`}
                className="platform-hub__tab-panel platform-hub__topics"
              >
                <div className="platform-hub__subnav" role="group" aria-label="Platform context topics">
                  {CONTEXT_TOPICS.map(topic => {
                    const selected = topic.id === activeTopic.id;
                    return (
                      <button
                        key={topic.id}
                        type="button"
                        className={`platform-hub__topic-pill ${selected ? 'is-active' : ''}`}
                        aria-pressed={selected}
                        onClick={() => setActiveTopicId(topic.id)}
                      >
                        <span
                          className={`platform-hub__topic-dot ${topic.availableNow ? 'is-live' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{topic.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="platform-hub__context-columns" key={activeTopic.id}>
                  <div className="platform-hub__context-lead">
                    {activeTopic.id !== 'architecture' && (
                      <span className="platform-hub__status" data-available={activeTopic.availableNow ? '' : undefined}>
                        {activeTopic.status}
                      </span>
                    )}
                    <h3>{activeTopic.title}</h3>
                    {activeTopic.id === 'architecture' ? (
                      <ol className="platform-hub__flow">
                        {WORKFLOW.map(({ label, Icon }) => (
                          <li key={label}>
                            <Icon aria-hidden="true" />
                            {label}
                          </li>
                        ))}
                      </ol>
                    ) : <p>{activeTopic.summary}</p>}
                  </div>
                  <div className="platform-hub__topic-actions">
                    <details>
                      <summary>Details</summary>
                      <ul className="platform-hub__editorial-list">
                        {activeTopic.points.map(point => (
                          <li key={point}>
                            <FaCheck aria-hidden="true" />
                            <span>{point}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                    <button
                      type="button"
                      className="platform-hub__inline-action"
                      onClick={() => openGuide(activeTopic.relatedGuideId)}
                    >
                      <FaBookOpen aria-hidden="true" /> Open guide
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 2: How-To Guides */}
            {activeDockTab === 'guides' && (
              <div
                id={`${hubId}-panel-guides`}
                role="tabpanel"
                aria-labelledby={`${hubId}-tab-guides`}
                className="platform-hub__tab-panel"
              >
                <div className="platform-hub__subnav" role="group" aria-label="How-to guides">
                  {GUIDANCE_PLAYBOOKS.map(guide => {
                    const selected = guide.id === activeGuide.id;
                    return (
                      <button
                        key={guide.id}
                        type="button"
                        className={`platform-hub__topic-pill ${selected ? 'is-active' : ''}`}
                        aria-pressed={selected}
                        onClick={() => setActiveGuideId(guide.id)}
                      >
                        <span>{guide.shortTitle}</span>
                        <span className="platform-hub__pill-duration">{guide.duration}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="platform-hub__guide-header">
                  <h3>{activeGuide.title}</h3>
                  <p className="platform-hub__guide-tip">
                    <FaLightbulb aria-hidden="true" /> {activeGuide.tip}
                  </p>
                </div>

                <GuideSteps guide={activeGuide} />
              </div>
            )}

            {/* Tab 3: Planned Roadmap */}
            {activeDockTab === 'roadmap' && (
              <div
                id={`${hubId}-panel-roadmap`}
                role="tabpanel"
                aria-labelledby={`${hubId}-tab-roadmap`}
                className="platform-hub__tab-panel"
              >
                <div className="platform-hub__roadmap-grid">
                  {FUTURE_CAPABILITIES.map(item => {
                    const Icon = ROADMAP_ICONS[item.iconKey] || FaShieldAlt;
                    return (
                      <div key={item.id} className="platform-hub__roadmap-item">
                        <div className="platform-hub__roadmap-head">
                          <span className="platform-hub__roadmap-icon">
                            <Icon aria-hidden="true" />
                          </span>
                          <h3>{item.title}</h3>
                          <span className="platform-hub__status">{item.stage}</span>
                        </div>
                        <p>{item.summary}</p>
                        <button
                          type="button"
                          className="platform-hub__inline-action"
                          onClick={() => openTopic(item.topicId)}
                        >
                          Context <FaArrowRight aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>}
        </div>

        {/* Right Full-Height Editorial Visual Showcase Rail (~38%) */}
        {!reader && <aside className="platform-hub__showcase" aria-label="Platform visual overview">
          <figure className="platform-hub__showcase-figure">
            <div className="platform-hub__showcase-media">
              <img src={activeVisual.src} alt={activeVisual.alt} width="1376" height="768" />
            </div>

            <div className="platform-hub__visual-switcher" role="group" aria-label="Platform visual previews">
              {PLATFORM_VISUALS.map(visual => {
                const selected = visual.id === activeVisual.id;
                return (
                  <button
                    key={visual.id}
                    type="button"
                    className={`platform-hub__visual-btn ${selected ? 'is-active' : ''}`}
                    aria-pressed={selected}
                    onClick={() => setActiveVisualId(visual.id)}
                  >
                    <span>{visual.tabLabel}</span>
                  </button>
                );
              })}
            </div>

            <figcaption key={activeVisual.id} className="platform-hub__showcase-copy">
              <h2>{activeVisual.title}</h2>
              <p>{activeVisual.caption}</p>

              <details>
                <summary>Learn more</summary>
                <ul className="platform-hub__showcase-points">
                  {activeVisual.highlights.map(line => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="platform-hub__inline-action"
                  onClick={() => openTopic(activeVisual.topicId)}
                >
                  View topic <FaArrowRight aria-hidden="true" />
                </button>
              </details>
            </figcaption>
          </figure>
          <nav className="platform-hub__guide-links" aria-label="Devstream guides">
            <h2>Devstream guides</h2>
            {GUIDANCE_PLAYBOOKS.map(guide => {
              const Icon = GUIDE_ICONS[guide.id] || FaBookOpen;
              return (
                <button
                  key={guide.id}
                  type="button"
                  onClick={() => {
                    openGuide(guide.id);
                    dockTabRefs.current.guides?.focus();
                  }}
                >
                  <Icon aria-hidden="true" />
                  <span>{guide.shortTitle}</span>
                  <small>{guide.duration}</small>
                  <FaArrowRight aria-hidden="true" />
                </button>
              );
            })}
          </nav>
        </aside>}
      </div>
      )}
    </main>
  );
}
