import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('sai', {
  platform: process.platform,
  terminalCreate: (cwd: string, cols?: number, rows?: number) => ipcRenderer.invoke('terminal:create', cwd, cols, rows),
  terminalWrite: (id: number, data: string) => ipcRenderer.send('terminal:write', id, data),
  terminalResize: (id: number, cols: number, rows: number) => ipcRenderer.send('terminal:resize', id, cols, rows),
  terminalGetProcess: (id: number) => ipcRenderer.invoke('terminal:getProcess', id),
  terminalGetCwd: (id: number) => ipcRenderer.invoke('terminal:getCwd', id),
  terminalIsAwaitingInput: (id: number) => ipcRenderer.invoke('terminal:isAwaitingInput', id),
  terminalTabComplete: (text: string, cwd: string) => ipcRenderer.invoke('terminal:tabComplete', text, cwd),
  terminalSignal: (id: number, signal: string) => ipcRenderer.send('terminal:signal', id, signal),
  terminalKill: (id: number) => ipcRenderer.send('terminal:kill', id),
  terminalOnData: (callback: (id: number, data: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: number, data: string) => callback(id, data);
    ipcRenderer.on('terminal:data', listener);
    return () => ipcRenderer.removeListener('terminal:data', listener);
  },
  terminalOnCtrlC: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('terminal:ctrl-c', listener);
    return () => ipcRenderer.removeListener('terminal:ctrl-c', listener);
  },
  claudeStart: (cwd: string, scope?: string, scopeCwd?: string, metaPreamble?: string) =>
    ipcRenderer.invoke('claude:start', cwd, scope, scopeCwd, metaPreamble),
  claudeSend: (projectPath: string, message: string, imagePaths?: string[], permMode?: string, effort?: string, model?: string, scope?: string) => ipcRenderer.send('claude:send', projectPath, message, imagePaths, permMode, effort, model, scope),
  claudeGenerateCommitMessage: (cwd: string, aiProvider?: string) => ipcRenderer.invoke('claude:generateCommitMessage', cwd, aiProvider),
  claudeGenerateTitle: (cwd: string, userMessage: string, aiProvider?: string) => ipcRenderer.invoke('claude:generateTitle', cwd, userMessage, aiProvider),
  claudeCompact: (projectPath: string, permMode?: string, effort?: string, model?: string, scope?: string) => ipcRenderer.send('claude:compact', projectPath, permMode, effort, model, scope),
  claudeRefreshSlashCommands: (projectPath: string, scope?: string) =>
    ipcRenderer.invoke('claude:refreshSlashCommands', projectPath, scope),
  claudeStop: (projectPath: string, scope?: string) => ipcRenderer.send('claude:stop', projectPath, scope),
  claudeStopTask: (projectPath: string, scope: string | undefined, taskId: string): Promise<boolean> =>
    ipcRenderer.invoke('claude:stopTask', projectPath, scope, taskId),
  claudeSubagentTranscript: (sessionId: string, toolUseId: string, offset: number) =>
    ipcRenderer.invoke('claude:subagentTranscript', sessionId, toolUseId, offset),
  claudeSetSessionId: (projectPath: string, sessionId: string | undefined, scope?: string) => ipcRenderer.send('claude:setSessionId', projectPath, sessionId, scope),
  claudeReconcileScope: (projectPath: string, scope?: string) => ipcRenderer.send('claude:reconcileScope', projectPath, scope),
  claudeApprove: (projectPath: string, toolUseId: string, approved: boolean, modifiedCommand?: string, scope?: string) =>
    ipcRenderer.invoke('claude:approve', projectPath, toolUseId, approved, modifiedCommand, scope),
  claudeSudoReply: (promptId: string, password: string | null) =>
    ipcRenderer.invoke('claude:sudoReply', promptId, password),
  claudeSudoLock: () => ipcRenderer.invoke('claude:sudoLock'),
  claudeSudoState: () => ipcRenderer.invoke('claude:sudoState'),
  claudeSudoPending: (projectPath: string, scope: string) =>
    ipcRenderer.invoke('claude:sudoPending', projectPath, scope),
  claudeAnswerQuestion: (projectPath: string, toolUseId: string, answers: Record<string, string | string[]>, scope?: string) =>
    ipcRenderer.invoke('claude:answer-question', projectPath, toolUseId, answers, scope),
  claudeAnswerPlanReview: (projectPath: string, toolUseId: string, approved: boolean, scope?: string) =>
    ipcRenderer.invoke('claude:answer-plan-review', projectPath, toolUseId, approved, scope),
  remoteEmitGithubWatcher: (payload: { messageId: string; url: string; snapshot: unknown }) =>
    ipcRenderer.invoke('remote:emit-github-watcher', payload),
  overlayUpdate: (payload: unknown) => ipcRenderer.send('overlay:update', payload),
  overlaySetInteractive: (v: boolean) => ipcRenderer.send('overlay:setInteractive', v),
  overlayDragBy: (dx: number, dy: number) => ipcRenderer.send('overlay:dragBy', dx, dy),
  overlayDragEnd: () => ipcRenderer.send('overlay:dragEnd'),
  overlaySetMode: (m: 'on' | 'off' | 'persist') => ipcRenderer.send('overlay:setMode', m),
  overlayOnState: (cb: (payload: unknown) => void) => {
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('overlay:state', listener);
    return () => ipcRenderer.removeListener('overlay:state', listener);
  },
  overlayOnInteractive: (cb: (v: boolean) => void) => {
    const listener = (_e: unknown, v: boolean) => cb(v);
    ipcRenderer.on('overlay:interactive', listener);
    return () => ipcRenderer.removeListener('overlay:interactive', listener);
  },
  remoteEmitWorkspaceStatus: (projectPath: string, status: {
    busy: boolean;
    streaming: boolean;
    completed: boolean;
    approval: boolean;
    awaitingQuestion?: boolean;
    streamingSessionId?: string | null;
    streamingSessionIds?: string[];
    suspendedSessionIds?: string[];
    awaitingSessionIds?: string[];
  }) =>
    ipcRenderer.invoke('remote:emit-workspace-status', projectPath, status),
  /** The workspace list for v2 workspaces.subscribe (same rows as the proxied workspaces.list). */
  remoteReportWorkspaces: (list: unknown[]) => ipcRenderer.invoke('remote:reportWorkspaces', list),
  claudeAlwaysAllow: (projectPath: string, toolPattern: string) =>
    ipcRenderer.invoke('claude:alwaysAllow', projectPath, toolPattern),
  claudeModels: () => ipcRenderer.invoke('claude:models'),
  // Codex SDK
  codexBackendModeGet: () => ipcRenderer.invoke('codex:backendMode:get'),
  codexBackendModeSet: (mode: 'sdk' | 'app-server') => ipcRenderer.invoke('codex:backendMode:set', mode),
  codexAppServerPreviewStatus: () => ipcRenderer.invoke('codex:appServerPreviewStatus'),
  codexAppServerApprove: (
    projectPath: string,
    scope: string | undefined,
    requestHandle: string,
    decision: import('./services/codexBackend').CodexApprovalDecision,
  ) => ipcRenderer.invoke('codex:appServerApprove', projectPath, scope, requestHandle, decision),
  codexAppServerAnswerUserInput: (
    projectPath: string,
    scope: string | undefined,
    requestHandle: string,
    response: import('./services/codexBackend').CodexUserInputResponse,
  ) => ipcRenderer.invoke('codex:appServerAnswerUserInput', projectPath, scope, requestHandle, response),
  codexAppServerResolveMcpElicitation: (
    projectPath: string,
    scope: string | undefined,
    requestHandle: string,
    decision: import('./services/codexBackend').CodexMcpElicitationDecision,
  ) => ipcRenderer.invoke('codex:appServerResolveMcpElicitation', projectPath, scope, requestHandle, decision),
  codexModels: (forceRefresh?: boolean) => ipcRenderer.invoke('codex:models', forceRefresh),
  codexStart: (cwd: string, scope?: string, scopeCwd?: string, metaPreamble?: string, additionalDirectories?: string[]) =>
    ipcRenderer.invoke('codex:start', cwd, scope, scopeCwd, metaPreamble, additionalDirectories),
  codexSend: (projectPath: string, message: string, imagePaths?: string[], permMode?: string, effort?: string, model?: string, scope?: string, origin?: 'desktop' | 'remote') =>
    ipcRenderer.send('codex:send', projectPath, message, imagePaths, permMode, effort, model, scope, origin),
  codexStop: (projectPath: string, scope?: string) => ipcRenderer.send('codex:stop', projectPath, scope),
  codexSetSessionId: (projectPath: string, sessionId: string | undefined, scope?: string) => ipcRenderer.send('codex:setSessionId', projectPath, sessionId, scope),
  codexReconcileScope: (projectPath: string, scope?: string) => ipcRenderer.send('codex:reconcileScope', projectPath, scope),
  codexUsageFetch: (force = false) =>
    ipcRenderer.invoke('codex:usage', { force }) as Promise<import('../src/lib/composerTelemetry').CodexRateLimitsSnapshot | null>,
  // Gemini CLI
  geminiModels: () => ipcRenderer.invoke('gemini:models'),
  geminiStart: (cwd: string, metaPreamble?: string) => ipcRenderer.invoke('gemini:start', cwd, metaPreamble),
  geminiSend: (projectPath: string, message: string, imagePaths?: string[], approvalMode?: string, conversationMode?: string, model?: string, scope?: string) =>
    ipcRenderer.send('gemini:send', projectPath, message, imagePaths, approvalMode, conversationMode, model, scope),
  geminiStop: (projectPath: string, scope?: string) => ipcRenderer.send('gemini:stop', projectPath, scope),
  geminiApprove: (projectPath: string, toolUseId: string, approved: boolean, modifiedCommand?: string, scope?: string) =>
    ipcRenderer.send('gemini:approve', projectPath, toolUseId, approved, modifiedCommand, scope),
  geminiSetSessionId: (projectPath: string, sessionId: string | undefined, scope?: string) =>
    ipcRenderer.send('gemini:setSessionId', projectPath, sessionId, scope),
  // Kimi CLI (ACP)
  kimiModels: () => ipcRenderer.invoke('kimi:models'),
  kimiStart: (cwd: string, metaPreamble?: string) => ipcRenderer.invoke('kimi:start', cwd, metaPreamble),
  kimiSend: (projectPath: string, message: string, imagePaths?: string[], approvalMode?: string, model?: string, scope?: string) =>
    ipcRenderer.send('kimi:send', projectPath, message, imagePaths, approvalMode, undefined /* conversationMode */, model, scope),
  kimiStop: (projectPath: string, scope?: string) => ipcRenderer.send('kimi:stop', projectPath, scope),
  kimiApprove: (projectPath: string, toolUseId: string, approved: boolean, modifiedCommand?: string, scope?: string) =>
    ipcRenderer.send('kimi:approve', projectPath, toolUseId, approved, modifiedCommand, scope),
  kimiSetSessionId: (projectPath: string, sessionId: string | undefined, scope?: string) =>
    ipcRenderer.send('kimi:setSessionId', projectPath, sessionId, scope),
  // Unified provider routing — dispatches to the correct per-provider channel.
  // Existing window.sai.claudeSend / geminiSend / codexSend remain for backward compat.
  provider: {
    start(provider: string, cwd: string, opts: {
      scope?: string; scopeCwd?: string; metaPreamble?: string; additionalDirectories?: string[];
    } = {}) {
      if (provider === 'claude') {
        return ipcRenderer.invoke('claude:start', cwd, opts.scope, opts.scopeCwd, opts.metaPreamble);
      } else if (provider === 'gemini') {
        return ipcRenderer.invoke('gemini:start', cwd, opts.scope, opts.scopeCwd, opts.metaPreamble);
      } else if (provider === 'kimi') {
        return ipcRenderer.invoke('kimi:start', cwd, opts.metaPreamble);
      } else {
        return ipcRenderer.invoke('codex:start', cwd, opts.scope, opts.scopeCwd, opts.metaPreamble, opts.additionalDirectories);
      }
    },
    send(provider: string, projectPath: string, message: string, opts: {
      imagePaths?: string[]; model?: string; scope?: string;
      effortLevel?: string; permMode?: string;
      approvalMode?: string; conversationMode?: string;
      origin?: 'desktop' | 'remote';
    } = {}) {
      const images = opts.imagePaths ?? [];
      if (provider === 'claude') {
        ipcRenderer.send('claude:send', projectPath, message, images, opts.permMode, opts.effortLevel, opts.model, opts.scope);
      } else if (provider === 'gemini') {
        ipcRenderer.send('gemini:send', projectPath, message, images, opts.approvalMode, opts.conversationMode, opts.model, opts.scope);
      } else if (provider === 'kimi') {
        ipcRenderer.send('kimi:send', projectPath, message, images, opts.approvalMode, undefined, opts.model, opts.scope);
      } else {
        ipcRenderer.send('codex:send', projectPath, message, images, opts.permMode, opts.effortLevel, opts.model, opts.scope, opts.origin);
      }
    },
    stop(provider: string, projectPath: string, scope?: string) {
      if (provider === 'claude') {
        ipcRenderer.send('claude:stop', projectPath, scope);
      } else if (provider === 'gemini') {
        ipcRenderer.send('gemini:stop', projectPath, scope);
      } else if (provider === 'kimi') {
        ipcRenderer.send('kimi:stop', projectPath, scope);
      } else {
        ipcRenderer.send('codex:stop', projectPath, scope);
      }
    },
    setSessionId(provider: string, projectPath: string, sessionId: string | undefined, scope?: string) {
      if (provider === 'claude') {
        ipcRenderer.send('claude:setSessionId', projectPath, sessionId, scope);
      } else if (provider === 'gemini') {
        ipcRenderer.send('gemini:setSessionId', projectPath, sessionId, scope);
      } else if (provider === 'kimi') {
        ipcRenderer.send('kimi:setSessionId', projectPath, sessionId, scope);
      } else {
        ipcRenderer.send('codex:setSessionId', projectPath, sessionId, scope);
      }
    },
  },
  claudeOnBackgroundTasks: (callback: (payload: { projectPath: string; scope: string; tasks: unknown[] }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { projectPath: string; scope: string; tasks: unknown[] }) => callback(payload);
    ipcRenderer.on('claude:backgroundTasks', listener);
    return () => ipcRenderer.removeListener('claude:backgroundTasks', listener);
  },
  claudeOnMessage: (callback: (msg: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, msg: unknown) => callback(msg);
    ipcRenderer.on('claude:message', listener);
    return () => ipcRenderer.removeListener('claude:message', listener);
  },
  loadGuardGetState: () => ipcRenderer.invoke('loadGuard:getState'),
  loadGuardTopUsers: () => ipcRenderer.invoke('loadGuard:topUsers'),
  loadGuardResume: () => ipcRenderer.invoke('loadGuard:resume'),
  loadGuardOnState: (callback: (state: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state);
    ipcRenderer.on('loadGuard:state', listener);
    return () => ipcRenderer.removeListener('loadGuard:state', listener);
  },
  gitStatus: (cwd: string) => ipcRenderer.invoke('git:status', cwd),
  gitStage: (cwd: string, filepath: string) => ipcRenderer.invoke('git:stage', cwd, filepath),
  gitUnstage: (cwd: string, filepath: string) => ipcRenderer.invoke('git:unstage', cwd, filepath),
  gitCommit: (cwd: string, message: string) => ipcRenderer.invoke('git:commit', cwd, message),
  gitPush: (cwd: string) => ipcRenderer.invoke('git:push', cwd),
  gitPull: (cwd: string) => ipcRenderer.invoke('git:pull', cwd),
  gitFetch: (cwd: string) => ipcRenderer.invoke('git:fetch', cwd),
  gitLog: (cwd: string, count: number, options?: { ref?: string }) =>
    ipcRenderer.invoke('git:log', cwd, count, options),
  gitCommitDetails: (cwd: string, hash: string) => ipcRenderer.invoke('git:commitDetails', cwd, hash),
  gitCommitFileDiff: (cwd: string, hash: string, filepath: string) =>
    ipcRenderer.invoke('git:commitFileDiff', cwd, hash, filepath),
  gitBranches: (cwd: string) => ipcRenderer.invoke('git:branches', cwd),
  gitCheckout: (cwd: string, branchName: string) => ipcRenderer.invoke('git:checkout', cwd, branchName),
  gitCreateBranch: (cwd: string, branchName: string) => ipcRenderer.invoke('git:createBranch', cwd, branchName),
  gitDiff: (cwd: string, filepath: string, staged: boolean) =>
    ipcRenderer.invoke('git:diff', cwd, filepath, staged),
  gitShow: (cwd: string, filepath: string, ref: string) =>
    ipcRenderer.invoke('git:show', cwd, filepath, ref),
  gitDiffLines: (cwd: string, filepath: string) =>
    ipcRenderer.invoke('git:diffLines', cwd, filepath),
  gitDiscard: (cwd: string, filepath: string) => ipcRenderer.invoke('git:discard', cwd, filepath),
  gitStashList: (cwd: string) => ipcRenderer.invoke('git:stashList', cwd),
  gitStash: (cwd: string, message?: string) => ipcRenderer.invoke('git:stash', cwd, message),
  gitStashPop: (cwd: string, index: number) => ipcRenderer.invoke('git:stashPop', cwd, index),
  gitStashApply: (cwd: string, index: number) => ipcRenderer.invoke('git:stashApply', cwd, index),
  gitStashDrop: (cwd: string, index: number) => ipcRenderer.invoke('git:stashDrop', cwd, index),
  gitRebaseStatus: (cwd: string) => ipcRenderer.invoke('git:rebaseStatus', cwd),
  gitRebase: (cwd: string, branch: string) => ipcRenderer.invoke('git:rebase', cwd, branch),
  gitRebaseAbort: (cwd: string) => ipcRenderer.invoke('git:rebaseAbort', cwd),
  gitRebaseContinue: (cwd: string) => ipcRenderer.invoke('git:rebaseContinue', cwd),
  gitRebaseSkip: (cwd: string) => ipcRenderer.invoke('git:rebaseSkip', cwd),
  gitConflictFiles: (cwd: string) => ipcRenderer.invoke('git:conflictFiles', cwd),
  gitConflictHunks: (cwd: string, filepath: string) => ipcRenderer.invoke('git:conflictHunks', cwd, filepath),
  gitResolveConflict: (cwd: string, filepath: string, resolution: 'ours' | 'theirs' | 'both') =>
    ipcRenderer.invoke('git:resolveConflict', cwd, filepath, resolution),
  gitResolveAllConflicts: (cwd: string, resolution: 'ours' | 'theirs') =>
    ipcRenderer.invoke('git:resolveAllConflicts', cwd, resolution),
  fsReadDir: (dirPath: string) => ipcRenderer.invoke('fs:readDir', dirPath),
  fsReadFile: (filePath: string) => ipcRenderer.invoke('fs:readFile', filePath),
  modelSnapshot: (args: { cwd: string; path: string }) => ipcRenderer.invoke('model:snapshot', args),
  modelReadCached: (versionKey: string): Promise<ArrayBuffer | null> => ipcRenderer.invoke('model:readCached', versionKey),
  pruneModelCache: (keys: string[]): Promise<{ deleted: number; freedBytes: number }> => ipcRenderer.invoke('model:prune', keys),
  fsReadFileBuffer: (filePath: string): Promise<ArrayBuffer> => ipcRenderer.invoke('fs:readFileBuffer', filePath),
  fsWatchFile: (filePath: string): Promise<void> => ipcRenderer.invoke('fs:watchFile', filePath),
  fsUnwatchFile: (filePath: string): Promise<void> => ipcRenderer.invoke('fs:unwatchFile', filePath),
  onFsFileChanged: (callback: (path: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, p: string) => callback(p);
    ipcRenderer.on('fs:fileChanged', listener);
    return () => ipcRenderer.removeListener('fs:fileChanged', listener);
  },
  canvasWatch: (projectPath: string): Promise<void> => ipcRenderer.invoke('canvas:watch', projectPath),
  canvasUnwatch: (projectPath: string): Promise<void> => ipcRenderer.invoke('canvas:unwatch', projectPath),
  canvasList: (projectPath: string): Promise<{ path: string; content: string }[]> => ipcRenderer.invoke('canvas:list', projectPath),
  onCanvasChanged: (callback: (e: { projectPath: string; path: string; content: string | null }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, e: { projectPath: string; path: string; content: string | null }) => callback(e);
    ipcRenderer.on('canvas:changed', listener);
    return () => ipcRenderer.removeListener('canvas:changed', listener);
  },
  fsReadFileBase64: (filePath: string) => ipcRenderer.invoke('fs:readFileBase64', filePath),
  storeToolResultImage: (dataUrl: string): Promise<string> => ipcRenderer.invoke('toolResultImage:store', dataUrl),
  pruneToolResultImages: (referenced: string[]): Promise<{ deleted: number; freedBytes: number }> =>
    ipcRenderer.invoke('toolResultImage:prune', referenced),
  captureRegion: (rect: { x: number; y: number; width: number; height: number }): Promise<string | null> =>
    ipcRenderer.invoke('sai:capture-region', rect),
  captureWindow: (opts: { target?: string; workspace?: string; display?: boolean }): Promise<{ ok: boolean; [k: string]: unknown }> =>
    ipcRenderer.invoke('sai:capture-window', opts),
  pickFile: (opts: { mode?: 'open' | 'save' | 'directory'; filters?: { name: string; extensions: string[] }[]; multi?: boolean }): Promise<string[] | null> =>
    ipcRenderer.invoke('sai:pick-file', opts),
  notify: (args: { title: string; body?: string }): Promise<boolean> =>
    ipcRenderer.invoke('sai:notify', args),
  clipboardWrite: (text: string): Promise<boolean> =>
    ipcRenderer.invoke('sai:clipboard-write', text),
  clipboardReadImage: (): Promise<string | null> =>
    ipcRenderer.invoke('sai:clipboard-read-image'),
  fsMtime: (filePath: string) => ipcRenderer.invoke('fs:mtime', filePath),
  fsWriteFile: (filePath: string, content: string) => ipcRenderer.invoke('fs:writeFile', filePath, content),
  fsRename: (oldPath: string, newPath: string) => ipcRenderer.invoke('fs:rename', oldPath, newPath),
  fsDelete: (targetPath: string) => ipcRenderer.invoke('fs:delete', targetPath),
  fsCreateFile: (filePath: string) => ipcRenderer.invoke('fs:createFile', filePath),
  fsCreateDir: (dirPath: string) => ipcRenderer.invoke('fs:createDir', dirPath),
  fsCheckIgnored: (rootPath: string, paths: string[]) => ipcRenderer.invoke('fs:checkIgnored', rootPath, paths),
  fsWalkFiles: (rootPath: string) => ipcRenderer.invoke('fs:walkFiles', rootPath),
  fsGrep: (rootPath: string, query: string, maxResults?: number) => ipcRenderer.invoke('fs:grep', rootPath, query, maxResults),
  searchRun: (args: {
    rootPath: string;
    query: import('../src/types').SearchQuery;
    openBuffers: { path: string; content: string }[];
  }) => ipcRenderer.invoke('search:run', args),
  searchReplaceFile: (args: { filePath: string; edits: { line: number; column: number; length: number; replacement: string }[] }) =>
    ipcRenderer.invoke('search:replaceFile', args),
  // Auto-updater
  updateCheck: () => ipcRenderer.send('update:check'),
  updateInstall: () => ipcRenderer.send('update:install'),
  updateGetVersion: () => ipcRenderer.invoke('update:getVersion'),
  onUpdateStatus: (callback: (status: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: string) => callback(status);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
  onUpdateAvailable: (callback: (info: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, info: any) => callback(info);
    ipcRenderer.on('update:available', listener);
    return () => ipcRenderer.removeListener('update:available', listener);
  },
  onUpdateProgress: (callback: (progress: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: any) => callback(progress);
    ipcRenderer.on('update:progress', listener);
    return () => ipcRenderer.removeListener('update:progress', listener);
  },
  onUpdateDownloaded: (callback: (info: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, info: any) => callback(info);
    ipcRenderer.on('update:downloaded', listener);
    return () => ipcRenderer.removeListener('update:downloaded', listener);
  },
  onUpdateError: (callback: (err: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, err: any) => callback(err);
    ipcRenderer.on('update:error', listener);
    return () => ipcRenderer.removeListener('update:error', listener);
  },
  workspaceSetActive: (projectPath: string) => ipcRenderer.send('workspace:setActive', projectPath),
  devlog: (event: string, data?: Record<string, unknown>) => ipcRenderer.send('devlog:write', event, data),
  devlogInfo: (): Promise<{ enabled: boolean; path: string | null }> => ipcRenderer.invoke('devlog:info'),
  workspaceGetAll: () => ipcRenderer.invoke('workspace:getAll'),
  chatsLiveIds: (projectPath: string): Promise<string[]> => ipcRenderer.invoke('chats:liveIds', projectPath),
  workspaceClose: (projectPath: string) => ipcRenderer.invoke('workspace:close', projectPath),
  workspaceSuspend: (projectPath: string) => ipcRenderer.invoke('workspace:suspend', projectPath),
  onWorkspaceSuspended: (callback: (projectPath: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, projectPath: string) => callback(projectPath);
    ipcRenderer.on('workspace:suspended', listener);
    return () => ipcRenderer.removeListener('workspace:suspended', listener);
  },
  metaWorkspaceList: () => ipcRenderer.invoke('metaWorkspace:list'),
  metaWorkspaceCreate: (input: any) => ipcRenderer.invoke('metaWorkspace:create', input),
  metaWorkspaceUpdate: (id: string, patch: any) => ipcRenderer.invoke('metaWorkspace:update', id, patch),
  metaWorkspaceActivate: (id: string) => ipcRenderer.invoke('metaWorkspace:activate', id),
  metaWorkspaceDelete: (id: string) => ipcRenderer.invoke('metaWorkspace:delete', id),
  saveImage: (base64Data: string) => ipcRenderer.invoke('project:saveImage', base64Data),
  settingsGet: (key: string, defaultValue?: any) => ipcRenderer.invoke('settings:get', key, defaultValue),
  settingsSet: (key: string, value: any) => ipcRenderer.invoke('settings:set', key, value),
  // Issue tracker integrations
  jiraConfigured: () => ipcRenderer.invoke('jira:configured') as Promise<boolean>,
  jiraGetIssue: (key: string) => ipcRenderer.invoke('jira:getIssue', key) as Promise<{ ok: boolean; status: number; body: any }>,
  jiraTest: () => ipcRenderer.invoke('jira:test') as Promise<{ ok: boolean; status: number; body: any }>,
  linearConfigured: () => ipcRenderer.invoke('linear:configured') as Promise<boolean>,
  linearGetIssue: (key: string) => ipcRenderer.invoke('linear:getIssue', key) as Promise<{ ok: boolean; status: number; body: any }>,
  linearTest: () => ipcRenderer.invoke('linear:test') as Promise<{ ok: boolean; status: number; body: any }>,
  setTitleBarOverlay: (color: string, symbolColor: string) => ipcRenderer.invoke('titlebar:setOverlay', color, symbolColor),
  windowIsFramelessRounded: () => ipcRenderer.invoke('window:isFramelessRounded'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  windowMinimize: () => ipcRenderer.send('window:minimize'),
  windowMaximizeToggle: () => ipcRenderer.send('window:maximizeToggle'),
  windowClose: () => ipcRenderer.send('window:close'),
  confirmQuit: () => ipcRenderer.send('app:confirmQuit'),
  onRequestQuit: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('app:requestQuit', listener);
    return () => ipcRenderer.removeListener('app:requestQuit', listener);
  },
  windowOnMaximizedChange: (callback: (maximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized);
    ipcRenderer.on('window:maximizedChange', listener);
    return () => ipcRenderer.removeListener('window:maximizedChange', listener);
  },
  getCwd: () => ipcRenderer.invoke('project:getCwd'),
  selectFolder: (defaultPath?: string) => ipcRenderer.invoke('project:selectFolder', defaultPath),
  selectFile: () => ipcRenderer.invoke('project:selectFile'),
  getRecentProjects: () => ipcRenderer.invoke('project:getRecent'),
  openRecentProject: (path: string) => ipcRenderer.invoke('project:openRecent', path),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  renderOpenInBrowser: (arg: string | { cwd: string; path: string }) =>
    ipcRenderer.invoke('render:openInBrowser', arg),
  renderMintFileUrl: (args: { cwd: string; path?: string; html?: string; baseDir?: string }):
    Promise<{ ok: true; url: string; token: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('render:mintFileUrl', args),
  renderReleaseFileUrl: (token: string): Promise<boolean> =>
    ipcRenderer.invoke('render:releaseFileUrl', token),
  renderCaptureHtml: (args: { html: string; width?: number; height?: number; background?: string }): Promise<string | null> =>
    ipcRenderer.invoke('render:captureHtml', args),
  renderCaptureFile: (args: { cwd: string; path?: string; html?: string; baseDir?: string; width?: number; height?: number }): Promise<string | null> =>
    ipcRenderer.invoke('render:captureFile', args),
  renderCaptureComponent: (a: { component?: string; components?: string[]; props?: Record<string, unknown>; vars?: Record<string, string>; width?: number }): Promise<string | null> =>
    ipcRenderer.invoke('render:captureComponent', a),
  setBadgeCount: (count: number) => ipcRenderer.send('app:setBadgeCount', count),
  homeDir: (): Promise<{ path: string; aliases: string[] }> => ipcRenderer.invoke('app:homeDir'),
  scaffoldProject: (options: any) => ipcRenderer.invoke('project:scaffold', options),
  brainstormStart: () => ipcRenderer.invoke('brainstorm:start'),
  brainstormSend: (sessionId: string, message: string) =>
    ipcRenderer.invoke('brainstorm:send', sessionId, message),
  brainstormGetBrief: (sessionId: string) => ipcRenderer.invoke('brainstorm:getBrief', sessionId),
  brainstormEditBrief: (sessionId: string, patch: Record<string, unknown>) =>
    ipcRenderer.invoke('brainstorm:editBrief', sessionId, patch),
  brainstormEnd: (sessionId: string) => ipcRenderer.invoke('brainstorm:end', sessionId),
  brainstormConsumeSeed: (projectPath: string) => ipcRenderer.invoke('brainstorm:consumeSeed', projectPath),
  brainstormOnChunk: (sessionId: string, callback: (text: string) => void) => {
    const channel = `brainstorm:chunk:${sessionId}`;
    const listener = (_e: Electron.IpcRendererEvent, text: string) => callback(text);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  brainstormOnDone: (sessionId: string, callback: (text: string) => void) => {
    const channel = `brainstorm:done:${sessionId}`;
    const listener = (_e: Electron.IpcRendererEvent, text: string) => callback(text);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  brainstormOnError: (sessionId: string, callback: (err: string) => void) => {
    const channel = `brainstorm:error:${sessionId}`;
    const listener = (_e: Electron.IpcRendererEvent, err: string) => callback(err);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  brainstormOnBrief: (sessionId: string, callback: (brief: any) => void) => {
    const channel = `brainstorm:brief:${sessionId}`;
    const listener = (_e: Electron.IpcRendererEvent, brief: any) => callback(brief);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  // Usage API polling
  usageFetch: () => ipcRenderer.invoke('usage:fetch'),
  usageMode: () => ipcRenderer.invoke('usage:mode'),
  onUsageUpdate: (callback: (data: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on('usage:update', listener);
    return () => ipcRenderer.removeListener('usage:update', listener);
  },
  // GitHub OAuth
  githubGetUser: () => ipcRenderer.invoke('github:getUser'),
  githubStartAuth: () => ipcRenderer.invoke('github:startAuth'),
  githubCancelAuth: () => ipcRenderer.invoke('github:cancelAuth'),
  githubLogout: () => ipcRenderer.invoke('github:logout'),
  githubApiGet: (path: string) => ipcRenderer.invoke('github:apiGet', path) as Promise<{ ok: boolean; status: number; body: any }>,
  githubOnAuthComplete: (callback: (user: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, user: any) => callback(user);
    ipcRenderer.on('github:authComplete', listener);
    return () => ipcRenderer.removeListener('github:authComplete', listener);
  },
  githubOnAuthError: (callback: (error: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, error: string) => callback(error);
    ipcRenderer.on('github:authError', listener);
    return () => ipcRenderer.removeListener('github:authError', listener);
  },
  githubListRepos: (page?: number, search?: string) => ipcRenderer.invoke('github:listRepos', page, search),
  githubClone: (cloneUrl: string, targetDir: string) => ipcRenderer.invoke('github:clone', cloneUrl, targetDir),
  githubSyncNow: () => ipcRenderer.invoke('github:syncNow'),
  githubOnSyncStatus: (callback: (status: { status: string; lastSynced?: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on('github:syncStatus', listener);
    return () => ipcRenderer.removeListener('github:syncStatus', listener);
  },
  githubOnSettingsApplied: (callback: (settings: Record<string, any>) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, settings: any) => callback(settings);
    ipcRenderer.on('github:settingsApplied', listener);
    return () => ipcRenderer.removeListener('github:settingsApplied', listener);
  },
  // Plugins
  // Project-scoped installs only count (and are only changed) for `projectPath`.
  pluginsList: (projectPath?: string) => ipcRenderer.invoke('plugins:list', projectPath),
  pluginsInstall: (id: string) => ipcRenderer.invoke('plugins:install', id),
  pluginsUninstall: (id: string, projectPath?: string) => ipcRenderer.invoke('plugins:uninstall', id, projectPath),
  pluginsSetEnabled: (id: string, enabled: boolean, projectPath?: string) => ipcRenderer.invoke('plugins:setEnabled', id, enabled, projectPath),
  pluginsUpdate: (id: string, projectPath?: string) => ipcRenderer.invoke('plugins:update', id, projectPath),
  pluginsRegistryList: () => ipcRenderer.invoke('plugins:registryList'),
  pluginsRegistryInventory: (marketplace: string, name: string) => ipcRenderer.invoke('plugins:registryInventory', marketplace, name),
  // MCP
  // `scope` on add/remove/update is the panel's chat scope, restarted (when
  // idle) so the edit shows up live.
  mcpList: (projectPath?: string) => ipcRenderer.invoke('mcp:list', projectPath),
  mcpAdd: (config: any, projectPath?: string, scope?: string, live?: boolean) => ipcRenderer.invoke('mcp:add', config, projectPath, scope, live),
  mcpRemove: (name: string, source?: 'user' | 'project', projectPath?: string, scope?: string, live?: boolean) =>
    ipcRenderer.invoke('mcp:remove', name, source, projectPath, scope, live),
  mcpRegistryList: () => ipcRenderer.invoke('mcp:registryList'),
  mcpRuntimeStatus: (projectPath: string, scope?: string) => ipcRenderer.invoke('mcp:runtimeStatus', projectPath, scope),
  mcpStatus: (projectPath: string, scope?: string) => ipcRenderer.invoke('mcp:status', projectPath, scope),
  mcpReconnect: (projectPath: string, scope: string | undefined, name: string) => ipcRenderer.invoke('mcp:reconnect', projectPath, scope, name),
  // `name` = config key (persisted), `controlName` = live session name (defaults to `name`).
  mcpToggle: (projectPath: string, scope: string | undefined, name: string, enabled: boolean, source: string, controlName?: string, live?: boolean) =>
    ipcRenderer.invoke('mcp:toggle', projectPath, scope, name, enabled, source, controlName, live),
  mcpAuthenticate: (projectPath: string, scope: string | undefined, name: string) => ipcRenderer.invoke('mcp:authenticate', projectPath, scope, name),
  mcpAuthCancel: (projectPath: string, scope: string | undefined, name: string) => ipcRenderer.invoke('mcp:authCancel', projectPath, scope, name),
  mcpSubmitCallbackUrl: (projectPath: string, scope: string | undefined, name: string, url: string) =>
    ipcRenderer.invoke('mcp:submitCallbackUrl', projectPath, scope, name, url),
  mcpSignOut: (projectPath: string, scope: string | undefined, name: string) => ipcRenderer.invoke('mcp:signOut', projectPath, scope, name),
  // Codex App Server has an isolated read-only MCP runtime channel. Never
  // route this through Claude's configuration or aggregate runtime status.
  codexMcpRuntimeStatus: (projectPath: string, scope?: string) =>
    ipcRenderer.invoke('codex:mcpRuntimeStatus', projectPath, scope),
  codexMcpConfigGet: () => ipcRenderer.invoke('codex:mcpConfig:get'),
  codexMcpConfigReplace: (request: import('./services/codexBackend').CodexMcpConfigWriteRequest) =>
    ipcRenderer.invoke('codex:mcpConfig:replace', request),
  onMcpRuntimeStatus: (cb: (status: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: any) => cb(status);
    ipcRenderer.on('mcp:runtime-status', listener);
    return () => ipcRenderer.removeListener('mcp:runtime-status', listener);
  },
  onSaiToolRequest: (cb: (req: { id: string; tool: string; input: any; workspace: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, req: { id: string; tool: string; input: any; workspace: string }) => cb(req);
    ipcRenderer.on('sai-tool:request', listener);
    return () => ipcRenderer.removeListener('sai-tool:request', listener);
  },
  browserStatus: () => ipcRenderer.invoke('browser:status'),
  browserCall: (method: string, params?: unknown) => ipcRenderer.invoke('browser:call', method, params),
  browserDeploy: {
    info: () => ipcRenderer.invoke('browser:deploy:info'),
    install: (browserIds: string[], extensionId: string) =>
      ipcRenderer.invoke('browser:deploy:install', browserIds, extensionId),
    uninstall: (browserIds: string[]) => ipcRenderer.invoke('browser:deploy:uninstall', browserIds),
    openExtensionsPage: (browserId: string) =>
      ipcRenderer.invoke('browser:deploy:open-extensions', browserId),
    revealExtensionFolder: () => ipcRenderer.invoke('browser:deploy:reveal'),
  },
  // Durable per-chat log (chat sync). See electron/services/chatlog/service.ts.
  chatlog: {
    open: (chatId: string, after: number, opts?: { panel?: boolean }) => ipcRenderer.invoke('chatlog:open', chatId, after, opts),
    onEvent: (callback: (entry: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, entry: unknown) => callback(entry);
      ipcRenderer.on('chatlog:event', listener);
      return () => ipcRenderer.removeListener('chatlog:event', listener);
    },
    appendClient: (chatId: string, ev: unknown, init?: { projectPath: string; provider?: string }) =>
      ipcRenderer.invoke('chatlog:appendClient', chatId, ev, init),
    importMessages: (chatId: string, init: unknown, messages: unknown[]) =>
      ipcRenderer.invoke('chatlog:importMessages', chatId, init, messages),
    list: (projectPath: string) => ipcRenderer.invoke('chatlog:list', projectPath),
    delete: (chatIds: string[]) => ipcRenderer.invoke('chatlog:delete', chatIds),
    bindLegacyScope: (projectPath: string, chatId: string) => ipcRenderer.invoke('chatlog:bindLegacyScope', projectPath, chatId),
    patchMeta: (chatId: string, patch: { title?: string; provider?: string }) => ipcRenderer.invoke('chatlog:patchMeta', chatId, patch),
    command: (cmd: unknown) => ipcRenderer.invoke('chatlog:command', cmd),
  },
  respondSaiTool: (id: string, result: unknown) => ipcRenderer.send('sai-tool:response', id, result),
  respondSaiToolError: (id: string, error: string) => ipcRenderer.send('sai-tool:response-error', id, error),
  remote: {
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('remote:setEnabled', enabled),
    status:     () => ipcRenderer.invoke('remote:status'),
    mintPairCode: () => ipcRenderer.invoke('remote:mintPairCode'),
    listDevices:  () => ipcRenderer.invoke('remote:listDevices'),
    revoke:       (deviceId: string) => ipcRenderer.invoke('remote:revoke', deviceId),
    setCeiling: (ceiling: 'auto' | 'auto-read' | 'always-ask' | null) =>
      ipcRenderer.invoke('remote:setCeiling', ceiling),
    getCeiling: () => ipcRenderer.invoke('remote:getCeiling'),
    setActiveSession: (payload: { projectPath: string; scope: string; sessionId: string }) =>
      ipcRenderer.invoke('remote:setActiveSession', payload),
    onProxyRequest: (cb: (payload: { reqId: number; kind: string; args: any }) => void) => {
      const listener = (_e: any, payload: any) => cb(payload);
      ipcRenderer.on('remote:proxy:request', listener);
      return () => ipcRenderer.removeListener('remote:proxy:request', listener);
    },
    sendProxyReply: (payload: { reqId: number; result?: unknown; error?: string }) =>
      ipcRenderer.invoke('remote:proxy:reply', payload),
  },
});
