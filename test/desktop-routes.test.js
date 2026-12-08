import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import express from 'express';

const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-portal-desktop-'));
process.env.BUILDS_DIR = buildsDir;
process.env.DESKTOP_UPLOAD_TOKEN = 'desktop-upload-test-secret';
process.env.PUBLIC_BASE_URL = 'http://portal.example.test';
const { default: config } = await import('../src/server/config.js');
const { default: routes } = await import('../src/server/desktopRoutes.js');
const desktopRoot = join(buildsDir, 'imwe-desktop');
const token = config.desktopUploadToken;
const app = express();
app.use(express.json());
app.use(routes);
const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;

beforeEach(async () => {
    await rm(desktopRoot, { recursive: true, force: true });
    config.desktopUploadToken = token;
});

after(async () => {
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
    await rm(buildsDir, { recursive: true, force: true });
});

function legacyQuery(platform = 'windows', env = 'prod', build = '100') {
    const arch = platform === 'windows' ? 'x64' : 'arm64';
    const ext = platform === 'windows' ? 'zip' : 'dmg';
    return { platform, env, fileName: `IMWE-1.0.0-${build}-${env}-${platform}-${arch}.${ext}` };
}

async function upload(query = legacyQuery(), body = '0123456789abcdef', options = {}) {
    const response = await fetch(`${baseUrl}${options.endpoint || '/api/upload'}?${new URLSearchParams(query)}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/octet-stream',
            ...(options.headers || { 'X-Upload-Password': token }),
        },
        body,
    });
    return { response, payload: await response.json() };
}

async function list(query = {}) {
    const response = await fetch(`${baseUrl}/api/desktop/builds?${new URLSearchParams(query)}`);
    return { response, payload: await response.json() };
}

function downloadPath(build) {
    return new URL(build.downloadUrl).pathname;
}

function chunkedUpload(query, chunks) {
    return new Promise((resolve, reject) => {
        const req = request(`${baseUrl}/api/upload?${new URLSearchParams(query)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Password': token },
        }, res => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, payload: JSON.parse(body) }));
            res.on('error', reject);
        });
        req.on('error', reject);
        for (const chunk of chunks) req.write(chunk);
        req.end();
    });
}

test('Qt pipelines upload Windows and macOS packages to isolated pre and production identities', async () => {
    const uploads = [];
    for (const platform of ['windows', 'macos']) {
        for (const env of ['pre', 'prod']) {
            const { response, payload } = await upload(legacyQuery(platform, env), `${platform}-${env}`);
            assert.equal(response.status, 200);
            assert.equal(payload.success, true);
            assert.equal(payload.data.platform, platform);
            assert.equal(payload.data.env, env === 'prod' ? 'production' : 'pre');
            assert.equal(payload.data.version, '1.0.0');
            assert.equal(payload.data.build, '100');
            assert.equal(payload.data.branch, 'local');
            assert.equal(payload.downloadUrl, payload.data.downloadUrl);
            assert.equal(new URL(payload.downloadUrl).origin, 'http://portal.example.test');
            assert.equal(await readFile(join(buildsDir, payload.data.relativePath), 'utf8'), `${platform}-${env}`);
            uploads.push(payload.data);
        }
    }
    assert.equal(new Set(uploads.map(build => build.id)).size, 4);
    const { response, payload } = await list();
    assert.equal(response.status, 200);
    assert.equal(payload.data.builds.length, 4);
    assert.equal(payload.data.uploadEnabled, true);
    assert.equal(payload.data.uploadMaxBytes, config.uploadMaxBytes);
    assert.equal(JSON.stringify(payload).includes(token), false);
    assert.equal(JSON.stringify(payload).includes(buildsDir), false);

    const filtered = await list({ platform: 'macos', env: 'prod' });
    assert.equal(filtered.payload.data.builds.length, 1);
    assert.equal(filtered.payload.data.builds[0].env, 'production');
    assert.equal(filtered.payload.data.builds[0].platform, 'macos');
});

test('new desktop endpoint accepts explicit metadata and existing Bearer or upload-token authentication', async () => {
    const query = {
        platform: 'windows', env: 'pre', arch: 'x64', branch: 'origin/feat/desktop upload',
        version: '2.1.0', filename: 'IMWE 安装程序.exe',
    };
    for (const headers of [{ Authorization: `Bearer ${token}` }, { 'X-Upload-Token': token }]) {
        const { response, payload } = await upload(query, 'installer', { endpoint: '/api/upload/desktop', headers });
        assert.equal(response.status, 200);
        assert.equal(payload.data.branch, 'feat-desktop-upload');
        assert.equal(payload.data.arch, 'x64');
        assert.equal(await readFile(join(buildsDir, payload.data.relativePath), 'utf8'), 'installer');
        const download = await fetch(`${baseUrl}${downloadPath(payload.data)}`);
        assert.equal(download.status, 200);
        assert.match(download.headers.get('content-disposition'), /attachment/);
        assert.equal(await download.text(), 'installer');
    }
});

test('reupload atomically replaces the same identity while another build stays available', async () => {
    const first = await upload(legacyQuery(), 'old-content');
    await upload(legacyQuery('windows', 'prod', '101'), 'newer-build');
    const replacement = await upload(legacyQuery(), 'replacement-content');
    assert.equal(replacement.payload.data.id, first.payload.data.id);
    assert.equal(replacement.payload.data.size, Buffer.byteLength('replacement-content'));
    const { payload } = await list();
    assert.equal(payload.data.builds.length, 2);
    const download = await fetch(`${baseUrl}${downloadPath(first.payload.data)}`);
    assert.equal(await download.text(), 'replacement-content');
    assert.deepEqual(await readdir(join(desktopRoot, '.uploads')), []);
});

test('explicit build numbers persist for custom filenames and keep local builds separate', async () => {
    const query = {
        platform: 'windows', env: 'pre', arch: 'x64', version: '2.1.0', filename: 'IMWE-setup.exe',
    };
    const first = await upload({ ...query, build: '100' }, 'build-100', { endpoint: '/api/upload/desktop' });
    const second = await upload({ ...query, build: '101' }, 'build-101', { endpoint: '/api/upload/desktop' });
    for (const result of [first, second]) {
        assert.equal(result.response.status, 200);
        assert.equal(result.payload.data.version, '2.1.0');
    }
    assert.equal(first.payload.data.build, '100');
    assert.equal(second.payload.data.build, '101');
    assert.notEqual(first.payload.data.id, second.payload.data.id);
    const { payload } = await list();
    assert.equal(payload.data.builds.length, 2);
    assert.deepEqual(payload.data.builds.map(build => build.build).sort(), ['100', '101']);
    assert.equal(payload.data.builds.every(build => build.version === '2.1.0'), true);
    const download = await fetch(`${baseUrl}${downloadPath(first.payload.data)}`);
    assert.equal(await download.text(), 'build-100');
});

test('uploads reject missing credentials, incorrect credentials, and disabled configuration', async () => {
    for (const headers of [{}, { 'X-Upload-Password': 'incorrect-password' }]) {
        const { response, payload } = await upload(legacyQuery(), 'installer', { headers });
        assert.equal(response.status, 401);
        assert.equal(payload.success, false);
    }
    config.desktopUploadToken = '';
    const disabled = await upload();
    assert.equal(disabled.response.status, 503);
    const { payload } = await list();
    assert.equal(payload.data.uploadEnabled, false);
    assert.deepEqual(payload.data.builds, []);
});

test('uploads require an explicit valid environment and reject malformed or conflicting metadata', async () => {
    const valid = legacyQuery();
    const invalidQueries = [
        { platform: valid.platform, fileName: valid.fileName },
        { ...valid, env: 'staging' },
        { ...valid, platform: 'ios' },
        { ...valid, platform: 'macos' },
        { ...valid, env: 'pre' },
        { ...valid, arch: 'arm64' },
        { ...valid, version: '9.9.9' },
        { ...valid, fileName: '../setup.exe' },
        { ...valid, fileName: 'C:\\setup.exe' },
        { ...valid, fileName: 'setup.apk' },
        { ...valid, fileName: 'setup.exe' },
        { ...valid, filename: 'setup.exe', arch: 'universal', version: '1.0.0' },
        { ...valid, filename: 'setup.exe', arch: 'x64', version: '../1.0.0' },
    ];
    for (const query of invalidQueries) {
        const { response, payload } = await upload(query);
        assert.equal(response.status, 400, JSON.stringify(query));
        assert.equal(payload.success, false);
    }
    for (const query of [{ platform: 'linux' }, { env: 'staging' }]) {
        const { response } = await list(query);
        assert.equal(response.status, 400);
    }
    const duplicate = await fetch(`${baseUrl}/api/upload?${new URLSearchParams(valid)}&env=pre`, {
        method: 'POST', headers: { 'X-Upload-Password': token }, body: 'installer',
    });
    assert.equal(duplicate.status, 400);
    assert.deepEqual((await list()).payload.data.builds, []);
});

test('empty and multipart uploads fail without publishing an installation package', async () => {
    const empty = await upload(legacyQuery(), '');
    assert.equal(empty.response.status, 400);
    const multipart = await upload(legacyQuery(), 'not-a-file', {
        headers: { 'X-Upload-Password': token, 'Content-Type': 'multipart/form-data; boundary=test' },
    });
    assert.equal(multipart.response.status, 415);
    assert.deepEqual((await list()).payload.data.builds, []);
    assert.deepEqual(await readdir(join(desktopRoot, '.uploads')), []);
});

test('known-length and chunked uploads enforce size limit and preserve an existing package', async () => {
    const original = await upload(legacyQuery(), 'safe');
    const originalLimit = config.uploadMaxBytes;
    config.uploadMaxBytes = 8;
    try {
        const knownLength = await upload(legacyQuery(), 'more-than-eight-bytes');
        assert.equal(knownLength.response.status, 413);
        const chunked = await chunkedUpload(legacyQuery(), ['1234', '5678', '9']);
        assert.equal(chunked.status, 413);
        assert.equal(chunked.payload.success, false);
        assert.deepEqual(await readdir(join(desktopRoot, '.uploads')), []);
        const download = await fetch(`${baseUrl}${downloadPath(original.payload.data)}`);
        assert.equal(await download.text(), 'safe');
    } finally {
        config.uploadMaxBytes = originalLimit;
    }
});

test('interrupted uploads remove temporary files and never publish partial installers', { timeout: 5000 }, async () => {
    const req = request(`${baseUrl}/api/upload?${new URLSearchParams(legacyQuery())}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Password': token },
    });
    req.on('error', () => {});
    req.write('partial-installer');
    const tempDir = join(desktopRoot, '.uploads');
    async function waitForFiles(predicate) {
        for (let attempt = 0; attempt < 100; attempt += 1) {
            const files = await readdir(tempDir).catch(error => {
                if (error.code === 'ENOENT') return [];
                throw error;
            });
            if (predicate(files)) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.fail('upload temporary directory did not reach the expected state');
    }
    try {
        await waitForFiles(files => files.length === 1);
    } finally {
        req.destroy();
    }
    await waitForFiles(files => files.length === 0);
    assert.deepEqual((await list()).payload.data.builds, []);
});

test('downloads support full, HEAD, range, suffix-range, and unsatisfiable-range requests', async () => {
    const { payload } = await upload();
    const url = `${baseUrl}${downloadPath(payload.data)}`;
    const full = await fetch(url);
    assert.equal(full.status, 200);
    assert.equal(await full.text(), '0123456789abcdef');
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '16');
    assert.equal(await head.text(), '');
    const partial = await fetch(url, { headers: { Range: 'bytes=0-3' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('accept-ranges'), 'bytes');
    assert.equal(partial.headers.get('content-range'), 'bytes 0-3/16');
    assert.equal(await partial.text(), '0123');
    const suffix = await fetch(url, { headers: { Range: 'bytes=-4' } });
    assert.equal(suffix.status, 206);
    assert.equal(await suffix.text(), 'cdef');
    const invalid = await fetch(url, { headers: { Range: 'bytes=999-1000' } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('content-range'), 'bytes */16');
});

test('downloads reject traversal, non-package files, missing files, and symlinks outside desktop storage', async () => {
    const { payload } = await upload();
    const validPath = downloadPath(payload.data);
    const traversal = await fetch(`${baseUrl}/download/imwe-desktop/windows/production/x64/local/1.0.0/%2e%2e%2fsecret.zip`);
    assert.equal(traversal.status, 403);
    const wrongType = await fetch(`${baseUrl}${validPath.replace(/\.zip$/, '.json')}`);
    assert.equal(wrongType.status, 403);
    const missing = await fetch(`${baseUrl}${validPath.replace('-100-', '-999-')}`);
    assert.equal(missing.status, 404);
    const outside = join(buildsDir, 'outside.zip');
    await writeFile(outside, 'private-data');
    const linkedName = 'linked-installer.zip';
    const linkedPath = join(desktopRoot, 'windows/production/x64/local/1.0.0', linkedName);
    await symlink(outside, linkedPath);
    const linked = await fetch(`${baseUrl}${validPath.slice(0, validPath.lastIndexOf('/') + 1)}${linkedName}`);
    assert.equal(linked.status, 404);
    const { payload: listing } = await list();
    assert.equal(listing.data.builds.length, 1);
});

test('desktop listing ignores mobile and incomplete temporary artifacts', async () => {
    await mkdir(join(buildsDir, 'ios/dev/production/1.0.0'), { recursive: true });
    await writeFile(join(buildsDir, 'ios/dev/production/1.0.0/IMWE-1.0.0(100).ipa'), 'ipa');
    await mkdir(join(buildsDir, 'android/dev/1.0.0.100'), { recursive: true });
    await writeFile(join(buildsDir, 'android/dev/1.0.0.100/IMWE_v1.0.0.100_online-release.apk'), 'apk');
    await mkdir(join(desktopRoot, '.uploads'), { recursive: true });
    await writeFile(join(desktopRoot, '.uploads/pending.tmp'), 'incomplete');
    const { payload } = await list();
    assert.deepEqual(payload.data.builds, []);
});
