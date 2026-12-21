#!/usr/bin/env node
// `tailgrain [serve|healthcheck|reset-password|check|schema]`

import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { RESET_FILE } from './auth/auth.ts';
import { generateSetupCode } from './auth/setup-code.ts';
import { writeFileAtomic } from './lib/fs.ts';
import { loadConfigOrExit, serve } from './main.ts';
import { settingsJsonSchema } from './settings/schema.ts';
import { SettingsStore } from './settings/store.ts';

async function healthcheck(): Promise<number> {
  const { host, port, basePath } = loadConfigOrExit();
  const target = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  const url = `http://${target.includes(':') ? `[${target}]` : target}:${port}${basePath}healthz`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return response.ok ? 0 : 1;
  } catch {
    return 1;
  }
}

function resetPassword(): number {
  const config = loadConfigOrExit();
  if (!config.auth || config.passwordHashFile) {
    console.error(config.auth
      ? 'The password comes from TAILGRAIN_PASSWORD_HASH_FILE; change that file instead.'
      : 'Login is disabled (TAILGRAIN_AUTH=off).');
    return 1;
  }
  const code = generateSetupCode();
  try {
    mkdirSync(config.dataDir, { recursive: true });
    writeFileAtomic(path.join(config.dataDir, RESET_FILE), `${code}\n`, 0o600);
  } catch (error) {
    console.error(`Cannot write to ${config.dataDir}: ${(error as Error).message}`);
    return 1;
  }
  console.log(`The password was reset. Open Tailgrain and enter this setup code:\n\n  ${code}\n`);
  return 0;
}

async function check(): Promise<number> {
  const config = loadConfigOrExit();
  const store = new SettingsStore({ dataDir: config.dataDir, logsDir: config.logsDir, env: config.env });
  const { SearchService } = await import('./search/service.ts');
  const search = new SearchService({ getSettings: () => store.get(), logsRoot: config.logsDir });
  let problems = 0;
  try {
    console.log(`Settings: ${store.file}\nLogs:     ${config.logsDir}`);
    for (const warning of store.warnings()) {
      problems++;
      console.log(`! ${warning.code}: ${warning.detail}`);
    }
    const { sources } = await search.sources();
    if (!sources.length) console.log('No sources.');
    for (const source of sources) {
      console.log(`\nSource "${source.name}" (${source.root}): ${source.filesTotal} file(s)`);
      for (const file of source.files) {
        const rate = file.archived && file.hitRate === 0 ? 'not sampled' : `${Math.round(file.hitRate * 100)}% matched`;
        console.log(`  ${file.file}  ${file.format}, ${rate}`);
      }
      if (source.filesTotal > source.files.length) console.log(`  ... ${source.filesTotal - source.files.length} more`);
      for (const problem of source.problems) {
        problems++;
        const where = problem.file ? ` in ${problem.file}` : '';
        console.log(`  ! ${problem.code}${where}${problem.detail ? ` (${problem.detail})` : ''}`);
      }
    }
    console.log(problems ? `\n${problems} problem(s).` : '\nNo problems.');
  } finally {
    await search.close();
  }
  return problems ? 1 : 0;
}

const command = process.argv[2] ?? 'serve';
if (command === 'serve') await serve();
else if (command === 'healthcheck') process.exitCode = await healthcheck();
else if (command === 'reset-password') process.exitCode = resetPassword();
else if (command === 'check') process.exitCode = await check();
else if (command === 'schema') console.log(JSON.stringify(settingsJsonSchema(), null, 2));
else {
  console.error('Usage: tailgrain [serve|healthcheck|reset-password|check|schema]');
  process.exitCode = 1;
}
