import { useSessionConfigOptions } from '../../hooks/useSession';
import { useAcpContext } from '../../context/AcpContext';
import { useAcpStore } from '../../hooks/useAcpStore';
import { setSessionConfigOption } from '@acp-components/core';
import type { SessionKey, SessionConfigOption, SessionConfigSelectOptions, SessionConfigSelectGroup } from '@acp-components/core';
import { Select } from '../select';
import type { SelectOption, SelectOptionGroup } from '../select';
import styles from './session-config-panel.module.scss';

export interface SessionConfigPanelProps {
  sessionKey: SessionKey | null;
}

function isGroupedOptions(options: SessionConfigSelectOptions): options is SessionConfigSelectGroup[] {
  return options.length > 0 && 'options' in options[0];
}

type NamedOption = { name: string; value: string };

/** Count occurrences of each display name across a flattened option set. */
function countDisplayNames(options: ReadonlyArray<NamedOption>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const o of options) {
    counts.set(o.name, (counts.get(o.name) ?? 0) + 1);
  }
  return counts;
}

/** Append the distinct value only when a display name collides; unique names stay as-is. */
function displayLabel(name: string, value: string, counts: Map<string, number>): string {
  return (counts.get(name) ?? 0) > 1 ? `${name} (${value})` : name;
}

/**
 * Map ACP config select options → the shared `<Select>` options shape.
 *
 * Preserves groups. Display names that collide (the same name used by more than
 * one option — e.g. OpenCode exposing two models labelled identically) are
 * disambiguated by appending their distinct value; names that are already
 * unique are left untouched. Disambiguation is computed across the whole
 * presented set (flattening groups) so a duplicate name in different groups is
 * still told apart. Shared with NewSessionView so model/mode selectors render
 * identically before and after a session exists.
 */
export function mapConfigSelectOptions(options: SessionConfigSelectOptions): (SelectOption | SelectOptionGroup)[] {
  if (isGroupedOptions(options)) {
    const counts = countDisplayNames(options.flatMap((group) => group.options));
    return options.map((group) => ({
      label: group.name,
      options: group.options.map((o) => ({
        value: o.value,
        label: displayLabel(o.name, o.value, counts),
      })),
    }));
  }
  const counts = countDisplayNames(options);
  return options.map((o) => ({ value: o.value, label: displayLabel(o.name, o.value, counts) }));
}

export function SessionConfigPanel({ sessionKey }: SessionConfigPanelProps) {
  const configOptions = useSessionConfigOptions(sessionKey);
  const { getClient } = useAcpContext();

  // Owning agent — resolved reactively from the composite SessionKey so the
  // immutable agent label and the action client always agree on ownership.
  const agentId = useAcpStore<string | null>((s) => {
    if (!sessionKey) return null;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionKey);
      if (meta) return meta.agentId;
    }
    return null;
  });
  const agentLabel = useAcpStore<string | null>((s) => {
    if (!agentId) return null;
    const agent = s.agents.get(agentId);
    return agent?.agentInfo?.title ?? agent?.name ?? null;
  });
  const client = agentId ? getClient(agentId) : null;

  if (!sessionKey || configOptions.length === 0) return null;

  const handleChange = async (configId: string, value: string | boolean) => {
    if (!client || !sessionKey) return;
    await setSessionConfigOption(client, sessionKey, configId, value);
  };

  return (
    <div className={styles.acpSessionConfigPanel}>
      {agentLabel && (
        <span
          title={agentLabel}
          style={{
            fontSize: '12px',
            fontWeight: 600,
            color: 'var(--acp-color-text-secondary)',
            maxWidth: '180px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flexShrink: 0,
            paddingRight: '8px',
            borderRight: '1px solid var(--acp-color-border-subtle)',
          }}
        >
          {agentLabel}
        </span>
      )}
      {configOptions.map((opt: SessionConfigOption) => (
        <div key={opt.id} className={styles.acpSessionConfigItem}>
          {opt.type === 'boolean' ? (
            <div className={styles.acpSessionConfigToggle}>
              <button
                id={`config-${opt.id}`}
                role="switch"
                aria-checked={opt.currentValue}
                aria-label={opt.name}
                className={`${styles.acpSessionConfigSwitch} ${opt.currentValue ? styles.acpSessionConfigSwitchOn : ''}`}
                onClick={() => handleChange(opt.id, !opt.currentValue)}
              >
                <span className={styles.acpSessionConfigSwitchKnob} />
              </button>
            </div>
          ) : (
            <Select
              id={`config-${opt.id}`}
              options={mapConfigSelectOptions(opt.options)}
              value={opt.currentValue as string}
              onChange={(value) => handleChange(opt.id, value)}
              aria-label={opt.name}
              borderless
            />
          )}
          {opt.description && (
            <span className={styles.acpSessionConfigDescription}>{opt.description}</span>
          )}
        </div>
      ))}
    </div>
  );
}
