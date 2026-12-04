// @vitest-environment node
/**
 * sdkBackend.test.ts — TDD for SdkBackend
 *
 * All 5 required test cases from the task-3-brief:
 *   1. send → streaming_start (turnSeq 1) + result + done (turnSeq 1)
 *   2. wait→resume: second streaming_start gets turnSeq 2, final done gets turnSeq 2
 *   3. interrupt() calls query.interrupt()
 *   4. setSessionId + send → queryFn called with options.resume === id
 *   5. destroy() calls query.close()
 *
 * Task 1 (Phase 2): canUseTool / approval tests:
 *   8. canUseTool is passed to queryFn options when permMode is not bypass
 *   9. canUseTool callback for Bash emits approval_needed (with command) + returns pending promise; approve(true) resolves allow
 *  10. canUseTool callback for non-Bash emits approval_needed (no command) + approve(false) resolves deny
 *  11. canUseTool is NOT passed when permMode is bypass
 *  12. approve returns false (no-op) when toolUseId not found
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// vi.hoisted is required so the mock variables are available when vi.mock factory runs
const {
  mockApproveImpl,
  mockAnswerQuestionImpl,
  mockAnswerPlanReviewImpl,
  mockAlwaysAllowImpl,
  mockGenerateCommitMessageImpl,
  mockGenerateTitleImpl,
  mockGetAvailableClaudeModels,
  mockReadCachedSlashCommands,
  mockWriteCachedSlashCommands,
  mockReadSaiSetting,
  mockGetRemoteCeiling,
  mockSpawnEnv,
  mockGetOrCreateWorkspace,
} = vi.hoisted(() => ({
  mockApproveImpl: vi.fn().mockResolvedValue(undefined),
  mockAnswerQuestionImpl: vi.fn().mockResolvedValue(true),
  mockAnswerPlanReviewImpl: vi.fn().mockResolvedValue(true),
  mockAlwaysAllowImpl: vi.fn().mockResolvedValue(true),
  mockGenerateCommitMessageImpl: vi.fn().mockResolvedValue('msg'),
  mockGenerateTitleImpl: vi.fn().mockResolvedValue('title'),
  mockGetAvailableClaudeModels: vi.fn().mockReturnValue({ models: [], detected: false }),
  mockReadCachedSlashCommands: vi.fn().mockReturnValue(['/foo', '/bar']),
  mockWriteCachedSlashCommands: vi.fn(),
  mockReadSaiSetting: vi.fn().mockReturnValue(undefined),
  mockGetRemoteCeiling: vi.fn().mockReturnValue(null),
  mockSpawnEnv: vi.fn().mockReturnValue({ PATH: '/enriched/bin', NODE_OPTIONS: '--max-old-space-size=1024' }),
  mockGetOrCreateWorkspace: vi.fn(),
}));

vi.mock('../../../electron/services/claude', () => ({
  // Delegation target for non-SDK approvals (Gemini). Real impl returns
  // undefined for unknown toolUseIds — mirror that as the default.
  approveImpl: mockApproveImpl,
  answerQuestionImpl: mockAnswerQuestionImpl,
  answerPlanReviewImpl: mockAnswerPlanReviewImpl,
  alwaysAllowImpl: mockAlwaysAllowImpl,
  generateCommitMessageImpl: mockGenerateCommitMessageImpl,
  generateTitleImpl: mockGenerateTitleImpl,
  getAvailableClaudeModels: mockGetAvailableClaudeModels,
  readCachedSlashCommands: mockReadCachedSlashCommands,
  writeCachedSlashCommands: mockWriteCachedSlashCommands,
  readSaiSetting: mockReadSaiSetting,
  getRemoteCeiling: mockGetRemoteCeiling,
  getMainWin: () => null,
  emitBackgroundTasks: () => {},
  spawnEnv: mockSpawnEnv,
  getOrCreateWorkspace: mockGetOrCreateWorkspace,
}));

// notify.ts touches electron `app` at module load — must be mocked in node env.
vi.mock('../../../electron/services/notify', () => ({
  notifyCompletion: vi.fn(),
  notifyApproval: vi.fn(),
  notifyQuestion: vi.fn(),
  notifyPlanReview: vi.fn(),
}));

// Import after mocks are set up
import { parseScopeTag } from '../../../electron/services/loadGuard/scopeTag';
import { SdkBackend } from '../../../electron/services/claudeBackend/sdkBackend';
import { CHAT_CANVAS_TOOL_NUDGE, CHAT_TASKS_NUDGE, CHAT_TASK_CARDS_NUDGE } from '../../../electron/services/chatNudges';
import { BACKGROUND_WAIT_SETTLE_MS, BACKGROUND_WAIT_IDLE_MS } from '../../../electron/services/waitClassifier';
import { FOLLOWUP_RESUME_GRACE_MS, FOLLOWUP_HOLD_CAP_MS } from '../../../electron/services/followupState';
import {
  __resetMcpRuntimeStatusForTests,
  getMcpRuntimeStatus,
  setMcpAuthState,
  setMcpInitFrameListener,
} from '../../../electron/services/claudeBackend/mcpRuntimeStatus';

// fs mock — mockReadFileSync is overridden per-test that needs it; others leave it as-is
const { mockReadFileSync } = vi.hoisted(() => ({
  mockReadFileSync: vi.fn().mockImplementation(() => { throw new Error('ENOENT'); }),
}));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, readFileSync: mockReadFileSync };
});

// externalMcp reads the real ~/.claude.json / plugin dirs at session creation;
// stub it so unit tests stay hermetic (and don't consume once-mocked fs reads).
vi.mock('../../../electron/services/claudeBackend/externalMcp', () => ({
  loadExternalMcpForSdk: () => ({ servers: {}, plugins: [] }),
}));

// ─── Helpers ─────────────────────────────────────────────────────────────────

interface FakeQuery extends AsyncIterable<any> {
  interruptSpy: ReturnType<typeof vi.fn>;
  closeSpy: ReturnType<typeof vi.fn>;
  interrupt: () => Promise<void>;
  close: () => void;
  [Symbol.asyncIterator]: () => AsyncIterator<any>;
}

/**
 * Build a fake Query object that yields the given messages in order,
 * with `interrupt` and `close` spies.
 * When `hang` is true, after yielding messages the generator will block
 * indefinitely until close() is called (models a live streaming session).
 */
function makeFakeQuery(messages: any[], opts: { hang?: boolean } = {}): FakeQuery {
  const interruptSpy = vi.fn().mockResolvedValue(undefined);
  const closeSpy = vi.fn();

  let closed = false;
  let hangResolve: (() => void) | null = null;
  const pending: any[] = [...messages];

  async function* gen() {
    for (const msg of pending) {
      if (closed) return;
      yield msg;
    }
    // If hang mode, block until close() is called
    if (opts.hang) {
      await new Promise<void>((res) => { hangResolve = res; });
    }
  }

  const iterator = gen();

  const fakeQuery: FakeQuery = {
    interruptSpy,
    closeSpy,
    interrupt: interruptSpy,
    close: () => {
      closed = true;
      closeSpy();
      hangResolve?.();
    },
    [Symbol.asyncIterator]() {
      return iterator;
    },
  };

  return fakeQuery;
}

const PROJECT = '/some/project';
const SCOPE = 'chat';

/** Collect all emits from a send call, waiting for 'done' */
async function collectUntilDone(
  backend: SdkBackend,
  emits: Record<string, unknown>[],
  args: { projectPath: string; message: string; scope?: string; permMode?: string },
): Promise<void> {
  return new Promise<void>((resolve) => {
    const originalLength = emits.length;
    // poll for done
    const check = () => {
      const newEmits = emits.slice(originalLength);
      if (newEmits.some(e => e.type === 'done')) {
        resolve();
      } else {
        setTimeout(check, 5);
      }
    };

    backend.send({ projectPath: args.projectPath, message: args.message, scope: args.scope, permMode: args.permMode });
    setTimeout(check, 5);
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('SdkBackend', () => {
  let emits: Record<string, unknown>[];
  let capturedQueryArgs: Array<{ prompt: any; options: any }>;

  beforeEach(() => {
    emits = [];
    capturedQueryArgs = [];
  });

  // ── Test 1: send → streaming_start(turnSeq=1) + result + done(turnSeq=1) ──

  it('(1) send emits streaming_start(turnSeq=1) then result and done(turnSeq=1)', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ]);

    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedQueryArgs.push(args);
      return fakeQuery;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    backend.send({ projectPath: PROJECT, message: 'hello', scope: SCOPE });
    // Wait for drain
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.some(e => e.type === 'done')) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    // First emit must be streaming_start (order-sensitive)
    expect(emits[0].type).toBe('streaming_start');

    // First emit must be streaming_start with turnSeq 1
    const startEmit = emits.find(e => e.type === 'streaming_start');
    expect(startEmit).toBeDefined();
    expect(startEmit!.turnSeq).toBe(1);
    expect(startEmit!.projectPath).toBe(PROJECT);
    expect(startEmit!.scope).toBe(SCOPE);

    // result emit must carry turnSeq 1
    const resultEmit = emits.find(e => e.type === 'result');
    expect(resultEmit).toBeDefined();
    expect(resultEmit!.turnSeq).toBe(1);

    // done emit must carry turnSeq 1
    const doneEmit = emits.find(e => e.type === 'done');
    expect(doneEmit).toBeDefined();
    expect(doneEmit!.turnSeq).toBe(1);

    // queryFn called once
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  // ── Test 2: wait→resume: second streaming_start gets turnSeq=2, done gets turnSeq=2 ──

  it('(2) wait→resume sequence: second streaming_start has turnSeq=2, final done has turnSeq=2', async () => {
    // Script: assistant (triggers re-arm from mapper), result, assistant (re-arm again), result
    const fakeQuery = makeFakeQuery([
      // First turn: assistant arrives (streaming=false initially → mapper emits streaming_start + assistant)
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'thinking...' }] } },
      // Wait result (stop for tool use)
      { type: 'result', stop_reason: 'tool_use', num_turns: 1 },
      // Second turn: assistant resumes (streaming=false after result → mapper emits streaming_start again)
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'resumed' }] } },
      // Final result
      { type: 'result', stop_reason: 'end_turn', num_turns: 2 },
    ]);

    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => {
        // Wait for 2 done emits
        if (emits.filter(e => e.type === 'done').length >= 2) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    const streamingStarts = emits.filter(e => e.type === 'streaming_start');
    expect(streamingStarts).toHaveLength(2);
    // First from send() itself
    expect(streamingStarts[0].turnSeq).toBe(1);
    // Second from re-arm in drain loop (assistant after result)
    expect(streamingStarts[1].turnSeq).toBe(2);

    const dones = emits.filter(e => e.type === 'done');
    expect(dones).toHaveLength(2);
    expect(dones[0].turnSeq).toBe(1);
    expect(dones[1].turnSeq).toBe(2);
  });

  // ── Test 2b: background launch → done carries wait.kind 'background' ──

  it('(2b) a turn that dispatched Agent run_in_background ends with wait.kind=background on result+done', async () => {
    const fakeQuery = makeFakeQuery([
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'dispatching reviewer…' },
            { type: 'tool_use', id: 'tu-agent-1', name: 'Agent', input: { prompt: 'review it', run_in_background: true } },
          ],
        },
      },
      { type: 'result', stop_reason: 'end_turn', num_turns: 1, terminal_reason: 'completed' },
    ], { hang: true });

    const backend = new SdkBackend({
      queryFn: vi.fn(() => fakeQuery),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE, permMode: 'bypass' });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'done')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    const done = emits.find(e => e.type === 'done') as any;
    const result = emits.find(e => e.type === 'result') as any;
    expect(result?.wait?.kind).toBe('background');
    expect(done?.wait?.kind).toBe('background');
    fakeQuery.close();
  });

  // ── Test 2c: background-wait scope survives a chat select (setSessionId) ──

  it('(2c) setSessionId on a scope waiting for a background-task resume leaves the query alive', async () => {
    const fakeQuery = makeFakeQuery([
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tu-agent-1', name: 'Agent', input: { prompt: 'review', run_in_background: true } }],
        },
      },
      // Turn ends while the reviewer keeps running — the runtime will re-invoke
      // the model when it finishes, but only if the query stays alive.
      { type: 'result', stop_reason: 'end_turn', num_turns: 1, terminal_reason: 'completed' },
    ], { hang: true });

    const backend = new SdkBackend({
      queryFn: vi.fn(() => fakeQuery),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE, permMode: 'bypass' });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'done')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });
    expect((emits.find(e => e.type === 'done') as any)?.wait?.kind).toBe('background');

    // User switches away and back to this chat → renderer calls setSessionId.
    emits.length = 0;
    backend.setSessionId(PROJECT, 'persisted-session-id', SCOPE);
    expect(fakeQuery.closeSpy).not.toHaveBeenCalled();
    // No synthetic done either — one would clear the renderer's waiting pill.
    expect(emits.find(e => e.type === 'done')).toBeUndefined();
    fakeQuery.close();
  });

  // ── Test 2d: reconcileScope re-asserts backend truth for stuck renderers ──

  it('(2d) reconcileScope emits an unstick done(turnSeq null) when the scope is idle or unknown, and stays silent while busy', async () => {
    const backend = new SdkBackend({
      queryFn: vi.fn(() => makeFakeQuery([], { hang: true })),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    // Unknown scope (no session at all — e.g. swept): must unstick.
    backend.reconcileScope(PROJECT, 'ghost-scope');
    let done = emits.find(e => e.type === 'done') as any;
    expect(done).toBeDefined();
    expect(done.turnSeq).toBeNull();
    expect(done.scope).toBe('ghost-scope');
    expect(done.wait).toBeUndefined();

    // Streaming scope: backend is mid-turn — reconcile must NOT end it.
    emits.length = 0;
    backend.send({ projectPath: PROJECT, message: 'work', scope: SCOPE, permMode: 'bypass' });
    await new Promise(r => setTimeout(r, 10));
    backend.reconcileScope(PROJECT, SCOPE);
    expect(emits.filter(e => e.type === 'done')).toHaveLength(0);
  });

  it('(2e) reconcileScope on a live idle session unsticks, and re-asserts the wait for a background-waiting scope', async () => {
    const fakeQuery = makeFakeQuery([
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tu-1', name: 'Agent', input: { prompt: 'go', run_in_background: true } }],
        },
      },
      { type: 'result', stop_reason: 'end_turn', num_turns: 1, terminal_reason: 'completed' },
    ], { hang: true });
    const backend = new SdkBackend({
      queryFn: vi.fn(() => fakeQuery),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });
    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE, permMode: 'bypass' });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'done')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    // Background wait: reconcile re-emits the wait done (renderer may have
    // lost the original) instead of clearing the state.
    emits.length = 0;
    backend.reconcileScope(PROJECT, SCOPE);
    const waitDone = emits.find(e => e.type === 'done') as any;
    expect(waitDone).toBeDefined();
    expect(waitDone.turnSeq).toBeNull();
    expect(waitDone.wait?.kind).toBe('background');
    fakeQuery.close();
  });

  // ── Test 3: interrupt() calls query.interrupt() ──

  it('(3) interrupt() calls the query interrupt spy', async () => {
    // Make a query that hangs indefinitely (blocks until closed/interrupted)
    const fakeQuery = makeFakeQuery([], { hang: true });
    fakeQuery.interrupt = vi.fn().mockResolvedValue(undefined);
    (fakeQuery as any).interruptSpy = fakeQuery.interrupt;

    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    backend.send({ projectPath: PROJECT, message: 'work', scope: SCOPE });
    // Let the session be established
    await new Promise(r => setTimeout(r, 20));

    backend.interrupt(PROJECT, SCOPE);

    expect(fakeQuery.interrupt).toHaveBeenCalledTimes(1);
  });

  // ── Test 4: setSessionId + send → queryFn called with options.resume === id ──

  it('(4) setSessionId then send creates a new query with options.resume set', async () => {
    const SESSION_ID = 'resume-session-abc';

    const fakeQuery1 = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ]);
    const fakeQuery2 = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ]);

    let callCount = 0;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedQueryArgs.push(args);
      callCount++;
      return callCount === 1 ? fakeQuery1 : fakeQuery2;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    // First send
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.filter(e => e.type === 'done').length >= 1) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    // Set session ID (simulates server sending a session_id)
    backend.setSessionId(PROJECT, SESSION_ID, SCOPE);

    // Second send — should use resume
    const priorDones = emits.filter(e => e.type === 'done').length;
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.filter(e => e.type === 'done').length > priorDones) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    expect(queryFn).toHaveBeenCalledTimes(2);
    // Second call must have options.resume === SESSION_ID
    expect(capturedQueryArgs[1].options.resume).toBe(SESSION_ID);
  });

  // ── Test 5: destroy() calls query.close() ──

  it('(5) destroy() calls close() on all live sessions', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    fakeQuery.close = vi.fn();
    (fakeQuery as any).closeSpy = fakeQuery.close;

    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    backend.send({ projectPath: PROJECT, message: 'work', scope: SCOPE });
    // Give session time to start
    await new Promise(r => setTimeout(r, 20));

    backend.destroy();

    expect(fakeQuery.close).toHaveBeenCalledTimes(1);
  });

  // ── Test 6: drain-loop error → error+done emitted, dead session removed, next send rebuilds ──

  it('(6) drain-loop error removes dead session; subsequent send creates a fresh query', async () => {
    // First query: async generator that throws immediately
    function makeThrowingQuery() {
      const interruptSpy = vi.fn().mockResolvedValue(undefined);
      const closeSpy = vi.fn();

      async function* gen() {
        throw new Error('sdk exploded');
      }

      const iterator = gen();
      return {
        interruptSpy,
        closeSpy,
        interrupt: interruptSpy,
        close: closeSpy,
        [Symbol.asyncIterator]() {
          return iterator;
        },
      };
    }

    const throwingQuery = makeThrowingQuery();
    const goodQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ]);

    let callCount = 0;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedQueryArgs.push(args);
      callCount++;
      return callCount === 1 ? throwingQuery : goodQuery;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    // First send — drain loop will throw
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE });
    // Wait for error + done to be emitted
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.some(e => e.type === 'error') && emits.some(e => e.type === 'done')) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    expect(emits.some(e => e.type === 'error')).toBe(true);
    const errorEmit = emits.find(e => e.type === 'error') as Record<string, unknown>;
    expect(errorEmit.text).toContain('sdk exploded');
    expect(emits.some(e => e.type === 'done')).toBe(true);

    // queryFn was called once for the first (throwing) query
    expect(queryFn).toHaveBeenCalledTimes(1);

    // Second send — dead session must have been removed; queryFn should be called again
    const priorDones = emits.filter(e => e.type === 'done').length;
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.filter(e => e.type === 'done').length > priorDones) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    // queryFn must have been called a second time (fresh session, not the dead one)
    expect(queryFn).toHaveBeenCalledTimes(2);
    // Second send should succeed (result + done emitted)
    const dones = emits.filter(e => e.type === 'done');
    expect(dones.length).toBeGreaterThanOrEqual(2);
  });

  // ── Task 1 Phase 2: canUseTool / approval tests ───────────────────────────

  it('(8) non-bypass send passes canUseTool in queryFn options', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ]);

    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedOptions = args.options;
      return fakeQuery;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    backend.send({ projectPath: PROJECT, message: 'hello', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.some(e => e.type === 'done')) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    expect(capturedOptions).toBeDefined();
    expect(typeof capturedOptions.canUseTool).toBe('function');
  });

  it('(9) canUseTool for Bash emits approval_needed with command; approve(true) resolves allow', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });

    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedOptions = args.options;
      return fakeQuery;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'run', scope: SCOPE, permMode: 'default' });

    // Wait for session to be created (options captured)
    await new Promise<void>((resolve) => {
      const check = () => {
        if (capturedOptions) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    const canUseTool = capturedOptions.canUseTool;
    expect(typeof canUseTool).toBe('function');

    // Invoke canUseTool as the SDK would (Bash tool)
    const resultPromise = canUseTool(
      'Bash',
      { command: 'echo hi' },
      { toolUseID: 'tu1', signal: new AbortController().signal },
    );

    // It should emit approval_needed
    await new Promise(r => setTimeout(r, 5));
    const approvalEmit = emits.find(e => e.type === 'approval_needed');
    expect(approvalEmit).toBeDefined();
    expect(approvalEmit!.toolName).toBe('Bash');
    expect(approvalEmit!.toolUseId).toBe('tu1');
    expect(approvalEmit!.command).toBe('echo hi');
    expect(approvalEmit!.projectPath).toBe(PROJECT);
    expect(approvalEmit!.scope).toBe(SCOPE);
    expect(approvalEmit!.input).toEqual({ command: 'echo hi' });

    // Promise should still be pending
    let resolved = false;
    resultPromise.then(() => { resolved = true; });
    await new Promise(r => setTimeout(r, 5));
    expect(resolved).toBe(false);

    // approve(true) should resolve it
    const approveResult = await backend.approve({ projectPath: PROJECT, toolUseId: 'tu1', approved: true, scope: SCOPE });
    expect(approveResult).toBe(true);

    const permResult = await resultPromise;
    expect(permResult).toEqual({ behavior: 'allow' });

    // Clean up
    fakeQuery.close();
  });

  it.each(['mcp__sai__sai_task', 'mcp__sai__sai_canvas'])('%s is auto-allowed without an approval card or awaitingInput', async (toolName) => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedOptions = args.options;
      return fakeQuery;
    });
    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'run', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((resolve) => {
      const check = () => (capturedOptions ? resolve() : setTimeout(check, 5));
      setTimeout(check, 5);
    });

    const input = { action: 'create', title: 'x' };
    const result = await capturedOptions.canUseTool(
      toolName,
      input,
      { toolUseID: 'tu-task', signal: new AbortController().signal },
    );
    expect(result).toEqual({ behavior: 'allow', updatedInput: input });
    expect(emits.find(e => e.type === 'approval_needed')).toBeUndefined();
    const session = (backend as any).sessions.get(`${PROJECT}::${SCOPE}`) ?? [...(backend as any).sessions.values()][0];
    expect(session.awaitingInput).toBeFalsy();

    fakeQuery.close();
  });

  it('a non-SAI tool ending in sai_task still goes through approval', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedOptions = args.options;
      return fakeQuery;
    });
    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'run', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((resolve) => {
      const check = () => (capturedOptions ? resolve() : setTimeout(check, 5));
      setTimeout(check, 5);
    });

    void capturedOptions.canUseTool(
      'mcp__other__sai_task',
      { action: 'create' },
      { toolUseID: 'tu-other', signal: new AbortController().signal },
    );
    await new Promise(r => setTimeout(r, 5));
    const approval = emits.find(e => e.type === 'approval_needed');
    expect(approval).toBeDefined();
    expect(approval!.toolName).toBe('mcp__other__sai_task');

    fakeQuery.close();
  });

  it('(10) canUseTool for non-Bash has no command; approve(false) resolves deny', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });

    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedOptions = args.options;
      return fakeQuery;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'run', scope: SCOPE, permMode: 'default' });

    await new Promise<void>((resolve) => {
      const check = () => {
        if (capturedOptions) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    const canUseTool = capturedOptions.canUseTool;
    const resultPromise = canUseTool(
      'Edit',
      { file_path: '/some/file.ts', old_str: 'foo', new_str: 'bar' },
      { toolUseID: 'tu2', signal: new AbortController().signal },
    );

    await new Promise(r => setTimeout(r, 5));
    const approvalEmit = emits.find(e => e.type === 'approval_needed');
    expect(approvalEmit).toBeDefined();
    expect(approvalEmit!.toolName).toBe('Edit');
    expect(approvalEmit!.toolUseId).toBe('tu2');
    // CLI-parity command derivation: non-Bash tools surface their target
    // (file_path/path/pattern/url/query fallback chain) on the approval card.
    expect(approvalEmit!.command).toBe('/some/file.ts');

    const approveResult = await backend.approve({ projectPath: PROJECT, toolUseId: 'tu2', approved: false, scope: SCOPE });
    expect(approveResult).toBe(true);

    const permResult = await resultPromise;
    expect(permResult).toEqual({ behavior: 'deny', message: 'User denied tool use' });

    // Resolution clears the card everywhere (CLI parity)
    expect(emits.find(e => e.type === 'approval_resolved')).toBeDefined();

    fakeQuery.close();
  });

  it('(11) bypass permMode does NOT pass canUseTool in queryFn options', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ]);

    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedOptions = args.options;
      return fakeQuery;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    backend.send({ projectPath: PROJECT, message: 'hello', scope: SCOPE, permMode: 'bypass' });
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.some(e => e.type === 'done')) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    expect(capturedOptions).toBeDefined();
    expect(capturedOptions.canUseTool).toBeUndefined();
  });

  it('(11b) canUseTool GATES AskUserQuestion: question_needed emitted, promise held until answerQuestion resolves with the answers', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => { capturedOptions = args.options; return fakeQuery; });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'ask', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((resolve) => { const check = () => { if (capturedOptions) resolve(); else setTimeout(check, 5); }; setTimeout(check, 5); });

    const gatePromise = capturedOptions.canUseTool(
      'AskUserQuestion',
      { questions: [{ question: 'Which approach?' }] },
      { toolUseID: 'tu-ask', signal: new AbortController().signal },
    );

    await new Promise(r => setTimeout(r, 5));
    // Card emitted from the gate, no approval banner
    const questionNeeded = emits.find(e => e.type === 'question_needed');
    expect(questionNeeded).toBeDefined();
    expect(questionNeeded!.toolUseId).toBe('tu-ask');
    expect(questionNeeded!.question).toBe('Which approach?');
    expect(emits.find(e => e.type === 'approval_needed')).toBeUndefined();

    // Promise held — the model cannot proceed past the unanswered question
    let resolved = false;
    gatePromise.then(() => { resolved = true; });
    await new Promise(r => setTimeout(r, 5));
    expect(resolved).toBe(false);

    const ok = await backend.answerQuestion({ projectPath: PROJECT, toolUseId: 'tu-ask', answers: { q0: 'Option A' }, scope: SCOPE });
    expect(ok).toBe(true);
    const permResult = await gatePromise;
    expect(permResult.behavior).toBe('deny'); // answers delivered as the tool result
    expect(permResult.message).toContain('Option A');
    expect(emits.find(e => e.type === 'question_answered')).toBeDefined();

    fakeQuery.close();
  });

  it('(11c) canUseTool GATES ExitPlanMode: plan_review_needed emitted; approve → allow, reject → deny', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => { capturedOptions = args.options; return fakeQuery; });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'plan', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((resolve) => { const check = () => { if (capturedOptions) resolve(); else setTimeout(check, 5); }; setTimeout(check, 5); });

    // Approved plan → allow with the original input
    const planInput = { plan: 'Step 1: A. Step 2: B.', planFilePath: '/tmp/plan.md' };
    const approvedPromise = capturedOptions.canUseTool(
      'ExitPlanMode', planInput,
      { toolUseID: 'tu-plan-1', signal: new AbortController().signal },
    );
    await new Promise(r => setTimeout(r, 5));
    const card = emits.find(e => e.type === 'plan_review_needed');
    expect(card).toBeDefined();
    expect(card!.plan).toBe(planInput.plan);
    expect(card!.planFilePath).toBe(planInput.planFilePath);

    let resolved = false;
    approvedPromise.then(() => { resolved = true; });
    await new Promise(r => setTimeout(r, 5));
    expect(resolved).toBe(false); // held until the user decides

    await backend.answerPlanReview({ projectPath: PROJECT, toolUseId: 'tu-plan-1', approved: true, scope: SCOPE });
    expect(await approvedPromise).toEqual({ behavior: 'allow', updatedInput: planInput });
    expect(emits.find(e => e.type === 'plan_review_answered' && e.approved === true)).toBeDefined();

    // Rejected plan → deny with corrective message
    const rejectedPromise = capturedOptions.canUseTool(
      'ExitPlanMode', planInput,
      { toolUseID: 'tu-plan-2', signal: new AbortController().signal },
    );
    await new Promise(r => setTimeout(r, 5));
    await backend.answerPlanReview({ projectPath: PROJECT, toolUseId: 'tu-plan-2', approved: false, scope: SCOPE });
    const rejected = await rejectedPromise;
    expect(rejected.behavior).toBe('deny');
    expect(rejected.message).toContain('rejected');

    fakeQuery.close();
  });

  it('(12) approve delegates unknown toolUseIds to approveImpl (Gemini path) and returns false when unhandled', async () => {
    const backend = new SdkBackend({
      queryFn: vi.fn(() => makeFakeQuery([])),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    const result = await backend.approve({ projectPath: PROJECT, toolUseId: 'nonexistent', approved: true, scope: SCOPE });
    expect(result).toBe(false);
    // Must have fallen through to the CLI impl, which owns Gemini approvals.
    expect(mockApproveImpl).toHaveBeenCalledWith(PROJECT, 'nonexistent', true, undefined, SCOPE);

    // When the CLI impl handles it (e.g. a Gemini approval), approve reports true.
    mockApproveImpl.mockResolvedValueOnce(true);
    const handled = await backend.approve({ projectPath: PROJECT, toolUseId: 'gemini-tu', approved: false, scope: SCOPE });
    expect(handled).toBe(true);
  });

  // ── Test 7: normal drain completion removes session; next send rebuilds ──

  it('(7) normal drain completion removes session so next send creates a fresh query', async () => {
    const fakeQuery1 = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ]);
    const fakeQuery2 = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ]);

    let callCount = 0;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedQueryArgs.push(args);
      callCount++;
      return callCount === 1 ? fakeQuery1 : fakeQuery2;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    // First send — drains normally
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.some(e => e.type === 'done')) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    expect(queryFn).toHaveBeenCalledTimes(1);

    // Second send — session should have been deleted after normal completion
    // so queryFn is called again for a fresh session
    const priorDones = emits.filter(e => e.type === 'done').length;
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.filter(e => e.type === 'done').length > priorDones) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  // ── Task 2 Phase 2: AskUserQuestion + ExitPlanMode flows ─────────────────

  it('(13) [bypass fallback] AskUserQuestion tool_use in assistant message emits question_needed; answerQuestion emits question_answered + pushes follow-up input', async () => {
    // Script a drain stream with an assistant message containing AskUserQuestion tool_use
    const TOOL_USE_ID = 'tool-ask-123';
    const QUESTION_TEXT = 'Which approach do you prefer?';

    // Capture pushInput calls via a spy on the input iterable
    let capturedPushInput: ((msg: any) => void) | null = null;
    const pushedInputs: any[] = [];

    const assistantMsg = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'I need to ask you something.' },
          {
            type: 'tool_use',
            id: TOOL_USE_ID,
            name: 'AskUserQuestion',
            input: {
              questions: [{ question: QUESTION_TEXT }],
            },
          },
        ],
      },
    };

    // Use hang:true so drain keeps the session alive after yielding the messages
    const fakeQuery = makeFakeQuery([
      assistantMsg,
    ], { hang: true });

    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedQueryArgs.push(args);
      return fakeQuery;
    });

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    // Monkey-patch _createSession to spy on pushInput before session is stored
    const origCreateSession = (backend as any)._createSession.bind(backend);
    (backend as any)._createSession = function (...args: any[]) {
      const session = origCreateSession(...args);
      const origPush = session.pushInput.bind(session);
      session.pushInput = (msg: any) => {
        pushedInputs.push(msg);
        origPush(msg);
      };
      capturedPushInput = session.pushInput;
      return session;
    };

    // bypass → no canUseTool gate; cards come from drain detection and the
    // answer is injected as a corrective user message (legacy flow).
    backend.send({ projectPath: PROJECT, message: 'start', scope: SCOPE, permMode: 'bypass' });

    // Wait until question_needed is emitted
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.some(e => e.type === 'question_needed')) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    // Assert question_needed payload
    const questionNeeded = emits.find(e => e.type === 'question_needed');
    expect(questionNeeded).toBeDefined();
    expect(questionNeeded!.toolUseId).toBe(TOOL_USE_ID);
    expect(questionNeeded!.question).toBe(QUESTION_TEXT);
    expect(questionNeeded!.projectPath).toBe(PROJECT);
    expect(questionNeeded!.scope).toBe(SCOPE);

    // Count inputs pushed so far (the initial send message)
    const inputsBeforeAnswer = pushedInputs.length;

    // Call answerQuestion
    const answers = { q0: 'Option A' };
    const result = await backend.answerQuestion({ projectPath: PROJECT, toolUseId: TOOL_USE_ID, answers, scope: SCOPE });
    expect(result).toBe(true);

    // Assert question_answered emitted
    const questionAnswered = emits.find(e => e.type === 'question_answered');
    expect(questionAnswered).toBeDefined();
    expect(questionAnswered!.toolUseId).toBe(TOOL_USE_ID);
    expect(questionAnswered!.answers).toEqual(answers);
    expect(questionAnswered!.projectPath).toBe(PROJECT);
    expect(questionAnswered!.scope).toBe(SCOPE);

    // Assert a follow-up message was pushed into the input channel
    expect(pushedInputs.length).toBeGreaterThan(inputsBeforeAnswer);
    const followUp = pushedInputs[pushedInputs.length - 1];
    expect(followUp.type).toBe('user');
    expect(followUp.message.role).toBe('user');
    expect(typeof followUp.message.content).toBe('string');
  });

  it('(14) [bypass fallback] ExitPlanMode tool_use in assistant message emits plan_review_needed; answerPlanReview(approved=true) emits plan_review_answered + pushes follow-up input', async () => {
    const TOOL_USE_ID = 'tool-plan-456';
    const PLAN_TEXT = 'Step 1: Do A. Step 2: Do B.';
    const PLAN_FILE = '/tmp/plan.md';

    const pushedInputs: any[] = [];

    const assistantMsg = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Here is my plan.' },
          {
            type: 'tool_use',
            id: TOOL_USE_ID,
            name: 'ExitPlanMode',
            input: {
              plan: PLAN_TEXT,
              planFilePath: PLAN_FILE,
            },
          },
        ],
      },
    };

    // Use hang:true so the session stays alive after emitting plan_review_needed
    const fakeQuery = makeFakeQuery([
      assistantMsg,
    ], { hang: true });

    const queryFn = vi.fn(() => fakeQuery);

    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    const origCreateSession = (backend as any)._createSession.bind(backend);
    (backend as any)._createSession = function (...args: any[]) {
      const session = origCreateSession(...args);
      const origPush = session.pushInput.bind(session);
      session.pushInput = (msg: any) => {
        pushedInputs.push(msg);
        origPush(msg);
      };
      return session;
    };

    backend.send({ projectPath: PROJECT, message: 'start', scope: SCOPE, permMode: 'bypass' });

    // Wait until plan_review_needed is emitted
    await new Promise<void>((resolve) => {
      const check = () => {
        if (emits.some(e => e.type === 'plan_review_needed')) resolve();
        else setTimeout(check, 5);
      };
      setTimeout(check, 5);
    });

    // Assert plan_review_needed payload
    const planReviewNeeded = emits.find(e => e.type === 'plan_review_needed');
    expect(planReviewNeeded).toBeDefined();
    expect(planReviewNeeded!.toolUseId).toBe(TOOL_USE_ID);
    expect(planReviewNeeded!.plan).toBe(PLAN_TEXT);
    expect(planReviewNeeded!.planFilePath).toBe(PLAN_FILE);
    expect(planReviewNeeded!.projectPath).toBe(PROJECT);
    expect(planReviewNeeded!.scope).toBe(SCOPE);

    const inputsBeforeAnswer = pushedInputs.length;

    // Call answerPlanReview with approved=true
    const result = await backend.answerPlanReview({ projectPath: PROJECT, toolUseId: TOOL_USE_ID, approved: true, scope: SCOPE });
    expect(result).toBe(true);

    // Assert plan_review_answered emitted
    const planReviewAnswered = emits.find(e => e.type === 'plan_review_answered');
    expect(planReviewAnswered).toBeDefined();
    expect(planReviewAnswered!.toolUseId).toBe(TOOL_USE_ID);
    expect(planReviewAnswered!.approved).toBe(true);
    expect(planReviewAnswered!.projectPath).toBe(PROJECT);
    expect(planReviewAnswered!.scope).toBe(SCOPE);

    // Assert a follow-up message was pushed
    expect(pushedInputs.length).toBeGreaterThan(inputsBeforeAnswer);
    const followUp = pushedInputs[pushedInputs.length - 1];
    expect(followUp.type).toBe('user');
    expect(followUp.message.role).toBe('user');
    expect(followUp.message.content).toContain('approved');
  });

  it('(15) answerQuestion returns false when no session exists for the scope', async () => {
    const backend = new SdkBackend({
      queryFn: vi.fn(() => makeFakeQuery([])),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    // No send() call — no session exists
    const result = await backend.answerQuestion({
      projectPath: PROJECT,
      toolUseId: 'nonexistent-tu',
      answers: { q0: 'A' },
      scope: SCOPE,
    });
    expect(result).toBe(false);
  });

  it('(16) answerPlanReview returns false when no session exists for the scope', async () => {
    const backend = new SdkBackend({
      queryFn: vi.fn(() => makeFakeQuery([])),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
    });

    const result = await backend.answerPlanReview({
      projectPath: PROJECT,
      toolUseId: 'nonexistent-tu',
      approved: true,
      scope: SCOPE,
    });
    expect(result).toBe(false);
  });

  // ── Task 6: Chat MCP server + nudges wiring ───────────────────────────────

  it('(17) chat scope attaches mcpServers.sai from buildChatMcpServer + prepends nudges', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => { capturedOptions = args.options; return fakeQuery; });
    const fakeServer = { type: 'sdk', name: 'sai', instance: {} } as any;
    const buildChatMcpServer = vi.fn(() => fakeServer);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined, buildChatMcpServer });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((resolve) => { const check = () => { if (capturedOptions) resolve(); else setTimeout(check, 5); }; setTimeout(check, 5); });

    expect(buildChatMcpServer).toHaveBeenCalledWith(PROJECT);
    expect(capturedOptions.mcpServers).toEqual({ sai: fakeServer });
    const appended = (capturedOptions.systemPrompt && capturedOptions.systemPrompt.append) || '';
    expect(appended).toContain('render_html');
    expect(appended).toContain('sai_watch_github_run');
    expect(appended).toContain(CHAT_TASK_CARDS_NUDGE);
    expect(appended).toContain(CHAT_CANVAS_TOOL_NUDGE); // includes canvas nudge
    expect(appended).not.toContain(CHAT_TASKS_NUDGE);

    fakeQuery.close();
  });

  it('(18) a bypass session in a non-default scope still gets the sai server + nudges', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => { capturedOptions = args.options; return fakeQuery; });
    const fakeServer = { type: 'sdk', name: 'sai', instance: {} } as any;
    const buildChatMcpServer = vi.fn(() => fakeServer);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined, buildChatMcpServer });
    backend.start({ projectPath: PROJECT, scope: 'session-abc', scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: 'session-abc', permMode: 'bypass' });
    await new Promise<void>((resolve) => { const check = () => { if (capturedOptions) resolve(); else setTimeout(check, 5); }; setTimeout(check, 5); });

    expect(buildChatMcpServer).toHaveBeenCalledWith(PROJECT);
    expect(capturedOptions.mcpServers).toEqual({ sai: fakeServer });
    expect(capturedOptions.permissionMode).toBe('bypassPermissions');
    expect(capturedOptions.systemPrompt.append).toContain('render_html');

    fakeQuery.close();
  });

  // ── Task 1 Phase 4a: image forwarding ────────────────────────────────────

  it('(19) send forwards imagePaths as CLI-identical [Attached image: ...] refs', async () => {
    const pushed: any[] = [];
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      // Drain the async-iterable prompt to capture pushed user messages.
      (async () => { for await (const m of args.prompt) pushed.push(m); })();
      return fakeQuery;
    });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'look', scope: SCOPE, permMode: 'default', imagePaths: ['/tmp/a.png', '/tmp/b.png'] });
    await new Promise<void>((r) => setTimeout(r, 20));

    const userMsg = pushed.find((m) => m?.type === 'user');
    expect(userMsg?.message?.content).toBe('[Attached image: /tmp/a.png]\n[Attached image: /tmp/b.png]\n\nlook');
    fakeQuery.close();
  });

  it('(21) start returns cached slash commands; drain caches slash_commands from system/init', async () => {
    mockReadCachedSlashCommands.mockReturnValue(['/clear', '/compact']);
    const initMsg = { type: 'system', subtype: 'init', slash_commands: ['/clear', '/compact', '/new'], session_id: 's1' };
    const fakeQuery = makeFakeQuery([initMsg], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    const ret = backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    expect(ret).toEqual({ slashCommands: ['/clear', '/compact'] });

    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 20));
    expect(mockWriteCachedSlashCommands).toHaveBeenCalledWith(PROJECT, ['/clear', '/compact', '/new']);
    fakeQuery.close();
  });

  it('(22) _sweepOnce suspends an idle non-streaming scope: emits scope_suspended, closes query, stashes sessionId, removes session', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));

    // Force the session idle and not streaming; set a known sessionId to verify stash.
    const key = `${PROJECT} ${SCOPE}`; // matches toScopeKey (space separator)
    const session: any = (backend as any).sessions.get(key);
    session.lastActivityAt = 1000;
    session.mapperState.streaming = false;
    session.awaitingInput = false;
    session.sessionId = 'sess-1';

    emits.length = 0;
    (backend as any)._sweepOnce(1000 + 31 * 60 * 1000); // 31 min later

    // (a) scope_suspended emitted
    expect(emits.find((e) => e.type === 'scope_suspended' && e.scope === SCOPE)).toBeTruthy();
    // (b) query.close() was called — SDK runtime freed
    expect(fakeQuery.closeSpy).toHaveBeenCalled();
    // (c) session removed from sessions map
    expect((backend as any).sessions.has(key)).toBe(false);
    // (d) sessionId stashed in pendingResume for next send
    expect((backend as any).pendingResume.get(key)).toBe('sess-1');
    // interrupt should NOT have been called (teardown is via close, not interrupt)
    expect(fakeQuery.interruptSpy).not.toHaveBeenCalled();
  });

  it('suspendScope closes the query, stashes the resume id, emits scope_suspended and ends a live turn', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));

    const key = `${PROJECT} ${SCOPE}`;
    const session: any = (backend as any).sessions.get(key);
    session.sessionId = 'sess-k';
    session.mapperState.streaming = true; // killed mid-turn

    emits.length = 0;
    backend.suspendScope(PROJECT, SCOPE);

    expect(emits.find((e) => e.type === 'scope_suspended' && e.scope === SCOPE)).toBeTruthy();
    expect(emits.find((e) => e.type === 'done' && e.scope === SCOPE)).toBeTruthy();
    expect(fakeQuery.closeSpy).toHaveBeenCalled();
    expect((backend as any).sessions.has(key)).toBe(false);
    expect((backend as any).pendingResume.get(key)).toBe('sess-k');
    // unknown scope + a throwing close never throw
    expect(() => backend.suspendScope(PROJECT, 'nope')).not.toThrow();
  });

  it('suspendScope never throws when query.close() throws', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));
    const session: any = (backend as any).sessions.get(`${PROJECT} ${SCOPE}`);
    const realClose = session.query.close.bind(session.query);
    session.query.close = () => { throw new Error('already dead'); };
    expect(() => backend.suspendScope(PROJECT, SCOPE)).not.toThrow();
    expect((backend as any).sessions.has(`${PROJECT} ${SCOPE}`)).toBe(false);
    realClose();
  });

  it('suspendScope: a drain that throws afterwards emits no extra error or done', async () => {
    // Iterator that blocks, then rejects once the query is closed (the killed runtime).
    let rejectNext: ((e: Error) => void) | null = null;
    const closeSpy = vi.fn(() => rejectNext?.(new Error('Claude Code process terminated by signal SIGKILL')));
    const throwingQuery: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: closeSpy,
      [Symbol.asyncIterator]() {
        return { next: () => new Promise((_res, rej) => { rejectNext = rej; }) };
      },
    };
    const backend = new SdkBackend({ queryFn: vi.fn(() => throwingQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));
    const session: any = (backend as any).sessions.get(`${PROJECT} ${SCOPE}`);
    session.mapperState.streaming = true;

    emits.length = 0;
    backend.suspendScope(PROJECT, SCOPE);
    expect(closeSpy).toHaveBeenCalled();
    await new Promise<void>((r) => setTimeout(r, 10)); // let the drain's catch/finally run

    expect(emits.filter((e) => e.type === 'error')).toEqual([]);
    expect(emits.filter((e) => e.type === 'done')).toHaveLength(1); // suspendScope's own turn-end only
  });

  it('suspendScope drops an open background-wait pill (done turnSeq null) and its timer', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));
    const session: any = (backend as any).sessions.get(`${PROJECT} ${SCOPE}`);
    session.mapperState.streaming = false;
    session.backgroundWaitOpen = true;
    session.pendingBackgroundResume = true;
    const timer = setTimeout(() => { throw new Error('timer should be cleared'); }, 50);
    session.backgroundWaitTimer = timer;

    emits.length = 0;
    backend.suspendScope(PROJECT, SCOPE);
    expect(emits.filter((e) => e.type === 'done')).toEqual([{ type: 'done', projectPath: PROJECT, scope: SCOPE, turnSeq: null }]);
    expect(session.backgroundWaitTimer).toBeNull();
    await new Promise<void>((r) => setTimeout(r, 70)); // cleared timer never fires
  });

  it('suspendWorkspace drops an open background-wait pill (done turnSeq null) and its timer', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));
    const session: any = (backend as any).sessions.get(`${PROJECT} ${SCOPE}`);
    session.mapperState.streaming = false;
    session.backgroundWaitOpen = true;
    session.pendingBackgroundResume = true;
    session.backgroundWaitTimer = setTimeout(() => { throw new Error('timer should be cleared'); }, 50);

    emits.length = 0;
    backend.suspendWorkspace(PROJECT);
    await new Promise<void>((r) => setTimeout(r, 70)); // drain settles; cleared timer never fires
    expect(emits.filter((e) => e.type === 'done')).toEqual([{ type: 'done', projectPath: PROJECT, scope: SCOPE, turnSeq: null }]);
    expect(session.backgroundWaitTimer).toBeNull();
    expect((backend as any).sessions.has(`${PROJECT} ${SCOPE}`)).toBe(false);
  });

  it('(23) chat scope merges user mcpConfigPath servers alongside sai', async () => {
    mockReadSaiSetting.mockReturnValue('/cfg/a.json');
    mockReadFileSync.mockReturnValue(JSON.stringify({ mcpServers: { foo: { type: 'stdio', command: 'foo' } } }) as any);
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: any) => { capturedOptions = args.options; return fakeQuery; });
    const buildChatMcpServer = vi.fn(() => ({ type: 'sdk', name: 'sai', instance: {} } as any));
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined, buildChatMcpServer });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => { const c = () => capturedOptions ? r() : setTimeout(c, 5); setTimeout(c, 5); });
    expect(capturedOptions.mcpServers.foo).toEqual({ type: 'stdio', command: 'foo' });
    expect(capturedOptions.mcpServers.sai).toBeTruthy();
    fakeQuery.close();
    mockReadSaiSetting.mockReturnValue(undefined);
    mockReadFileSync.mockImplementation(() => { throw new Error('ENOENT'); });
  });

  it('(20) compact runs SILENTLY: pushes /compact, forwards only system frames, no streaming_start/result/done', async () => {
    const pushed: any[] = [];
    // Scripted frames the runtime would produce for the compact turn.
    const fakeQuery = makeFakeQuery([
      { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 150000 } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Compacted.' }] } },
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ], { hang: true });
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      (async () => { for await (const m of args.prompt) pushed.push(m); })();
      return fakeQuery;
    });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.compact({ projectPath: PROJECT, scope: SCOPE });
    await new Promise<void>((r) => setTimeout(r, 20));

    expect(pushed.find((m) => m?.message?.content === '/compact')).toBeTruthy();
    // Silent: no turn boundary, no assistant chatter, no result/done.
    expect(emits.find((e) => e.type === 'streaming_start')).toBeUndefined();
    expect(emits.find((e) => e.type === 'assistant')).toBeUndefined();
    expect(emits.find((e) => e.type === 'result')).toBeUndefined();
    expect(emits.find((e) => e.type === 'done')).toBeUndefined();
    // System frames (compact notification) still pass through.
    expect(emits.find((e) => e.type === 'system' && e.subtype === 'compact_boundary')).toBeTruthy();

    // The result cleared the gate: a following send streams normally.
    emits.length = 0;
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));
    expect(emits.find((e) => e.type === 'streaming_start')).toBeTruthy();
    fakeQuery.close();
  });

  // ── Task 7: Remote origin permission clamp ────────────────────────────────

  it('(24) remote origin clamps a bypass attempt down to the ceiling', async () => {
    mockGetRemoteCeiling.mockReturnValue('always-ask');
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: any) => { capturedOptions = args.options; return fakeQuery; });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'bypass', origin: 'remote' });
    await new Promise<void>((r) => { const c = () => capturedOptions ? r() : setTimeout(c, 5); setTimeout(c, 5); });
    expect(capturedOptions.permissionMode).toBe('acceptEdits'); // clamped away from bypass
    fakeQuery.close();
  });

  it('(25) remote origin with null ceiling leaves bypass intact', async () => {
    mockGetRemoteCeiling.mockReturnValue(null);
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: any) => { capturedOptions = args.options; return fakeQuery; });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'bypass', origin: 'remote' });
    await new Promise<void>((r) => { const c = () => capturedOptions ? r() : setTimeout(c, 5); setTimeout(c, 5); });
    expect(capturedOptions.permissionMode).toBe('bypassPermissions'); // no ceiling → unchanged
    fakeQuery.close();
  });

  // ── Interrupt-aware turnSeq protocol + parity emits ───────────────────────

  it('(28) send emits user_message with origin and the new turnSeq', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hello from phone', scope: SCOPE, permMode: 'default', origin: 'remote' });
    await new Promise(r => setTimeout(r, 10));

    const um = emits.find(e => e.type === 'user_message');
    expect(um).toBeDefined();
    expect(um!.text).toBe('hello from phone');
    expect(um!.origin).toBe('remote');
    expect(um!.turnSeq).toBe(1);
    fakeQuery.close();
  });

  it('(28b) send with logged:true stamps logged on the user_message echo', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'a', scope: SCOPE, permMode: 'default', logged: true });
    backend.send({ projectPath: PROJECT, message: 'b', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));

    const ums = emits.filter(e => e.type === 'user_message');
    expect(ums.map(u => [u.text, u.logged])).toEqual([['a', true], ['b', undefined]]);
    fakeQuery.close();
  });

  it('(29) send mid-turn: pre-emptive done for the old turn; the old result is stamped with the OLD seq (stale-droppable)', async () => {
    // Query yields nothing until we push the old turn's result manually.
    let releaseResult: (() => void) | null = null;
    const resultGate = new Promise<void>((res) => { releaseResult = res; });
    async function* gen() {
      await resultGate;
      yield { type: 'result', stop_reason: 'end_turn', num_turns: 1 };
      await new Promise(() => {}); // hang
    }
    const iterator = gen();
    const fakeQuery: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      [Symbol.asyncIterator]() { return iterator; },
    };
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });

    // Turn 1 starts and stays in flight (no result yet)
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));

    // Turn 2 sent mid-flight — CLI protocol: done(1) first, then streaming_start(2)
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));

    const preemptiveDone = emits.find(e => e.type === 'done');
    expect(preemptiveDone).toBeDefined();
    expect(preemptiveDone!.turnSeq).toBe(1);
    const starts = emits.filter(e => e.type === 'streaming_start');
    expect(starts.map(s => s.turnSeq)).toEqual([1, 2]);

    // Old turn's result finally drains — must be stamped with the OLD seq (1),
    // NOT the new activeTurnSeq (2), so the renderer's stale guard drops it.
    emits.length = 0;
    releaseResult!();
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'result')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });
    const staleResult = emits.find(e => e.type === 'result');
    expect(staleResult!.turnSeq).toBe(1);
    const staleDone = emits.find(e => e.type === 'done');
    expect(staleDone!.turnSeq).toBe(1);

    fakeQuery.close();
  });

  it('(30) result with terminal_reason background_requested carries wait.kind=background on result AND done', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1, terminal_reason: 'background_requested', background_tasks: [{}, {}] },
    ]);
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'done')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    const result = emits.find(e => e.type === 'result') as any;
    const done = emits.find(e => e.type === 'done') as any;
    expect(result.wait).toEqual({ kind: 'background', resumeInSeconds: null, taskCount: 2 });
    expect(done.wait).toEqual({ kind: 'background', resumeInSeconds: null, taskCount: 2 });
  });

  it('(31) ScheduleWakeup tool_use then completed result → wait.kind=scheduled and the sweep skips the scope', async () => {
    const fakeQuery = makeFakeQuery([
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tw1', name: 'ScheduleWakeup', input: { delaySeconds: 300 } }] },
      },
      { type: 'result', stop_reason: 'end_turn', num_turns: 1, terminal_reason: 'completed' },
    ], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'loop it', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'done')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait.kind).toBe('scheduled');
    expect(done.wait.resumeInSeconds).toBe(300);

    // Sweep far in the future of lastActivity but before the wakeup deadline:
    // the scope must NOT be suspended.
    const key = `${PROJECT} ${SCOPE}`;
    const session: any = (backend as any).sessions.get(key);
    session.lastActivityAt = 1000;
    session.wakeupDeadline = Date.now() + 300_000; // still pending
    emits.length = 0;
    // Way past the idle threshold but before the wakeup deadline → must skip.
    (backend as any)._sweepOnce(session.wakeupDeadline - 1);
    expect(emits.find(e => e.type === 'scope_suspended')).toBeUndefined();

    // Past the deadline (+grace already included) the sweep may reap it.
    (backend as any)._sweepOnce(session.wakeupDeadline + 1);
    expect(emits.find(e => e.type === 'scope_suspended')).toBeDefined();

    fakeQuery.close();
  });

  it('(32) interrupt emits done immediately, denies held approvals, and emits approval_resolved', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: any) => { capturedOptions = args.options; return fakeQuery; });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'work', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => { const c = () => capturedOptions ? r() : setTimeout(c, 5); setTimeout(c, 5); });

    // Hold an approval
    const gatePromise = capturedOptions.canUseTool('Bash', { command: 'rm -rf x' }, { toolUseID: 'tu-int', signal: new AbortController().signal });
    await new Promise(r => setTimeout(r, 5));
    expect(emits.find(e => e.type === 'approval_needed')).toBeDefined();

    emits.length = 0;
    backend.interrupt(PROJECT, SCOPE);

    // Held approval denied (query unblocked), card cleared, turn ended in the UI.
    const permResult = await gatePromise;
    expect(permResult.behavior).toBe('deny');
    expect(emits.find(e => e.type === 'approval_resolved')).toBeDefined();
    const done = emits.find(e => e.type === 'done');
    expect(done).toBeDefined();
    expect(done!.turnSeq).toBe(1);
    expect(fakeQuery.interruptSpy).toHaveBeenCalled();

    fakeQuery.close();
  });

  it('(32b) interrupt then send: the dead turn\'s late result is stamped with the OLD seq, not the new turn\'s', async () => {
    // Query yields nothing until we release the interrupted turn's result.
    let releaseResult: (() => void) | null = null;
    const resultGate = new Promise<void>((res) => { releaseResult = res; });
    async function* gen() {
      await resultGate;
      yield { type: 'result', stop_reason: 'end_turn', num_turns: 1 }; // late result of the interrupted turn
      await new Promise(() => {}); // hang
    }
    const iterator = gen();
    const fakeQuery: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      [Symbol.asyncIterator]() { return iterator; },
    };
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });

    // Turn 1 in flight → user hits Stop → immediate done(1)
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));
    backend.interrupt(PROJECT, SCOPE);
    await new Promise(r => setTimeout(r, 10));
    expect(emits.filter(e => e.type === 'done').map(e => e.turnSeq)).toEqual([1]);

    // Follow-up send (bypass-send / queue drain) starts turn 2
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));
    const start2 = emits.filter(e => e.type === 'streaming_start').pop();
    expect(start2!.turnSeq).toBe(2);

    // The interrupted turn's result finally drains — it must carry seq 1
    // (stale-droppable), NOT seq 2, or the renderer would end the live turn
    // and the queue would drain into a still-running session.
    emits.length = 0;
    releaseResult!();
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'result')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });
    expect((emits.find(e => e.type === 'result') as any).turnSeq).toBe(1);
    expect((emits.find(e => e.type === 'done') as any).turnSeq).toBe(1);

    fakeQuery.close();
  });

  it('(32c) interrupt with NO live session still emits done(turnSeq=null) — Stop must always unstick the UI', async () => {
    const backend = new SdkBackend({ queryFn: vi.fn(), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    // No send ever happened (or the drain died and deleted the session):
    // the renderer may still believe the scope is streaming.
    backend.interrupt(PROJECT, SCOPE);
    const done = emits.find(e => e.type === 'done');
    expect(done).toBeDefined();
    // null is treated as "current" by the renderer's stale-turn guard — this
    // done can never be dropped.
    expect(done!.turnSeq).toBeNull();
    expect(done!.scope).toBe(SCOPE);
  });

  it('(32d) interrupt after the mapper saw the turn end still emits done — recovers a renderer that missed the turn-end', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ], { hang: true });
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'x', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'done')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    // Turn ended backend-side; a stranded renderer hits Stop anyway.
    emits.length = 0;
    backend.interrupt(PROJECT, SCOPE);
    const done = emits.find(e => e.type === 'done');
    expect(done).toBeDefined();
    expect(done!.turnSeq).toBe(1);

    fakeQuery.close();
  });

  it('(32e) send mid-turn then Stop: done is stamped with the NEW turnSeq, not the lagging activeTurnSeq', async () => {
    // Turn 1 stays in flight forever (its result never drains — worst case).
    const fakeQuery = makeFakeQuery([], { hang: true });
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });

    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));
    // Chained send: turnSeq → 2, activeTurnSeq deliberately lags at 1.
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));

    emits.length = 0;
    backend.interrupt(PROJECT, SCOPE);
    const done = emits.find(e => e.type === 'done');
    expect(done).toBeDefined();
    // Renderer expects seq 2 (the last streaming_start). A done stamped with
    // the lagging seq 1 would be dropped as stale — Stop would do nothing.
    expect(done!.turnSeq).toBe(2);

    fakeQuery.close();
  });

  it('(32f) drain that ends mid-stream (runtime died without a result) emits a final done with the expected turnSeq', async () => {
    // One assistant frame arms streaming, then the stream just ENDS.
    async function* gen() {
      yield { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'partial…' }] } };
    }
    const iterator = gen();
    const fakeQuery: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      [Symbol.asyncIterator]() { return iterator; },
    };
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'x', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'done')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    const done = emits.find(e => e.type === 'done');
    expect(done!.turnSeq).toBe(1);
    // Session torn down — nothing left for a follow-up Stop to find, which is
    // exactly why the done above must have been emitted.
    expect((backend as any).sessions.size).toBe(0);
  });

  it('(32g) drain crash after a chained send emits done with the CURRENT turnSeq, not the lagging activeTurnSeq', async () => {
    let releaseCrash: (() => void) | null = null;
    const crashGate = new Promise<void>((res) => { releaseCrash = res; });
    async function* gen(): AsyncGenerator<any> {
      await crashGate;
      throw new Error('runtime died');
    }
    const iterator = gen();
    const fakeQuery: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      [Symbol.asyncIterator]() { return iterator; },
    };
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });

    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));
    // Chained send leaves activeTurnSeq lagging at 1, renderer expects 2.
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));

    emits.length = 0;
    releaseCrash!();
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'error')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });
    const done = emits.find(e => e.type === 'done');
    expect(done).toBeDefined();
    expect(done!.turnSeq).toBe(2);
  });

  it('(32h) setSessionId on a streaming scope leaves the live query running (CLI parity: selecting a background-streaming chat must not kill its turn)', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'working…' }] } },
    ], { hang: true });
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'x', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'assistant')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    emits.length = 0;
    backend.setSessionId(PROJECT, 'other-session', SCOPE);
    // Mirrors setSessionIdImpl (claude.ts): a streaming/busy scope is left
    // alone — no teardown, no synthetic done, the stream keeps flowing.
    expect(fakeQuery.closeSpy).not.toHaveBeenCalled();
    expect(emits.find(e => e.type === 'done')).toBeUndefined();
  });

  it('(32i) setSessionId on a scope awaiting tool approval leaves the gate and query intact', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let canUseTool: any;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      canUseTool = args.options.canUseTool;
      return fakeQuery;
    });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'x', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => { const c = () => canUseTool ? r() : setTimeout(c, 5); setTimeout(c, 5); });

    // Hold a gate open (approval pending), then end the visible stream so the
    // scope is awaitingInput but not streaming.
    let resolved: any = null;
    void canUseTool('Bash', { command: 'ls' }, { tool_use_id: 'tu-1' }).then((r: any) => { resolved = r; });
    await new Promise(r => setTimeout(r, 10));

    emits.length = 0;
    backend.setSessionId(PROJECT, 'other-session', SCOPE);
    expect(fakeQuery.closeSpy).not.toHaveBeenCalled();
    expect(resolved).toBeNull(); // gate not deny-resolved by the select
    expect(emits.find(e => e.type === 'done')).toBeUndefined();
  });

  it('(33) session options carry the enriched spawn env and a stderr handler', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    let capturedOptions: any = null;
    const queryFn = vi.fn((args: any) => { capturedOptions = args.options; return fakeQuery; });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => { const c = () => capturedOptions ? r() : setTimeout(c, 5); setTimeout(c, 5); });

    expect(mockSpawnEnv).toHaveBeenCalled();
    const { SAI_LOAD_SCOPE, ...restEnv } = capturedOptions.env;
    expect(restEnv).toEqual({ PATH: '/enriched/bin', NODE_OPTIONS: '--max-old-space-size=1024' });
    expect(parseScopeTag(SAI_LOAD_SCOPE)).toMatchObject({ provider: 'claude', projectPath: PROJECT, scope: SCOPE });
    expect(typeof capturedOptions.stderr).toBe('function');
    capturedOptions.stderr('not logged in\n');
    expect(emits.find(e => e.type === 'error' && String(e.text).includes('not logged in'))).toBeDefined();
    fakeQuery.close();
  });

  it('(34) drain crash emits error with fatal:true', async () => {
    async function* gen() { throw new Error('boom'); }
    const iterator = gen();
    const fakeQuery: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      [Symbol.asyncIterator]() { return iterator; },
    };
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'x', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'error')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });
    const err = emits.find(e => e.type === 'error') as any;
    expect(err.fatal).toBe(true);
    expect(err.text).toContain('boom');
  });

  it('(36) send with a different model/effort/permMode recreates the session (resume-respawn, CLI parity)', async () => {
    const fakeQuery1 = makeFakeQuery([], { hang: true });
    const fakeQuery2 = makeFakeQuery([], { hang: true });
    let calls = 0;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedQueryArgs.push(args);
      calls++;
      return calls === 1 ? fakeQuery1 : fakeQuery2;
    });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });

    backend.send({ projectPath: PROJECT, message: 'a', scope: SCOPE, permMode: 'default', model: 'model-a' });
    await new Promise(r => setTimeout(r, 10));
    // Same config → session reused, no new query
    backend.send({ projectPath: PROJECT, message: 'b', scope: SCOPE, permMode: 'default', model: 'model-a' });
    await new Promise(r => setTimeout(r, 10));
    expect(queryFn).toHaveBeenCalledTimes(1);

    // Give the live session a session ID so the respawn can stash it for resume
    const key = `${PROJECT} ${SCOPE}`;
    ((backend as any).sessions.get(key) as any).sessionId = 'sess-model-a';

    // Changed model → old query closed, new query created with the new model + resume
    backend.send({ projectPath: PROJECT, message: 'c', scope: SCOPE, permMode: 'default', model: 'model-b' });
    await new Promise(r => setTimeout(r, 10));
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(fakeQuery1.closeSpy).toHaveBeenCalled();
    expect(capturedQueryArgs[1].options.model).toBe('model-b');
    expect(capturedQueryArgs[1].options.resume).toBe('sess-model-a');

    fakeQuery2.close();
  });

  it('(35) compact with no live session creates one on demand and pushes /compact', async () => {
    const pushed: any[] = [];
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      (async () => { for await (const m of args.prompt) pushed.push(m); })();
      return fakeQuery;
    });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    // No send() first — mirrors the post-idle-sweep state.
    backend.compact({ projectPath: PROJECT, scope: SCOPE });
    await new Promise((r) => setTimeout(r, 20));

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(pushed.find((m) => m?.message?.content === '/compact')).toBeTruthy();
    fakeQuery.close();
  });

  it('(38) feature settings flow into SDK options and a settings change respawns the session', async () => {
    const settings: Record<string, unknown> = { claudeShowReasoning: true, claudeMaxBudgetUsd: 5, claude1MContext: true, claudeAgentProgressSummaries: false };
    mockReadSaiSetting.mockImplementation((key: string) => settings[key]);
    const fakeQuery1 = makeFakeQuery([], { hang: true });
    const fakeQuery2 = makeFakeQuery([], { hang: true });
    let calls = 0;
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedQueryArgs.push(args);
      calls++;
      return calls === 1 ? fakeQuery1 : fakeQuery2;
    });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'a', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));

    const opts = capturedQueryArgs[0].options;
    expect(opts.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(opts.maxBudgetUsd).toBe(5);
    expect(opts.betas).toEqual(['context-1m-2025-08-07']);
    expect(opts.promptSuggestions).toBe(true);
    expect(opts.agentProgressSummaries).toBeUndefined();

    // Toggling a feature setting respawns the session on the next send.
    settings.claudeShowReasoning = false;
    backend.send({ projectPath: PROJECT, message: 'b', scope: SCOPE, permMode: 'default' });
    await new Promise(r => setTimeout(r, 10));
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(capturedQueryArgs[1].options.thinking).toBeUndefined();

    mockReadSaiSetting.mockReset();
    mockReadSaiSetting.mockReturnValue(undefined);
    fakeQuery2.close();
  });

  it('(39) emits context_usage after a result when the query supports getContextUsage', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ], { hang: true });
    (fakeQuery as any).getContextUsage = vi.fn().mockResolvedValue({
      totalTokens: 42_000, maxTokens: 200_000, percentage: 21, model: 'opus',
      categories: [{ name: 'System prompt', tokens: 3000, color: '#abc' }],
    });
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => { if (emits.some(e => e.type === 'context_usage')) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    const cu = emits.find(e => e.type === 'context_usage') as any;
    expect(cu.totalTokens).toBe(42_000);
    expect(cu.maxTokens).toBe(200_000);
    expect(cu.scope).toBe(SCOPE);
    fakeQuery.close();
  });

  it('(41) publishes rate-limit windows after a result when the runtime supports get_usage', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ], { hang: true });
    const rateLimits = {
      five_hour: { utilization: 34, resets_at: '2026-07-02T18:00:00Z' },
      seven_day: { utilization: 61, resets_at: '2026-07-06T00:00:00Z' },
      seven_day_opus: null,
    };
    (fakeQuery as any).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET = vi.fn().mockResolvedValue({
      session: { total_cost_usd: 0.5 },
      subscription_type: 'max',
      rate_limits_available: true,
      rate_limits: rateLimits,
    });
    const published: any[] = [];
    const backend = new SdkBackend({
      queryFn: vi.fn(() => fakeQuery),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      publishUsage: (d) => published.push(d),
    });
    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE });
    await new Promise<void>((resolve) => {
      const check = () => { if (published.length > 0) resolve(); else setTimeout(check, 5); };
      setTimeout(check, 5);
    });

    expect(published[0]).toEqual(rateLimits);
    fakeQuery.close();
  });

  it('(42) does not publish usage when rate limits are unavailable, and throttles repeat fetches', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
      { type: 'result', stop_reason: 'end_turn', num_turns: 1 },
    ], { hang: true });
    const usageFn = vi.fn().mockResolvedValue({
      session: { total_cost_usd: 0 },
      subscription_type: null,
      rate_limits_available: false,
      rate_limits: null,
    });
    (fakeQuery as any).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET = usageFn;
    const published: any[] = [];
    const backend = new SdkBackend({
      queryFn: vi.fn(() => fakeQuery),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      publishUsage: (d) => published.push(d),
    });
    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE });
    await new Promise((r) => setTimeout(r, 30));

    // API-key session: fetched but never published; second result inside the
    // 30s window doesn't re-fetch.
    expect(usageFn).toHaveBeenCalledTimes(1);
    expect(published).toEqual([]);
    fakeQuery.close();
  });

  it('(40) commands_changed hands the structured command list to the per-project cache', async () => {
    const fakeQuery = makeFakeQuery([
      { type: 'system', subtype: 'commands_changed', commands: [{ name: 'deploy', description: '' }, { name: 'lint', description: '' }] },
    ], { hang: true });
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE });
    await new Promise(r => setTimeout(r, 20));
    expect(mockWriteCachedSlashCommands).toHaveBeenCalledWith(PROJECT, [{ name: 'deploy', description: '' }, { name: 'lint', description: '' }]);
    fakeQuery.close();
  });

  it('(37) send with a readable png attaches a real base64 image content block', async () => {
    mockReadFileSync.mockReturnValueOnce(Buffer.from('fake-png-bytes') as any);
    const pushed: any[] = [];
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      (async () => { for await (const m of args.prompt) pushed.push(m); })();
      return fakeQuery;
    });
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'look', scope: SCOPE, permMode: 'default', imagePaths: ['/tmp/shot.png'] });
    await new Promise((r) => setTimeout(r, 20));

    const userMsg = pushed.find((m) => m?.type === 'user');
    expect(Array.isArray(userMsg.message.content)).toBe(true);
    expect(userMsg.message.content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: Buffer.from('fake-png-bytes').toString('base64') },
    });
    expect(userMsg.message.content[1]).toEqual({ type: 'text', text: 'look' });
    fakeQuery.close();
  });

  it('(41) start and send register the workspace as active in the registry', async () => {
    mockGetOrCreateWorkspace.mockClear();
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });

    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    expect(mockGetOrCreateWorkspace).toHaveBeenCalledWith(PROJECT);

    mockGetOrCreateWorkspace.mockClear();
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    expect(mockGetOrCreateWorkspace).toHaveBeenCalledWith(PROJECT);
    fakeQuery.close();
  });

  it('(42) suspendWorkspace closes every session for the workspace, stashes resume ids, and leaves other workspaces alone', async () => {
    const q1 = makeFakeQuery([], { hang: true });
    const q2 = makeFakeQuery([], { hang: true });
    const queries = [q1, q2];
    const queryFn = vi.fn(() => queries.shift()!);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    backend.send({ projectPath: '/other/project', message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));

    const key = `${PROJECT} ${SCOPE}`;
    const session: any = (backend as any).sessions.get(key);
    session.sessionId = 'sess-42';

    emits.length = 0;
    backend.suspendWorkspace(PROJECT);

    // The streaming turn is ended in the UI, the query closed, the session removed.
    expect(emits.find((e) => e.type === 'done' && e.projectPath === PROJECT)).toBeTruthy();
    expect(q1.closeSpy).toHaveBeenCalled();
    expect((backend as any).sessions.has(key)).toBe(false);
    expect((backend as any).pendingResume.get(key)).toBe('sess-42');

    // The other workspace's session is untouched.
    expect(q2.closeSpy).not.toHaveBeenCalled();
    expect((backend as any).sessions.has(`/other/project ${SCOPE}`)).toBe(true);
    q2.close();
  });

  it('(43) isWorkspaceBusy reflects streaming / awaiting-input / pending-wakeup sessions', async () => {
    const fakeQuery = makeFakeQuery([], { hang: true });
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'default' });
    await new Promise<void>((r) => setTimeout(r, 10));

    const session: any = (backend as any).sessions.get(`${PROJECT} ${SCOPE}`);
    session.mapperState.streaming = true;
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(true);
    expect(backend.isWorkspaceBusy('/other/project')).toBe(false);

    session.mapperState.streaming = false;
    session.awaitingInput = false;
    session.pendingWakeup = false;
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(false);

    session.awaitingInput = true;
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(true);

    session.awaitingInput = false;
    session.pendingWakeup = true;
    session.wakeupDeadline = null;
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(true);
    session.wakeupDeadline = Date.now() - 1000; // expired wakeup no longer defers
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(false);

    fakeQuery.close();
  });

  // ── Completion notification: a finished turn in any chat scope fires the OS
  //    completion notification.

  function makeNotifySpy() {
    return {
      approval: vi.fn(),
      question: vi.fn(),
      planReview: vi.fn(),
      completion: vi.fn(),
    };
  }

  async function runTurnInScope(scope: string) {
    const notify = makeNotifySpy();
    const fakeQuery = makeFakeQuery([
      { type: 'result', stop_reason: 'end_turn', num_turns: 1, duration_ms: 100 },
    ]);
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      notify,
    });
    backend.start({ projectPath: PROJECT, scope, scopeCwd: PROJECT });
    await collectUntilDone(backend, emits, { projectPath: PROJECT, message: 'go', scope, permMode: 'bypass' });
    // completion is scheduled with a 500ms setTimeout — wait past it.
    await new Promise((r) => setTimeout(r, 600));
    return notify;
  }

  it('(44) chat result fires the completion notification', async () => {
    const notify = await runTurnInScope('chat');
    expect(notify.completion).toHaveBeenCalledTimes(1);
  });

  it('(45) a session-scoped chat result fires the completion notification too', async () => {
    const notify = await runTurnInScope('session-abc');
    expect(notify.completion).toHaveBeenCalledTimes(1);
  });

  // ── Superseded turns: the user sending mid-stream starts a NEW turn while
  //    the old turn's `result` is still in flight. When it drains, the mapper's
  //    `streaming` belongs to the NEW turn — reading it as "this turn ended"
  //    fired the OS completion notification while the chat was still thinking
  //    on the user's fresh message (the stale `done` is dropped by the
  //    renderer's turnSeq guard, but the notification never was).

  /** Fake query whose frames are pushed after construction. */
  function makePushQuery() {
    const queue: any[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    async function* gen() {
      for (;;) {
        if (closed) return;
        if (queue.length === 0) {
          await new Promise<void>((res) => { wake = res; });
          continue;
        }
        yield queue.shift();
      }
    }
    const iterator = gen();
    return {
      push(msg: any) { queue.push(msg); wake?.(); wake = null; },
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: () => { closed = true; wake?.(); wake = null; },
      [Symbol.asyncIterator]: () => iterator,
    };
  }

  it('(47) a superseded turn result does NOT notify while the new turn is thinking', async () => {
    const notify = makeNotifySpy();
    const q = makePushQuery();
    const backend = new SdkBackend({
      queryFn: vi.fn(() => q as any),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      notify,
    });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE, permMode: 'bypass' });
    await new Promise((r) => setTimeout(r, 20));
    // User sends again mid-turn — a new turn begins, the old result is in flight.
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE, permMode: 'bypass' });
    await new Promise((r) => setTimeout(r, 20));
    q.push({ type: 'result', stop_reason: 'end_turn', num_turns: 1, duration_ms: 100 });
    await new Promise((r) => setTimeout(r, 700)); // past the 500ms notify delay

    expect(notify.completion).not.toHaveBeenCalled();
    q.close();
  });

  it('(48) a send inside the 500ms notify delay cancels the completion notification', async () => {
    const notify = makeNotifySpy();
    const q = makePushQuery();
    const backend = new SdkBackend({
      queryFn: vi.fn(() => q as any),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      notify,
    });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE, permMode: 'bypass' });
    await new Promise((r) => setTimeout(r, 20));
    q.push({ type: 'result', stop_reason: 'end_turn', num_turns: 1, duration_ms: 100 });
    await new Promise((r) => setTimeout(r, 50));
    // The user is already typing the next message — it lands before the timer.
    backend.send({ projectPath: PROJECT, message: 'second', scope: SCOPE, permMode: 'bypass' });
    await new Promise((r) => setTimeout(r, 700));

    expect(notify.completion).not.toHaveBeenCalled();
    q.close();
  });

  // ── Empty results are continuation boundaries, not completions.
  //    Live devlog evidence (2026-08-25, axistream): four spurious "has
  //    finished" notifications all carried `num_turns: 0` and an empty
  //    `result`, and the SAME scope resumed streaming 0.66-0.94s later. The
  //    other 22 fires that session all had num_turns >= 1 and real summary
  //    text, with the next activity 7-607s away. Nothing was superseded — the
  //    resumed turn does not exist yet when the result lands, so every
  //    turnSeq-based guard passes. A result that produced no assistant turns
  //    and no text has nothing for the user to come back and read.

  it('(49) an empty result (no assistant turns, no text) does NOT notify', async () => {
    const notify = makeNotifySpy();
    const q = makePushQuery();
    const backend = new SdkBackend({
      queryFn: vi.fn(() => q as any),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      notify,
    });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE, permMode: 'bypass' });
    await new Promise((r) => setTimeout(r, 20));
    // Shape taken verbatim from the live log: long duration, zero turns, no text.
    q.push({ type: 'result', stop_reason: 'end_turn', num_turns: 0, duration_ms: 125947, result: '' });
    await new Promise((r) => setTimeout(r, 700)); // past the 500ms notify delay

    expect(notify.completion).not.toHaveBeenCalled();
    q.close();
  });

  it('(50) a result with text still notifies even when num_turns is 0', async () => {
    const notify = makeNotifySpy();
    const q = makePushQuery();
    const backend = new SdkBackend({
      queryFn: vi.fn(() => q as any),
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      notify,
    });
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    backend.send({ projectPath: PROJECT, message: 'first', scope: SCOPE, permMode: 'bypass' });
    await new Promise((r) => setTimeout(r, 20));
    q.push({ type: 'result', stop_reason: 'end_turn', num_turns: 0, duration_ms: 100, result: 'Done.' });
    await new Promise((r) => setTimeout(r, 700));

    expect(notify.completion).toHaveBeenCalledTimes(1);
    q.close();
  });

  // ── Stop-hook background_tasks: the runtime's own in-flight task ledger is
  //    the authoritative "paused waiting" signal. Repro from a live transcript
  //    (otto, 2026-07-05): an Agent tool_use with NO run_in_background flag was
  //    async-launched by the runtime; the turn's result was terminal_reason
  //    'completed' with nothing for the input sniff to see, so the turn
  //    classified 'none' — pill dropped, notify fired — while the reviewer
  //    subagent was still running.

  /** Run one turn where the Stop hook (captured from queryFn options) fires
   *  with the given background_tasks payload just before the result frame. */
  async function runTurnWithStopHook(backgroundTasks: unknown, frames?: any[]) {
    const notify = makeNotifySpy();
    let capturedOptions: any = null;

    const defaultFrames = [
      // Agent launch WITHOUT run_in_background — the input sniff must miss it.
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-1', name: 'Agent', input: { description: 'Review Task 4', prompt: 'review it' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: [{ type: 'text', text: 'Async agent launched successfully.\nagentId: abc123' }] }] } },
      { type: 'result', stop_reason: 'end_turn', terminal_reason: 'completed', num_turns: 1, duration_ms: 100 },
    ];
    const pending = frames ?? defaultFrames;

    async function* gen() {
      for (const msg of pending) {
        if (msg.type === 'result') {
          // The runtime runs Stop hooks when the model stops, before the final
          // result frame is emitted — mirror that ordering.
          const stopHooks = capturedOptions?.hooks?.Stop?.flatMap((m: any) => m.hooks) ?? [];
          for (const h of stopHooks) {
            await h(
              { hook_event_name: 'Stop', stop_hook_active: false, ...(backgroundTasks !== undefined ? { background_tasks: backgroundTasks } : {}) },
              undefined,
              { signal: new AbortController().signal },
            );
          }
        }
        yield msg;
      }
    }
    const iterator = gen();
    const fakeQuery: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      [Symbol.asyncIterator]() { return iterator; },
    };

    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedOptions = args.options;
      return fakeQuery;
    });
    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      notify,
    });
    await collectUntilDone(backend, emits, { projectPath: PROJECT, message: 'go', scope: SCOPE, permMode: 'bypass' });
    await new Promise((r) => setTimeout(r, 600)); // past the 500ms notify delay
    return { notify, emits };
  }

  it('(47) Stop-hook in-flight tasks classify the turn as a background wait (launch flag never set)', async () => {
    const { notify } = await runTurnWithStopHook([
      { id: 'afdba032ce2118862', type: 'subagent', status: 'running', description: 'Review Task 4 (spec + quality)' },
    ]);
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind).toBe('background');
    expect(done.wait?.taskCount).toBe(1);
    // Waits stay silent — no turn-end notification while the reviewer runs.
    expect(notify.completion).not.toHaveBeenCalled();
  });

  // Live probe 2026-08-21: a backgrounded task that SETTLES before the turn
  // ends leaves the Stop ledger empty — and its settling is exactly what makes
  // the runtime re-invoke the model (task_notification → fresh init → another
  // result). Reading that empty ledger as a real end fired the "has finished"
  // desktop notification while the chat kept working. The wait is safe to open:
  // the drain+settle closer (51) revokes it if no resume lands.
  it('(48) Stop-hook empty background_tasks after a launch is a wait, not an end — the task settled mid-turn', async () => {
    const { notify } = await runTurnWithStopHook([]);
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind).toBe('background');
    expect(notify.completion).not.toHaveBeenCalled();
  });

  it('(48b) an ordinary turn — nothing launched, empty ledger — still ends and notifies', async () => {
    const { notify } = await runTurnWithStopHook([], [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'here you go' }] } },
      { type: 'result', stop_reason: 'end_turn', terminal_reason: 'completed', num_turns: 1, duration_ms: 100 },
    ]);
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind ?? 'none').toBe('none');
    expect(notify.completion).toHaveBeenCalledTimes(1);
  });

  it('(48c) a task settling mid-turn is a wait even when the resume turn launched nothing', async () => {
    const { notify } = await runTurnWithStopHook([], [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'still going' }] } },
      { type: 'system', subtype: 'task_notification', task_id: 't-9', status: 'completed', session_id: 's' },
      { type: 'result', stop_reason: 'end_turn', terminal_reason: 'completed', num_turns: 1, duration_ms: 100 },
    ]);
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind).toBe('background');
    expect(notify.completion).not.toHaveBeenCalled();
  });

  it('(49) no Stop-hook ledger: the async-launch tool_result sniff still classifies a background wait', async () => {
    // Older runtime: hook input carries no background_tasks field at all, but
    // the Agent launch came back "Async agent launched successfully."
    const { notify } = await runTurnWithStopHook(undefined);
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind).toBe('background');
    expect(notify.completion).not.toHaveBeenCalled();
  });

  it('(49b) no Stop-hook ledger and no launches is a real end', async () => {
    const { notify } = await runTurnWithStopHook(undefined, [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'all done' }] } },
      { type: 'result', stop_reason: 'end_turn', terminal_reason: 'completed', num_turns: 1, duration_ms: 50 },
    ]);
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind ?? 'none').toBe('none');
    expect(notify.completion).toHaveBeenCalledTimes(1);
  });

  it('(50) resume turn that launches nothing still waits while tasks remain in flight', async () => {
    // Models the "Task 4 done; reviewer running." turn: woken by a task
    // notification, launches nothing, ends completed — but one task remains.
    const { notify } = await runTurnWithStopHook(
      [{ id: 't-rev', type: 'subagent', status: 'running', description: 'reviewer' }],
      [
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Task 4 done; reviewer running.' }] } },
        { type: 'result', stop_reason: 'end_turn', terminal_reason: 'completed', num_turns: 1, duration_ms: 50 },
      ],
    );
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind).toBe('background');
    expect(notify.completion).not.toHaveBeenCalled();
  });

  // ── Background-wait lifecycle: the runtime's task frames are the only signal
  //    that can CLOSE a background wait. Entry is a turn-end snapshot; without
  //    an exit condition the pill ("Waiting on background work"), the busy slot
  //    and the workspace spinner pin forever when the resume never comes
  //    (user report 2026-08-19: caught repeatedly, looks in-progress for hours).

  /** Run a turn that ends in a background wait (Stop-hook ledger = `tasks`),
   *  then feed `after` frames (task lifecycle) on the still-live query. */
  async function runBackgroundWaitTurn(
    tasks: unknown,
    after: any[] = [],
    opts: { scope?: string; before?: any[]; emitTasks?: (p: any) => void } = {},
  ) {
    const scope = opts.scope ?? SCOPE;
    let capturedOptions: any = null;
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => { release = r; });

    const frames = [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-1', name: 'Agent', input: { description: 'reviewer', prompt: 'review' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] } },
      ...(opts.before ?? []),
      { type: 'result', stop_reason: 'end_turn', terminal_reason: 'completed', num_turns: 1, duration_ms: 10 },
    ];

    async function* gen() {
      for (const msg of frames) {
        if (msg.type === 'result') {
          const stopHooks = capturedOptions?.hooks?.Stop?.flatMap((m: any) => m.hooks) ?? [];
          for (const h of stopHooks) {
            await h(
              { hook_event_name: 'Stop', stop_hook_active: false, ...(tasks !== undefined ? { background_tasks: tasks } : {}) },
              undefined,
              { signal: new AbortController().signal },
            );
          }
        }
        yield msg;
      }
      for (const msg of after) yield msg;
      await gate; // stay live like a real waiting session
    }
    const iterator = gen();
    const fakeQuery: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(() => release?.()),
      [Symbol.asyncIterator]() { return iterator; },
    };
    const queryFn = vi.fn((args: { prompt: any; options: any }) => {
      capturedOptions = args.options;
      return fakeQuery;
    });
    const notify = makeNotifySpy();
    const backend = new SdkBackend({
      queryFn,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      notify,
      ...(opts.emitTasks ? { emitTasks: opts.emitTasks } : {}),
    });
    await collectUntilDone(backend, emits, { projectPath: PROJECT, message: 'go', scope, permMode: 'bypass' });
    await new Promise((r) => setTimeout(r, 30)); // let the trailing frames drain
    return { backend, fakeQuery, notify, scope };
  }

  const TASK_DONE = (id: string) => ({ type: 'system', subtype: 'task_notification', task_id: id, status: 'completed', output_file: '/tmp/o', summary: 'done', session_id: 's' });
  const TASK_START = (id: string) => ({ type: 'system', subtype: 'task_started', task_id: id, description: 'reviewer', session_id: 's' });

  it('(51) a drained ledger ends the turn for the user at the settle window', async () => {
    const { backend } = await runBackgroundWaitTurn(
      [{ id: 't-1', type: 'subagent', status: 'running', description: 'reviewer' }],
      [TASK_START('t-1'), TASK_DONE('t-1')],
    );
    // Inside the settle window the pill stays up — a resume usually lands here.
    backend._sweepOnce(Date.now());
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(0);

    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000);
    const clearing = emits.filter(e => e.type === 'done' && e.wait == null);
    expect(clearing).toHaveLength(1);
    expect(clearing[0].turnSeq).toBeNull(); // never stale-droppable
    backend.destroy();
  });

  describe('background task details', () => {
    it('emits a snapshot per task frame', async () => {
      const emitTasks = vi.fn();
      const { backend, scope } = await runBackgroundWaitTurn(
        [{ id: 't-1', type: 'subagent', status: 'running', description: 'reviewer' }],
        [TASK_START('t-1'), TASK_DONE('t-1')],
        { emitTasks },
      );
      expect(emitTasks.mock.calls.length).toBeGreaterThanOrEqual(2);
      for (const [p] of emitTasks.mock.calls) {
        expect(p.projectPath).toBe(PROJECT);
        expect(p.scope).toBe(scope);
      }
      const last = emitTasks.mock.calls.at(-1)![0];
      expect(last.tasks).toHaveLength(1);
      expect(last.tasks[0]).toMatchObject({ id: 't-1', status: 'completed' });
      backend.destroy();
    });

    it('does not change the wait', async () => {
      const emitTasks = vi.fn();
      const { backend } = await runBackgroundWaitTurn(
        [{ id: 't-1', type: 'subagent', status: 'running', description: 'reviewer' }],
        [TASK_START('t-1'), TASK_DONE('t-1')],
        { emitTasks },
      );
      backend._sweepOnce(Date.now());
      expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(0);
      backend._sweepOnce(Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000);
      const clearing = emits.filter(e => e.type === 'done' && e.wait == null);
      expect(clearing).toHaveLength(1);
      expect(clearing[0].turnSeq).toBeNull();
      backend.destroy();
    });

    it('finished cleared when next background wait opens', async () => {
      const emitTasks = vi.fn();
      const { backend } = await runBackgroundWaitTurn(
        [{ id: 't-2', type: 'subagent', status: 'running', description: 'reviewer' }],
        [],
        { emitTasks, before: [TASK_START('t-1'), TASK_DONE('t-1'), TASK_START('t-2')] },
      );
      const snaps = emitTasks.mock.calls.map(([p]) => p.tasks.map((t: any) => t.id));
      // Before the wait opened t-1 was shown as finished…
      expect(snaps).toContainEqual(['t-1', 't-2']);
      // …and the snapshot emitted at wait-open dropped it, keeping running t-2.
      expect(snaps.at(-1)).toEqual(['t-2']);
      backend.destroy();
    });

    it('finished survive a resume turn that is still a background wait', async () => {
      const emitTasks = vi.fn();
      const { backend } = await runBackgroundWaitTurn(
        [{ id: 't-1', type: 'subagent', status: 'running' }, { id: 't-2', type: 'subagent', status: 'running' }],
        [
          TASK_START('t-1'), TASK_START('t-2'), TASK_DONE('t-1'),
          // The runtime wakes the model for t-1; that resume turn ends while t-2 still runs.
          { type: 'assistant', message: { content: [{ type: 'text', text: 't-1 done; t-2 running.' }] } },
          { type: 'result', stop_reason: 'end_turn', terminal_reason: 'completed', num_turns: 1, duration_ms: 10,
            background_tasks: [{ id: 't-2', type: 'subagent', status: 'running' }] },
        ],
        { emitTasks },
      );
      await new Promise((r) => setTimeout(r, 30));
      const waits = emits.filter(e => e.type === 'done' && (e as any).wait?.kind === 'background');
      expect(waits.length).toBeGreaterThanOrEqual(2); // the resume turn really re-opened the wait
      const last = emitTasks.mock.calls.at(-1)![0];
      expect(last.tasks.map((t: any) => [t.id, t.status])).toEqual([['t-1', 'completed'], ['t-2', 'running']]);
      backend.destroy();
    });

    it('session teardown marks still-running cards stopped', async () => {
      const emitTasks = vi.fn();
      const { backend, scope } = await runBackgroundWaitTurn(
        [{ id: 't-1', type: 'subagent', status: 'running' }],
        [TASK_START('t-1')],
        { emitTasks },
      );
      backend.suspendScope(PROJECT, scope);
      const last = emitTasks.mock.calls.at(-1)![0];
      expect(last.scope).toBe(scope);
      expect(last.tasks[0]).toMatchObject({ id: 't-1', status: 'stopped' });
      expect(last.tasks[0].endedAt).not.toBeNull();
      backend.destroy();
    });

    it('stopTask calls query.stopTask', async () => {
      const { backend, fakeQuery, scope } = await runBackgroundWaitTurn(
        [{ id: 't-1', type: 'subagent', status: 'running', description: 'reviewer' }],
        [TASK_START('t-1')],
      );
      fakeQuery.stopTask = vi.fn().mockResolvedValue(undefined);
      await expect(backend.stopTask(PROJECT, scope, 't-1')).resolves.toBe(true);
      expect(fakeQuery.stopTask).toHaveBeenCalledWith('t-1');
      expect(fakeQuery.interrupt).not.toHaveBeenCalled();
      backend.destroy();
    });

    it('stopTask on dead scope', async () => {
      const { backend, fakeQuery, scope } = await runBackgroundWaitTurn(
        [{ id: 't-1', type: 'subagent', status: 'running', description: 'reviewer' }],
        [TASK_START('t-1')],
      );
      await expect(backend.stopTask(PROJECT, 'no-such-scope', 't-1')).resolves.toBe(false);
      // No stopTask on the query object (older runtime) → false.
      await expect(backend.stopTask(PROJECT, scope, 't-1')).resolves.toBe(false);
      fakeQuery.stopTask = vi.fn().mockRejectedValue(new Error('gone'));
      await expect(backend.stopTask(PROJECT, scope, 't-1')).resolves.toBe(false);
      expect(fakeQuery.interrupt).not.toHaveBeenCalled();
      expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(0);
      backend.destroy();
    });
  });

  it('(52) a background wait stays open while any task is still live', async () => {
    const { backend } = await runBackgroundWaitTurn(
      [{ id: 't-1', status: 'running' }, { id: 't-2', status: 'running' }],
      [TASK_START('t-1'), TASK_START('t-2'), TASK_DONE('t-1')],
    );
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_IDLE_MS - 60_000);
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(0);
    backend.destroy();
  });

  it('(53) a Stop-hook ledger holding only settled entries opens a wait that self-closes', async () => {
    // Settled entries count as no live work, but the launch sniff still says a
    // task ran and finished this turn — so a resume is expected. It must not
    // read as a completion (no notification); the settle window ends it.
    const { backend } = await runBackgroundWaitTurn([
      { id: 't-1', type: 'subagent', status: 'completed', description: 'reviewer' },
    ]);
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind).toBe('background');
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_IDLE_MS + 1_000);
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(1);
    backend.destroy();
  });

  it('(54) a background wait with no task activity self-closes at the idle backstop', async () => {
    // Blind ledger: the runtime emitted no task frames at all (older runtime,
    // or the ledger entry leaked), so drain-to-zero can never fire.
    const { backend } = await runBackgroundWaitTurn([{ id: 't-1', status: 'running' }]);
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_IDLE_MS - 60_000);
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(0);

    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_IDLE_MS + 1_000);
    const clearing = emits.filter(e => e.type === 'done' && e.wait == null);
    expect(clearing).toHaveLength(1);
    expect(clearing[0].turnSeq).toBeNull();
    backend.destroy();
  });

  it('(55) reconcileScope closes an abandoned background wait instead of re-asserting it', async () => {
    const { backend } = await runBackgroundWaitTurn(
      [{ id: 't-1', status: 'running' }],
      [TASK_START('t-1'), TASK_DONE('t-1')],
    );
    const before = emits.length;
    backend._nowForTest = () => Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000;
    backend.reconcileScope(PROJECT, SCOPE);
    const after = emits.slice(before).filter(e => e.type === 'done');
    expect(after).toHaveLength(1);
    expect(after[0].wait).toBeUndefined();
    backend.destroy();
  });

  it('(56) a resume beats the settle window: streaming_start re-arms and no clearing done fires', async () => {
    const { backend } = await runBackgroundWaitTurn(
      [{ id: 't-1', status: 'running' }],
      [
        TASK_START('t-1'),
        TASK_DONE('t-1'),
        // The runtime wakes the model with the task's output.
        { type: 'assistant', message: { content: [{ type: 'text', text: 'reviewer finished' }] } },
      ],
    );
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000);
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(0);
    expect(emits.some(e => e.type === 'streaming_start' && e.turnSeq === 2)).toBe(true);
    backend.destroy();
  });

  // A wait that closes itself IS the turn end for the user — the runtime just
  // never sent one. Without this the "has finished" notification is simply lost
  // for every turn that ends in background work, which is the whole reason the
  // classifier now prefers a wait over a premature completion.
  it('(57) closing a background wait fires the turn-end completion notification', async () => {
    const { backend, notify } = await runBackgroundWaitTurn(
      [{ id: 't-1', status: 'running' }],
      [TASK_START('t-1'), TASK_DONE('t-1')],
    );
    backend._sweepOnce(Date.now());
    expect(notify.completion).not.toHaveBeenCalled(); // wait still open, resume may land

    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000);
    expect(notify.completion).toHaveBeenCalledTimes(1);
    expect(notify.completion.mock.calls[0][0]).toBe(PROJECT);
    backend.destroy();
  });

  it('(58) a resume before the backstop means no clearing notification', async () => {
    const { backend, notify } = await runBackgroundWaitTurn(
      [{ id: 't-1', status: 'running' }],
      [TASK_START('t-1'), TASK_DONE('t-1'), { type: 'assistant', message: { content: [{ type: 'text', text: 'reviewer finished' }] } }],
    );
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000);
    expect(notify.completion).not.toHaveBeenCalled();
    backend.destroy();
  });

  // Live measurement 2026-09-28/29, across TWO regressions in this same path.
  //
  // First we closed a wait 15s after the ledger drained and cleared
  // pendingBackgroundResume with it. Measured over 896 closes: the runtime
  // resumed autonomously after 79 of them (median 56s, p75 105s), and because
  // that flag is the ONLY thing pinning the scope in isWorkspaceBusy,
  // _sweepOnce and setSessionId's busy-guard, a chat switch or idle sweep then
  // closed the query and the resume died forever.
  //
  // So we deleted the drain close entirely and left only the 10-minute idle
  // backstop. That regressed the other 817: a drained ledger is ALSO what a
  // genuinely finished turn looks like, so ~91% of turns sat in a fake
  // "waiting on background" state for ten minutes with the completion
  // notification suppressed the whole time (devlog 2026-09-29: 39 waits, 0
  // notifications, 11 closes all at idleMs 600_500).
  //
  // Both regressions came from one flag doing two jobs on one clock. They are
  // split now: the PRESENTATION (pill + notification) closes at the settle
  // window, because that is when the turn is most likely over for the user;
  // the PIN (keep the query alive) is held until the idle backstop, because
  // that is how long a resume may still take. A late resume then re-arms a
  // session that is still alive — the user sees the chat come back, instead of
  // a conversation that is dead forever.
  it('(67) the settle close ends the turn for the user but does NOT unpin the session', async () => {
    const { backend } = await runBackgroundWaitTurn(
      [{ id: 't-1', type: 'subagent', status: 'running', description: 'reviewer' }],
      [TASK_START('t-1'), TASK_DONE('t-1')],
    );
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000);
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(1);
    // The pin outlives the pill: no teardown path may reap the session while a
    // resume is still plausible, and the measured p75 is 105s.
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(true);
    backend._sweepOnce(Date.now() + 56_000);
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(true);
    backend.destroy();
  });

  it('(68) the pin is released only at the idle backstop', async () => {
    const { backend } = await runBackgroundWaitTurn(
      [{ id: 't-1', type: 'subagent', status: 'running', description: 'reviewer' }],
      [TASK_START('t-1'), TASK_DONE('t-1')],
    );
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_IDLE_MS - 60_000);
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(true);
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_IDLE_MS + 1_000);
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(false);
    // And the user was told the turn ended once, at the settle window — the
    // backstop must not fire a second done or a duplicate notification.
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(1);
    backend.destroy();
  });

  it('(69) a resume landing after the settle close still re-arms the live session', async () => {
    const { backend } = await runBackgroundWaitTurn(
      [{ id: 't-1', type: 'subagent', status: 'running', description: 'reviewer' }],
      [TASK_START('t-1'), TASK_DONE('t-1')],
    );
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000);
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(1);
    // reconcileScope is the renderer's 20s poll. After the presentation close
    // it must report a plain idle turn, NOT re-assert a wait pill that is gone.
    const before = emits.length;
    backend.reconcileScope(PROJECT, SCOPE);
    const after = emits.slice(before).filter(e => e.type === 'done');
    expect(after).toHaveLength(1);
    expect(after[0].wait).toBeUndefined();
    backend.destroy();
  });

  // Live devlog 2026-10-20 (dusk): a turn launched `gh run watch` in the
  // background and ended. The live shell held the turn in a background wait,
  // the completion notification was withheld, and it fired only at the
  // 10-minute idle backstop. A dev server never finishes at all. A background
  // SHELL is not work the model is waiting on — it handed control back — so
  // the turn ends for the user right away. The session stays pinned, so if
  // the shell does finish and the runtime resumes, that turn is still live.
  const SHELL_START = (id: string) => ({ ...TASK_START(id), description: 'npm run dev', task_type: 'local_bash' });
  const AGENT_START = (id: string) => ({ ...TASK_START(id), task_type: 'local_agent' });

  it('(70) a turn ending with only background shells live notifies at turn end', async () => {
    const { backend, notify } = await runBackgroundWaitTurn(
      [{ id: 'sh-1', status: 'running' }],
      [],
      { before: [SHELL_START('sh-1')] },
    );
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind ?? 'none').toBe('none');
    // The turn-end notification fires after its 500ms re-check delay.
    await vi.waitFor(() => expect(notify.completion).toHaveBeenCalledTimes(1));
    // Still pinned: a shell that finishes later resumes a live conversation.
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(true);
    // And the backstop must not ping a second time.
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_IDLE_MS + 1_000);
    expect(notify.completion).toHaveBeenCalledTimes(1);
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(0);
    backend.destroy();
  });

  it('(71) a live agent alongside a shell still holds the background wait', async () => {
    const { backend, notify } = await runBackgroundWaitTurn(
      [{ id: 'sh-1', status: 'running' }, { id: 'ag-1', status: 'running' }],
      [],
      { before: [SHELL_START('sh-1'), AGENT_START('ag-1')] },
    );
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind).toBe('background');
    expect(notify.completion).not.toHaveBeenCalled();
    backend.destroy();
  });

  it('(72) live work the ledger never saw start still holds the wait', async () => {
    // Stop hook reports two live tasks; only one shell was sighted.
    const { backend, notify } = await runBackgroundWaitTurn(
      [{ id: 'sh-1', status: 'running' }, { id: 'x-1', status: 'running' }],
      [],
      { before: [SHELL_START('sh-1')] },
    );
    const done = emits.find(e => e.type === 'done') as any;
    expect(done.wait?.kind).toBe('background');
    expect(notify.completion).not.toHaveBeenCalled();
    backend.destroy();
  });

  it('(73) a shell finishing after the turn ended re-arms the live session', async () => {
    const { backend } = await runBackgroundWaitTurn(
      [{ id: 'sh-1', status: 'running' }],
      [TASK_DONE('sh-1'), { type: 'assistant', message: { content: [{ type: 'text', text: 'CI passed' }] } }],
      { before: [SHELL_START('sh-1')] },
    );
    expect(emits.some(e => e.type === 'streaming_start' && e.turnSeq === 2)).toBe(true);
    backend.destroy();
  });

  it('(59) a session-scoped chat closing a wait notifies once (same as the result path)', async () => {
    const { backend, notify } = await runBackgroundWaitTurn(
      [{ id: 't-1', status: 'running' }],
      [TASK_START('t-1'), TASK_DONE('t-1')],
      { scope: 'session-abc' },
    );
    backend._sweepOnce(Date.now() + BACKGROUND_WAIT_SETTLE_MS + 1_000);
    expect(emits.filter(e => e.type === 'done' && e.wait == null)).toHaveLength(1);
    expect(notify.completion).toHaveBeenCalledTimes(1);
    backend.destroy();
  });
  // ── slash commands ───────────────────────────────────────────────────────
  // The list used to come from one global disk cache written only when a turn
  // ran, so a never-used workspace showed nothing (or another project's list)
  // and no command ever carried a description.

  it('(60) start warms a query when the project has nothing cached, so supportedCommands() can answer before the first turn', async () => {
    mockReadCachedSlashCommands.mockReturnValue([]);
    const fakeQuery = makeFakeQuery([], { hang: true });
    (fakeQuery as any).supportedCommands = vi.fn().mockResolvedValue([
      { name: 'deploy', description: 'Ship it', argumentHint: '<env>' },
    ]);
    mockWriteCachedSlashCommands.mockImplementation((_p: string, c: unknown) => c);
    const queryFn = vi.fn(() => fakeQuery);
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });

    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    expect(queryFn).toHaveBeenCalledTimes(1);
    await new Promise<void>((r) => setTimeout(r, 10));

    expect((fakeQuery as any).supportedCommands).toHaveBeenCalled();
    expect(mockWriteCachedSlashCommands).toHaveBeenCalledWith(PROJECT, [
      { name: 'deploy', description: 'Ship it', argumentHint: '<env>' },
    ]);
    // The renderer learns about it without waiting for a turn.
    const pushed = emits.find(e => e.subtype === 'commands_changed');
    expect(pushed).toMatchObject({ type: 'system', projectPath: PROJECT, scope: SCOPE });
    fakeQuery.close();
    backend.destroy();
  });

  it('(61) start does not warm a query when the project already has cached commands', async () => {
    mockReadCachedSlashCommands.mockReturnValue(['/clear']);
    const queryFn = vi.fn(() => makeFakeQuery([], { hang: true }));
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });

    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    expect(queryFn).not.toHaveBeenCalled();
    backend.destroy();
  });

  it('(63) start does not warm over a pending resume — the warm query would swallow the session id', async () => {
    mockReadCachedSlashCommands.mockReturnValue([]);
    const queryFn = vi.fn(() => makeFakeQuery([], { hang: true }));
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });

    backend.setSessionId(PROJECT, 'sess-history', SCOPE);
    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });

    expect(queryFn).not.toHaveBeenCalled();
    expect((backend as any).pendingResume.get(`${PROJECT} ${SCOPE}`)).toBe('sess-history');
    backend.destroy();
  });

  it("(64) a warm session's empty transcript is never stashed for resume when the first send restarts it", async () => {
    mockReadCachedSlashCommands.mockReturnValue([]);
    const warm = makeFakeQuery([{ type: 'system', subtype: 'init', session_id: 'warm-sess' }], { hang: true });
    const real = makeFakeQuery([], { hang: true });
    let call = 0;
    const queryFn = vi.fn(() => (call++ === 0 ? warm : real));
    const backend = new SdkBackend({ queryFn, emit: (p) => emits.push(p), resolveClaudePath: () => undefined });

    backend.start({ projectPath: PROJECT, scope: SCOPE, scopeCwd: PROJECT });
    await new Promise<void>((r) => setTimeout(r, 10));
    // The warm session picked up a session id from its init frame.
    expect((backend as any).sessions.get(`${PROJECT} ${SCOPE}`).sessionId).toBe('warm-sess');

    // A send with a different config tears the warm session down and rebuilds.
    backend.send({ projectPath: PROJECT, message: 'hi', scope: SCOPE, permMode: 'bypass' });
    await new Promise<void>((r) => setTimeout(r, 10));

    expect((backend as any).pendingResume.has(`${PROJECT} ${SCOPE}`)).toBe(false);
    expect(queryFn).toHaveBeenCalledTimes(2);
    warm.close();
    real.close();
    backend.destroy();
  });

  it('(65) refreshSlashCommands re-pulls from the live query, and falls back to the cache with no session', async () => {
    mockReadCachedSlashCommands.mockReturnValue([{ name: 'cached', description: 'from disk' }]);
    const fakeQuery = makeFakeQuery([], { hang: true });
    (fakeQuery as any).supportedCommands = vi.fn().mockResolvedValue([{ name: 'fresh', description: 'live' }]);
    mockWriteCachedSlashCommands.mockImplementation((_p: string, c: unknown) => c);
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });

    // No session yet — cache only.
    expect(await backend.refreshSlashCommands(PROJECT, SCOPE)).toEqual([{ name: 'cached', description: 'from disk' }]);

    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE });
    await new Promise<void>((r) => setTimeout(r, 10));
    expect(await backend.refreshSlashCommands(PROJECT, SCOPE)).toEqual([{ name: 'fresh', description: 'live' }]);
    fakeQuery.close();
    backend.destroy();
  });

  it('(66) a runtime without supportedCommands() falls back to the cache instead of throwing', async () => {
    mockReadCachedSlashCommands.mockReturnValue([{ name: 'cached', description: '' }]);
    const fakeQuery = makeFakeQuery([], { hang: true });
    const backend = new SdkBackend({ queryFn: vi.fn(() => fakeQuery), emit: (p) => emits.push(p), resolveClaudePath: () => undefined });

    backend.send({ projectPath: PROJECT, message: 'go', scope: SCOPE });
    await new Promise<void>((r) => setTimeout(r, 10));
    expect(await backend.refreshSlashCommands(PROJECT, SCOPE)).toEqual([{ name: 'cached', description: '' }]);
    fakeQuery.close();
    backend.destroy();
  });
});

// ─── Live MCP control (MCP panel) ────────────────────────────────────────────

describe('SdkBackend live MCP control', () => {
  const tick = () => new Promise((r) => setTimeout(r, 10));

  describe('getLiveQuery', () => {
    it('returns the existing session query without creating another', () => {
      const queryFn = vi.fn(() => makeFakeQuery([], { hang: true }));
      const backend = new SdkBackend({ queryFn: queryFn as any, emit: vi.fn(), resolveClaudePath: () => '/claude' });
      backend.send({ projectPath: '/p', message: 'hi', scope: 's1' } as any);
      const q1 = backend.getLiveQuery('/p', 's1', { create: true });
      expect(q1).toBeTruthy();
      expect(queryFn).toHaveBeenCalledTimes(1);
      backend.destroy();
    });

    it('create:false returns an existing session query', () => {
      const queryFn = vi.fn(() => makeFakeQuery([], { hang: true }));
      const backend = new SdkBackend({ queryFn: queryFn as any, emit: vi.fn(), resolveClaudePath: () => '/claude' });
      const q = backend.getLiveQuery('/p', 's1', { create: true });
      expect(backend.getLiveQuery('/p', 's1', { create: false })).toBe(q);
      expect(queryFn).toHaveBeenCalledTimes(1);
      backend.destroy();
    });

    it('create:false never spawns', () => {
      const queryFn = vi.fn(() => makeFakeQuery([], { hang: true }));
      const backend = new SdkBackend({ queryFn: queryFn as any, emit: vi.fn(), resolveClaudePath: () => '/claude' });
      expect(backend.getLiveQuery('/p', 's1', { create: false })).toBeNull();
      expect(queryFn).not.toHaveBeenCalled();
      backend.destroy();
    });

    it('create:true on a scope with a pending resume consumes it and is NOT warm', () => {
      const queryFn = vi.fn((_args: any) => makeFakeQuery([], { hang: true }));
      const backend = new SdkBackend({ queryFn: queryFn as any, emit: vi.fn(), resolveClaudePath: () => '/claude' });
      backend.setSessionId('/p', 'sess-123', 's1');
      expect(backend.getLiveQuery('/p', 's1', { create: true })).toBeTruthy();
      expect(queryFn.mock.calls[0][0].options.resume).toBe('sess-123');
      expect((backend as any).sessions.get('/p s1').warm).toBe(false);
      backend.destroy();
    });

    it('create:true on a fresh scope warms', () => {
      const backend = new SdkBackend({ queryFn: vi.fn(() => makeFakeQuery([], { hang: true })) as any, emit: vi.fn(), resolveClaudePath: () => '/claude' });
      backend.getLiveQuery('/p', 's2', { create: true });
      expect((backend as any).sessions.get('/p s2').warm).toBe(true);
      backend.destroy();
    });
  });

  describe('markMcpStale', () => {
    function setup() {
      const queries: FakeQuery[] = [];
      const queryFn = vi.fn((_args: any) => { const q = makeFakeQuery([], { hang: true }); queries.push(q); return q; });
      const backend = new SdkBackend({ queryFn: queryFn as any, emit: vi.fn(), resolveClaudePath: () => '/claude' });
      return { backend, queryFn, queries };
    }

    it('a stale idle session (any scope, any project) resume-respawns on its next send', async () => {
      const { backend, queryFn, queries } = setup();
      backend.send({ projectPath: '/other', message: 'a', scope: 's1', model: 'm' } as any);
      await tick();
      const live = (backend as any).sessions.get('/other s1');
      live.sessionId = 'sess-a';
      live.mapperState = { ...live.mapperState, streaming: false }; // turn ended

      backend.markMcpStale('/p', 'panel');
      expect(queryFn).toHaveBeenCalledTimes(1); // busy, other scope — left alone until it sends

      backend.send({ projectPath: '/other', message: 'b', scope: 's1', model: 'm' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(2);
      expect(queries[0].closeSpy).toHaveBeenCalled();
      expect(queryFn.mock.calls[1][0].options.resume).toBe('sess-a');
      expect(queryFn.mock.calls[1][0].options.model).toBe('m');

      // The fresh session is not stale — the next send reuses it.
      backend.send({ projectPath: '/other', message: 'c', scope: 's1', model: 'm' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(2);
      backend.destroy();
    });

    it('restarts the idle panel scope immediately, resuming its conversation with the same config', () => {
      const { backend, queryFn, queries } = setup();
      backend.setSessionId('/p', 'sess-x', 's1');
      backend.getLiveQuery('/p', 's1', { create: true });
      const session = (backend as any).sessions.get('/p s1');
      session.sessionId = 'sess-x';
      session.config = { ...session.config, model: 'm', effort: 'high' };

      backend.markMcpStale('/p', 's1');
      expect(queries[0].closeSpy).toHaveBeenCalled();
      expect(queryFn).toHaveBeenCalledTimes(2);
      const opts = queryFn.mock.calls[1][0].options;
      expect(opts.resume).toBe('sess-x');
      expect(opts.model).toBe('m');
      expect(opts.effort).toBe('high');
      const fresh = (backend as any).sessions.get('/p s1');
      expect(fresh.query).toBe(queries[1]);
      expect(fresh.warm).toBe(false);
      expect(fresh.mcpStale).toBeFalsy();
      backend.destroy();
    });

    it('a warm idle panel scope restarts without a resume and stays warm', () => {
      const { backend, queryFn } = setup();
      backend.getLiveQuery('/p', 's1', { create: true });
      (backend as any).sessions.get('/p s1').sessionId = 'warm-id';
      backend.markMcpStale('/p', 's1');
      expect(queryFn).toHaveBeenCalledTimes(2);
      expect(queryFn.mock.calls[1][0].options.resume).toBeUndefined();
      expect((backend as any).sessions.get('/p s1').warm).toBe(true);
      backend.destroy();
    });

    it('a streaming stale session takes a send into the live query — no close, no respawn, flag kept', async () => {
      const pushed: any[] = [];
      const queries: FakeQuery[] = [];
      const queryFn = vi.fn((args: any) => {
        (async () => { for await (const m of args.prompt) pushed.push(m); })();
        const q = makeFakeQuery([], { hang: true }); queries.push(q); return q;
      });
      const backend = new SdkBackend({ queryFn: queryFn as any, emit: vi.fn(), resolveClaudePath: () => '/claude' });
      backend.send({ projectPath: '/other', message: 'a', scope: 's1' } as any);
      await tick();
      backend.markMcpStale('/p', 'panel');
      backend.send({ projectPath: '/other', message: 'follow-up', scope: 's1' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queries[0].closeSpy).not.toHaveBeenCalled();
      expect(pushed.map((m) => m.message.content)).toContain('follow-up');
      expect((backend as any).sessions.get('/other s1').mcpStale).toBe(true);
      backend.destroy();
    });

    it('a busy session is flagged stale but a send does not respawn it', async () => {
      const { backend, queryFn, queries } = setup();
      backend.send({ projectPath: '/p', message: 'a', scope: 'busy' } as any);
      await tick();
      backend.markMcpStale('/p', 's1');
      expect((backend as any).sessions.get('/p busy').mcpStale).toBe(true);
      backend.send({ projectPath: '/p', message: 'b', scope: 'busy' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queries[0].closeSpy).not.toHaveBeenCalled();
      backend.destroy();
    });

    it('an idle panel scope running a silent /compact is not restarted', () => {
      const { backend, queryFn, queries } = setup();
      backend.compact({ projectPath: '/p', scope: 's1' } as any);
      backend.markMcpStale('/p', 's1');
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queries[0].closeSpy).not.toHaveBeenCalled();
      expect((backend as any).sessions.get('/p s1').mcpStale).toBe(true);
      backend.destroy();
    });

    it('restart:false (sign-in running) leaves the idle panel scope alive and stale', () => {
      const { backend, queryFn, queries } = setup();
      backend.getLiveQuery('/p', 's1', { create: true });
      backend.markMcpStale('/p', 's1', { restart: false });
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queries[0].closeSpy).not.toHaveBeenCalled();
      expect((backend as any).sessions.get('/p s1').mcpStale).toBe(true);
      backend.destroy();
    });

    it('projectOnly flags only sessions of that project', () => {
      const { backend } = setup();
      backend.getLiveQuery('/p', 's1', { create: true });
      backend.getLiveQuery('/other', 's1', { create: true });
      backend.markMcpStale('/p', 'panel', { projectOnly: true });
      expect((backend as any).sessions.get('/p s1').mcpStale).toBe(true);
      expect((backend as any).sessions.get('/other s1').mcpStale).toBeFalsy();
      backend.markMcpStale('/p', 'panel');
      expect((backend as any).sessions.get('/other s1').mcpStale).toBe(true);
      backend.destroy();
    });

    it('a send into an idle stale scope whose sign-in is waiting does not respawn it', async () => {
      __resetMcpRuntimeStatusForTests();
      const { backend, queryFn, queries } = setup();
      backend.send({ projectPath: '/p', message: 'a', scope: 's1' } as any);
      await tick();
      const live = (backend as any).sessions.get('/p s1');
      live.mapperState = { ...live.mapperState, streaming: false }; // turn ended — idle
      setMcpAuthState('/p', 's1', 'gh', { phase: 'waiting', authUrl: 'https://auth/x' });
      backend.markMcpStale('/p', 's1');
      expect(queryFn).toHaveBeenCalledTimes(1); // idle restart skipped too

      backend.send({ projectPath: '/p', message: 'b', scope: 's1' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queries[0].closeSpy).not.toHaveBeenCalled();

      // Sign-in settled (timeout is not a live listener) → the next idle send respawns.
      setMcpAuthState('/p', 's1', 'gh', { phase: 'timeout' });
      live.mapperState = { ...live.mapperState, streaming: false };
      backend.send({ projectPath: '/p', message: 'c', scope: 's1' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(2);
      __resetMcpRuntimeStatusForTests();
      backend.destroy();
    });

    it('a send whose settings differ from a panel-spawned session does not respawn it while a sign-in waits', async () => {
      __resetMcpRuntimeStatusForTests();
      const { backend, queryFn, queries } = setup();
      backend.getLiveQuery('/p', 's1', { create: true }); // panel/nudge spawn: empty settings
      setMcpAuthState('/p', 's1', 'cf', { phase: 'waiting', authUrl: 'https://auth/x' });
      (queries[0] as any).setModel = vi.fn(async () => {});

      backend.send({ projectPath: '/p', message: 'a', scope: 's1', permMode: 'default', effort: 'high', model: 'sonnet' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queries[0].closeSpy).not.toHaveBeenCalled();
      expect((queries[0] as any).setModel).toHaveBeenCalledWith('sonnet'); // the turn still runs on the chosen model

      // Sign-in settled → the next idle send applies the settings by respawn.
      setMcpAuthState('/p', 's1', 'cf', null);
      const live = (backend as any).sessions.get('/p s1');
      live.mapperState = { ...live.mapperState, streaming: false };
      backend.send({ projectPath: '/p', message: 'b', scope: 's1', permMode: 'default', effort: 'high', model: 'sonnet' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(2);
      __resetMcpRuntimeStatusForTests();
      backend.destroy();
    });

    it('turning bypass off still respawns during a sign-in — permission gating wins', async () => {
      __resetMcpRuntimeStatusForTests();
      const { backend, queryFn } = setup();
      backend.send({ projectPath: '/p', message: 'a', scope: 's1', permMode: 'bypass' } as any);
      await tick();
      setMcpAuthState('/p', 's1', 'cf', { phase: 'waiting', authUrl: 'https://auth/x' });
      backend.send({ projectPath: '/p', message: 'b', scope: 's1', permMode: 'default' } as any);
      await tick();
      expect(queryFn).toHaveBeenCalledTimes(2);
      __resetMcpRuntimeStatusForTests();
      backend.destroy();
    });

    it('a busy panel scope is not restarted mid-turn, only marked stale', async () => {
      const { backend, queryFn, queries } = setup();
      backend.send({ projectPath: '/p', message: 'a', scope: 's1' } as any);
      await tick();
      backend.markMcpStale('/p', 's1');
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queries[0].closeSpy).not.toHaveBeenCalled();
      expect((backend as any).sessions.get('/p s1').mcpStale).toBe(true);
      backend.destroy();
    });
  });
  describe('init-frame hook', () => {
    it('notifies the registered listener after recording each init-frame report', async () => {
      __resetMcpRuntimeStatusForTests();
      const seen: Array<[string, string, string | undefined]> = [];
      setMcpInitFrameListener((p, sc) => seen.push([p, sc, getMcpRuntimeStatus(p, sc).servers.gh?.status]));
      const init = { type: 'system', subtype: 'init', session_id: 'x', mcp_servers: [{ name: 'gh', status: 'pending' }] };
      const backend = new SdkBackend({ queryFn: vi.fn(() => makeFakeQuery([init], { hang: true })) as any, emit: vi.fn(), resolveClaudePath: () => '/claude' });
      backend.send({ projectPath: '/p', message: 'a', scope: 's1' } as any);
      await tick();
      expect(seen).toEqual([['/p', 's1', 'pending']]);
      setMcpInitFrameListener(null);
      __resetMcpRuntimeStatusForTests();
      backend.destroy();
    });
  });
});

// ─── Follow-up judge ──────────────────────────────────────────────────────────
// After a natural turn end a cheap judge reads the closing text for "I'll pick
// this back up" intent; the task ledger decides whether anything will deliver
// on it (⟳ following / resuming) or not (⚠ stalled).

describe('follow-up judge', () => {
  let emits: Record<string, unknown>[];
  beforeEach(() => { emits = []; });

  /** A query whose frames are pushed by the test, live until close(). */
  function makeLiveQuery() {
    const queue: any[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    async function* gen() {
      while (!closed) {
        if (queue.length) { yield queue.shift(); continue; }
        await new Promise<void>((r) => { wake = r; });
      }
    }
    const iterator = gen();
    const q: any = {
      interrupt: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(() => { closed = true; const w = wake; wake = null; w?.(); }),
      [Symbol.asyncIterator]() { return iterator; },
    };
    const push = (...msgs: any[]) => { queue.push(...msgs); const w = wake; wake = null; w?.(); };
    return { q, push };
  }

  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  }

  const flush = () => new Promise((r) => setTimeout(r, 20));
  const TEXT = (t: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
  const RESULT = (text: string, extra: Record<string, unknown> = {}) => ({
    type: 'result', subtype: 'success', is_error: false, result: text,
    num_turns: 1, terminal_reason: 'completed', duration_ms: 5, ...extra,
  });
  const TSTART = (id: string, type = 'local_bash') => ({ type: 'system', subtype: 'task_started', task_id: id, task_type: type, description: 'gh run watch', session_id: 's' });
  const TDONE = (id: string) => ({ type: 'system', subtype: 'task_notification', task_id: id, status: 'completed', output_file: '/tmp/o', summary: 'done', session_id: 's' });
  const followups = () => emits.filter((e) => e.type === 'followup');

  function setup(judge: ReturnType<typeof vi.fn> | null, omitJudge = false) {
    const live = makeLiveQuery();
    let options: any = null;
    const backend = new SdkBackend({
      queryFn: vi.fn((args: any) => { options = args.options; return live.q; }) as any,
      emit: (p) => emits.push(p),
      resolveClaudePath: () => undefined,
      notify: { approval: vi.fn(), question: vi.fn(), planReview: vi.fn(), completion: vi.fn() },
      ...(omitJudge ? {} : { judgeFollowUp: judge as any }),
    });
    const send = (message = 'go') => backend.send({ projectPath: PROJECT, message, scope: SCOPE, permMode: 'bypass' });
    /** Push frames and wait until they have drained. */
    const feed = async (...msgs: any[]) => { live.push(...msgs); await flush(); };
    const session = () => (backend as any).sessions.get(`${PROJECT} ${SCOPE}`);
    /** Fire the Stop hook with the runtime's background_tasks ledger, as the
     *  runtime does just before the result frame. */
    const stop = async (tasks: unknown) => {
      for (const h of options?.hooks?.Stop?.flatMap((m: any) => m.hooks) ?? []) {
        await h({ hook_event_name: 'Stop', stop_hook_active: false, background_tasks: tasks }, undefined, { signal: new AbortController().signal });
      }
    };
    return { backend, live, send, feed, session, stop };
  }

  it('judges a natural end with the result text', async () => {
    const judge = vi.fn().mockResolvedValue(null);
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge).toHaveBeenCalledWith("I'll watch CI");
    backend.destroy();
  });

  it('does not judge an error result', async () => {
    const judge = vi.fn().mockResolvedValue(null);
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TEXT('x'), RESULT("I'll watch CI", { subtype: 'error_during_execution', is_error: true }));
    expect(judge).not.toHaveBeenCalled();
    backend.destroy();
  });

  it('does not judge an interrupted turn', async () => {
    const judge = vi.fn().mockResolvedValue(null);
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TEXT("I'll watch CI"));
    backend.interrupt(PROJECT, SCOPE);
    await feed(RESULT("I'll watch CI"));
    expect(judge).not.toHaveBeenCalled();
    backend.destroy();
  });

  it('does not judge a continuation (num_turns 0 + empty text)', async () => {
    const judge = vi.fn().mockResolvedValue(null);
    const { backend, send, feed } = setup(judge);
    send();
    await feed(RESULT('', { num_turns: 0 }));
    expect(judge).not.toHaveBeenCalled();
    backend.destroy();
  });

  it('does not judge a superseded turn', async () => {
    const judge = vi.fn().mockResolvedValue(null);
    const { backend, send, feed } = setup(judge);
    send('one');
    await feed(TEXT('first'));
    send('two'); // mid-stream: the first turn's result is now superseded
    await feed(RESULT("I'll watch CI (old)"));
    expect(judge).not.toHaveBeenCalled();
    await feed(TEXT('second'), RESULT('second done'));
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge).toHaveBeenCalledWith('second done');
    backend.destroy();
  });

  it('follow-up + a task started this user turn still live → following, waitingFor passed through', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI for PR #42' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(followups()).toHaveLength(1);
    expect(followups()[0]).toMatchObject({
      type: 'followup', projectPath: PROJECT, scope: SCOPE, state: 'following', waitingFor: 'CI for PR #42', turnSeq: 1,
    });
    backend.destroy();
  });

  it('a live task started before the previous user send does not count → stalled', async () => {
    const judge = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed } = setup(judge);
    send('start dev server');
    await feed(TSTART('dev-1'), TEXT('server up'), RESULT('server up'));
    send('watch CI');
    await feed(TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(followups().map((e) => e.state)).toEqual(['stalled']);
    backend.destroy();
  });

  it('a watcher an earlier follow-up was following still counts after the user asks for status → following', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI for PR #43' });
    const { backend, send, feed } = setup(judge);
    send('merge when CI passes');
    await feed(TSTART('watch-1'), TEXT("I'll merge once CI passes"), RESULT("I'll merge once CI passes"));
    send('status?');
    await feed(TEXT('Still running; the watcher is on it.'), RESULT('Still running; the watcher is on it.'));
    expect(followups().map((e) => e.state)).toEqual(['following', 'none', 'following']);
    // Once the watcher finishes it stops counting.
    await feed(TDONE('watch-1'));
    expect(followups().at(-1)!.state).not.toBe('following');
    backend.destroy();
  });

  it('an older live task the Stop hook still counts (pin held) → stalled at once, not resuming', async () => {
    const judge = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed, session, stop } = setup(judge);
    send('start dev server');
    await feed(TSTART('dev-1'), TEXT('server up'));
    await stop([{ id: 'dev-1', status: 'running' }]);
    await feed(RESULT('server up'));
    send('watch CI');
    await feed(TEXT("I'll check back on CI"));
    await stop([{ id: 'dev-1', status: 'running' }]);
    await feed(RESULT("I'll check back on CI"));
    expect(session().pendingBackgroundResume).toBe(true); // production path: the pin is held
    expect(followups().map((e) => e.state)).toEqual(['stalled']);
    backend.destroy();
  });

  it('current-turn work that drained with the pin held → resuming', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'the reviewer' });
    const { backend, send, feed, session, stop } = setup(judge);
    send();
    await feed(TSTART('ag-1', 'local_agent'), TDONE('ag-1'), TEXT("I'll report back when the reviewer is done"));
    await stop([]);
    await feed(RESULT("I'll report back when the reviewer is done"));
    expect(session().pendingBackgroundResume).toBe(true);
    expect(followups().map((e) => e.state)).toEqual(['resuming']);
    backend.destroy();
  });

  it('a task first seen via task_progress counts as current-turn work', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed({ type: 'system', subtype: 'task_progress', task_id: 'p-1', session_id: 's' }, TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(followups().map((e) => e.state)).toEqual(['following']);
    backend.destroy();
  });

  it('interrupt ends the follow-up: following -> none, scope no longer held', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'the deploy' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w1', name: 'ScheduleWakeup', input: { delaySeconds: 60 } }] } },
      RESULT("I'll check back on the deploy in a minute"),
    );
    expect(followups().map((e) => e.state)).toEqual(['following']);
    backend.interrupt(PROJECT, SCOPE);
    expect(followups().map((e) => e.state)).toEqual(['following', 'none']);
    expect(backend.isWorkspaceBusy(PROJECT)).toBe(false);
    backend.destroy();
  });

  it('follow-up with no live task and no wakeup → stalled', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(followups().map((e) => e.state)).toEqual(['stalled']);
    backend.destroy();
  });

  it('following → task drains → resuming; after the resume grace the timer flips it to stalled', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(followups().map((e) => e.state)).toEqual(['following']);

    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    await feed(TDONE('sh-1'));
    expect(followups().map((e) => e.state)).toEqual(['following', 'resuming']);
    const armed = timeoutSpy.mock.calls.find(([, ms]) =>
      typeof ms === 'number' && Math.abs(ms - FOLLOWUP_RESUME_GRACE_MS) < 1_000);
    timeoutSpy.mockRestore();
    expect(armed).toBeDefined();

    backend._nowForTest = () => Date.now() + FOLLOWUP_RESUME_GRACE_MS + 1_000;
    (armed![0] as () => void)();
    expect(followups().map((e) => e.state)).toEqual(['following', 'resuming', 'stalled']);
    backend.destroy();
  });

  it('a pending wakeup is a wake source; the timer is armed at its deadline', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'the deploy' });
    const { backend, send, feed, session } = setup(judge);
    send();
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    await feed(
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w1', name: 'ScheduleWakeup', input: { delaySeconds: 60 } }] } },
      RESULT("I'll check back on the deploy in a minute"),
    );
    expect(followups().map((e) => e.state)).toEqual(['following']);
    // Armed at the wakeup deadline (delay + WAKEUP_GRACE_MS), not at the hold cap.
    const dueIn = session().wakeupDeadline - Date.now();
    const armed = timeoutSpy.mock.calls.find(([, ms]) =>
      typeof ms === 'number' && Math.abs(ms - dueIn) < 1_000);
    timeoutSpy.mockRestore();
    expect(armed).toBeDefined();
    // Wakeup lapses with no resume → resuming (grace), not following forever.
    backend._nowForTest = () => Date.now() + (armed![1] as number) + 1_000;
    (armed![0] as () => void)();
    expect(followups().map((e) => e.state)).toEqual(['following', 'resuming']);
    backend.destroy();
  });

  it('the hold cap flips following to stalled', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed, session } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(session().followUp.followingSince).toEqual(expect.any(Number));
    backend._nowForTest = () => Date.now() + FOLLOWUP_HOLD_CAP_MS + 1_000;
    await feed({ type: 'system', subtype: 'task_progress', task_id: 'sh-1', session_id: 's' });
    expect(followups().map((e) => e.state)).toEqual(['following', 'stalled']);
    backend.destroy();
  });

  it('a verdict landing after a new send began is dropped', async () => {
    const d = deferred<any>();
    const judge = vi.fn(() => d.promise);
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    send('next');
    d.resolve({ followUp: true, waitingFor: 'CI' });
    await flush();
    expect(followups()).toHaveLength(0);
    backend.destroy();
  });

  it('a verdict landing after an autonomous resume turn began is dropped', async () => {
    const d = deferred<any>();
    const judge = vi.fn(() => d.promise);
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    await feed(TDONE('sh-1'), TEXT('CI passed, continuing')); // runtime resume → streaming_start
    expect(emits.some((e) => e.type === 'streaming_start' && e.turnSeq === 2)).toBe(true);
    d.resolve({ followUp: true, waitingFor: 'CI' });
    await flush();
    expect(followups()).toHaveLength(0);
    backend.destroy();
  });

  it('a new send while following emits none', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    send('anything new?');
    expect(followups().map((e) => e.state)).toEqual(['following', 'none']);
    backend.destroy();
  });

  it('an autonomous resume turn while following emits none', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    await feed(TEXT('CI passed, continuing'));
    expect(followups().map((e) => e.state)).toEqual(['following', 'none']);
    backend.destroy();
  });

  it('suspendScope while following emits stalled', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    backend.suspendScope(PROJECT, SCOPE);
    expect(followups().map((e) => e.state)).toEqual(['following', 'stalled']);
    backend.destroy();
  });

  it('suspendWorkspace while following emits stalled', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    backend.suspendWorkspace(PROJECT);
    expect(followups().map((e) => e.state)).toEqual(['following', 'stalled']);
    backend.destroy();
  });

  it('a drain that dies while following emits stalled', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
    const { backend, live, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    live.q.close(); // runtime ends the stream on its own; the session still owns the scope
    await flush();
    expect(followups().map((e) => e.state)).toEqual(['following', 'stalled']);
    backend.destroy();
  });

  it('a rejecting judge emits nothing and the next turn still works', async () => {
    const judge = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(null);
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    send('again');
    await feed(TEXT('ok'), RESULT('ok'));
    expect(followups()).toHaveLength(0);
    expect(emits.filter((e) => e.type === 'done')).toHaveLength(2);
    expect(judge).toHaveBeenCalledTimes(2);
    backend.destroy();
  });

  it('a judge returning null emits nothing', async () => {
    const judge = vi.fn().mockResolvedValue(null);
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(followups()).toHaveLength(0);
    backend.destroy();
  });

  it('followUp:false emits nothing', async () => {
    const judge = vi.fn().mockResolvedValue({ followUp: false, waitingFor: null });
    const { backend, send, feed } = setup(judge);
    send();
    await feed(TSTART('sh-1'), TEXT('Done, tests pass.'), RESULT('Done, tests pass.'));
    expect(followups()).toHaveLength(0);
    backend.destroy();
  });

  it('a fake queryFn with no judge passed never judges (no claude spawn)', async () => {
    const { backend, send, feed, session } = setup(null, true);
    send();
    await feed(TEXT("I'll watch CI"), RESULT("I'll watch CI"));
    expect(session().followUp).toBeNull();
    expect((backend as any)._judgeFollowUp).toBeNull();
    backend.destroy();
  });

  describe('keeps the scope alive while a follow-up is pending', () => {
    const MIN = 60_000;
    async function following() {
      const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
      const ctx = setup(judge);
      ctx.send();
      await ctx.feed(TSTART('sh-1'), TEXT("I'll watch CI"), RESULT("I'll watch CI"));
      expect(followups().map((e) => e.state)).toEqual(['following']);
      return ctx;
    }

    it('a following scope idle 31 min is not swept and the workspace stays busy', async () => {
      const { backend, live, session } = await following();
      const t = Date.now() + 31 * MIN;
      session().lastActivityAt = Date.now() - 31 * MIN;
      backend._nowForTest = () => t;
      backend._sweepOnce(t);
      expect(live.q.close).not.toHaveBeenCalled();
      expect(backend.isWorkspaceBusy(PROJECT)).toBe(true);
      backend.destroy();
    });

    it('past the hold cap the sweep emits stalled, then closes the query', async () => {
      const { backend, live, session } = await following();
      const t = session().followUp.followingSince + FOLLOWUP_HOLD_CAP_MS + 1;
      session().lastActivityAt = t - 31 * MIN;
      backend._nowForTest = () => t;
      const order: string[] = [];
      live.q.close.mockImplementation(() => order.push('close'));
      const origEmit = emits.push.bind(emits);
      emits.push = ((...a: any[]) => { if (a[0]?.type === 'followup') order.push(`followup:${a[0].state}`); return origEmit(...a); }) as any;
      backend._sweepOnce(t);
      expect(order).toEqual(['followup:stalled', 'close']);
      backend.destroy();
    });

    it('a stalled scope is not held', async () => {
      const judge = vi.fn().mockResolvedValue({ followUp: true, waitingFor: 'CI' });
      const { backend, live, send, feed, session } = setup(judge);
      send();
      await feed(TEXT("I'll watch CI"), RESULT("I'll watch CI")); // no wake source
      expect(followups().map((e) => e.state)).toEqual(['stalled']);
      const t = Date.now() + 31 * MIN;
      session().lastActivityAt = Date.now() - 31 * MIN;
      backend._nowForTest = () => t;
      backend._sweepOnce(t);
      expect(live.q.close).toHaveBeenCalled();
      backend.destroy();
    });
  });
});

describe('lazy MCP wiring', () => {
  function makeFakeLazy(lazifyImpl?: (ctx: any, servers: Record<string, unknown>) => Record<string, unknown>) {
    return {
      lazify: vi.fn(lazifyImpl ?? ((_ctx: any, servers: Record<string, unknown>) => servers)),
      releaseScope: vi.fn().mockResolvedValue(undefined),
      releaseProject: vi.fn().mockResolvedValue(undefined),
      releaseAll: vi.fn().mockResolvedValue(undefined),
    };
  }
  function setup(lazyMcp: ReturnType<typeof makeFakeLazy>) {
    const queries: FakeQuery[] = [];
    const queryFn = vi.fn((_args: any) => { const q = makeFakeQuery([], { hang: true }); queries.push(q); return q; });
    const fakeSai = { type: 'sdk', name: 'sai', instance: {} } as any;
    const backend = new SdkBackend({
      queryFn: queryFn as any, emit: vi.fn(), resolveClaudePath: () => '/claude',
      buildChatMcpServer: () => fakeSai, lazyMcp,
    });
    return { backend, queryFn, queries, fakeSai };
  }

  it('lazifies user servers in created sessions', () => {
    const lazyMcp = makeFakeLazy(() => ({ x: { type: 'sdk', name: 'x', instance: {} } }));
    const { backend, queryFn, fakeSai } = setup(lazyMcp);
    backend.getLiveQuery('/p', 's1', { create: true });
    expect(lazyMcp.lazify).toHaveBeenCalledTimes(1);
    const ctx = lazyMcp.lazify.mock.calls[0][0];
    expect(ctx).toMatchObject({ scopeKey: '/p s1', projectPath: '/p', scope: 's1', cwd: '/p', enabled: true });
    expect(ctx.alwaysRunning).toBeInstanceOf(Set);
    const opts = queryFn.mock.calls[0][0].options;
    expect(opts.mcpServers.x.type).toBe('sdk');
    expect(opts.mcpServers.sai).toBe(fakeSai);
    backend.destroy();
  });

  it('gives lazify the session spawn env (scope-tagged) and an untagged probe env', () => {
    const lazyMcp = makeFakeLazy();
    const { backend, queryFn } = setup(lazyMcp);
    backend.getLiveQuery('/p', 's1', { create: true });
    const ctx = lazyMcp.lazify.mock.calls[0][0];
    const sessionEnv = queryFn.mock.calls[0][0].options.env;
    expect(ctx.baseEnv).toEqual(sessionEnv);
    expect(ctx.baseEnv.PATH).toBe('/enriched/bin');
    expect(ctx.baseEnv.NODE_OPTIONS).toBe('--max-old-space-size=1024');
    expect(parseScopeTag(ctx.baseEnv.SAI_LOAD_SCOPE)).toMatchObject({ provider: 'claude', projectPath: '/p', scope: 's1' });
    expect(ctx.probeEnv.PATH).toBe('/enriched/bin');
    expect(ctx.probeEnv.SAI_LOAD_SCOPE).toBeUndefined();
    backend.destroy();
  });

  it('passes mcpAlwaysRunning and the default chat scope to lazify', () => {
    mockReadSaiSetting.mockImplementation((k: string) => (k === 'mcpAlwaysRunning' ? ['keep'] : undefined));
    try {
      const lazyMcp = makeFakeLazy();
      const { backend } = setup(lazyMcp);
      backend.getLiveQuery('/p', undefined, { create: true });
      const ctx = lazyMcp.lazify.mock.calls[0][0];
      expect(ctx.scopeKey).toBe('/p chat');
      expect(ctx.scope).toBe('chat');
      expect([...ctx.alwaysRunning]).toEqual(['keep']);
      backend.destroy();
    } finally {
      mockReadSaiSetting.mockReset();
      mockReadSaiSetting.mockReturnValue(undefined);
    }
  });

  it('releases on suspendScope and setSessionId, not on respawn', () => {
    const lazyMcp = makeFakeLazy();
    const { backend } = setup(lazyMcp);
    backend.getLiveQuery('/p', 's1', { create: true });
    (backend as any).sessions.get('/p s1').sessionId = 'sess-a';
    backend.markMcpStale('/p', 's1', { restart: true });
    expect(lazyMcp.lazify).toHaveBeenCalledTimes(2); // respawned
    expect(lazyMcp.releaseScope).toHaveBeenCalledTimes(0);

    backend.suspendScope('/p', 's1');
    expect(lazyMcp.releaseScope).toHaveBeenCalledTimes(1);
    expect(lazyMcp.releaseScope).toHaveBeenLastCalledWith('/p s1');

    backend.getLiveQuery('/p', 's2', { create: true });
    (backend as any).sessions.get('/p s2').sessionId = 'sess-b';
    backend.setSessionId('/p', 'sess-b', 's2'); // same chat re-selected
    expect(lazyMcp.releaseScope).toHaveBeenCalledTimes(1);
    backend.setSessionId('/p', 'other', 's2');
    expect(lazyMcp.releaseScope).toHaveBeenCalledTimes(2);
    expect(lazyMcp.releaseScope).toHaveBeenLastCalledWith('/p s2');
    backend.destroy();
  });

  it('releases the whole project on suspendWorkspace', () => {
    const lazyMcp = makeFakeLazy();
    const { backend } = setup(lazyMcp);
    backend.getLiveQuery('/p', 's1', { create: true });
    backend.getLiveQuery('/q', 's1', { create: true });
    backend.suspendWorkspace('/p');
    expect(lazyMcp.releaseProject).toHaveBeenCalledTimes(1);
    expect(lazyMcp.releaseProject).toHaveBeenCalledWith('/p');
    expect(lazyMcp.releaseScope).not.toHaveBeenCalled();
    backend.destroy();
  });

  it('suspendWorkspace releases a scope whose runtime already died', () => {
    const lazyMcp = makeFakeLazy();
    const { backend } = setup(lazyMcp);
    backend.getLiveQuery('/p', 's1', { create: true });
    // Drain death: the session is dropped from the map, the registry still holds its proxies.
    (backend as any).sessions.delete('/p s1');
    backend.suspendWorkspace('/p');
    expect(lazyMcp.releaseProject).toHaveBeenCalledWith('/p');
    backend.destroy();
  });

  it('a throwing lazify falls back to the unwrapped servers', () => {
    const lazyMcp = makeFakeLazy(() => { throw new Error('bug'); });
    const { backend, queryFn, fakeSai } = setup(lazyMcp);
    expect(backend.getLiveQuery('/p', 's1', { create: true })).toBeTruthy();
    expect(queryFn.mock.calls[0][0].options.mcpServers.sai).toBe(fakeSai);
    backend.destroy();
  });

  it('releaseAll on destroy', () => {
    const lazyMcp = makeFakeLazy();
    const { backend } = setup(lazyMcp);
    backend.getLiveQuery('/p', 's1', { create: true });
    backend.destroy();
    expect(lazyMcp.releaseAll).toHaveBeenCalledTimes(1);
  });

  it('a rejected release never throws out of the teardown path', async () => {
    const lazyMcp = makeFakeLazy();
    lazyMcp.releaseScope.mockRejectedValue(new Error('boom'));
    lazyMcp.releaseAll.mockRejectedValue(new Error('boom'));
    const { backend } = setup(lazyMcp);
    backend.getLiveQuery('/p', 's1', { create: true });
    expect(() => backend.suspendScope('/p', 's1')).not.toThrow();
    expect(() => backend.destroy()).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
  });
});

