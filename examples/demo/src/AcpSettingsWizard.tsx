import { useCallback, useEffect, useState } from 'react';
import { useAcpContext } from '@acp-components/react';
import {
  deleteAgent,
  fetchAgentPresets,
  fetchAgents,
  parseArgs,
  parseEnv,
  stringifyEnv,
  upsertAgent,
  agentToConfig,
  type Agent,
  type PermissionMode,
} from './webApi';

interface AcpSettingsWizardProps {
  open: boolean;
  onClose: () => void;
}

const EMPTY_AGENT: Agent = {
  id: '',
  name: '',
  command: '',
  args: [],
  env: {},
  enabled: true,
  permissionMode: 'prompt',
};

/**
 * ACP settings wizard: add / update / delete the configured ACP agents through
 * /api/agents. Each enabled agent maps 1:1 to a websocket transport
 * (/acp?agent=<id>); the wizard keeps the live AcpProvider in sync by
 * (re)connecting / disconnecting agents through `useAcpContext`.
 *
 * The backend store is the source of truth for the list shown here; the live
 * provider connections are derived from it (enabled → connect, else disconnect).
 */
export function AcpSettingsWizard({ open, onClose }: AcpSettingsWizardProps) {
  const { addAgent, removeAgent } = useAcpContext();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [presets, setPresets] = useState<Agent[]>([]);
  const [editing, setEditing] = useState<Agent | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      setAgents(await fetchAgents());
    } catch (e) {
      setAgents([]);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // Load agents + presets whenever the wizard opens.
  useEffect(() => {
    if (!open) return;
    void refresh();
    fetchAgentPresets()
      .then(setPresets)
      .catch(() => setPresets([]));
  }, [open, refresh]);

  // (Re)connect or disconnect an agent in the live provider to match its
  // configured enabled state. removeAgent is a no-op when the agent isn't
  // connected, so calling it unconditionally keeps the store in sync.
  const syncProvider = useCallback(
    async (agent: Agent) => {
      try {
        await removeAgent(agent.id);
      } catch {
        /* not connected — fine */
      }
      if (agent.enabled) {
        try {
          await addAgent(agentToConfig(agent));
        } catch (e) {
          // Connection failures (e.g. backend not running the agent) are
          // surfaced in the workbench status, not fatal here.
          console.warn(`[agents] failed to connect ${agent.id}:`, e);
        }
      }
    },
    [addAgent, removeAgent],
  );

  const handleSave = useCallback(
    async (agent: Agent) => {
      setBusy(true);
      setError(null);
      try {
        const saved = await upsertAgent(agent);
        await syncProvider(saved);
        await refresh();
        setEditing(null);
        setIsNew(false);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [refresh, syncProvider],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      setBusy(true);
      setError(null);
      try {
        await deleteAgent(id);
        try {
          await removeAgent(id);
        } catch {
          /* already disconnected */
        }
        await refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [refresh, removeAgent],
  );

  const startAdd = useCallback(() => {
    setEditing({ ...EMPTY_AGENT });
    setIsNew(true);
    setError(null);
  }, []);

  const startEdit = useCallback((agent: Agent) => {
    setEditing({ ...agent, args: agent.args.slice(), env: { ...agent.env } });
    setIsNew(false);
    setError(null);
  }, []);

  const startAddPreset = useCallback((preset: Agent) => {
    setEditing({ ...preset, args: preset.args.slice(), env: { ...preset.env } });
    setIsNew(true);
    setError(null);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditing(null);
    setIsNew(false);
    setError(null);
  }, []);

  if (!open) return null;

  return (
    <div className="acp-modal-overlay" role="dialog" aria-modal="true" aria-label="ACP agent settings">
      <div className="acp-modal acp-settings-modal">
        <div className="acp-modal-header">
          <h2>ACP agents</h2>
          <button className="acp-icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="acp-modal-body">
          {error && <div className="acp-error">{error}</div>}

          {editing ? (
            <AgentForm
              key={editing.id || 'new'}
              initial={editing}
              isNew={isNew}
              busy={busy}
              onCancel={cancelEdit}
              onSave={handleSave}
            />
          ) : (
            <>
              <ul className="acp-agent-list">
                {agents.length === 0 && !error && (
                  <li className="acp-muted">No agents configured.</li>
                )}
                {agents.map((a) => (
                  <li key={a.id} className="acp-agent-row">
                    <div className="acp-agent-meta">
                      <span className="acp-agent-name">
                        {a.name || a.id}{' '}
                        <code className="acp-agent-id">{a.id}</code>
                        {!a.enabled && <span className="acp-tag">disabled</span>}
                      </span>
                      <span className="acp-agent-cmd">
                        {a.command} {a.args.join(' ')}
                      </span>
                    </div>
                    <span className="acp-agent-actions">
                      <button
                        className="acp-btn"
                        onClick={() => startEdit(a)}
                        disabled={busy}
                      >
                        Edit
                      </button>
                      <button
                        className="acp-btn acp-btn-danger"
                        onClick={() => void handleDelete(a.id)}
                        disabled={busy}
                      >
                        Delete
                      </button>
                    </span>
                  </li>
                ))}
              </ul>

              {presets.length > 0 && (
                <div className="acp-presets">
                  <div className="acp-muted">Add a preset:</div>
                  <div className="acp-folder-quick">
                    {presets.map((p) => (
                      <button
                        key={p.id}
                        className="acp-chip"
                        onClick={() => startAddPreset(p)}
                        disabled={busy}
                      >
                        + {p.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {!editing && (
          <div className="acp-modal-footer">
            <span className="acp-modal-actions">
              <button className="acp-btn" onClick={onClose}>
                Done
              </button>
              <button className="acp-btn acp-btn-primary" onClick={startAdd} disabled={busy}>
                Add agent
              </button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Agent form
// ---------------------------------------------------------------------------

interface AgentFormProps {
  initial: Agent;
  isNew: boolean;
  busy: boolean;
  onSave: (agent: Agent) => void;
  onCancel: () => void;
}

function AgentForm({ initial, isNew, busy, onSave, onCancel }: AgentFormProps) {
  const [id, setId] = useState(initial.id);
  const [name, setName] = useState(initial.name);
  const [command, setCommand] = useState(initial.command);
  const [args, setArgs] = useState(initial.args.join(' '));
  const [env, setEnv] = useState(stringifyEnv(initial.env));
  const [enabled, setEnabled] = useState(initial.enabled);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(initial.permissionMode);
  const [validation, setValidation] = useState<string | null>(null);

  const submit = useCallback(() => {
    const trimmedId = id.trim();
    const trimmedCommand = command.trim();
    if (!trimmedId) {
      setValidation('ID is required.');
      return;
    }
    if (!trimmedCommand) {
      setValidation('Command is required.');
      return;
    }
    setValidation(null);
    onSave({
      id: trimmedId,
      name: name.trim() || trimmedId,
      command: trimmedCommand,
      args: parseArgs(args),
      env: parseEnv(env),
      enabled,
      permissionMode,
    });
  }, [id, name, command, args, env, enabled, permissionMode, onSave]);

  return (
    <form
      className="acp-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="acp-field">
        <span>ID</span>
        <input
          value={id}
          onChange={(e) => setId(e.target.value)}
          placeholder="gjc"
          disabled={!isNew || busy}
          autoFocus
        />
      </label>
      <label className="acp-field">
        <span>Name</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="GJC"
          disabled={busy}
        />
      </label>
      <label className="acp-field">
        <span>Command</span>
        <input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          placeholder="gjc"
          disabled={busy}
        />
      </label>
      <label className="acp-field">
        <span>Args (whitespace-separated)</span>
        <input
          value={args}
          onChange={(e) => setArgs(e.target.value)}
          placeholder="acp"
          disabled={busy}
        />
      </label>
      <label className="acp-field">
        <span>Env (KEY=VALUE per line)</span>
        <textarea
          value={env}
          onChange={(e) => setEnv(e.target.value)}
          rows={3}
          disabled={busy}
          placeholder={'HOME=/tmp'}
        />
      </label>
      <label className="acp-field">
        <span>Permission mode</span>
        <select
          value={permissionMode}
          onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
          disabled={busy}
        >
          <option value="auto">Auto (agent handles internally)</option>
          <option value="prompt">Prompt (ask every time)</option>
          <option value="always-allow">Always allow</option>
        </select>
      </label>
      <label className="acp-field acp-field-inline">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          disabled={busy}
        />
        <span>Enabled (connect on save)</span>
      </label>

      {validation && <div className="acp-error">{validation}</div>}

      <div className="acp-form-actions">
        <button type="button" className="acp-btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="acp-btn acp-btn-primary" disabled={busy}>
          {isNew ? 'Add' : 'Save'}
        </button>
      </div>
    </form>
  );
}
