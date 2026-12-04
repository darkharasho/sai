import { spawn, type ChildProcess } from 'node:child_process';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

const KILL_GRACE_MS = 3000;
const CLOSE_WAIT_MS = 3500;
/** After SIGKILL, how long close() keeps waiting for the group to be reaped. */
const KILL_SETTLE_MS = 500;
const GROUP_POLL_MS = 50;

/** True while any process is left in the group (signal 0 probes without signalling). */
function groupAlive(pgid: number): boolean {
  try { process.kill(-pgid, 0); return true; } catch { return false; /* ESRCH: gone; EPERM: not ours to wait on */ }
}

/** Poll until the group is empty or the deadline passes; true when it emptied. */
async function waitGroupGone(pgid: number, deadline: number): Promise<boolean> {
  for (;;) {
    if (!groupAlive(pgid)) return true;
    const left = deadline - Date.now();
    if (left <= 0) return false;
    await new Promise<void>((r) => { const t = setTimeout(r, Math.min(GROUP_POLL_MS, left)); t.unref(); });
  }
}

export interface GroupStdioOptions {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/**
 * Stdio MCP transport that runs the server in its own process group so that
 * stopping it also stops grandchildren (e.g. what `npx` spawns).
 */
export class GroupStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  /** Set by Client after initialize with the negotiated protocol version. */
  setProtocolVersion?: (version: string) => void;

  private child: ChildProcess | null = null;
  private readBuffer = new ReadBuffer();
  private exited: Promise<void> | null = null;
  private closedFired = false;
  /** The in-flight close; a second caller waits on it instead of returning early. */
  private closing: Promise<void> | null = null;

  constructor(private readonly opts: GroupStdioOptions) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(): Promise<void> {
    if (this.child) throw new Error('GroupStdioTransport already started');
    return new Promise((resolve, reject) => {
      const win = process.platform === 'win32';
      const c = spawn(this.opts.command, this.opts.args ?? [], {
        stdio: ['pipe', 'pipe', 'inherit'],
        detached: !win,
        env: this.opts.env,
        cwd: this.opts.cwd,
        shell: false,
        windowsHide: win,
      });
      this.child = c;
      this.exited = new Promise<void>((done) => {
        c.once('exit', () => done());
        c.once('error', () => done());
      });
      c.once('error', (e) => { reject(e); this.onerror?.(e); this.fireClose(); });
      c.once('spawn', () => resolve());
      c.once('close', () => this.fireClose());
      c.stdin!.on('error', (e) => this.onerror?.(e));
      c.stdout!.on('data', (chunk: Buffer) => {
        this.readBuffer.append(chunk);
        for (;;) {
          let msg: JSONRPCMessage | null;
          try { msg = this.readBuffer.readMessage(); } catch (e) { this.onerror?.(e as Error); continue; }
          if (!msg) break;
          this.onmessage?.(msg);
        }
      });
      c.stdout!.on('error', (e) => this.onerror?.(e));
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      const stdin = this.child?.stdin;
      if (!stdin || stdin.destroyed || !stdin.writable) { reject(new Error('Not connected')); return; }
      const line = serializeMessage(message);
      if (stdin.write(line)) { resolve(); return; }
      const settle = (err?: Error) => {
        stdin.off('drain', settle); stdin.off('error', settle); stdin.off('close', onClose);
        if (err) reject(err); else resolve();
      };
      const onClose = () => settle(new Error('stdin closed'));
      stdin.once('drain', settle); stdin.once('error', settle); stdin.once('close', onClose);
    });
  }

  /**
   * Stop the server and everything in its process group. Resolves only once the
   * whole group is gone (POSIX): SIGTERM, wait up to the grace period for the
   * group to empty, then SIGKILL and wait briefly more. Never throws.
   * Concurrent callers all get the same promise.
   */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    const c = this.child;
    if (!c) return Promise.resolve();
    this.child = null;
    this.readBuffer.clear();
    this.closing = this.closeChild(c);
    return this.closing;
  }

  private async closeChild(c: ChildProcess): Promise<void> {
    try {
      try { c.stdin?.end(); } catch { /* already closed */ }
      const exited = this.exited ?? Promise.resolve();
      const hasExited = c.exitCode !== null || c.signalCode !== null;
      if (!hasExited) this.killGroup(c, 'SIGTERM');
      if (process.platform === 'win32' || !c.pid) {
        // taskkill /T /F already took the tree down; just wait for the leader.
        const escalate = setTimeout(() => this.killGroup(c, 'SIGKILL'), KILL_GRACE_MS);
        escalate.unref();
        let waitTimer: NodeJS.Timeout | undefined;
        await Promise.race([
          exited,
          new Promise<void>((r) => { waitTimer = setTimeout(r, CLOSE_WAIT_MS); waitTimer.unref(); }),
        ]);
        clearTimeout(waitTimer);
        return;
      }
      const pgid = c.pid;
      const graceEnd = Date.now() + KILL_GRACE_MS;
      let graceTimer: NodeJS.Timeout | undefined;
      await Promise.race([
        exited,
        new Promise<void>((r) => { graceTimer = setTimeout(r, KILL_GRACE_MS); graceTimer.unref(); }),
      ]);
      clearTimeout(graceTimer);
      // The leader may be gone while grandchildren linger: TERM the group again
      // and wait out the rest of the grace for it to empty.
      this.killGroup(c, 'SIGTERM');
      if (await waitGroupGone(pgid, graceEnd)) return;
      this.killGroup(c, 'SIGKILL');
      await waitGroupGone(pgid, Date.now() + KILL_SETTLE_MS);
    } catch { /* never throws */ } finally {
      this.fireClose();
    }
  }

  private killGroup(c: ChildProcess, sig: NodeJS.Signals): void {
    if (!c.pid) return;
    if (process.platform === 'win32') {
      try { spawn('taskkill', ['/T', '/F', '/PID', String(c.pid)], { stdio: 'ignore', windowsHide: true }); } catch { /* ignore */ }
      return;
    }
    try { process.kill(-c.pid, sig); } catch { try { c.kill(sig); } catch { /* gone */ } }
  }

  private fireClose(): void {
    if (this.closedFired) return;
    this.closedFired = true;
    this.onclose?.();
  }
}
