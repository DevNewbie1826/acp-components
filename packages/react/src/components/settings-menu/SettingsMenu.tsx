import React, { useCallback } from 'react';
import {
  SettingOutlined,
  BgColorsOutlined,
  GlobalOutlined,
  RobotOutlined,
  FolderOpenOutlined,
} from '@ant-design/icons';
import { useI18n } from '../../i18n';
import { useSettings } from '../../context/SettingsContext';
import { usePlatform } from '../../context/PlatformContext';
import { Dropdown } from '../dropdown';
import { useWorkspaces } from '../../hooks/useWorkspaces';
import styles from './settings-menu.module.scss';

export interface SettingsMenuProps {
  className?: string;
  /**
   * Called when the "Open settings" item is clicked — typically the host
   * switches its main view to a full-page Settings view. When omitted, the
   * item is not rendered (no dead entry on hosts without a settings view).
   */
  onOpenSettings?: () => void;
}

// ---------------------------------------------------------------------------
// ToggleSwitch — small toggle pill for the theme row (SettingsMenu-specific)
// ---------------------------------------------------------------------------
function ToggleSwitch({ on }: { on: boolean }) {
  return (
    <span className={`${styles.acpSettingsToggle}${on ? ` ${styles.acpSettingsToggleOn}` : ''}`}>
      <span className={styles.acpSettingsToggleKnob} />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Language menu — built-in locales, listed in display order
// (Korean, English, Chinese). Labels are always shown in their own language,
// independent of the active UI locale.
// ---------------------------------------------------------------------------
const LANGUAGES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'ko-KR', label: '한국어' },
  { code: 'en-US', label: 'English' },
  { code: 'zh-CN', label: '中文' },
];

/** Map an i18next active-language tag to one of the built-in locale codes. */
function resolveLanguage(tag: string | undefined): string {
  if (!tag) return 'en-US';
  if (tag.startsWith('ko')) return 'ko-KR';
  if (tag.startsWith('zh')) return 'zh-CN';
  if (tag.startsWith('en')) return 'en-US';
  return tag;
}

export function SettingsMenu({ className, onOpenSettings }: SettingsMenuProps) {
  const { t, i18n } = useI18n();
  const { theme, setTheme } = useSettings();
  const { storage, dialogs } = usePlatform();

  const { addWorkspace } = useWorkspaces();
  const currentLang = resolveLanguage(i18n.language);
  const currentLangLabel =
    LANGUAGES.find((l) => l.code === currentLang)?.label ?? currentLang;

  // Wizard launch hooks are host-provided and entirely optional. The
  // corresponding menu items are rendered only when the host implements them,
  // so a bare component library (no native settings surface) shows nothing.
  const openAgentSettings = dialogs?.openAgentSettings;
  const openWorkspacePicker = dialogs?.openWorkspacePicker;

  const toggleTheme = useCallback(() => {
    setTheme(theme === 'dark' ? 'light' : 'dark');
  }, [theme, setTheme]);

  const switchLanguage = useCallback((lang: string) => {
    i18n.changeLanguage(lang);
    storage('i18n').setItem('acp-i18n-locale', lang).catch(() => {});
  }, [i18n, storage]);

  const launchWorkspacePicker = useCallback(() => {
    if (!openWorkspacePicker) return;
    openWorkspacePicker()
      .then((path) => {
        if (path) addWorkspace(path);
      })
      .catch((err) => {
        console.error('[settings] Failed to open workspace picker:', err);
      });
  }, [openWorkspacePicker, addWorkspace]);

  return (
    <div className={`${styles.acpSettingsMenu}${className ? ` ${className}` : ''}`}>
      <Dropdown placement="top-start">
        <Dropdown.Trigger asChild>
          <button
            className={styles.acpSettingsTrigger}
            aria-label={t('settings.title')}
            title={t('settings.title')}
          >
            <SettingOutlined />
          </button>
        </Dropdown.Trigger>
        <Dropdown.Content width={220}>
          <Dropdown.Section label={t('settings.title')}>
            {/* Theme toggle */}
            <Dropdown.Item
              icon={<BgColorsOutlined />}
              label={t('settings.theme')}
              value={theme === 'dark' ? t('settings.themeDark') : t('settings.themeLight')}
              onClick={toggleTheme}
              role="switch"
              aria-checked={theme === 'dark'}
            >
              <ToggleSwitch on={theme === 'dark'} />
            </Dropdown.Item>

            {/* Language with hover sub-menu */}
            <Dropdown.Submenu
              icon={<GlobalOutlined />}
              label={t('settings.language')}
              value={currentLangLabel}
            >
              {LANGUAGES.map((lang) => (
                <Dropdown.SubmenuItem
                  key={lang.code}
                  label={lang.label}
                  active={currentLang === lang.code}
                  onClick={() => switchLanguage(lang.code)}
                />
              ))}
            </Dropdown.Submenu>

            {/* ACP agent-settings wizard — only when the host provides it */}
            {openAgentSettings && (
              <Dropdown.Item
                icon={<RobotOutlined />}
                label={t('settings.agentSettings')}
                onClick={() => openAgentSettings()}
              />
            )}

            {/* Workspace-picker wizard — only when the host provides it */}
            {openWorkspacePicker && (
              <Dropdown.Item
                icon={<FolderOpenOutlined />}
                label={t('settings.workspacePicker')}
                onClick={launchWorkspacePicker}
              />
            )}

            {/* Open the full settings view (host-switched). Hidden when the
                host doesn't wire a settings view (no callback). */}
            {onOpenSettings && (
              <Dropdown.Item
                icon={<SettingOutlined />}
                label={t('settings.openSettings')}
                onClick={onOpenSettings}
              />
            )}
          </Dropdown.Section>
        </Dropdown.Content>
      </Dropdown>
    </div>
  );
}
