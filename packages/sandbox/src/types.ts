export const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;

export interface ExecOptions {
  timeoutMs?: number;
  cwd?: string;
  env?: Record<string, string>;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface SandboxConfig {
  repo: string;
  image?: string;
  workdir?: string;
  commandTimeoutMs?: number;
  network?: 'none' | 'bridge';
}

export interface SandboxProvider {
  readonly kind: 'docker' | 'local' | 'e2b';
  readonly workdir: string;
  start(config?: Partial<SandboxConfig>): Promise<void>;
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;
  readFile(filePath: string): Promise<string>;
  writeFile(filePath: string, content: string): Promise<void>;
  destroy(): Promise<void>;
}

export function isGitUrl(repo: string): boolean {
  return /^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/.test(repo);
}
