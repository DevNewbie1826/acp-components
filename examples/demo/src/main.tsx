import ReactDOM from 'react-dom/client';
// @ts-expect-error Vite worker imports — types not available for ?worker suffix
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
// @ts-expect-error Vite worker imports
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
// @ts-expect-error Vite worker imports
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
// @ts-expect-error Vite worker imports
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
// @ts-expect-error Vite worker imports
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

// Monaco requires MonacoEnvironment.getWorker to spawn language-specific web workers.
// Without this, Monaco falls back to running workers on the main thread (causing UI freezes)
// and fails on $loadForeignModule because FileAccessImpl.toUrl is unavailable outside a worker.
// @ts-expect-error Monaco global worker environment — typed by monaco-editor, not available here
self.MonacoEnvironment = {
  getWorker(_: string, label: string) {
    switch (label) {
      case 'json':
        return new jsonWorker();
      case 'css':
      case 'scss':
      case 'less':
        return new cssWorker();
      case 'html':
      case 'handlebars':
      case 'razor':
        return new htmlWorker();
      case 'typescript':
      case 'javascript':
        return new tsWorker();
      default:
        return new editorWorker();
    }
  },
};

import { AcpProvider } from '@acp-components/react';
import { WorkbenchShell } from '@acp-components/react';
import { PermissionDialog } from '@acp-components/react';
import { LoginDialog } from '@acp-components/react';
import { I18nProvider } from '@acp-components/react';
import { PlatformProvider } from '@acp-components/react';
import { useAcpStore } from '@acp-components/react';
import { acpStore } from '@acp-components/core';
import { createWebPlatform, cleanupLegacyAcpStorage } from './webPlatform';
import { useEffect, useMemo, useState } from 'react';
import type { AgentConfig } from '@acp-components/react';
import { resolveBootAgents, resolveBootWorkspaces, enabledAgentConfigs } from './webApi';
import { FolderPickerWizard } from './FolderPickerWizard';
import { AcpSettingsWizard } from './AcpSettingsWizard';
import './demoWizards.css';

// In web environments, stdio transport is unavailable (can't spawn child processes).
// Use WebSocket transport connected to the acp-server backend, which bridges
// the agent's stdio to WebSocket.
//
//   cd examples/server && pnpm dev
//
// For local Electron/Tauri/desktop where stdio works, switch back to:
//   transport: { type: 'stdio', command: 'opencode', args: ['acp'] }

function AppInner({ agentsOpen, onCloseAgents }: { agentsOpen: boolean; onCloseAgents: () => void }) {
  const activeSessionId = useAcpStore((s) => s.activeSessionId);
  // WorkbenchShell drives the whole layout: the Sidebar (top nav buttons +
  // switchable body + footer) on the left, and a main area that swaps views
  // based on the active nav item (Sessions → SessionView).
  //
  // Skills nav/view are hidden by default (showSkillsNav=false): the demo opts
  // out of the built-in Skills surface. A host can opt back in by passing
  // showSkillsNav; SkillView then reads its catalog from the global skillStore.
  //
  // The folder picker wizard registers itself as the platform directory picker
  // on mount; ACP settings open from the Settings menu platform hook.
  return (
    <>
      <WorkbenchShell sessionId={activeSessionId} showSkillsNav={false} />
      <PermissionDialog sessionId={activeSessionId} />
      <LoginDialog />
      <FolderPickerWizard />
      <AcpSettingsWizard open={agentsOpen} onClose={onCloseAgents} />
    </>
  );
}

// Boot screen shown while the agent list is resolved from the backend. The
// AcpProvider only reads its `agents` prop once (at provider creation), so we
// gate rendering until the configured agents are known — otherwise the provider
// would boot with zero agents and never (re)connect them.
function BootLoader({ message }: { message: string }) {
  return (
    <div className="acp-demo-boot">
      <div className="acp-demo-boot-spinner" />
      <span>{message}</span>
    </div>
  );
}

function App() {
  // resolvedAgents holds the enabled agents mapped to websocket transports
  // (/acp?agent=<id>); null while they are still loading from /api/agents.
  const [resolvedAgents, setResolvedAgents] = useState<AgentConfig[] | null>(null);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const platform = useMemo(
    () => createWebPlatform({ openAgentSettings: () => setAgentsOpen(true) }),
    [],
  );

  useEffect(() => {
    // Drop any legacy browser-local mirrors of ACP-derived state so a stale
    // cache can never be re-seeded into the store. Idempotent; server/ACP is
    // the sole source of truth from here on.
    cleanupLegacyAcpStorage();

    let cancelled = false;
    // Boot is deterministic: resolve agents AND server-known workspaces in
    // parallel, then seed the store before the provider tree mounts so a fresh
    // browser sees the server's known workspaces. Both resolvers never reject,
    // so boot never hangs on a fetch.
    Promise.all([resolveBootAgents(), resolveBootWorkspaces()])
      .then(([{ agents, source }, workspaces]) => {
        if (cancelled) return;
        // Seed server-known workspace bookmarks into the module-level store
        // before any agent UI / session reconciliation mounts. addWorkspace is
        // idempotent (see acpStore), so replaying server paths is safe.
        const { addWorkspace } = acpStore.getState();
        for (const ws of workspaces) {
          if (ws?.path) addWorkspace(ws.path);
        }
        if (source !== 'agents') {
          console.info(`[acp-demo] no configured agents; booting from "${source}" fallback`);
        }
        setResolvedAgents(enabledAgentConfigs(agents));
      })
      .catch(() => {
        // Both resolvers never reject, but guard anyway so the UI never hangs.
        if (!cancelled) setResolvedAgents([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (resolvedAgents === null) {
    return <BootLoader message="Loading agents…" />;
  }

  return (
    <PlatformProvider platform={platform}>
      <I18nProvider>
        <AcpProvider
          agents={resolvedAgents}
          theme="dark"
          onExtMethod={async (method, params) => {
            console.log(`[ext-method] agent → client: ${method}`, params);
            throw new Error(`Unknown extension method: ${method}`);
          }}
          onExtNotification={(method, params) => {
            console.log(`[ext-notification] agent → client: ${method}`, params);
          }}
        >
          <AppInner agentsOpen={agentsOpen} onCloseAgents={() => setAgentsOpen(false)} />
        </AcpProvider>
      </I18nProvider>
    </PlatformProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
