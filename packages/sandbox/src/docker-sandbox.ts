import { spawn, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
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

export interface CommandRunnerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export type HostCommandRunner = (
  cmd: string,
  args: string[],
  options?: { timeoutMs?: number; input?: string },
) => Promise<CommandRunnerResult>;

export const defaultHostCommandRunner: HostCommandRunner = (
  cmd,
  args,
  options,
) =>
  new Promise((resolve) => {
    const started = Date.now();
    const spawnOpts: SpawnOptionsWithoutStdio = { stdio: 'pipe' };
    const child = spawn(cmd, args, spawnOpts);
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let settled = false;

    const timer =
      options?.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, options.timeoutMs)
        : undefined;

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    if (options?.input !== undefined) {
      child.stdin.write(options.input);
    }
    child.stdin.end();

    const finish = (exitCode: number, extraStderr?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: extraStderr ? (stderr ? `${stderr}\n${extraStderr}` : extraStderr) : stderr,
        timedOut,
        durationMs: Date.now() - started,
      });
    };

    child.on('error', (err) => {
      finish(127, err.message);
    });
    child.on('close', (code) => {
      finish(code ?? (timedOut ? 124 : 1));
    });
  });

export async function isDockerAvailable(
  runner: HostCommandRunner = defaultHostCommandRunner,
): Promise<boolean> {
  const res = await runner('docker', ['info', '--format', '{{.ServerVersion}}'], {
    timeoutMs: 5_000,
  });
  return res.exitCode === 0;
}

export class DockerSandbox implements SandboxProvider {
  readonly kind = 'docker' as const;
  readonly workdir: string;

  private readonly image: string;
  private readonly defaultTimeoutMs: number;
  private readonly network: 'none' | 'bridge';
  private readonly runner: HostCommandRunner;
  private repo: string;
  private containerId: string | null = null;

  constructor(
    config: SandboxConfig,
    runner: HostCommandRunner = defaultHostCommandRunner,
  ) {
    this.repo = config.repo;
    this.image = config.image ?? 'node:22-slim';
    this.workdir = config.workdir ?? '/workspace';
    this.defaultTimeoutMs = config.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.network = config.network ?? 'none';
    this.runner = runner;
  }

  private assertStarted(): string {
    if (!this.containerId) {
      throw new Error('DockerSandbox has not been started. Call start() first.');
    }
    return this.containerId;
  }

  private resolveContainerPath(filePath: string): string {
    const normalized = path.posix.normalize(
      path.posix.isAbsolute(filePath)
        ? filePath
        : path.posix.join(this.workdir, filePath),
    );
    const root = path.posix.normalize(this.workdir);
    if (normalized !== root && !normalized.startsWith(`${root}/`)) {
      throw new Error(`Path escapes sandbox workdir: ${filePath}`);
    }
    return normalized;
  }

  async start(override?: Partial<SandboxConfig>): Promise<void> {
    if (this.containerId) {
      return;
    }
    if (override?.repo) {
      this.repo = override.repo;
    }

    // Start an isolated container with NO host bind-mounts.
    const createArgs = [
      'run',
      '-d',
      '--rm',
      '--network',
      override?.network ?? this.network,
      '--security-opt',
      'no-new-privileges',
      '-w',
      this.workdir,
      override?.image ?? this.image,
      'sleep',
      'infinity',
    ];

    const created = await this.runner('docker', createArgs, {
      timeoutMs: this.defaultTimeoutMs,
    });
    if (created.exitCode !== 0) {
      throw new Error(
        `Failed to start Docker container: ${created.stderr || created.stdout}`,
      );
    }

    const containerId = created.stdout.trim();
    if (!containerId) {
      throw new Error('Docker returned an empty container ID.');
    }
    this.containerId = containerId;

    // Ensure workspace exists inside the container.
    await this.exec(`mkdir -p ${shellQuote(this.workdir)}`);

    // Copy or clone the target repository into the container (no host volume mounts).
    if (isGitUrl(this.repo)) {
      const tempCloneDir = await mkdtemp(path.join(tmpdir(), 'ai-docker-clone-'));
      try {
        const cloneRes = await this.runner(
          'git',
          ['clone', '--depth', '1', this.repo, tempCloneDir],
          { timeoutMs: this.defaultTimeoutMs },
        );
        if (cloneRes.exitCode !== 0) {
          throw new Error(
            `Failed to clone repo ${this.repo}: ${cloneRes.stderr || cloneRes.stdout}`,
          );
        }
        await this.copyDirIntoContainer(tempCloneDir, containerId);
      } finally {
        await rm(tempCloneDir, { recursive: true, force: true });
      }
    } else {
      const resolvedLocal = path.resolve(this.repo);
      await this.copyDirIntoContainer(resolvedLocal, containerId);
    }
  }

  private async copyDirIntoContainer(
    sourceDir: string,
    containerId: string,
  ): Promise<void> {
    const cpRes = await this.runner(
      'docker',
      ['cp', `${sourceDir}/.`, `${containerId}:${this.workdir}`],
      { timeoutMs: this.defaultTimeoutMs },
    );
    if (cpRes.exitCode !== 0) {
      throw new Error(
        `Failed to copy repo into container: ${cpRes.stderr || cpRes.stdout}`,
      );
    }
  }

  async exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    const containerId = this.assertStarted();
    const cwd = options?.cwd
      ? this.resolveContainerPath(options.cwd)
      : this.workdir;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;

    const args = ['exec', '-w', cwd];
    if (options?.env) {
      for (const [key, value] of Object.entries(options.env)) {
        args.push('-e', `${key}=${value}`);
      }
    }
    args.push(containerId, 'sh', '-lc', command);

    return this.runner('docker', args, { timeoutMs });
  }

  async readFile(filePath: string): Promise<string> {
    const containerPath = this.resolveContainerPath(filePath);
    const res = await this.exec(`cat -- ${shellQuote(containerPath)}`);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to read file "${filePath}" in container: ${res.stderr || `exit ${res.exitCode}`}`,
      );
    }
    return res.stdout;
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    const containerId = this.assertStarted();
    const containerPath = this.resolveContainerPath(filePath);
    const dir = path.posix.dirname(containerPath);
    const mkdirRes = await this.exec(`mkdir -p -- ${shellQuote(dir)}`);
    if (mkdirRes.exitCode !== 0) {
      throw new Error(
        `Failed to create directory "${dir}" in container: ${mkdirRes.stderr}`,
      );
    }

    const writeRes = await this.runner(
      'docker',
      ['exec', '-i', containerId, 'sh', '-lc', `cat > ${shellQuote(containerPath)}`],
      { timeoutMs: this.defaultTimeoutMs, input: content },
    );
    if (writeRes.exitCode !== 0) {
      throw new Error(
        `Failed to write file "${filePath}" in container: ${writeRes.stderr}`,
      );
    }
  }

  async destroy(): Promise<void> {
    if (!this.containerId) {
      return;
    }
    const id = this.containerId;
    this.containerId = null;
    await this.runner('docker', ['rm', '-f', id], { timeoutMs: 10_000 });
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
