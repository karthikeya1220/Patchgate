import path from 'node:path';
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  isGitUrl,
  type ExecOptions,
  type ExecResult,
  type SandboxConfig,
  type SandboxProvider,
} from './types.js';

export interface E2BClient {
  createSandbox(options: { templateId: string; apiKey: string }): Promise<{ sandboxId: string }>;
  exec(
    sandboxId: string,
    command: string,
    options: { apiKey: string; cwd: string; timeoutMs: number; env?: Record<string, string> },
  ): Promise<ExecResult>;
  readFile(sandboxId: string, filePath: string, options: { apiKey: string }): Promise<string>;
  writeFile(
    sandboxId: string,
    filePath: string,
    content: string,
    options: { apiKey: string },
  ): Promise<void>;
  killSandbox(sandboxId: string, options: { apiKey: string }): Promise<void>;
}

export interface E2BSandboxOptions extends SandboxConfig {
  apiKey?: string;
  templateId?: string;
  apiBaseUrl?: string;
  client?: E2BClient;
}

export function isE2BAvailable(apiKey: string | undefined = process.env['E2B_API_KEY']): boolean {
  return typeof apiKey === 'string' && apiKey.trim().length > 0;
}

export function createFetchE2BClient(
  apiBaseUrl = 'https://api.e2b.dev',
  fetchImpl: typeof fetch = fetch,
): E2BClient {
  const base = apiBaseUrl.replace(/\/+$/, '');

  return {
    async createSandbox({ templateId, apiKey }) {
      const res = await fetchImpl(`${base}/sandboxes`, {
        method: 'POST',
        headers: {
          'X-API-Key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ templateID: templateId }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`E2B createSandbox failed (${res.status}): ${text}`);
      }
      const data = (await res.json()) as { sandboxID?: string; sandboxId?: string };
      const sandboxId = data.sandboxID ?? data.sandboxId;
      if (!sandboxId) {
        throw new Error('E2B API returned no sandboxID.');
      }
      return { sandboxId };
    },

    async exec(sandboxId, command, options) {
      const started = Date.now();
      const controller = new AbortController();
      const timer =
        options.timeoutMs > 0
          ? setTimeout(() => controller.abort(), options.timeoutMs)
          : undefined;
      try {
        const res = await fetchImpl(`${base}/sandboxes/${sandboxId}/commands`, {
          method: 'POST',
          headers: {
            'X-API-Key': options.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            cmd: command,
            cwd: options.cwd,
            env: options.env,
            timeout: Math.ceil(options.timeoutMs / 1000),
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          const text = await res.text();
          return {
            exitCode: res.status === 408 ? 124 : 1,
            stdout: '',
            stderr: `E2B exec failed (${res.status}): ${text}`,
            timedOut: res.status === 408,
            durationMs: Date.now() - started,
          };
        }
        const data = (await res.json()) as {
          exitCode?: number;
          stdout?: string;
          stderr?: string;
        };
        return {
          exitCode: data.exitCode ?? 0,
          stdout: data.stdout ?? '',
          stderr: data.stderr ?? '',
          timedOut: false,
          durationMs: Date.now() - started,
        };
      } catch (err) {
        const timedOut =
          err instanceof Error && err.name === 'AbortError';
        return {
          exitCode: timedOut ? 124 : 1,
          stdout: '',
          stderr: timedOut
            ? `Command timed out after ${options.timeoutMs}ms`
            : err instanceof Error
              ? err.message
              : String(err),
          timedOut,
          durationMs: Date.now() - started,
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },

    async readFile(sandboxId, filePath, options) {
      const url = `${base}/sandboxes/${sandboxId}/files?path=${encodeURIComponent(filePath)}`;
      const res = await fetchImpl(url, {
        headers: { 'X-API-Key': options.apiKey },
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`E2B readFile failed (${res.status}): ${text}`);
      }
      return res.text();
    },

    async writeFile(sandboxId, filePath, content, options) {
      const url = `${base}/sandboxes/${sandboxId}/files?path=${encodeURIComponent(filePath)}`;
      const res = await fetchImpl(url, {
        method: 'PUT',
        headers: {
          'X-API-Key': options.apiKey,
          'Content-Type': 'text/plain; charset=utf-8',
        },
        body: content,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`E2B writeFile failed (${res.status}): ${text}`);
      }
    },

    async killSandbox(sandboxId, options) {
      await fetchImpl(`${base}/sandboxes/${sandboxId}`, {
        method: 'DELETE',
        headers: { 'X-API-Key': options.apiKey },
      });
    },
  };
}

export class E2BSandbox implements SandboxProvider {
  readonly kind = 'e2b' as const;
  readonly workdir: string;

  private readonly apiKey: string;
  private readonly templateId: string;
  private readonly defaultTimeoutMs: number;
  private readonly client: E2BClient;
  private repo: string;
  private sandboxId: string | null = null;

  constructor(options: E2BSandboxOptions) {
    const apiKey = options.apiKey ?? process.env['E2B_API_KEY'];
    if (!apiKey) {
      throw new Error('Missing E2B_API_KEY environment variable required for E2BSandbox.');
    }
    this.apiKey = apiKey;
    this.repo = options.repo;
    this.templateId = options.templateId ?? 'base';
    this.workdir = options.workdir ?? '/home/user/workspace';
    this.defaultTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.client = options.client ?? createFetchE2BClient(options.apiBaseUrl);
  }

  private assertStarted(): string {
    if (!this.sandboxId) {
      throw new Error('E2BSandbox has not been started. Call start() first.');
    }
    return this.sandboxId;
  }

  private resolveRemotePath(filePath: string): string {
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
    if (this.sandboxId) {
      return;
    }
    if (override?.repo) {
      this.repo = override.repo;
    }
    if (!isGitUrl(this.repo)) {
      throw new Error(
        `E2BSandbox requires a remote git URL (received "${this.repo}"). Use --sandbox local or docker for local paths.`,
      );
    }

    const { sandboxId } = await this.client.createSandbox({
      templateId: this.templateId,
      apiKey: this.apiKey,
    });
    this.sandboxId = sandboxId;

    const cloneRes = await this.client.exec(
      sandboxId,
      `mkdir -p ${shellQuote(path.posix.dirname(this.workdir))} && git clone --depth 1 ${shellQuote(this.repo)} ${shellQuote(this.workdir)}`,
      {
        apiKey: this.apiKey,
        cwd: '/',
        timeoutMs: this.defaultTimeoutMs,
      },
    );
    if (cloneRes.exitCode !== 0) {
      await this.destroy();
      throw new Error(
        `Failed to clone repo ${this.repo} in E2B sandbox: ${cloneRes.stderr || cloneRes.stdout}`,
      );
    }
  }

  async exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    const sandboxId = this.assertStarted();
    const cwd = options?.cwd
      ? this.resolveRemotePath(options.cwd)
      : this.workdir;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    return this.client.exec(sandboxId, command, {
      apiKey: this.apiKey,
      cwd,
      timeoutMs,
      env: options?.env,
    });
  }

  async readFile(filePath: string): Promise<string> {
    const sandboxId = this.assertStarted();
    const remotePath = this.resolveRemotePath(filePath);
    return this.client.readFile(sandboxId, remotePath, { apiKey: this.apiKey });
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    const sandboxId = this.assertStarted();
    const remotePath = this.resolveRemotePath(filePath);
    await this.client.writeFile(sandboxId, remotePath, content, { apiKey: this.apiKey });
  }

  async destroy(): Promise<void> {
    if (!this.sandboxId) {
      return;
    }
    const id = this.sandboxId;
    this.sandboxId = null;
    await this.client.killSandbox(id, { apiKey: this.apiKey });
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
