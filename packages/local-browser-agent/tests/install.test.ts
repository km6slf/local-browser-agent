import { describe, expect, it } from 'vitest';
import { applyInstall, applyUninstall, serverEntry } from '../src/install/opencode.js';

const server = serverEntry('C:\\x\\dist\\cli.js');
const agent = { mode: 'primary', system: 'browse' };

describe('install into OpenCode config', () => {
  it('adds the server outside Code Mode and the agent, by path, and a second run changes nothing', () => {
    expect(server).toEqual({ type: 'local', command: ['node', 'C:/x/dist/cli.js', 'mcp'], codemode: false });
    const first = applyInstall({ model: 'strata/strata' }, server, agent);
    expect(first.changes).toEqual(['added the "nanobrowser" MCP server', 'added the "browser" agent']);
    expect(first.addedAgent).toBe(true);
    expect(first.config).toEqual({
      model: 'strata/strata',
      mcp: { servers: { nanobrowser: server } },
      agents: { browser: agent },
    });
    const again = applyInstall(first.config, server, agent);
    expect(again.changes).toEqual([]);
    expect(again.config).toBe(first.config);
  });

  it('replaces an npx entry, keeps the user’s own settings on it, and keeps an agent the user changed', () => {
    const config = {
      mcp: { servers: { nanobrowser: { command: ['npx', '-y', 'local-browser-agent', 'mcp'], enabled: false } } },
      agents: { browser: { system: 'mine' } },
    };
    const r = applyInstall(config, server, agent);
    expect(r.changes).toEqual(['updated the "nanobrowser" MCP server']);
    expect(r.addedAgent).toBe(false);
    expect(r.config).toMatchObject({
      mcp: { servers: { nanobrowser: { ...server, enabled: false } } },
      agents: { browser: { system: 'mine' } },
    });
    expect(config.mcp.servers.nanobrowser.command[0]).toBe('npx'); // the input is not changed
  });

  it('writes into the older layout when the config uses it', () => {
    const old = { mcp: { other: { command: ['x'] } }, agent: {} };
    const r = applyInstall(old, server, agent);
    expect(r.config).toEqual({ mcp: { other: { command: ['x'] }, nanobrowser: server }, agent: { browser: agent } });
  });

  it('uninstall removes the server, and the agent only when install added it', () => {
    const installed = applyInstall({}, server, agent).config;
    expect(applyUninstall(installed, false)).toEqual({
      config: { mcp: { servers: {} }, agents: { browser: agent } },
      changes: ['removed the "nanobrowser" MCP server'],
    });
    expect(applyUninstall(installed, true).config).toEqual({ mcp: { servers: {} }, agents: {} });
    expect(applyUninstall({ model: 'x' }, true).changes).toEqual([]);
  });
});
