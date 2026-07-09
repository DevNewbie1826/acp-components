import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { ClearOutlined, DeleteOutlined, ForkOutlined, MessageOutlined, FolderOutlined, FolderOpenOutlined, MoreOutlined, PlusOutlined } from '@ant-design/icons';
import { acpStore, sessionKey } from '@acp-components/core';
import { useSessions } from '../../hooks/useSessions';
import { useAcpStore } from '../../hooks/useAcpStore';
import { useSessionActivity } from '../../hooks/useSessionActivity';
import { useWorkspaces } from '../../hooks/useWorkspaces';
import { usePlatform } from '../../context/PlatformContext';
import { useI18n } from '../../i18n';
import { Dropdown } from '../dropdown';
import { ActionButton, DialogSurface } from '../ui';
import type { SessionMeta, WorkspaceState, SessionActivity, SessionKey } from '@acp-components/core';
import { getAgentName } from '../../utils/agentName';
import styles from './session-list.module.scss';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Icon treatment per derived activity. The badge LABEL (i18n) plus this icon
// distinguish all 13 states; `idle` renders no status label (only the time),
// every other state renders its localized label.
type ActivityIcon = 'spinner' | 'needs-action' | 'idle';
const ACTIVITY_ICON: Record<SessionActivity, ActivityIcon> = {
  idle: 'idle',
  responding: 'spinner',
  running_tool: 'spinner',
  running_subagent: 'spinner',
  waiting_permission: 'needs-action',
  loading: 'spinner',
  recovering: 'spinner',
  unverified: 'needs-action',
  expired: 'needs-action',
  unavailable: 'needs-action',
  disconnected: 'idle',
  reconnecting: 'spinner',
  failed: 'needs-action',
};

function getWorkspaceName(cwd: string): string {
  const normalized = cwd.replace(/[/\\]+$/, '');
  const parts = normalized.split(/[/\\]/);
  return parts[parts.length - 1] || cwd;
}


function useFormatTime() {
  const { t } = useI18n();
  return useCallback((dateStr?: string): string => {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return '';
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);

    if (minutes < 1) return t('time.justNow');
    if (minutes < 60) return t('time.minutesAgo', { minutes });
    if (hours < 24) return t('time.hoursAgo', { hours });
    if (days < 7) return t('time.daysAgo', { days });
    return date.toLocaleDateString();
  }, [t]);
}

// Status dot class per agent connection status — shared by SessionItem (and
// any future agent-bearing surface). Mirrors the legacy AgentGroup colors.
const agentDotClass: Record<string, string> = {
  connected: styles.acpSessionItemAgentDotConnected,
  connecting: styles.acpSessionItemAgentDotConnecting,
  disconnected: styles.acpSessionItemAgentDotDisconnected,
  error: styles.acpSessionItemAgentDotError,
};

// ---------------------------------------------------------------------------
// SessionItem — renders a single session row
// ---------------------------------------------------------------------------

function SessionItem({ session, isActive, onSelect, agentName, agentStatus, showAgent }: {
  session: SessionMeta;
  isActive: boolean;
  onSelect?: (session: SessionMeta) => void;
  agentName?: string;
  agentStatus?: string;
  showAgent?: boolean;
}) {
  const { t } = useI18n();
  const formatTime = useFormatTime();
  const { selectSession, deleteSession, discardLocalSession, forkSession, setActiveSession } = useSessions();
  // Composite identity: two agents that reuse the same raw transport id render
  // as distinct rows and never collide in lookups/selection/deletion.
  const sessionItemKey = useMemo<SessionKey>(
    () => sessionKey(session.agentId, session.id),
    [session.agentId, session.id],
  );
  const { activity, connectionStatus, disabledReason, busyReason } = useSessionActivity(sessionItemKey);
  const sessionCaps = useAcpStore((s) => s.agents.get(session.agentId)?.capabilities?.sessionCapabilities);
  const supportsFork = !!sessionCaps?.fork;
  const supportsDelete = !!sessionCaps?.delete;
  const isAvailable = connectionStatus === 'connected';
  const [isForking, setIsForking] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [pendingDiscard, setPendingDiscard] = useState(false);

  // Protocol-correct visible session state, derived via the core activity layer
  // (`useSessionActivity` → `deriveSessionActivity`). `idle` renders no label;
  // every other state renders its localized label, augmented with the honest
  // `busyReason` (specific tool/subagent/permission detail). The tooltip prefers
  // the disabled reason, else the activity title + busy reason.
  const icon = ACTIVITY_ICON[activity];
  const statusLabel = activity === 'idle' ? '' : t(`activity.state.${activity}`);
  const statusPrefix = [statusLabel, busyReason].filter(Boolean).join(' · ');
  const statusTitle = disabledReason ?? (busyReason ? `${t(`activity.title.${activity}`)} · ${busyReason}` : t(`activity.title.${activity}`));
  const iconClassSuffix = icon === 'spinner' ? 'Running' : icon === 'needs-action' ? 'NeedsAction' : '';

  // Keep disabled-but-present controls discoverable without touching the SCSS
  // (the module only reveals controls on hover). An inline opacity makes an
  // unsupported/unavailable primitive visibly greyed at all times.
  const disabledControlStyle: CSSProperties = { opacity: 0.5 };
  const offlineReason =
    connectionStatus === 'connecting'
      ? t('sessionList.reconnecting')
      : connectionStatus === 'error'
        ? t('sessionList.agentError')
        : t('sessionList.agentDisconnected');

  const forkReason = !isAvailable ? offlineReason : !supportsFork ? t('sessionList.forkUnsupported') : undefined;
  const sessionTitle = session.title || t('sessionList.defaultSessionTitle');

  // A "stale" local shell can no longer be driven on the agent: expired
  // (confirmed gone), unavailable (reachable but broken), or unverified (could
  // not be confirmed against the agent). For these we offer a DISTINCT local-
  // only "Discard local shell" cleanup — it never calls ACP delete and is
  // labelled separately so it can never be mistaken for an authoritative
  // server delete.
  const isStaleShell =
    session.status === 'expired' ||
    session.status === 'unverified' ||
    session.status === 'unavailable';

  // Authoritative ACP delete: enabled ONLY when the agent is connected AND it
  // advertises `sessionCapabilities.delete`. An unsupported/offline agent gets
  // an explicit disabled reason (title) rather than a silent no-op or a
  // confirmation that fakes success.
  const deleteReason = !isAvailable
    ? offlineReason
    : !supportsDelete
      ? t('sessionList.deleteUnsupported')
      : undefined;

  const handleDelete = useCallback(async () => {
    try {
      await deleteSession(sessionItemKey);
    } catch (err) {
      console.error('Failed to delete session:', err);
    } finally {
      setPendingDelete(false);
    }
  }, [deleteSession, sessionItemKey]);

  const handleDiscard = useCallback(() => {
    try {
      discardLocalSession(sessionItemKey);
    } catch (err) {
      console.error('Failed to discard local session:', err);
    } finally {
      setPendingDiscard(false);
    }
  }, [discardLocalSession, sessionItemKey]);

  return (
    <div
      className={`${styles.acpSessionItem}${isActive ? ` ${styles.acpSessionItemActive}` : ''}`}
      onClick={() => {
        // Selection stays permissive — it is navigation intent, and a reconnect
        // may restore the session — but the stale state is surfaced above so it
        // never silently behaves like a normal loaded conversation.
        if (!isActive) void selectSession(sessionItemKey);
        onSelect?.(session);
      }}
      role="option"
      aria-selected={isActive}
      data-activity={activity}
      aria-disabled={!isAvailable ? true : undefined}
      title={statusTitle}
    >
      <span
        className={`${styles.acpSessionItemIcon}${iconClassSuffix ? ` ${styles[`acpSessionItemIcon${iconClassSuffix}`]}` : ''}`}
        title={statusTitle}
      >
        {icon === 'spinner' ? (
          <span className={styles.acpSessionItemSpinner} />
        ) : icon === 'needs-action' ? (
          '!'
        ) : (
          <MessageOutlined />
        )}
      </span>
      <div className={styles.acpSessionItemContent}>
        <div className={styles.acpSessionItemTitle}>
          {sessionTitle}
        </div>
        <div className={styles.acpSessionItemMeta}>
          {statusPrefix ? `${statusPrefix} · ` : ''}
          {showAgent && agentName && (
            <span className={styles.acpSessionItemAgent}>
              <span className={`${styles.acpSessionItemAgentDot} ${agentDotClass[agentStatus ?? 'disconnected'] || ''}`} />
              {agentName}
            </span>
          )}
          {formatTime(session.updatedAt)}
        </div>
      </div>
      {/*
        Controls are ALWAYS rendered (never hidden) so unsupported primitives
        remain visible with an explicit disabled reason, per protocol:
          - fork: enabled only when the agent advertises the capability AND is
            reachable; otherwise disabled with a reason.
          - delete: AUTHORITATIVE ACP `session/delete`. Enabled ONLY when the
            agent is connected AND advertises `sessionCapabilities.delete`;
            otherwise disabled with an explicit reason (offline / unsupported).
          - discard local shell: a DISTINCT, local-only cleanup shown ONLY for
            stale shells (expired / unavailable / unverified). It never calls
            ACP delete and uses its own copy/title/aria, so it can never be
            mistaken for an authoritative server delete.
        undo / redo / steer are not ACP primitives and intentionally have NO
        control surface here — no fake handler is wired up. Alternatives that DO
        exist: Cancel (composer, while streaming), Fork/branch (capability-gated
        above), and re-prompt by sending a new message or selecting the session.
      */}
      <button
        className={styles.acpSessionItemFork}
        onClick={async (e) => {
          e.stopPropagation();
          if (isForking || forkReason) return;
          setIsForking(true);
          try {
            const forkedKey = await forkSession(sessionItemKey);
            setActiveSession(forkedKey);
          } catch (err) {
            console.error('Failed to fork session:', err);
          } finally {
            setIsForking(false);
          }
        }}
        disabled={isForking || !!forkReason}
        aria-label={t('sessionList.forkSession')}
        title={forkReason ?? t('sessionList.forkSession')}
        style={forkReason ? disabledControlStyle : undefined}
      >
        <ForkOutlined />
      </button>
      {isStaleShell ? (
        <button
          className={styles.acpSessionItemDelete}
          onClick={(e) => {
            e.stopPropagation();
            setPendingDiscard(true);
          }}
          aria-label={t('sessionList.discardLocalShell')}
          title={t('sessionList.discardLocalShell')}
        >
          <ClearOutlined />
        </button>
      ) : (
        <button
          className={styles.acpSessionItemDelete}
          onClick={(e) => {
            e.stopPropagation();
            if (deleteReason) return;
            setPendingDelete(true);
          }}
          disabled={!!deleteReason}
          aria-label={t('sessionList.deleteSession')}
          title={deleteReason ?? t('sessionList.deleteSession')}
          style={deleteReason ? disabledControlStyle : undefined}
        >
          <DeleteOutlined />
        </button>
      )}
      {pendingDelete && (
        <DialogSurface
          title={t('sessionList.deleteSession')}
          description={t('sessionList.deleteSessionConfirm', { title: sessionTitle })}
          ariaLabel={t('sessionList.deleteSession')}
          width="sm"
          onOverlayClick={(e) => e.stopPropagation()}
          actions={
            <>
              <ActionButton
                type="button"
                variant="secondary"
                size="touch"
                onClick={() => setPendingDelete(false)}
              >
                {t('sessionList.deleteSessionCancel')}
              </ActionButton>
              <ActionButton
                type="button"
                variant="danger"
                size="touch"
                onClick={() => void handleDelete()}
                autoFocus
              >
                {t('sessionList.deleteSessionConfirmAction')}
              </ActionButton>
            </>
          }
        />
      )}
      {pendingDiscard && (
        <DialogSurface
          title={t('sessionList.discardLocalShell')}
          description={t('sessionList.discardLocalShellConfirm', { title: sessionTitle })}
          ariaLabel={t('sessionList.discardLocalShell')}
          width="sm"
          onOverlayClick={(e) => e.stopPropagation()}
          actions={
            <>
              <ActionButton
                type="button"
                variant="secondary"
                size="touch"
                onClick={() => setPendingDiscard(false)}
              >
                {t('sessionList.deleteSessionCancel')}
              </ActionButton>
              <ActionButton
                type="button"
                variant="danger"
                size="touch"
                onClick={handleDiscard}
                autoFocus
              >
                {t('sessionList.discardLocalShellConfirmAction')}
              </ActionButton>
            </>
          }
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// WorkspaceGroup — renders a workspace and its sessions (flat, no agent
// grouping). Agent name + connection dot are shown inline per session row
// only when the workspace holds sessions from more than one agent; the
// "new session" entry moved up into the workspace header.
// ---------------------------------------------------------------------------

function WorkspaceGroup({ cwd, workspace, isWorkspaceActive, onSelectSession }: {
  cwd: string;
  workspace: WorkspaceState;
  isWorkspaceActive: boolean;
  onSelectSession?: (session: SessionMeta) => void;
}) {
  const { t } = useI18n();
  const { removeWorkspace } = useWorkspaces();
  const agents = useAcpStore((s) => s.agents);
  const { activeSessionKey, createSession, setActiveSession, loadMoreSessions } = useSessions();
  const [collapsed, setCollapsed] = useState(false);
  const toggleCollapsed = useCallback(() => setCollapsed((v) => !v), []);

  const sessions = Array.from(workspace.sessions.values());

  // Flatten sessions across agents, newest first (stable secondary sort by id).
  const sortedSessions = useMemo(() => {
    return [...sessions].sort((a, b) => {
      const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
      const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
      if (tb !== ta) return tb - ta;
      return a.id < b.id ? -1 : 1;
    });
  }, [sessions]);

  // Show agent name + status dot inline only when the app is configured with
  // more than one agent — a global, stable signal (independent of which
  // sessions happen to exist in this workspace), so the label doesn't
  // flicker on/off as workspaces are added or sessions are created.
  const showAgent = agents.size > 1;

  const agentList = Array.from(agents.values());
  // Only one agent configured → "+" creates directly; multiple → pick via
  // dropdown. Consistent per app (not per-workspace): avoids the "+" flipping
  // between direct-create and picker as sessions come and go.
  const directNew = agentList.length === 1;

  // "Load more" — true if any agent in this workspace still has a cursor.
  const hasMore = useAcpStore(
    (s) => (s.workspaces.get(cwd)?.sessionListCursors?.size ?? 0) > 0,
  );
  const [loadingMore, setLoadingMore] = useState(false);

  const handleLoadMore = useCallback(async () => {
    if (loadingMore) return;
    // Load the next page for every agent that still has a cursor in this
    // workspace; with agent grouping gone there is no single "owner" agent
    // for the button, so we fan out. loadMoreSessions is a no-op when the
    // cursor is already gone.
    const cursors = acpStore.getState().workspaces.get(cwd)?.sessionListCursors;
    if (!cursors) return;
    setLoadingMore(true);
    try {
      await Promise.all(
        Array.from(cursors.keys()).map((agentId) => loadMoreSessions(agentId, cwd)),
      );
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, loadMoreSessions, cwd]);

  const handleNewSession = useCallback(async (agentId?: string) => {
    // directNew callers omit agentId; dropdown callers pass it. With multiple
    // agents and no explicit pick there is no sensible default, so bail.
    const target = agentId ?? (agentList.length === 1 ? agentList[0].id : undefined);
    if (!target) return;
    try {
      const newKey = await createSession(target, cwd);
      setActiveSession(newKey);
    } catch (e) {
      console.error('Failed to create session:', e);
    }
  }, [agentList, createSession, setActiveSession, cwd]);

  const handleRemove = useCallback(() => {
    // Matches the SessionItem delete pattern: remove directly. A native
    // confirm dialog is not part of the Platform Dialogs slice today; if the
    // host grows one, wire it here before calling removeWorkspace(cwd).
    removeWorkspace(cwd);
  }, [removeWorkspace, cwd]);

  return (
    <div className={`${styles.acpSessionWorkspaceGroup}${isWorkspaceActive ? ` ${styles.acpSessionWorkspaceGroupActive}` : ''}`}>
      <div
        className={styles.acpSessionWorkspaceHeader}
        onClick={toggleCollapsed}
        role="button"
        tabIndex={0}
        title={cwd}
      >
        <span className={styles.acpSessionWorkspaceHeaderLeft}>
          {/* Folder icon doubles as the expand/collapse indicator: closed
              folder when collapsed, open folder when expanded. Saves the
              dedicated chevron column that used to sit to its left. */}
          <span className={`${styles.acpSessionWorkspaceHeaderFolder}${collapsed ? '' : ` ${styles.acpSessionWorkspaceHeaderFolderOpen}`}`}>
            {collapsed ? <FolderOutlined /> : <FolderOpenOutlined />}
          </span>
          <span className={styles.acpSessionWorkspaceHeaderName}>{getWorkspaceName(cwd)}</span>
        </span>
        <div className={styles.acpSessionWorkspaceHeaderActions}>
          {/* The wrapper stops click propagation so opening the menu / picker
              does not also toggle the workspace collapse (the trigger's
              onClick is swapped in by Dropdown.Trigger via cloneElement, so
              the stop must live on an ancestor). */}
          <span className={styles.acpSessionWorkspaceHeaderMoreWrap} onClick={(e) => e.stopPropagation()}>
            {directNew ? (
              <button
                className={styles.acpSessionWorkspaceHeaderAdd}
                onClick={() => void handleNewSession()}
                aria-label={t('sessionList.newSession')}
                title={t('sessionList.newSession')}
              >
                <PlusOutlined />
              </button>
            ) : (
              <Dropdown placement="bottom-end">
                <Dropdown.Trigger asChild>
                  <button
                    className={styles.acpSessionWorkspaceHeaderAdd}
                    aria-label={t('sessionList.newSession')}
                    title={t('sessionList.newSession')}
                  >
                    <PlusOutlined />
                  </button>
                </Dropdown.Trigger>
                <Dropdown.Content width={180}>
                  {agentList.map((agent) => (
                    <Dropdown.Item
                      key={agent.id}
                      label={getAgentName(agent)}
                      onClick={() => void handleNewSession(agent.id)}
                    />
                  ))}
                </Dropdown.Content>
              </Dropdown>
            )}
            <Dropdown placement="bottom-end">
              <Dropdown.Trigger asChild>
                <button
                  className={styles.acpSessionWorkspaceHeaderMore}
                  aria-label={t('sessionList.workspaceActions')}
                  title={t('sessionList.workspaceActions')}
                >
                  <MoreOutlined />
                </button>
              </Dropdown.Trigger>
              <Dropdown.Content width={180}>
                <Dropdown.Item
                  icon={<DeleteOutlined />}
                  label={t('sessionList.removeWorkspace')}
                  onClick={handleRemove}
                />
              </Dropdown.Content>
            </Dropdown>
          </span>
        </div>
      </div>
      {!collapsed && (
        <div className={styles.acpSessionWorkspaceBody}>
          {sortedSessions.map((s) => {
            const agent = agents.get(s.agentId);
            // Composite key per row — same raw id across agents renders as a
            // distinct row and is compared/selected/deleted by SessionKey.
            const itemKey = sessionKey(s.agentId, s.id);
            return (
              <SessionItem
                key={itemKey}
                session={s}
                isActive={activeSessionKey === itemKey}
                onSelect={onSelectSession}
                agentName={getAgentName(agent ?? undefined)}
                agentStatus={agent?.status}
                showAgent={showAgent}
              />
            );
          })}
          {hasMore && (
            <div className={styles.acpSessionLoadMore}>
              <button
                className={styles.acpSessionLoadMoreBtn}
                onClick={() => void handleLoadMore()}
                disabled={loadingMore}
              >
                {loadingMore ? '...' : t('sessionList.loadMore')}
              </button>
            </div>
          )}
          {sortedSessions.length === 0 && (
            <div className={styles.acpSessionWorkspaceEmpty}>
              {t('sessionList.workspaceEmpty')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SessionList — top-level orchestrator
// ---------------------------------------------------------------------------

export function SessionList({ onSelectSession }: { onSelectSession?: (session: SessionMeta) => void } = {}) {
  const agents = useAcpStore((s) => s.agents);
  const { workspaces, addWorkspace, activeWorkspaceCwd } = useWorkspaces();
  const { t } = useI18n();
  const { dialogs } = usePlatform();
  const openFilePicker = dialogs?.openFilePicker;

  const agentList = Array.from(agents.values());
  const workspaceList = workspaces.map((ws) => [ws.cwd, ws] as const);

  const handleAddClick = useCallback(() => {
    // Pick a directory (default) — the picker may be absent on a minimal host.
    if (!openFilePicker) return;
    openFilePicker({ directory: true })
      .then((dir) => {
        if (dir) addWorkspace(dir);
      })
      .catch(console.error);
  }, [openFilePicker, addWorkspace]);

  return (
    <div className={styles.acpSessionList}>
      <div className={styles.acpSessionListHeader}>
        <span className={styles.acpSessionListTitle}>{t('sessionList.title')}</span>
        <button
          className={styles.acpSessionListNewBtn}
          onClick={handleAddClick}
          aria-label={t('sessionList.addWorkspace')}
          title={t('sessionList.addWorkspace')}
        >
          <PlusOutlined />
        </button>
      </div>
      <div className={styles.acpSessionListItems} role="listbox" aria-label={t('sessionList.title')}>
        {agentList.length === 0 && (
          <div className={styles.acpSessionListEmptyState}>
            {t('sessionList.emptyState')}
          </div>
        )}
        {workspaceList.map(([cwd, ws]) => (
          <WorkspaceGroup
            key={cwd}
            cwd={cwd}
            workspace={ws}
            isWorkspaceActive={cwd === activeWorkspaceCwd}
            onSelectSession={onSelectSession}
          />
        ))}
      </div>
    </div>
  );
}
