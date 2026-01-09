#!/usr/bin/env node
/**
 * Gemini MCP Server - stdio transport
 * Wraps Gemini CLI for local execution via MCP protocol
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const args = process.argv.slice(2);
const workdirIdx = args.indexOf('--workdir');
const WORKDIR = workdirIdx !== -1 && args[workdirIdx + 1]
  ? path.resolve(args[workdirIdx + 1])
  : path.join(process.env.HOME || '', 'gemini-work');

const GEMINI_PATH = process.env.GEMINI_PATH || '/opt/homebrew/bin/gemini';
const DEFAULT_TIMEOUT = 300; // seconds

fs.mkdirSync(WORKDIR, { recursive: true });

const TOOLS = {
  gemini_run: {
    description: 'Run a prompt through Gemini CLI and return output.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Prompt to send to Gemini' },
        model: { type: 'string', description: 'Model name (optional)' },
        output_format: { type: 'string', description: 'Gemini output format (text|json|stream-json)', enum: ['text', 'json', 'stream-json'] },
        timeout: { type: 'number', description: 'Timeout in seconds (default: 300)' }
      },
      required: ['prompt']
    }
  },
  gemini_resume: {
    description: 'Resume the last Gemini session with follow-up input.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Follow-up message' },
        session: { type: 'string', description: 'Session id or "latest" (default: latest)' },
        model: { type: 'string', description: 'Model name (optional)' },
        output_format: { type: 'string', description: 'Gemini output format (text|json|stream-json)', enum: ['text', 'json', 'stream-json'] },
        timeout: { type: 'number', description: 'Timeout in seconds (default: 300)' }
      },
      required: ['prompt']
    }
  },
  fs_read: {
    description: 'Read a file from the work directory',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path within workdir' }
      },
      required: ['path']
    }
  },
  fs_write: {
    description: 'Write a file to the work directory',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path within workdir' },
        content: { type: 'string', description: 'File content' }
      },
      required: ['path', 'content']
    }
  },
  fs_list: {
    description: 'List files in the work directory',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path (default: .)' }
      }
    }
  }
};

function trimOutput(str, limit = 50000) {
  if (!str) return '';
  return str.length > limit ? `...[truncated]...\n${str.slice(-limit)}` : str;
}

function ensureInWorkdir(targetPath) {
  const resolved = path.resolve(WORKDIR, targetPath || '.');
  const safeRoot = WORKDIR.endsWith(path.sep) ? WORKDIR : WORKDIR + path.sep;
  if (!(resolved === WORKDIR || resolved.startsWith(safeRoot))) {
    throw new Error('Path outside workdir');
  }
  return resolved;
}

function runGemini({ prompt, model, output_format, timeout, resume }) {
  return new Promise((resolve) => {
    const cliArgs = [];

    if (resume) {
      cliArgs.push('--resume', resume === true ? 'latest' : resume);
    }

    // Headless mode with auto approvals to prevent interactive stalls
    cliArgs.push('--yolo');

    if (model) cliArgs.push('-m', model);
    if (output_format) cliArgs.push('--output-format', output_format);
    else cliArgs.push('--output-format', 'text');

    if (prompt) {
      cliArgs.push('-p', prompt);
    }

    const proc = spawn(GEMINI_PATH, cliArgs, {
      cwd: WORKDIR,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timeoutMs = ((timeout && Number.isFinite(timeout)) ? timeout : DEFAULT_TIMEOUT) * 1000;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, timeoutMs);

    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        stdout: trimOutput(stdout),
        stderr: trimOutput(stderr, 5000),
        timedOut
      });
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout: '', stderr: err.message, timedOut });
    });
  });
}

async function handleToolCall(name, args) {
  switch (name) {
    case 'gemini_run': {
      const result = await runGemini({
        prompt: args.prompt,
        model: args.model,
        output_format: args.output_format,
        timeout: args.timeout
      });
      const text = `${result.timedOut ? `Timed out after ${args.timeout || DEFAULT_TIMEOUT}s.\n` : ''}${result.stdout || result.stderr || '(no output)'}`;
      return { content: [{ type: 'text', text }] };
    }

    case 'gemini_resume': {
      const result = await runGemini({
        prompt: args.prompt,
        model: args.model,
        output_format: args.output_format,
        timeout: args.timeout,
        resume: args.session || 'latest'
      });
      const text = `${result.timedOut ? `Timed out after ${args.timeout || DEFAULT_TIMEOUT}s.\n` : ''}${result.stdout || result.stderr || '(no output)'}`;
      return { content: [{ type: 'text', text }] };
    }

    case 'fs_read': {
      try {
        const fullPath = ensureInWorkdir(args.path);
        const content = fs.readFileSync(fullPath, 'utf-8');
        return { content: [{ type: 'text', text: content.slice(0, 256000) }] };
      } catch (e) {
        return { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true };
      }
    }

    case 'fs_write': {
      try {
        const fullPath = ensureInWorkdir(args.path);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, args.content);
        return { content: [{ type: 'text', text: 'Written: ' + args.path }] };
      } catch (e) {
        return { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true };
      }
    }

    case 'fs_list': {
      try {
        const targetPath = ensureInWorkdir(args.path || '.');
        const entries = fs.readdirSync(targetPath, { withFileTypes: true });
        const list = entries.map((e) => `${e.isDirectory() ? '[D]' : '[F]'} ${e.name}`).join('\n');
        return { content: [{ type: 'text', text: list || '(empty)' }] };
      } catch (e) {
        return { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true };
      }
    }

    default:
      return { content: [{ type: 'text', text: 'Unknown tool: ' + name }], isError: true };
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handleMessage(msg) {
  const { id, method, params } = msg;

  switch (method) {
    case 'initialize':
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'gemini-mcp', version: '1.0.0' }
        }
      });
      break;

    case 'notifications/initialized':
      break;

    case 'tools/list':
      send({
        jsonrpc: '2.0',
        id,
        result: {
          tools: Object.entries(TOOLS).map(([name, def]) => ({
            name,
            description: def.description,
            inputSchema: def.inputSchema
          }))
        }
      });
      break;

    case 'tools/call':
      try {
        const result = await handleToolCall(params.name, params.arguments || {});
        send({ jsonrpc: '2.0', id, result });
      } catch (e) {
        send({ jsonrpc: '2.0', id, error: { code: -32000, message: e.message } });
      }
      break;

    default:
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  try {
    const msg = JSON.parse(line);
    await handleMessage(msg);
  } catch (e) {
    // ignore malformed JSON
  }
});

process.stderr.write(`gemini-mcp started (workdir: ${WORKDIR})\n`);
