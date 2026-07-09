export const koKR = {
  // CommandPalette
  'commandPalette.open': '명령 팔레트 열기',
  'commandPalette.commands': '명령',
  'commandPalette.searchPlaceholder': '명령 검색...',
  'commandPalette.filterCommands': '명령 필터',
  'commandPalette.noMatching': '일치하는 명령이 없습니다',

  // ChatComposer
  'composer.placeholder': '메시지를 입력하세요... (Enter 전송, Shift+Enter 줄바꿈, 실행 중 Ctrl+Enter 조향, /는 명령)',
  'composer.ariaLabel': '메시지 입력',
  'composer.cancelAriaLabel': '생성 취소',
  'composer.cancel': '취소',
  'composer.sendAriaLabel': '메시지 전송',
  'composer.send': '전송 (Enter)',
  'composer.queue': '다음 턴에 큐로 전송 (Enter)',

  'composer.attachFile': '파일 첨부',
  'composer.attachFileAriaLabel': '파일 첨부',
  'composer.removeFileAriaLabel': '파일 제거',

  // ChatView
  'chat.emptyState': '시작하려면 세션을 선택하거나 만드세요',
  'chat.title': '채팅',
  'chat.scrollToBottom': '맨 아래로 스크롤',
  'chat.queueStatus': '다음 턴 대기 중: {count}개',

  // Workbench
  'workbench.ariaLabel': 'ACP 워크벤치',
  'workbench.resizeSidebar': '사이드바 크기 조절',
  'workbench.closeSidebar': '사이드바 닫기',
  'workbench.resizePanel': '패널 크기 조절',

  // WorkbenchShell
  'workbenchShell.mainAriaLabel': '메인 보기',

  // SessionView
  'sessionView.ariaLabel': '세션 보기',
  'sessionView.resizePanel': '측면 패널 크기 조절',
  'sessionView.collapse': '패널 접기',
  'sessionView.expand': '패널 펼치기',
  'sessionView.tabFiles': '파일',
  'sessionView.tabOpenedFiles': '열림',
  'sessionView.closeTab': '탭 닫기',
  'sessionView.resizeFilesSplit': '열린 파일과 파일 트리 크기 조절',

  // PermissionDialog
  'permission.ariaLabel': '권한 필요',
  'permission.title': '권한 필요',
  'permission.description': '에이전트가 승인이 필요한 도구를 실행하려고 합니다.',
  'permission.deny': '거부',
  'permission.allow': '허용',

  // SessionList
  'sessionList.title': '워크스페이스',
  'sessionList.newSession': '새 세션',
  'sessionList.deleteSession': '세션 삭제',
  'sessionList.deleteSessionConfirm': '"{title}" 세션을 영구 삭제할까요? 대화 기록이 삭제되며 되돌릴 수 없습니다.',
  'sessionList.deleteSessionCancel': '취소',
  'sessionList.deleteSessionConfirmAction': '영구 삭제',
  'sessionList.discardLocalShell': '로컬 셸 삭제',
  'sessionList.discardLocalShellConfirm': '이제 에이전트에서 "{title}"에 접근할 수 없습니다. 로컬 셸을 삭제하시겠습니까? 목록에서만 제거되며 서버측 세션 데이터는 삭제되지 않습니다.',
  'sessionList.discardLocalShellConfirmAction': '로컬 셸 삭제',
  'sessionList.forkSession': '세션 복제',
  'sessionList.defaultSessionTitle': '새 세션',
  'sessionList.emptyState': '세션이 없습니다. +를 눌러 시작하세요.',
  'sessionList.loadMore': '더 보기',
  'sessionList.statusRunning': '실행 중',
  'sessionList.statusNeedsAction': '조작 필요',
  'sessionList.workspaceEmpty': '이 워크스페이스에 세션이 없습니다',
  'sessionList.addWorkspace': '워크스페이스 추가',
  'sessionList.workspaceActions': '워크스페이스 작업',
  'sessionList.removeWorkspace': '워크스페이스 제거',
  'sessionList.addWorkspacePlaceholder': '워크스페이스 경로 입력',
  'sessionList.addWorkspaceAriaLabel': '워크스페이스 디렉터리 경로',

  // Time
  'time.justNow': '방금',
  'time.minutesAgo': '{minutes}분 전',
  'time.hoursAgo': '{hours}시간 전',
  'time.daysAgo': '{days}일 전',
  // Message timestamps (stable, locale-aware time shown per message)
  'message.sentAt': '{time}에 전송',
  'message.receivedAt': '{time}에 수신',

  // ThoughtView
  'thought.thinking': '생각하는 중...',
  'thought.title': '생각',
  'thought.reasoning': '추론하는 중...',

  // PlanView
  'plan.planning': '계획하는 중...',
  'plan.title': '계획',

  // StreamingIndicator
  'streaming.ariaLabel': '에이전트가 생각하는 중',
  'streaming.generating': '생성 중',

  // DiffView
  'diff.title': '차이',
  'diff.emptyState': '표시할 차이가 없습니다',

  // AcpProvider
  'loading.connecting': '에이전트에 연결하는 중...',

  // UsageBar
  'usageBar.ariaLabel': '컨텍스트 창: {total} 토큰 중 {used}',

  // Workspace
  'workspace.switchWorkspace': '워크스페이스 전환',
  'workspace.addWorkspace': '워크스페이스 추가',
  'workspace.removeWorkspace': '워크스페이스 제거',
  'workspace.noWorkspaces': '워크스페이스 없음',
  'workspace.selectWorkspace': '워크스페이스 선택',

  // UserMessage
  'userMessage.copy': '복사',
  'userMessage.copied': '복사됨',
  'userMessage.edit': '편집',
  'userMessage.editUnsupported': '현재 ACP 프로토콜은 메시지 편집을 지원하지 않습니다. 복사하거나 새 메시지를 보내세요.',

  // StopReason
  'stopReason.end_turn': '회신 완료',
  'stopReason.max_tokens': '토큰 한도 도달',
  'stopReason.max_turn_requests': '최대 턴 도달',
  'stopReason.refusal': '요청 거부됨',
  'stopReason.cancelled': '취소됨',

  // LoginDialog
  'login.ariaLabel': '로그인 필요',
  'login.title': '로그인 필요',
  'login.description': '세션을 만들기 전에 로그인해야 합니다. 인증 방법을 선택하세요:',
  'login.authenticating': '인증 중...',
  'login.cancel': '취소',
  'login.error': '인증 실패. 다시 시도하세요.',
  'login.authenticate': '인증',
  'login.envVarOptional': '(선택)',
  'login.envVarSecretPlaceholder': '{label} 입력',
  'login.methodTerminal': '터미널 인증',

  // FileTree
  'fileTree.title': '파일',
  'fileTree.search': '파일 검색',
  'fileTree.searchPlaceholder': '파일 검색...',
  'fileTree.searchAriaLabel': '파일 검색',
  'fileTree.empty': '파일 없음',

  // FileViewer
  'fileViewer.title': '파일 뷰어',
  'fileViewer.loading': '로딩 중...',
  'fileViewer.loadingMonaco': '에디터 로딩 중...',
  'fileViewer.error': '파일 로드 실패',
  'fileViewer.close': '닫기',
  'fileViewer.closeAll': '모두 닫기',
  'fileViewer.noFile': '열린 파일 없음',
  'fileViewer.monacoRequired': '파일 보기에는 monaco-editor가 필요합니다',

  // Settings
  'settings.title': '설정',
  'settings.theme': '테마',
  'settings.themeDark': '다크',
  'settings.themeLight': '라이트',
  'settings.language': '언어',
  'settings.agentSettings': '에이전트 설정',
  'settings.workspacePicker': '워크스페이스 선택',

  // Sidebar
  'sidebar.noWorkspace': '워크스페이스 선택',
  'sidebar.navAriaLabel': '사이드바 탐색',
  'sidebar.navSessions': '세션',
  'sidebar.navSkills': '스킬',
  'sidebar.navNewSession': '새 세션',

  // NewSessionView
  'newSession.ariaLabel': '새 세션',
  'newSession.title': '오늘 무엇을 도와드릴까요?',
  'newSession.subtitle': '새 대화 시작',
  'newSession.placeholder': '질문하세요… (Enter로 전송, Shift+Enter로 줄 바꿈)',
  'newSession.send': '전송',
  'newSession.sendAriaLabel': '메시지 전송',
  'newSession.creating': '만드는 중…',
  'newSession.selectWorkspace': '워크스페이스',
  'newSession.selectWorkspacePlaceholder': '워크스페이스 선택',
  'newSession.selectAgent': '에이전트',
  'newSession.noWorkspaces': '시작하려면 워크스페이스를 추가하세요',
  'newSession.noAgents': '에이전트에 연결하는 중…',
  'newSession.pickFolder': '폴더 선택…',
  'newSession.selectModel': '모델',
  'newSession.selectMode': '모드',

  // SkillView
  'skillView.ariaLabel': '스킬',
  'skillView.title': '스킬',
  'skillView.searchPlaceholder': '스킬 검색...',
  'skillView.searchAriaLabel': '스킬 검색',
  'skillView.empty': '사용 가능한 스킬 없음',
  'skillView.noMatch': '일치하는 스킬 없음',
  'skillView.pin': '스킬 고정',
  'skillView.unpin': '고정 해제',
  // Activity (derived session status) — 13 distinct states
  'activity.state.idle': '유휴',
  'activity.state.responding': '응답 중',
  'activity.state.running_tool': '도구 실행 중',
  'activity.state.running_subagent': '하위 에이전트 실행 중',
  'activity.state.waiting_permission': '권한 대기 중',
  'activity.state.loading': '로딩 중',
  'activity.state.recovering': '복구 중',
  'activity.state.unverified': '미확인',
  'activity.state.expired': '만료됨',
  'activity.state.unavailable': '사용 불가',
  'activity.state.disconnected': '연결 끊김',
  'activity.state.reconnecting': '재연결 중',
  'activity.state.failed': '실패',
  'activity.title.idle': '세션이 유휴 상태입니다',
  'activity.title.responding': '에이전트가 응답 중입니다',
  'activity.title.running_tool': '도구가 실행 중입니다',
  'activity.title.running_subagent': '하위 에이전트 작업이 실행 중입니다',
  'activity.title.waiting_permission': '도구 실행 권한을 기다리는 중입니다',
  'activity.title.loading': '에이전트에서 세션을 불러오는 중…',
  'activity.title.recovering': '재연결 후 세션을 복구하는 중 — 아직 확인되지 않음. 클릭하여 재시도.',
  'activity.title.unverified': '로컬에만 표시됨 — 아직 로드되거나 확인되지 않음. 클릭하여 로드/재개.',
  'activity.title.expired': '에이전트에 세션이 더 이상 존재하지 않습니다',
  'activity.title.unavailable': '세션을 사용할 수 없음 — 에이전트에 연결할 수 없거나 세션을 사용할 수 없습니다',
  'activity.title.disconnected': '에이전트 연결 끊김 — 메시지를 보내면 다시 연결됩니다',
  'activity.title.reconnecting': '에이전트에 재연결하는 중…',
  'activity.title.failed': '에이전트 연결 실패',

  // SessionList — control disabled reasons (previously hardcoded)
  'sessionList.reconnecting': '재연결 중…',
  'sessionList.agentDisconnected': '에이전트 연결 끊김',
  'sessionList.agentError': '에이전트 연결 오류',
  'sessionList.forkUnsupported': '이 에이전트는 복제를 지원하지 않습니다',
  'sessionList.deleteUnsupported': '이 에이전트는 삭제를 지원하지 않습니다',

  // SessionStatusBar (current-session status panel)
  'statusBar.ariaLabel': '현재 세션 상태',
  'statusBar.subagentBadge': '하위 에이전트',
  'statusBar.permissionCount': '권한 대기 중 · {count}',
  'statusBar.noticeAriaLabel': '에이전트 런타임 알림',
  'statusBar.noticeBadge': '알림',
  'statusBar.phaseBadge': '단계',
  'statusBar.subagentNoticeBadge': '하위 에이전트',
  'statusBar.unknownNoticeBadge': '알 수 없음',
  'statusBar.subagentSteerText': '하위 에이전트 지시',

  // ToolCallCard — subagent/task progress + status text
  'toolCall.subagentBadge': '하위 에이전트',
  'toolCall.subagentHint': '하위 에이전트 작업',
  'toolCall.statusPending': '대기 중',
  'toolCall.statusInProgress': '실행 중',
  'toolCall.statusCompleted': '완료됨',
  'toolCall.statusFailed': '실패',
  'toolCall.noPreview': '아직 출력 없음',
};
