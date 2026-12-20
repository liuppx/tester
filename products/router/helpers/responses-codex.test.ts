import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { withResponsesCodex } from './responses-codex';

test('Codex fixture stops background children before deleting its private home', {
  skip: process.platform === 'win32',
  timeout: 15_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tester-router-codex-lifecycle-'));
  const executable = join(directory, 'codex.mjs');
  const receipt = join(directory, 'child.json');
  const previous = process.env.ROUTER_RESPONSES_CODEX_BIN;
  let childPID: number | undefined;
  try {
    await writeFile(executable, `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const home = process.env.CODEX_HOME;
const code = \`
  const fs = require('node:fs');
  const path = require('node:path');
  const home = process.env.CODEX_HOME;
  setInterval(() => {
    try {
      const directory = path.join(home, '.tmp', 'plugins-clone', '.git');
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, 'download'), 'in progress');
    } catch {}
  }, 2);
\`;
const child = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
child.unref();
writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ pid: child.pid, home }));
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fixture-thread' }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'fixture reply' } }));
`, { mode: 0o700 });
    process.env.ROUTER_RESPONSES_CODEX_BIN = executable;
    let home = '';
    await withResponsesCodex({
      routerURL: 'http://127.0.0.1:1', key: 'sk-test-only', model: 'fixture-model',
    }, false, async (client) => {
      assert.deepEqual(await client.send('fixture prompt'), {
        threadID: 'fixture-thread', output: 'fixture reply',
      });
      const launched = JSON.parse(await readFile(receipt, 'utf8')) as { pid: number; home: string };
      childPID = launched.pid;
      home = launched.home;
    });
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        process.kill(childPID!, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        childPID = undefined;
        break;
      }
      await setTimeout(50);
    }
    assert.equal(childPID, undefined, 'Codex background child remained alive');
    await assert.rejects(stat(home), { code: 'ENOENT' });
  } finally {
    if (previous === undefined) delete process.env.ROUTER_RESPONSES_CODEX_BIN;
    else process.env.ROUTER_RESPONSES_CODEX_BIN = previous;
    const launched = await readFile(receipt, 'utf8').then(
      (value) => JSON.parse(value) as { pid: number; home: string },
      () => undefined,
    );
    // A failed send can prevent the callback from reading the child receipt.
    childPID ??= launched?.pid;
    if (childPID) {
      try { process.kill(childPID, 'SIGKILL'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    if (launched) {
      await rm(launched.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
