import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import express from 'express';

const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-portal-mobile-upload-'));
process.env.BUILDS_DIR = buildsDir;
process.env.UPLOAD_TOKEN = 'mobile-regression-test-token';
process.env.DESKTOP_UPLOAD_TOKEN = 'desktop-regression-test-token';
process.env.PUBLIC_BASE_URL = 'http://portal.example.test';
const { default: routes } = await import('../src/server/routes.js');
const { default: buildDatabase } = await import('../src/server/database.js');
const app = express();
app.use(express.json());
app.use(routes);
const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const mobileToken = process.env.UPLOAD_TOKEN;
const desktopToken = process.env.DESKTOP_UPLOAD_TOKEN;
const apkFilename = 'IMWE_v1.2.0.123_12_08_15_30_online-release.apk';

after(async () => {
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
    buildDatabase.close();
    await rm(buildsDir, { recursive: true, force: true });
});

async function upload(endpoint, query, body, headers = { Authorization: `Bearer ${mobileToken}` }) {
    const response = await fetch(`${baseUrl}${endpoint}?${new URLSearchParams(query)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', ...headers },
        body,
    });
    return { response, payload: await response.json() };
}

async function assertDownload(build, expectedBody) {
    const url = `${baseUrl}${new URL(build.downloadUrl).pathname}`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), expectedBody);
    assert.equal(await readFile(join(buildsDir, build.relativePath), 'utf8'), expectedBody);
    const partial = await fetch(url, { headers: { Range: 'bytes=0-2' } });
    assert.equal(partial.status, 206);
    assert.equal(await partial.text(), expectedBody.slice(0, 3));
}

test('existing iOS upload and download keep pre and production packages independent', async () => {
    for (const env of ['pre', 'production']) {
        const body = `ipa-${env}-content`;
        const { response, payload } = await upload('/api/upload/ios', {
            branch: 'origin/dev', env, version: '1.2.0', filename: 'IMWE-1.2.0(123).ipa',
        }, body);
        assert.equal(response.status, 200);
        assert.equal(payload.success, true);
        assert.equal(payload.data.platform, 'ios');
        assert.equal(payload.data.env, env);
        assert.equal(payload.data.relativePath, `ios/dev/${env}/1.2.0/IMWE-1.2.0(123).ipa`);
        await assertDownload(payload.data, body);
    }
});

test('existing Android APK and mapping uploads retain storage association and download behavior', async () => {
    const apk = await upload('/api/upload/android', {
        branch: 'origin/dev', filename: apkFilename,
    }, 'apk-binary-content', { 'X-Upload-Token': mobileToken });
    assert.equal(apk.response.status, 200);
    assert.equal(apk.payload.data.relativePath, `android/dev/1.2.0.123/${apkFilename}`);
    await assertDownload(apk.payload.data, 'apk-binary-content');

    const mapping = await upload('/api/upload/android/mapping', {
        branch: 'origin/dev', apk: apkFilename, filename: 'mapping.zip',
    }, 'mapping-zip-content');
    assert.equal(mapping.response.status, 200);
    assert.equal(mapping.payload.data.type, 'mapping');
    assert.equal(mapping.payload.data.relativePath, `android/dev/1.2.0.123/${apkFilename.replace(/\.apk$/, '.mapping.zip')}`);
    await assertDownload(mapping.payload.data, 'mapping-zip-content');
});

test('desktop credentials cannot authorize existing mobile upload endpoints', async () => {
    const cases = [
        ['/api/upload/ios', { branch: 'dev', env: 'pre', version: '2.0.0', filename: 'IMWE-2.0.0(200).ipa' }],
        ['/api/upload/android', { branch: 'dev', filename: apkFilename }],
        ['/api/upload/android/mapping', { branch: 'dev', apk: apkFilename, filename: 'mapping.zip' }],
    ];
    for (const [endpoint, query] of cases) {
        for (const headers of [
            { Authorization: `Bearer ${desktopToken}` },
            { 'X-Upload-Password': desktopToken },
        ]) {
            const { response, payload } = await upload(endpoint, query, 'unauthorized-content', headers);
            assert.equal(response.status, 401);
            assert.equal(payload.success, false);
        }
    }
});

test('desktop uploads remain outside the mobile listing and database', async () => {
    const desktop = await upload('/api/upload', {
        platform: 'windows', env: 'prod', fileName: 'IMWE-1.2.0-123-prod-windows-x64.zip',
    }, 'desktop-zip-content', { 'X-Upload-Password': desktopToken });
    assert.equal(desktop.response.status, 200);
    await assertDownload(desktop.payload.data, 'desktop-zip-content');

    const response = await fetch(`${baseUrl}/api/builds?days=30`);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.success, true);
    assert.equal(payload.data.builds.length, 3);
    assert.equal(JSON.stringify(payload.data).includes('imwe-desktop'), false);
    assert.equal(JSON.stringify(payload.data).includes(desktop.payload.data.filename), false);
    const ios = payload.data.builds.flatMap(build => build.platforms.ios ? [build.platforms.ios] : []);
    const android = payload.data.builds.flatMap(build => build.platforms.android ? [build.platforms.android] : []);
    assert.deepEqual(ios.map(build => build.env).sort(), ['pre', 'production']);
    assert.equal(android.length, 1);
    assert.equal(android[0].mapping, `android/dev/1.2.0.123/${apkFilename.replace(/\.apk$/, '.mapping.zip')}`);
    assert.equal(buildDatabase.getCount(), 3);
    assert.equal(buildDatabase.getBuilds().every(build => ['ios', 'android'].includes(build.platform)), true);

    const desktopResponse = await fetch(`${baseUrl}/api/desktop/builds`);
    const desktopPayload = await desktopResponse.json();
    assert.equal(desktopPayload.data.builds.length, 1);
    assert.equal(desktopPayload.data.builds[0].platform, 'windows');
});
