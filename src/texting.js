// Lets every Claude session on this laptop text you: adds the tools in mcp.js to Claude Code, for all projects.
// The same as running: claude mcp add --scope user agent-deck -- node <mcp.js>
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config, saveConfig, audit, cleanEnv } from './store.js';

export const SERVER = 'agent-deck'; // the name Claude Code shows in /mcp; mcp.js uses the same
const MCP = fileURLToPath(new URL('./mcp.js', import.meta.url));

function claude(args) {
  const env = { ...cleanEnv(), ...(process.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } : {}) };
  return new Promise((resolve) => {
    let out = '';
    let c;
    try { c = spawn('claude', args, { windowsHide: true, env }); } catch { return resolve({ status: -1, out: '' }); }
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('error', () => resolve({ status: -1, out }));
    c.on('close', (status) => resolve({ status, out }));
  });
}

export const texting = () => ({ on: config().texting?.on === true });

export async function connectClaude(on) {
  await claude(['mcp', 'remove', '--scope', 'user', SERVER]); // first, so an install that moved is picked up
  if (on) {
    const r = await claude(['mcp', 'add', '--scope', 'user', SERVER, '--', process.execPath, MCP]);
    if (r.status !== 0) {
      throw new Error(r.status === -1 ? "Claude Code's command line isn't installed on this laptop. Install it, then turn this on again."
        : `Claude Code refused: ${r.out.trim().split('\n').pop() || r.status}`);
    }
  }
  saveConfig({ texting: { on } });
  audit(on ? 'Claude can text you' : 'Claude can no longer text you');
  return texting();
}
