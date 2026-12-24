const { test } = require('node:test');
require('./helpers/console-to-stderr');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { assertSafeCommitEvidence } = require('../collector');

const script = path.resolve(__dirname, '../../scripts/artifact-index.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redmine-artifact-index-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  };
  const run = () => {
    const result = spawnSync(process.execPath, [script], {
      cwd: os.tmpdir(), encoding: 'utf8', env: { ...process.env, OUTPUT_DIR: root },
    });
    assert.equal(result.status, 0, result.stderr);
    return fs.readFileSync(path.join(root, 'artifacts/INDEX.md'), 'utf8');
  };
  return { root, write, run };
}

test('artifact index lists ready publication, summary, published paths and completed Slack messages', t => {
  const f = fixture(t);
  f.write('pairs/2026-11-04/manifest.json', {
    schemaVersion: 2, variants: { 2: { status: 'ready' }, 3: { status: 'ready' } },
  });
  f.write('pairs/2026-11-04/summary.json', { status: 'ready', reason: 'DO_NOT_INDEX_SUMMARY_BODY' });
  f.write('pairs/2026-11-04/publication.completed.json', { variant: 'summary', depth: 3 });
  f.write('pairs/2026-11-04/summary/report.published.md', 'DO_NOT_INDEX_REPORT_BODY sk-private-secret');
  f.write('pairs/2026-11-04/slack-delivery/manifest.json', { channel: 'DO_NOT_INDEX_CHANNEL' });
  f.write('pairs/2026-11-04/slack-delivery/000.completed.json', { ts: 'DO_NOT_INDEX_SLACK_BODY' });
  f.write('pairs/2026-11-04/slack-delivery/001.started.json', {});
  const index = f.run();
  assert.match(index, /depth2: ready/);
  assert.match(index, /depth3: ready/);
  assert.match(index, /summary: ready/);
  assert.match(index, /summary: published/);
  assert.match(index, /summary\/report.published.md/);
  assert.match(index, /Slack: 완료 1, 시작 1/);
  assert.doesNotMatch(index, /DO_NOT_INDEX|sk-private-secret/);
});

test('artifact index lists rejection codes and review notification without validation text', t => {
  const f = fixture(t);
  f.write('pairs/2026-11-04/manifest.json', { schemaVersion: 2, variants: {
    2: { status: 'failed', primaryIssueCode: 'FACT_VALIDATION', message: 'SECRET_MESSAGE', evidence: 'SECRET_EVIDENCE' },
    3: { status: 'ready' },
  } });
  f.write('pairs/2026-11-04/publication.completed.json', { variant: '2', status: 'rejected_published' });
  f.write('pairs/2026-11-04/review-needed.json', { codes: ['FACT_VALIDATION'], message: 'SECRET_MESSAGE' });
  f.write('pairs/2026-11-04/review-needed.notified', '');
  const index = f.run();
  assert.match(index, /depth2: failed \(FACT_VALIDATION\)/);
  assert.match(index, /2: rejected_published/);
  assert.match(index, /검토: FACT_VALIDATION; 알림: 있음/);
  assert.doesNotMatch(index, /SECRET_MESSAGE|SECRET_EVIDENCE/);
});

test('artifact index marks missing and malformed manifests as incomplete and sorts newest first', t => {
  const f = fixture(t);
  f.write('pairs/2026-11-11/source/snapshot.json', 'PRIVATE_SOURCE_BODY');
  f.write('pairs/2026-11-04/manifest.json', '{broken');
  const index = f.run();
  assert.equal((index.match(/실패\/미완료/g) || []).length, 2);
  assert.ok(index.indexOf('2026-11-11') < index.indexOf('2026-11-04'));
  assert.doesNotMatch(index, /PRIVATE_SOURCE_BODY/);
});

test('artifact index collects README title and issue/PR metadata, archives and retained backups', t => {
  const f = fixture(t);
  f.write('artifacts/2026-11-04-issue-144/README.md',
    '# 생성물 정리\n\n- 이슈: #144\n- PR: #145\n- 설명: PRIVATE_DESCRIPTION\n\nPRIVATE_FILE_BODY\n');
  f.write('archive/out-cleanup-2026-11-04.tar.gz', 'NOT_A_REAL_ARCHIVE_PRIVATE_BODY');
  f.write('archive/out-cleanup-2026-11-04.README.md', '# PRIVATE_ARCHIVE_DESCRIPTION');
  f.write('wip-backup-2026-11-04/README.md', '# PRIVATE_BACKUP_BODY');
  const index = f.run();
  assert.match(index, /## 주간보고/);
  assert.match(index, /## 작업 산출물/);
  assert.match(index, /## 보관/);
  assert.match(index, /생성물 정리/);
  assert.match(index, /#144/);
  assert.match(index, /#145/);
  assert.match(index, /out-cleanup-2026-11-04.README.md/);
  assert.match(index, /wip-backup-2026-11-04/);
  assert.doesNotMatch(index, /PRIVATE/);
  assert.equal(fs.statSync(path.join(f.root, 'artifacts/INDEX.md')).mode & 0o777, 0o600);
});

test('artifact index skips symlink inputs and redacts credentials from short metadata', t => {
  const f = fixture(t);
  f.write('artifacts/2026-11-04-safe/README.md', '# 확인 sk-abcdefgh123456\n- 이슈: #144\n- PR: 없음\n');
  f.write('private.json', { variants: { 2: { status: 'SECRET_STATUS' } } });
  fs.mkdirSync(path.join(f.root, 'pairs/2026-11-04'), { recursive: true });
  fs.symlinkSync(path.join(f.root, 'private.json'), path.join(f.root, 'pairs/2026-11-04/manifest.json'));
  const index = f.run();
  assert.doesNotMatch(index, /sk-abcdefgh123456|SECRET_STATUS/);
  assert.match(index, /REDACTED/);
  assert.match(index, /실패\/미완료/);
});

test('artifact index rejects credential-shaped README fields before shortening or extracting references', t => {
  const f = fixture(t);
  const credentials = [
    'REDMINE_API_KEY=fixture-artifact-assignment',
    'ghp_' + 'A'.repeat(36),
    'https://hooks.slack.com/services/T_FIXTURE/B_FIXTURE/webhook_fixture',
    'https://fixture-user:fixture-password@example.invalid',
    'GIT<!-- fixture -->HUB_TOKEN=fixture-markup-assignment',
    'GIT\u200bHUB_TOKEN=fixture-invisible-assignment',
    'GITHUB\\u005fTOKEN=fixture-escaped-assignment',
  ];
  for (const [i, value] of credentials.entries()) {
    f.write(`artifacts/2026-11-04-safe-${i}/README.md`,
      `# PRIVATE_TITLE_SUFFIX ${'x'.repeat(150)} ${value}\n- 이슈: ${value} #314159\n- PR: ${value} #271828\n`);
  }
  const index = f.run();
  assert.doesNotMatch(index, /PRIVATE_TITLE_SUFFIX|#314159|#271828/);
  for (const [i, value] of credentials.entries()) {
    assert.equal(index.includes(value), false);
    assert.equal(index.includes(encodeURIComponent(value)), false);
    assert.ok(index.includes(`2026-11-04-safe-${i}/README.md`));
  }
  assert.equal((index.match(/이슈: .*REDACTED.* \| PR: .*REDACTED/g) || []).length, credentials.length);
});

test('artifact index omits credential-bearing artifact, published, archive and backup link paths', t => {
  const f = fixture(t);
  const assignment = 'REDMINE_API_KEY=fixture-path-assignment';
  const pat = 'ghp_' + 'B'.repeat(36);
  const token = 'xoxb-fixture-path-token';
  f.write(`artifacts/2026-11-04-${pat}/README.md`, '# PATH_MUST_BE_OMITTED\n- 이슈: #144\n- PR: 없음\n');
  f.write(`pairs/2026-11-04/depth2/${assignment}.published.md`, 'PRIVATE_BODY');
  f.write(`archive/${pat}.tar.gz`, 'PRIVATE_ARCHIVE');
  f.write(`archive/${pat}.README.md`, '# PRIVATE_README');
  f.write(`wip-backup-${token}/README.md`, '# PRIVATE_BACKUP');
  const index = f.run();
  for (const value of [assignment, pat, token, 'PATH_MUST_BE_OMITTED']) {
    assert.equal(index.includes(value), false);
    assert.equal(index.includes(encodeURIComponent(value)), false);
  }
  assert.ok(fs.existsSync(path.join(f.root, `artifacts/2026-11-04-${pat}/README.md`)));
  assert.ok(fs.existsSync(path.join(f.root, `archive/${pat}.tar.gz`)));
});

test('artifact index excludes Telegram credentials from README fields and every linked path', t => {
  const f = fixture(t);
  const token = '123456789:' + 'A'.repeat(35);
  const credentials = [
    'TELEGRAM_BOT_TOKEN=fixture-telegram-assignment',
    token,
    '1:x',
    '123:456',
    '12345:payload.with.other.characters',
    'TELEGRAM_<!-- fixture -->BOT_TOKEN=fixture-comment-assignment',
    'TELEGRAM_BOT\u200b_TOKEN=fixture-invisible-assignment',
    '123456789\\u003a' + 'B'.repeat(35),
    'bot_token: fixture-config-assignment',
    'apiKey=fixture-redmine-alias',
    'githubToken=fixture-github-alias',
    'slackBotToken=fixture-slack-alias',
  ];
  for (const [i, value] of credentials.entries()) {
    f.write(`artifacts/2026-11-04-safe-telegram-${i}/README.md`,
      `# PRIVATE_TELEGRAM_TITLE ${'x'.repeat(150)} ${value}\n- 이슈: ${value} #314159\n- PR: ${value} #271828\n`);
    f.write(`artifacts/2026-11-04-${value}/README.md`, '# PRIVATE_TELEGRAM_PATH\n');
    f.write(`pairs/2026-11-04/depth2/${value}.published.md`, 'PRIVATE_BODY');
    f.write(`archive/${value}.tar.gz`, 'PRIVATE_ARCHIVE');
    f.write(`archive/${value}.README.md`, '# PRIVATE_ARCHIVE_README');
    f.write(`wip-backup-${value}/README.md`, '# PRIVATE_BACKUP');
  }
  const index = f.run();
  assert.doesNotMatch(index, /PRIVATE_TELEGRAM|#314159|#271828/);
  for (const [i, value] of credentials.entries()) {
    assert.equal(index.includes(value), false);
    assert.equal(index.includes(encodeURIComponent(value)), false);
    assert.ok(index.includes(`2026-11-04-safe-telegram-${i}/README.md`));
    assert.ok(fs.existsSync(path.join(f.root, `archive/${value}.tar.gz`)));
  }
  assert.equal((index.match(/이슈: .*REDACTED.* \| PR: .*REDACTED/g) || []).length, credentials.length);
});

test('metadata credential checks reject numeric-colon ambiguity without rejecting collection time references', () => {
  assert.doesNotThrow(() => assertSafeCommitEvidence('검증 06:05, file.js:12:34'));
  for (const value of ['06:05', 'file.js:12:34', '123\\u003a456', '123:non-base64.payload']) {
    assert.throws(() => assertSafeCommitEvidence(value, { artifactMetadata: true }),
      error => error.code === 'COMMIT_BODY_CREDENTIAL_DETECTED');
  }
});
