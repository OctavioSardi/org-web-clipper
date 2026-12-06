import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/reset-e2e-org.sh');

function makeFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl-reset-test-'));
  const home = path.join(tmp, 'home');
  const orgDir = path.join(home, 'org');
  const backupRoot = path.join(tmp, 'backups');
  const binDir = path.join(tmp, 'bin');
  const logFile = path.join(tmp, 'emacsclient.log');

  fs.mkdirSync(orgDir, { recursive: true });
  fs.mkdirSync(path.join(orgDir, 'notes'), { recursive: true });
  fs.mkdirSync(path.join(orgDir, 'clips'), { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  fs.writeFileSync(path.join(orgDir, 'clips.org'), '* Clip\n');
  fs.writeFileSync(path.join(orgDir, 'reading.org'), '* Reading\n');
  fs.writeFileSync(path.join(orgDir, 'worldbuilding.org'), '* World\n');
  fs.writeFileSync(path.join(orgDir, 'notes', 'n1.org'), '* Note\n');
  fs.writeFileSync(path.join(orgDir, 'clips', 'c1.org'), '* Subclip\n');
  fs.writeFileSync(path.join(orgDir, 'personal.org'), '* Personal\n');

  const stub = `#!/usr/bin/env bash
echo "$*" >> "${logFile}"
if [[ "$*" == *"buffer-modified-p"* ]]; then
  echo "\${STUB_MODIFIED_BUFFERS:-}"
elif [[ "$*" == *"buffer-file-name"* ]]; then
  echo "\${STUB_MATCHING_BUFFERS:-}"
fi
`;
  const stubPath = path.join(binDir, 'emacsclient');
  fs.writeFileSync(stubPath, stub, { mode: 0o755 });

  return {
    tmp,
    home,
    orgDir,
    backupRoot,
    binDir,
    logFile,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

function runReset(args, envOverrides = {}, binDir) {
  return spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${binDir}:${process.env.PATH}`,
      ...envOverrides,
    },
  });
}

test('refuses by default without sandbox marker or opt-in, leaving all files untouched', (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);

  const res = runReset([], {
    HOME: fx.home,
    BACKUP_ROOT: fx.backupRoot,
  }, fx.binDir);

  assert.notEqual(res.status, 0, 'should exit non-zero when unguarded');
  const combined = `${res.stdout}\n${res.stderr}`;
  for (const name of ['clips.org', 'reading.org', 'worldbuilding.org', 'notes', 'clips']) {
    assert.match(combined, new RegExp(name), `warning should mention ${name}`);
    assert.ok(fs.existsSync(path.join(fx.orgDir, name)), `${name} must remain untouched`);
  }
  assert.match(combined, /\.org-clipper-e2e-sandbox/);
  assert.match(combined, /--yes/);
  assert.match(combined, /OCL_E2E_ALLOW_ORG_RESET=1/);
  assert.equal(fs.existsSync(fx.backupRoot), false, 'backup dir must not be created');
  assert.equal(fs.existsSync(fx.logFile), false, 'emacsclient must not be called');
});

test('ORG_DIR and --org-dir override target directory, and --dry-run previews files and matching buffers without modifying anything', (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);

  const customOrg = path.join(fx.tmp, 'custom-vault');
  fs.mkdirSync(path.join(customOrg, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(customOrg, 'clips.org'), '* Custom Clip\n');
  fs.writeFileSync(path.join(customOrg, 'notes', 'a.org'), '* Custom Note\n');

  // ORG_DIR override in refusal message
  const refused = runReset([], {
    HOME: fx.home,
    ORG_DIR: customOrg,
    BACKUP_ROOT: fx.backupRoot,
  }, fx.binDir);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, new RegExp(customOrg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(refused.stderr, /clips\.org/);
  assert.match(refused.stderr, /notes/);

  // --org-dir overrides ORG_DIR, and --dry-run previews without moving or killing
  const dry = runReset(['--org-dir', customOrg, '--dry-run'], {
    HOME: fx.home,
    ORG_DIR: fx.orgDir,
    BACKUP_ROOT: fx.backupRoot,
    STUB_MATCHING_BUFFERS: 'clips.org, a.org',
  }, fx.binDir);
  assert.equal(dry.status, 0, `dry-run failed: ${dry.stderr}`);
  assert.match(dry.stdout, new RegExp(customOrg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(dry.stdout, /clips\.org/);
  assert.match(dry.stdout, /notes/);
  assert.match(dry.stdout, /clips\.org, a\.org/);
  assert.ok(fs.existsSync(path.join(customOrg, 'clips.org')));
  assert.ok(fs.existsSync(path.join(customOrg, 'notes', 'a.org')));
  assert.equal(fs.existsSync(fx.backupRoot), false);
  const log = fs.existsSync(fx.logFile) ? fs.readFileSync(fx.logFile, 'utf8') : '';
  assert.doesNotMatch(log, /kill-buffer/);
});

test('executes with .org-clipper-e2e-sandbox marker, moving only target outputs and reporting destination', (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);

  fs.writeFileSync(path.join(fx.orgDir, '.org-clipper-e2e-sandbox'), '');
  const res = runReset(['--org-dir', fx.orgDir], {
    HOME: fx.home,
    BACKUP_ROOT: fx.backupRoot,
  }, fx.binDir);

  assert.equal(res.status, 0, `expected success: ${res.stderr}`);
  const backups = fs.readdirSync(fx.backupRoot);
  assert.equal(backups.length, 1, 'should create one timestamped backup directory');
  const dest = path.join(fx.backupRoot, backups[0]);

  for (const name of ['clips.org', 'reading.org', 'worldbuilding.org', 'notes', 'clips']) {
    assert.equal(fs.existsSync(path.join(fx.orgDir, name)), false, `${name} should be moved out`);
    assert.ok(fs.existsSync(path.join(dest, name)), `${name} should be in backup dir`);
    assert.match(res.stdout, new RegExp(name), `output should report moved ${name}`);
  }
  assert.ok(fs.existsSync(path.join(fx.orgDir, 'personal.org')), 'unrelated file must remain');
  assert.ok(fs.existsSync(path.join(fx.orgDir, '.org-clipper-e2e-sandbox')), 'sandbox marker must remain');
  assert.match(res.stdout, new RegExp(dest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const log = fs.readFileSync(fx.logFile, 'utf8');
  assert.match(log, /kill-buffer/);
});

test('executes with --yes or OCL_E2E_ALLOW_ORG_RESET=1 opt-in', (t) => {
  const fx1 = makeFixture();
  const fx2 = makeFixture();
  t.after(() => {
    fx1.cleanup();
    fx2.cleanup();
  });

  const resYes = runReset(['--org-dir', fx1.orgDir, '--yes'], {
    HOME: fx1.home,
    BACKUP_ROOT: fx1.backupRoot,
  }, fx1.binDir);
  assert.equal(resYes.status, 0, `--yes failed: ${resYes.stderr}`);
  assert.equal(fs.existsSync(path.join(fx1.orgDir, 'clips.org')), false);
  assert.equal(fs.readdirSync(fx1.backupRoot).length, 1);

  const resEnv = runReset(['--org-dir', fx2.orgDir], {
    HOME: fx2.home,
    BACKUP_ROOT: fx2.backupRoot,
    OCL_E2E_ALLOW_ORG_RESET: '1',
  }, fx2.binDir);
  assert.equal(resEnv.status, 0, `env opt-in failed: ${resEnv.stderr}`);
  assert.equal(fs.existsSync(path.join(fx2.orgDir, 'clips.org')), false);
  assert.equal(fs.readdirSync(fx2.backupRoot).length, 1);
});

test('refuses to discard modified Emacs buffers unless --force is passed', (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);

  fs.writeFileSync(path.join(fx.orgDir, '.org-clipper-e2e-sandbox'), '');

  const refused = runReset(['--org-dir', fx.orgDir], {
    HOME: fx.home,
    BACKUP_ROOT: fx.backupRoot,
    STUB_MODIFIED_BUFFERS: 'clips.org, reading.org',
  }, fx.binDir);

  assert.notEqual(refused.status, 0, 'should refuse when modified buffers exist without --force');
  assert.match(refused.stderr, /clips\.org, reading\.org/);
  assert.match(refused.stderr, /--force/);
  assert.ok(fs.existsSync(path.join(fx.orgDir, 'clips.org')), 'files must not be moved on modified-buffer refusal');
  assert.equal(fs.existsSync(fx.backupRoot), false, 'backup dir must not be created');
  const logBefore = fs.readFileSync(fx.logFile, 'utf8');
  assert.doesNotMatch(logBefore, /kill-buffer/);

  const forced = runReset(['--org-dir', fx.orgDir, '--force'], {
    HOME: fx.home,
    BACKUP_ROOT: fx.backupRoot,
    STUB_MODIFIED_BUFFERS: 'clips.org, reading.org',
  }, fx.binDir);

  assert.equal(forced.status, 0, `--force should succeed: ${forced.stderr}`);
  assert.equal(fs.existsSync(path.join(fx.orgDir, 'clips.org')), false);
  const logAfter = fs.readFileSync(fx.logFile, 'utf8');
  assert.match(logAfter, /kill-buffer/);
});

test('e2e5/e2e51/e2e6/e2e7 Chromium and Firefox runners do not bypass the reset safety gate', () => {
  const runners = [
    'scripts/e2e5.mjs',
    'scripts/e2e51.mjs',
    'scripts/e2e6.mjs',
    'scripts/e2e7.mjs',
    'scripts/e2e5_firefox.py',
    'scripts/e2e51_firefox.py',
    'scripts/e2e6_firefox.py',
    'scripts/e2e7_firefox.py',
  ];
  for (const rel of runners) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /reset-e2e-org\.sh/, `${rel} should invoke reset-e2e-org.sh`);
    assert.doesNotMatch(src, /OCL_E2E_ALLOW_ORG_RESET/, `${rel} must not set OCL_E2E_ALLOW_ORG_RESET`);
    assert.doesNotMatch(src, /reset-e2e-org\.sh[^\n]*--yes/, `${rel} must not pass --yes to reset-e2e-org.sh`);
    assert.doesNotMatch(src, /reset-e2e-org\.sh[^\n]*--force/, `${rel} must not pass --force to reset-e2e-org.sh`);
  }
});
