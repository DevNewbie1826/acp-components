import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addWorkspaceRecord,
  fetchFsBrowse,
  fetchFsRoots,
  fetchWorkspaces,
  type BrowseEntry,
  type FsRoots,
  type WorkspaceRecord,
} from './webApi';
import { demoStorage, DEMO_STORAGE_KEYS, setWebFolderPickerHandler } from './webPlatform';

/**
 * Folder browsing wizard that replaces the browser `prompt()` directory picker.
 *
 * It is driven entirely by the G003 filesystem APIs:
 *   - /api/fs/roots   → quick-start roots (home, cwd)
 *   - /api/fs/browse  → directory listing for navigation
 *   - /api/workspaces → saved bookmarks shown as quick-pick entries
 *
 * The wizard is mounted once (inside the app tree) and registers itself as the
 * platform `openFilePicker` implementation via `setWebFolderPickerHandler`.
 * When `openFilePicker` is called (e.g. from NewSessionView / SessionList) the
 * wizard opens; on confirm it best-effort persists the choice through
 * /api/workspaces and resolves the picker promise with the chosen path, which
 * flows back to the existing UI (addWorkspace).
 */
export function FolderPickerWizard() {
  const [open, setOpen] = useState(false);
  const [cwd, setCwd] = useState<string>('');
  const [entries, setEntries] = useState<BrowseEntry[]>([]);
  const [roots, setRoots] = useState<FsRoots>({});
  const [saved, setSaved] = useState<WorkspaceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Resolver for the in-flight pick. Held in a ref (not state) so resolving it
  // is a plain side effect, never done from inside a state updater.
  const resolveRef = useRef<((path: string | null) => void) | null>(null);

  const loadDir = useCallback(async (path: string) => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchFsBrowse(path);
      setEntries(list);
      setCwd(path);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // Register as the platform directory picker for the lifetime of the app.
  useEffect(() => {
    setWebFolderPickerHandler(() => {
      // Open the wizard and resolve the pick when the user confirms/cancels.
      return new Promise<string | null>((resolve) => {
        resolveRef.current?.(null); // drop any previously dangling pick
        resolveRef.current = resolve;
        setOpen(true);
      });
    });
    return () => {
      setWebFolderPickerHandler(null);
      resolveRef.current?.(null); // avoid a hanging promise on unmount
      resolveRef.current = null;
    };
  }, []);

  // Prime roots + saved workspaces + the starting directory each time we open.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const [rootRes, wsRes] = await Promise.allSettled([fetchFsRoots(), fetchWorkspaces()]);
      if (cancelled) return;
      if (rootRes.status === 'fulfilled') setRoots(rootRes.value);
      // Saved bookmarks are server-authoritative: no localStorage mirror or
      // offline fallback, so a failed /api/workspaces simply shows no quick-pick
      // chips until the server is reachable again.
      setSaved(wsRes.status === 'fulfilled' ? wsRes.value : []);
      // Prefer the last-browsed folder (a non-authoritative local hint), then a
      // server root, so reopening the picker resumes where the user left off
      // while still having safe first-run roots.
      const lastFolder = demoStorage.getItemSync?.(DEMO_STORAGE_KEYS.lastFolder) || '';
      const start =
        lastFolder ||
        (rootRes.status === 'fulfilled' && (rootRes.value.home || rootRes.value.cwd)) ||
        '';
      void loadDir(start);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, loadDir]);

  const close = useCallback((path: string | null) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setOpen(false);
    setEntries([]);
    setError(null);
    setCwd('');
    resolve?.(path);
  }, []);

  const confirm = useCallback(async () => {
    if (!cwd) return;
    // Persist as a server-side workspace bookmark (best-effort). The chosen
    // path is returned to the existing UI regardless of persistence success.
    try {
      await addWorkspaceRecord({ path: cwd });
    } catch {
      /* persistence is best-effort; the pick still succeeds */
    }
    // Remember the chosen folder locally so the picker reopens here next time.
    demoStorage.setItem(DEMO_STORAGE_KEYS.lastFolder, cwd);
    close(cwd);
  }, [cwd, close]);

  // Parent directory for the "Up" button. Treats filesystem root as its own
  // parent so the button is a no-op there rather than navigating to ''.
  const parent = parentPath(cwd);

  if (!open) return null;

  return (
    <div className="acp-modal-overlay" role="dialog" aria-modal="true" aria-label="Choose folder">
      <div className="acp-modal acp-folder-modal">
        <div className="acp-modal-header">
          <h2>Choose folder</h2>
          <button className="acp-icon-btn" onClick={() => close(null)} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="acp-modal-body acp-folder-body">
          <div className="acp-folder-cwd" title={cwd}>
            <button
              className="acp-link-btn"
              onClick={() => parent && void loadDir(parent)}
              disabled={!parent || loading}
            >
              ↑ Up
            </button>
            <span className="acp-folder-path">{cwd || '(loading…)'}</span>
          </div>

          <div className="acp-folder-quick">
            {roots.home && (
              <button className="acp-chip" onClick={() => void loadDir(roots.home ?? '')} disabled={loading}>
                Home
              </button>
            )}
            {roots.cwd && (
              <button className="acp-chip" onClick={() => void loadDir(roots.cwd ?? '')} disabled={loading}>
                Server dir
              </button>
            )}
            {saved.map((w) => (
              <button
                key={w.id}
                className="acp-chip"
                title={w.path}
                onClick={() => void loadDir(w.path)}
                disabled={loading}
              >
                ★ {w.name}
              </button>
            ))}
          </div>

          {error && <div className="acp-error">{error}</div>}

          <div className="acp-folder-list">
            {loading && <div className="acp-muted">Loading…</div>}
            {!loading && entries.length === 0 && !error && (
              <div className="acp-muted">(empty)</div>
            )}
            {entries.map((e) =>
              e.kind === 'directory' ? (
                <button
                  key={e.path}
                  className={`acp-folder-row${cwd === e.path ? ' is-selected' : ''}`}
                  onDoubleClick={() => void loadDir(e.path)}
                  onClick={() => setCwd(e.path)}
                  title={e.path}
                  aria-current={cwd === e.path ? 'true' : undefined}
                >
                  <span className="acp-folder-row-icon" aria-hidden="true">📁</span>
                  <span className="acp-folder-row-name">{e.name}</span>
                </button>
              ) : (
                <div key={e.path} className="acp-folder-row is-file" title={e.path}>
                  <span className="acp-folder-row-icon" aria-hidden="true">📄</span>
                  <span className="acp-folder-row-name">{e.name}</span>
                </div>
              ),
            )}
          </div>
        </div>

        <div className="acp-modal-footer">
          <span className="acp-folder-selected" title={cwd}>
            {cwd || 'No folder selected'}
          </span>
          <span className="acp-modal-actions">
            <button className="acp-btn" onClick={() => close(null)}>
              Cancel
            </button>
            <button className="acp-btn acp-btn-primary" onClick={() => void confirm()} disabled={!cwd}>
              Select
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

/** Compute the parent directory of a path (root maps to itself; '' → ''). */
function parentPath(p: string): string {
  if (!p) return '';
  // Handle trailing slash (e.g. "/foo/") so the parent is "/foo", not "/foo/".
  const trimmed = p.replace(/\/+$/, '') || '/';
  const idx = trimmed.lastIndexOf('/');
  if (idx <= 0) return '/'; // root or single-segment on a posix path
  return trimmed.slice(0, idx);
}
