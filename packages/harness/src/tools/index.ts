import type { SandboxProvider } from '@ai/sandbox';
import type { ToolName } from '../events.js';
import type { ToolDefinitionSpec } from '../llm.js';
import { editFileTool } from './edit-file.js';
import { grepSearchTool } from './grep-search.js';
import { listFilesTool } from './list-files.js';
import { readFileTool } from './read-file.js';
import { runCommandTool } from './run-command.js';

export {
  ListFilesInputSchema,
  ListFilesOutputSchema,
  listFilesTool,
  type ListFilesInput,
  type ListFilesOutput,
} from './list-files.js';
export {
  ReadFileInputSchema,
  ReadFileOutputSchema,
  readFileTool,
  type ReadFileInput,
  type ReadFileOutput,
} from './read-file.js';
export {
  GrepSearchInputSchema,
  GrepSearchOutputSchema,
  grepSearchTool,
  type GrepSearchInput,
  type GrepSearchOutput,
} from './grep-search.js';
export {
  EditFileInputSchema,
  EditFileOutputSchema,
  editFileTool,
  type EditFileInput,
  type EditFileOutput,
} from './edit-file.js';
export {
  RunCommandInputSchema,
  RunCommandOutputSchema,
  TRUNCATE_HEAD_LINES,
  TRUNCATE_TAIL_LINES,
  runCommandTool,
  truncateOutput,
  type RunCommandInput,
  type RunCommandOutput,
} from './run-command.js';
export {
  FinishTaskInputSchema,
  FinishTaskOutputSchema,
  validateFinishTaskInput,
  type FinishTaskInput,
  type FinishTaskOutput,
} from './finish-task.js';

export interface ToolExecutionResult {
  ok: boolean;
  output: string;
  truncated?: boolean;
  error?: string;
}

export const TOOL_DEFINITIONS: ToolDefinitionSpec[] = [
  {
    name: 'list_files',
    description: 'List files in the sandbox repository.',
    parameters: {
      type: 'object',
      properties: {
        directory: { type: 'string', description: 'Relative directory path (default ".")' },
        maxDepth: { type: 'number', description: 'Max traversal depth (1-10, default 4)' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a file with optional 1-indexed line range.',
    parameters: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Relative file path' },
        startLine: { type: 'number', description: 'First line to read (1-indexed)' },
        endLine: { type: 'number', description: 'Last line to read (1-indexed, inclusive)' },
      },
    },
  },
  {
    name: 'grep_search',
    description: 'Search for a literal string across files in the sandbox.',
    parameters: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Literal text to search for' },
        directory: { type: 'string', description: 'Relative directory to search (default ".")' },
        caseSensitive: { type: 'boolean', description: 'Whether search is case-sensitive (default true)' },
        maxMatches: { type: 'number', description: 'Maximum matches to return (default 50)' },
      },
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact unique search block in a file with replacement text.',
    parameters: {
      type: 'object',
      required: ['path', 'search', 'replace'],
      properties: {
        path: { type: 'string', description: 'Relative file path' },
        search: { type: 'string', description: 'Exact unique existing text to replace' },
        replace: { type: 'string', description: 'Replacement text' },
      },
    },
  },
  {
    name: 'run_command',
    description: 'Execute a shell command inside the sandbox (output truncated to first 50 and last 100 lines).',
    parameters: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
        cwd: { type: 'string', description: 'Optional relative working directory' },
        timeoutMs: { type: 'number', description: 'Command timeout in ms (max 60000)' },
      },
    },
  },
  {
    name: 'finish_task',
    description: 'Declare the task finished. Rejected unless the latest verification command exited with code 0.',
    parameters: {
      type: 'object',
      required: ['summary'],
      properties: {
        summary: { type: 'string', description: 'Concise summary of what was accomplished' },
      },
    },
  },
];

export async function dispatchSandboxTool(
  sandbox: SandboxProvider,
  name: Exclude<ToolName, 'finish_task'>,
  args: unknown,
): Promise<ToolExecutionResult> {
  switch (name) {
    case 'list_files': {
      const res = await listFilesTool(sandbox, args);
      return { ok: res.ok, output: res.output, error: res.error };
    }
    case 'read_file': {
      const res = await readFileTool(sandbox, args);
      return { ok: res.ok, output: res.output, error: res.error };
    }
    case 'grep_search': {
      const res = await grepSearchTool(sandbox, args);
      return { ok: res.ok, output: res.output, error: res.error };
    }
    case 'edit_file': {
      const res = await editFileTool(sandbox, args);
      return { ok: res.ok, output: res.output, error: res.error };
    }
    case 'run_command': {
      const res = await runCommandTool(sandbox, args);
      return {
        ok: res.ok,
        output: res.output,
        truncated: res.truncated,
        error: res.error,
      };
    }
  }
}
