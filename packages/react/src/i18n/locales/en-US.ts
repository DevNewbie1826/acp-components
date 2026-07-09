export const enUS = {
  // CommandPalette
  'commandPalette.open': 'Open command palette',
  'commandPalette.commands': 'Commands',
  'commandPalette.searchPlaceholder': 'Search commands...',
  'commandPalette.filterCommands': 'Filter commands',
  'commandPalette.noMatching': 'No matching commands',

  // ChatComposer
  'composer.placeholder': 'Type a message... (Enter to send, Shift+Enter for newline, Ctrl+Enter to steer while running, / for commands)',
  'composer.ariaLabel': 'Message input',
  'composer.cancelAriaLabel': 'Cancel generation',
  'composer.cancel': 'Cancel',
  'composer.sendAriaLabel': 'Send message',
  'composer.send': 'Send (Enter)',
  'composer.queue': 'Queue for next turn (Enter)',

  'composer.attachFile': 'Attach file',
  'composer.attachFileAriaLabel': 'Attach a file',
  'composer.removeFileAriaLabel': 'Remove file',

  // ChatView
  'chat.emptyState': 'Select or create a session to begin',
  'chat.title': 'Chat',
  'chat.scrollToBottom': 'Scroll to bottom',
  'chat.queueStatus': '{count} queued for next turn',

  // Workbench
  'workbench.ariaLabel': 'ACP Workbench',
  'workbench.resizeSidebar': 'Resize sidebar',
  'workbench.closeSidebar': 'Close sidebar',
  'workbench.resizePanel': 'Resize panel',

  // WorkbenchShell
  'workbenchShell.mainAriaLabel': 'Main view',

  // SessionView
  'sessionView.ariaLabel': 'Session view',
  'sessionView.resizePanel': 'Resize side panel',
  'sessionView.collapse': 'Collapse panel',
  'sessionView.expand': 'Expand panel',
  'sessionView.tabFiles': 'Files',
  'sessionView.tabOpenedFiles': 'Opened',
  'sessionView.closeTab': 'Close tab',
  'sessionView.resizeFilesSplit': 'Resize opened files and file tree',

  // PermissionDialog
  'permission.ariaLabel': 'Permission required',
  'permission.title': 'Permission Required',
  'permission.description': 'The agent wants to execute a tool that requires your approval.',
  'permission.deny': 'Deny',
  'permission.allow': 'Allow',

  // SessionList
  'sessionList.title': 'Workspaces',
  'sessionList.newSession': 'New session',
  'sessionList.deleteSession': 'Delete session',
  'sessionList.deleteSessionConfirm': 'Permanently delete "{title}"? This removes the session history and cannot be undone.',
  'sessionList.deleteSessionCancel': 'Cancel',
  'sessionList.deleteSessionConfirmAction': 'Delete permanently',
  'sessionList.discardLocalShell': 'Discard local shell',
  'sessionList.discardLocalShellConfirm': '"{title}" can no longer be reached on the agent. Discard the local shell? This removes it from the list only — it does not delete any server-side session data.',
  'sessionList.discardLocalShellConfirmAction': 'Discard local shell',
  'sessionList.forkSession': 'Fork session',
  'sessionList.defaultSessionTitle': 'New Session',
  'sessionList.emptyState': 'No sessions yet. Click + to start.',
  'sessionList.loadMore': 'Load more',
  'sessionList.statusRunning': 'Running',
  'sessionList.statusNeedsAction': 'Needs action',
  'sessionList.workspaceEmpty': 'No sessions in this workspace',
  'sessionList.addWorkspace': 'Add workspace',
  'sessionList.workspaceActions': 'Workspace actions',
  'sessionList.removeWorkspace': 'Remove workspace',
  'sessionList.addWorkspacePlaceholder': 'Enter workspace path',
  'sessionList.addWorkspaceAriaLabel': 'Workspace directory path',

  // Time
  'time.justNow': 'Just now',
  'time.minutesAgo': '{minutes}m ago',
  'time.hoursAgo': '{hours}h ago',
  'time.daysAgo': '{days}d ago',
  // Message timestamps (stable, locale-aware time shown per message)
  'message.sentAt': 'Sent at {time}',
  'message.receivedAt': 'Received at {time}',

  // ThoughtView
  'thought.thinking': 'Thinking...',
  'thought.title': 'Thought',
  'thought.reasoning': 'Reasoning...',

  // PlanView
  'plan.planning': 'Planning...',
  'plan.title': 'Plan',

  // StreamingIndicator
  'streaming.ariaLabel': 'Agent is thinking',
  'streaming.generating': 'Generating',

  // DiffView
  'diff.title': 'Diff',
  'diff.emptyState': 'No diffs to display',

  // AcpProvider
  'loading.connecting': 'Connecting to agents...',

  // UsageBar
  'usageBar.ariaLabel': 'Context window: {used} of {total} tokens',

  // Workspace
  'workspace.switchWorkspace': 'Switch workspace',
  'workspace.addWorkspace': 'Add workspace',
  'workspace.removeWorkspace': 'Remove workspace',
  'workspace.noWorkspaces': 'No workspaces',
  'workspace.selectWorkspace': 'Select a workspace',

  // UserMessage
  'userMessage.copy': 'Copy',
  'userMessage.copied': 'Copied',
  'userMessage.edit': 'Edit',
  'userMessage.editUnsupported': 'Message editing is not supported by the current ACP protocol; copy or send a new message instead.',

  // StopReason
  'stopReason.end_turn': 'Reply complete',
  'stopReason.max_tokens': 'Reached token limit',
  'stopReason.max_turn_requests': 'Reached max turns',
  'stopReason.refusal': 'Request refused',
  'stopReason.cancelled': 'Cancelled',

  // LoginDialog
  'login.ariaLabel': 'Login required',
  'login.title': 'Login Required',
  'login.description': 'You need to log in before creating a session. Please select an authentication method:',
  'login.authenticating': 'Authenticating...',
  'login.cancel': 'Cancel',
  'login.error': 'Authentication failed. Please try again.',
  'login.authenticate': 'Authenticate',
  'login.envVarOptional': '(optional)',
  'login.envVarSecretPlaceholder': 'Enter {label}',
  'login.methodTerminal': 'Terminal authentication',

  // FileTree
  'fileTree.title': 'Files',
  'fileTree.search': 'Search files',
  'fileTree.searchPlaceholder': 'Search files...',
  'fileTree.searchAriaLabel': 'Search files',
  'fileTree.empty': 'No files',

  // FileViewer
  'fileViewer.title': 'File Viewer',
  'fileViewer.loading': 'Loading...',
  'fileViewer.loadingMonaco': 'Loading editor...',
  'fileViewer.error': 'Failed to load file',
  'fileViewer.close': 'Close',
  'fileViewer.closeAll': 'Close all',
  'fileViewer.noFile': 'No file open',
  'fileViewer.monacoRequired': 'monaco-editor is required for file viewing',

  // Settings
  'settings.title': 'Settings',
  'settings.openSettings': 'Settings',
  'settings.theme': 'Theme',
  'settings.themeDark': 'Dark',
  'settings.themeLight': 'Light',
  'settings.language': 'Language',
  'settings.agentSettings': 'Agent settings',
  'settings.workspacePicker': 'Workspace picker',

  // SettingsView
  'settingsView.title': 'Settings',
  'settingsView.back': 'Back',
  'settingsView.sectionAppearance': 'Appearance',
  'settingsView.theme': 'Theme',
  'settingsView.themeDark': 'Dark',
  'settingsView.themeLight': 'Light',
  'settingsView.language': 'Language',
  'settingsView.langEnglish': 'English',
  'settingsView.langChinese': '中文',

  // Sidebar
  'sidebar.noWorkspace': 'Select a workspace',
  'sidebar.navAriaLabel': 'Sidebar navigation',
  'sidebar.navSessions': 'Sessions',
  'sidebar.navSkills': 'Skills',
  'sidebar.navNewSession': 'New session',

  // NewSessionView
  'newSession.ariaLabel': 'New session',
  'newSession.title': 'How can I help today?',
  'newSession.subtitle': 'Start a new conversation',
  'newSession.placeholder': 'Ask anything… (Enter to send, Shift+Enter for a new line)',
  'newSession.send': 'Send',
  'newSession.sendAriaLabel': 'Send message',
  'newSession.creating': 'Creating…',
  'newSession.selectWorkspace': 'Workspace',
  'newSession.selectWorkspacePlaceholder': 'Select workspace',
  'newSession.selectAgent': 'Agent',
  'newSession.noWorkspaces': 'Add a workspace to get started',
  'newSession.noAgents': 'Connecting to agents…',
  'newSession.pickFolder': 'Choose a folder…',
  'newSession.selectModel': 'Model',
  'newSession.selectMode': 'Mode',

  // SkillView
  'skillView.ariaLabel': 'Skills',
  'skillView.title': 'Skills',
  'skillView.searchPlaceholder': 'Search skills...',
  'skillView.searchAriaLabel': 'Search skills',
  'skillView.empty': 'No skills available',
  'skillView.noMatch': 'No matching skills',
  'skillView.loading': 'Loading skills…',
  'skillView.loadError': 'Failed to load skills',
  'skillView.userScope': 'User Skills',
  'skillView.userScopeAriaLabel': 'User skills',
  'skillView.projectScopeAriaLabel': '{{cwd}} skills',
  'skillView.pin': 'Pin skill',
  'skillView.unpin': 'Unpin skill',
  // Activity (derived session status) — 13 distinct states
  'activity.state.idle': 'Idle',
  'activity.state.responding': 'Responding',
  'activity.state.running_tool': 'Running tool',
  'activity.state.running_subagent': 'Running subagent',
  'activity.state.waiting_permission': 'Waiting for permission',
  'activity.state.loading': 'Loading',
  'activity.state.recovering': 'Recovering',
  'activity.state.unverified': 'Unverified',
  'activity.state.expired': 'Expired',
  'activity.state.unavailable': 'Unavailable',
  'activity.state.disconnected': 'Disconnected',
  'activity.state.reconnecting': 'Reconnecting',
  'activity.state.failed': 'Failed',
  'activity.title.idle': 'Session is idle',
  'activity.title.responding': 'Agent is responding',
  'activity.title.running_tool': 'A tool is running',
  'activity.title.running_subagent': 'A subagent task is running',
  'activity.title.waiting_permission': 'Waiting for your permission to run a tool',
  'activity.title.loading': 'Loading session from the agent…',
  'activity.title.recovering': 'Recovering session after a reconnect — not yet verified. Click to retry.',
  'activity.title.unverified': 'Listed locally — not yet loaded or verified. Click to load/resume.',
  'activity.title.expired': 'Session no longer exists on the agent',
  'activity.title.unavailable': 'Session is unavailable — the agent is unreachable or the session cannot be used',
  'activity.title.disconnected': 'Agent disconnected — it will reconnect when you send',
  'activity.title.reconnecting': 'Reconnecting to the agent…',
  'activity.title.failed': 'Agent connection failed',

  // SessionList — control disabled reasons (previously hardcoded)
  'sessionList.reconnecting': 'Reconnecting…',
  'sessionList.agentDisconnected': 'Agent disconnected',
  'sessionList.agentError': 'Agent connection error',
  'sessionList.forkUnsupported': 'Fork not supported by this agent',
  'sessionList.deleteUnsupported': 'Delete not supported by this agent',

  // SessionStatusBar (current-session status panel)
  'statusBar.ariaLabel': 'Current session status',
  'statusBar.subagentBadge': 'Subagent',
  'statusBar.permissionCount': 'Waiting for permission · {count}',
  'statusBar.noticeAriaLabel': 'Agent runtime notices',
  'statusBar.noticeBadge': 'Notice',
  'statusBar.phaseBadge': 'Phase',
  'statusBar.subagentNoticeBadge': 'Subagent',
  'statusBar.unknownNoticeBadge': 'Unknown',
  'statusBar.subagentSteerText': 'subagent steer',

  // ToolCallCard — subagent/task progress + status text
  'toolCall.subagentBadge': 'Subagent',
  'toolCall.subagentHint': 'subagent task',
  'toolCall.statusPending': 'Pending',
  'toolCall.statusInProgress': 'In progress',
  'toolCall.statusCompleted': 'Completed',
  'toolCall.statusFailed': 'Failed',
  'toolCall.noPreview': 'No output yet',
};
