import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parse } from 'dotenv';

const source = await readFile(new URL('../deploy.sh', import.meta.url), 'utf8');

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'artifact-portal-deploy-config-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const bin = join(root, 'bin');
    const remoteDir = join(root, "remote app's files");
    await mkdir(bin);
    await mkdir(remoteDir);
    const script = join(root, 'deploy.sh');
    // 运行真实配置函数，替换 SSH 为本地执行器，不触发 main 的部署与服务操作。
    await writeFile(script, source.replace(/\nmain "\$@"\s*$/, '\n'));
    await writeFile(join(bin, 'ssh'), `#!/bin/bash
set -e
[ "$1" = "fixture" ] || exit 65
shift
[ "$#" = 1 ] || exit 66
printf called >> "$FAKE_SSH_MARKER"
exec /bin/bash -c "$1"
`);
    await chmod(join(bin, 'ssh'), 0o755);
    return { root, bin, remoteDir, script, envPath: join(remoteDir, '.env') };
}

function configure(context, overrides = {}) {
    const env = { ...process.env, PATH: `${context.bin}:${process.env.PATH}`, FAKE_SSH_MARKER: join(context.root, 'ssh-called') };
    delete env.DESKTOP_UPLOAD_TOKEN;
    delete env.UPLOAD_TOKEN;
    Object.assign(env, overrides);
    return spawnSync('/bin/bash', ['-c', 'source "$1"\nconfigure_remote fixture "$2" 192.0.2.10', 'bash', context.script, context.remoteDir], {
        env,
        encoding: 'utf8',
        timeout: 5_000,
    });
}

const existingConfig = [
    '# existing production settings',
    'UPLOAD_TOKEN=fixture-mobile-token',
    'IOS_PLIST_PROXY_URL=https://proxy.example.test/plist',
    'IOS_PLIST_LOGO=https://cdn.example.test/logo.png',
    'UPDATER_DIR=/srv/updater',
    'DESKTOP_DIR=/srv/lab',
    'UPLOAD_MAX_BYTES=123456789',
    '# DESKTOP_UPLOAD_TOKEN is independent',
    '',
].join('\n');

test('deploy preserves an existing env byte for byte when desktop token is not explicitly configured', async t => {
    const context = await fixture(t);
    const original = existingConfig + 'DESKTOP_UPLOAD_TOKEN=fixture-old-desktop';
    await writeFile(context.envPath, original, { mode: 0o600 });
    const before = await stat(context.envPath);
    const result = configure(context, { UPLOAD_TOKEN: 'fixture-local-mobile' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(await readFile(context.envPath, 'utf8'), original);
    const after = await stat(context.envPath);
    assert.equal(after.ino, before.ino);
    assert.equal(after.mtimeMs, before.mtimeMs);
});

test('explicit desktop token update preserves unrelated settings and does not execute token content', async t => {
    const context = await fixture(t);
    const marker = join(context.root, 'must-not-exist');
    const token = `fixture-$(touch ${marker})-\\value&literal`;
    const original = existingConfig + 'export DESKTOP_UPLOAD_TOKEN=fixture-old\nDESKTOP_UPLOAD_TOKEN=fixture-duplicate\n';
    await writeFile(context.envPath, original, { mode: 0o644 });
    const result = configure(context, { DESKTOP_UPLOAD_TOKEN: token, UPLOAD_TOKEN: 'fixture-local-mobile' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const content = await readFile(context.envPath, 'utf8');
    assert.equal(content, existingConfig + `DESKTOP_UPLOAD_TOKEN=${token}\n`);
    assert.equal(parse(content).UPLOAD_TOKEN, 'fixture-mobile-token');
    assert.equal(parse(content).DESKTOP_UPLOAD_TOKEN, token);
    assert.equal((await stat(context.envPath)).mode & 0o777, 0o600);
    await assert.rejects(access(marker));
    assert.equal(result.stdout.includes(token), false);
    assert.equal(result.stderr.includes(token), false);
});

test('adding and repeating a desktop token update creates exactly one key', async t => {
    const context = await fixture(t);
    await writeFile(context.envPath, existingConfig);
    for (let attempt = 0; attempt < 2; attempt++) {
        const result = configure(context, { DESKTOP_UPLOAD_TOKEN: 'fixture-desktop-token' });
        assert.equal(result.status, 0, result.stderr || result.stdout);
        assert.equal(await readFile(context.envPath, 'utf8'), existingConfig + 'DESKTOP_UPLOAD_TOKEN=fixture-desktop-token\n');
    }
});

test('first deployment initializes both tokens without a remote env and restricts file permissions', async t => {
    const context = await fixture(t);
    const result = configure(context, {
        UPLOAD_TOKEN: 'fixture-initial-mobile',
        DESKTOP_UPLOAD_TOKEN: 'fixture-initial-desktop',
        IOS_PLIST_PROXY_URL: 'https://proxy.example.test/initial',
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const config = parse(await readFile(context.envPath, 'utf8'));
    assert.equal(config.UPLOAD_TOKEN, 'fixture-initial-mobile');
    assert.equal(config.DESKTOP_UPLOAD_TOKEN, 'fixture-initial-desktop');
    assert.equal(config.IOS_PLIST_PROXY_URL, 'https://proxy.example.test/initial');
    assert.equal(config.PORT, '8088');
    assert.equal((await stat(context.envPath)).mode & 0o777, 0o600);
});

test('an explicitly empty desktop token can clear only that key', async t => {
    const context = await fixture(t);
    await writeFile(context.envPath, existingConfig + 'DESKTOP_UPLOAD_TOKEN=fixture-old\n');
    const result = configure(context, { DESKTOP_UPLOAD_TOKEN: '' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(await readFile(context.envPath, 'utf8'), existingConfig + 'DESKTOP_UPLOAD_TOKEN=\n');
});

test('multiline desktop tokens fail before SSH and leave the remote env untouched', async t => {
    const context = await fixture(t);
    await writeFile(context.envPath, existingConfig);
    const result = configure(context, { DESKTOP_UPLOAD_TOKEN: 'fixture-invalid\nUPLOAD_TOKEN=must-not-replace' });
    assert.equal(result.status, 1);
    assert.equal(await readFile(context.envPath, 'utf8'), existingConfig);
    await assert.rejects(access(join(context.root, 'ssh-called')));
    assert.equal(result.stdout.includes('must-not-replace'), false);
});
