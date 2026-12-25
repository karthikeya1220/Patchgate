import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  isGitUrl,
  type ExecOptions,
  type ExecResult,
  type SandboxConfig,
  type SandboxProvider,
} from './types.js';

export class LocalTempSandbox implements SandboxProvider {
  readonly kind = 'local' as const;
  private _workdir = '';
  private repo: string;
  private readonly defaultTimeoutMs: number;
  private started = false;

  constructor(config: SandboxConfig) {
    this.repo = config.repo;
    this.defaultTimeoutMs = config.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  }

  get workdir(): string {
    return this._workdir;
  }

  private assertStarted(): string {
    if (!this.started || !this._workdir) {
      throw new Error('LocalTempSandbox has not been started. Call start() first.');
    }
    return this._workdir;
  }

  private resolveSafePath(filePath: string): string {
    const root = path.resolve(this.assertStarted());
    const target = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(root, filePath);

    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new Error(`Path escapes sandbox workdir: ${filePath}`);
    }
    return target;
  }

  async start(override?: Partial<SandboxConfig>): Promise<void> {
    if (this.started) {
      return;
    }
    if (override?.repo) {
      this.repo = override.repo;
    }

    const tempDir = await mkdtemp(path.join(tmpdir(), 'ai-sandbox-'));
    this._workdir = tempDir;

    try {
      if (isGitUrl(this.repo)) {
        const res = await this.runProcess(
          'git',
          ['clone', '--depth', '1', this.repo, tempDir],
          process.cwd(),
          this.defaultTimeoutMs,
        );
        if (res.exitCode !== 0) {
          throw new Error(
            `Failed to clone repo ${this.repo}: ${res.stderr || res.stdout}`,
          );
        }
      } else {
        const source = path.resolve(this.repo);
        await cp(source, tempDir, {
          recursive: true,
          filter: (src) => {
            const base = path.basename(src);
            return base !== 'node_modules' && base !== 'dist';
          },
        });
      }
      this.started = true;
    } catch (err) {
      await rm(tempDir, { recursive: true, force: true });
      this._workdir = '';
      throw err;
    }
  }

  async exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    const cwd = options?.cwd
      ? this.resolveSafePath(options.cwd)
      : this.assertStarted();
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    return this.runProcess(
      'sh',
      ['-lc', command],
      cwd,
      timeoutMs,
      options?.env,
    );
  }

  private runProcess(
    cmd: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    env?: Record<string, string>,
  ): Promise<ExecResult> {
    return new Promise((resolve) => {
      const started = Date.now();
      const child = spawn(cmd, args, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        stdio: 'pipe',
      });
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let timedOut = false;
      let settled = false;

      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              child.kill('SIGKILL');
            }, timeoutMs)
          : undefined;

      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

      const finish = (exitCode: number, extraStderr?: string) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        const stderr = Buffer.concat(stderrChunks).toString('utf8');
        resolve({
          exitCode,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: extraStderr
            ? stderr
              ? `${stderr}\n${extraStderr}`
              : extraStderr
            : stderr,
          timedOut,
          durationMs: Date.now() - started,
        });
      };

      child.on('error', (err) => finish(127, err.message));
      child.on('close', (code) => finish(code ?? (timedOut ? 124 : 1)));
    });
  }

  async readFile(filePath: string): Promise<string> {
    const resolved = this.resolveSafePath(filePath);
    return readFile(resolved, 'utf8');
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    const resolved = this.resolveSafePath(filePath);
    await mkdir(path.dirname(resolved), { recursive: true });
    await writeFile(resolved, content, 'utf8');
  }

  async destroy(): Promise<void> {
    if (!this._workdir) {
      return;
    }
    const dir = this._workdir;
    this._workdir = '';
    this.started = false;
    await rm(dir, { recursive: true, force: true });
  }
}
