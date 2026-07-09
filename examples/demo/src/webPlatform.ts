import type {
  Platform,
  PlatformStorage,
  FileTreeNode,
  FileTreeWatchCallbacks,
  FileTreeWatcher,
} from '@acp-components/react';

// ---------------------------------------------------------------------------
// Web Platform — backs the demo app's native-capability surface.
//
// The bridge server (examples/server) exposes file-system endpoints the demo
// proxies via Vite (/api/* → 127.0.0.1:3100):
//   GET /api/readdir?path=...   → FileTreeNode[]
//   GET /api/readfile?path=...  → { content }
//   GET /api/watch?cwd=...      → SSE stream of file change events
//
// Capabilities the browser cannot back natively fall back to browser APIs:
//   - directory picker  → window.prompt (user confirms keeping this)
//   - UI preference hints → demo storage (localStorage-backed), never ACP truth
//   - updater / restart / exportLogs → unsupported (omitted)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Server-backed file system
// ---------------------------------------------------------------------------

async function serverReadDirectory(path: string): Promise<FileTreeNode[]> {
  const res = await fetch(`/api/readdir?path=${encodeURIComponent(path)}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json();
}

async function serverReadFileContent(path: string): Promise<string> {
  const res = await fetch(`/api/readfile?path=${encodeURIComponent(path)}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  const data = await res.json() as { content: string };
  return data.content;
}

function createServerFileWatcher(callbacks: FileTreeWatchCallbacks): FileTreeWatcher {
  // One SSE EventSource per watched cwd — the server opens a chokidar watcher
  // per /api/watch?cwd=... request and tears it down when the stream closes.
  const controllers = new Map<string, AbortController>();

  const subscribe = (cwd: string) => {
    if (controllers.has(cwd)) return; // already watching
    const ctrl = new AbortController();
    controllers.set(cwd, ctrl);

    const url = `/api/watch?cwd=${encodeURIComponent(cwd)}`;
    const es = new EventSource(url);

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as { type: string; cwd: string; path: string };
        if (data.type === 'directory') {
          callbacks.onDirectoryChanged(data.cwd, data.path);
        } else {
          callbacks.onWorkspaceChanged(data.cwd);
        }
      } catch {
        // ignore malformed SSE events
      }
    };

    es.onerror = () => {
      // EventSource auto-reconnects; on hard failure the browser logs it
      es.close();
      controllers.delete(cwd);
    };

    // Aborting (via unsubscribe/dispose) closes the EventSource, which ends the
    // SSE stream and lets the server clean up its chokidar watcher.
    ctrl.signal.addEventListener('abort', () => es.close());
  };

  const unsubscribe = (cwd: string) => {
    const ctrl = controllers.get(cwd);
    if (!ctrl) return;
    ctrl.abort();
    controllers.delete(cwd);
  };

  const dispose = () => {
    for (const ctrl of controllers.values()) ctrl.abort();
    controllers.clear();
  };

  return { subscribe, unsubscribe, dispose };
}

// ---------------------------------------------------------------------------
// Locale detection — browser language. Lifted into a helper so `onLocaleChanged`
// can re-read the snapshot without referencing the Platform object itself.
// ---------------------------------------------------------------------------

function detectBrowserLocale(): string | undefined {
  try {
    return typeof navigator !== 'undefined' && navigator.language
      ? navigator.language
      : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// localStorage-backed async storage
// ---------------------------------------------------------------------------

function createLocalStorageStorage(name: string): PlatformStorage {
  // Namespacing keeps separate logical stores (i18n, workspaces, …) isolated.
  const prefix = name ? `acp:${name}:` : 'acp:';
  return {
    getItem: async (key) => {
      try {
        return localStorage.getItem(prefix + key);
      } catch {
        return null;
      }
    },
    setItem: async (key, value) => {
      try {
        localStorage.setItem(prefix + key, value);
      } catch {
        /* storage unavailable / full */
      }
    },
    removeItem: async (key) => {
      try {
        localStorage.removeItem(prefix + key);
      } catch {
        /* noop */
      }
    },
    getItemSync: (key) => {
      try {
        return localStorage.getItem(prefix + key);
      } catch {
        return null;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Demo persistence (localStorage-backed, frontend-only)
//
// Browser-local storage holds ONLY non-authoritative UI preferences: the folder
// picker's last-browsed directory (i18n/theme live in their own slices).
// ACP-derived state (workspaces/sessions/active-session/in-flight prompt) is
// seeded fresh from the server/ACP at boot and is never persisted to or restored
// from here, so a stale cache can never diverge from the server's source of
// truth.
// ---------------------------------------------------------------------------

export const demoStorage: PlatformStorage = createLocalStorageStorage('demo');

export const DEMO_STORAGE_KEYS = {
  /** Last directory the folder picker had open; used to resume there on reopen. */
  lastFolder: 'folderPicker.lastCwd',
} as const;

// ---------------------------------------------------------------------------
// Legacy ACP-storage cleanup
//
// Workspaces/sessions/active-session/in-flight prompt used to be mirrored to
// localStorage (by PlatformWorkspacesAuto under storage('workspaces') and by the
// folder picker's savedWorkspaces cache) so the demo survived without the Go
// server. With the server now authoritative those mirrors are stale and must
// never be re-seeded into the store. cleanupLegacyAcpStorage() runs once at
// boot and deletes every ACP-derived key while preserving frontend-only prefs.
// ---------------------------------------------------------------------------

// Keys previously written under the `workspaces` storage slice plus the demo's
// saved-workspace mirror. Listed explicitly so future legit keys under the same
// prefix are not swept up.
const LEGACY_ACP_STORAGE_KEYS: readonly string[] = [
  'acp:workspaces:workspaces',
  'acp:workspaces:sessions',
  'acp:workspaces:activeSessionId',
  'acp:demo:folderPicker.savedWorkspaces',
];

// Defensive patterns for historical/standalone keys that may have existed under
// other prefixes (e.g. a sessions slice or a standalone in-flight prompt marker).
const LEGACY_ACP_STORAGE_PATTERNS: readonly RegExp[] = [
  /^acp:sessions:/,
  /^acp:[^:]+:inFlightPrompt$/,
];

// Frontend-only preferences that must survive the sweep.
const PRESERVED_LOCAL_KEYS: ReadonlySet<string> = new Set([
  'acp:demo:folderPicker.lastCwd',
]);

/**
 * Remove legacy browser-local mirrors of ACP-derived state. Idempotent and safe
 * to call repeatedly (removeItem on an absent key is a no-op). Never throws — a
 * missing/unavailable localStorage is silently ignored.
 */
export function cleanupLegacyAcpStorage(): void {
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || PRESERVED_LOCAL_KEYS.has(key)) continue;
      if (
        LEGACY_ACP_STORAGE_KEYS.includes(key) ||
        LEGACY_ACP_STORAGE_PATTERNS.some((re) => re.test(key))
      ) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) localStorage.removeItem(key);
  } catch {
    /* localStorage unavailable — nothing to clean */
  }
}

// ---------------------------------------------------------------------------
// Folder-picker wizard bridge
//
// The React <FolderPickerWizard> (mounted in main.tsx) registers itself here as
// the directory-picker implementation. `openFilePicker` delegates to it when
// registered, so the prompt fallback only runs before the wizard mounts (or if
// it is absent). This keeps the Platform object — which is plain JS created
// outside React — able to surface a React-backed modal picker.
// ---------------------------------------------------------------------------

export type FolderPickerHandler = (opts?: {
  directory?: boolean;
  title?: string;
}) => Promise<string | null>;

let folderPickerHandler: FolderPickerHandler | null = null;

/** Register (or clear) the wizard-backed directory picker used by openFilePicker. */
export function setWebFolderPickerHandler(handler: FolderPickerHandler | null): void {
  folderPickerHandler = handler;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export interface WebPlatformOptions {
  openAgentSettings?: () => void;
}

export function createWebPlatform(options: WebPlatformOptions = {}): Platform {
  return {
    platform: 'web',
    os: undefined,

    fs: {
      readDirectory: serverReadDirectory,
      readFileContent: serverReadFileContent,
      // Read-only web demo — no writeFileContent.
      watchFileTree: (callbacks: FileTreeWatchCallbacks) => createServerFileWatcher(callbacks),
    },

    dialogs: {
      openLink: (url: string) => {
        window.open(url, '_blank', 'noopener,noreferrer');
      },
      openFilePicker: async (opts?: { directory?: boolean; title?: string }) => {
        // Delegate to the wizard-backed folder browser when one is mounted
        // (see <FolderPickerWizard>). Before it mounts, or if it errors, fall
        // back to a text prompt so the platform contract is always satisfied.
        if (folderPickerHandler) {
          try {
            return await folderPickerHandler(opts);
          } catch {
            /* wizard errored → fall through to prompt */
          }
        }
        const path = window.prompt('Enter project directory path:', '');
        return path?.trim() || null;
      },
      openWorkspacePicker: async () => {
        if (folderPickerHandler) {
          return folderPickerHandler({ directory: true, title: 'Choose workspace folder' });
        }
        const path = window.prompt('Enter project directory path:', '');
        return path?.trim() || null;
      },
      ...(options.openAgentSettings ? { openAgentSettings: options.openAgentSettings } : {}),
      notify: async (title: string, description?: string) => {
        // Best-effort web notification; silently no-op if disallowed.
        try {
          if (typeof Notification === 'undefined') return;
          if (Notification.permission === 'granted') {
            new Notification(title, { body: description });
          } else if (Notification.permission === 'default') {
            const perm = await Notification.requestPermission();
            if (perm === 'granted') new Notification(title, { body: description });
          }
        } catch {
          /* noop */
        }
      },
    },

    storage: (name?: string) => createLocalStorageStorage(name ?? ''),

    clipboard: {
      writeText: async (text: string) => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          // Clipboard API unavailable / denied — silently no-op. UI surfaces
          // its own failure state; the platform contract is best-effort.
        }
      },
      readText: async () => {
        try {
          return await navigator.clipboard.readText();
        } catch {
          return '';
        }
      },
    },

    system: {
      // Web delegates to the browser language; desktop hosts read the OS
      // locale. Centralizing this here keeps `navigator` out of the UI.
      getLocale: detectBrowserLocale,
      onLocaleChanged: (handler: (locale: string | undefined) => void) => {
        const onChange = () => handler(detectBrowserLocale());
        window.addEventListener('languagechange', onChange);
        return () => window.removeEventListener('languagechange', onChange);
      },
      // restart / exportLogs — unsupported in a browser, omitted.
    },

    // openExternalEditor / updater — unsupported in a browser, omitted.
  };
}
