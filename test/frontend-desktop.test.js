import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../src/web/desktop.js', import.meta.url), 'utf8');

function element(value = '') {
    return {
        value, hidden: false, disabled: false, textContent: '', dataset: {}, files: [], children: [],
        appendChild(child) { this.children.push(child); },
        replaceChildren(...children) { this.children = children; },
    };
}

function createPortal(overrides = {}) {
    const context = vm.createContext({
        console, URL, URLSearchParams,
        document: { addEventListener() {}, createElement() { return element(); } },
        window: { location: { origin: 'http://localhost' } },
        ...overrides,
    });
    vm.runInContext(`${source}\nglobalThis.DesktopPortal = DesktopPortal;`, context);
    const portal = new context.DesktopPortal();
    portal.els = Object.fromEntries([
        'desktop-platform-filter', 'desktop-env-filter', 'desktop-arch-filter', 'desktop-branch-filter',
        'desktop-history-list', 'desktop-history-empty', 'desktop-build-count', 'desktop-latest',
        'upload-platform', 'upload-env', 'upload-arch', 'upload-version', 'upload-build', 'upload-branch',
        'upload-token', 'upload-file', 'desktop-file-hint', 'desktop-upload-fields', 'desktop-upload-submit',
        'desktop-upload-progress-wrap', 'desktop-upload-progress', 'desktop-upload-progress-text',
        'desktop-upload-status',
    ].map(id => [id, element()]));
    return portal;
}

function build(platform, env, arch, version = '1.0.0', branch = 'local') {
    return {
        id: `${platform}-${env}-${arch}-${version}`, platform, env, arch, version, branch,
        filename: `IMWE-${version}-100-${env}-${platform}-${arch}.zip`,
        uploadedAt: '2026-12-08T00:00:00Z', size: 1024,
        downloadUrl: `/downloads/${platform}/${env}/${arch}/${version}`,
    };
}

test('latest downloads keep environments and architectures separate', () => {
    const portal = createPortal();
    const windowsProduction = build('windows', 'production', 'x64', '2.0.0');
    const windowsPre = build('windows', 'pre', 'x64', '3.0.0');
    const macArm = build('macos', 'production', 'arm64', '2.0.0');
    const macIntel = build('macos', 'production', 'x64', '1.0.0');
    portal.builds = [windowsPre, windowsProduction, macArm, macIntel, build('windows', 'production', 'x64')];

    assert.deepEqual(Array.from(portal.latestPackages('windows', 'production')), [windowsProduction]);
    assert.deepEqual(Array.from(portal.latestPackages('windows', 'pre')), [windowsPre]);
    assert.deepEqual(Array.from(portal.latestPackages('macos', 'production')), [macArm, macIntel]);
    portal.renderLatest();
    assert.equal(portal.els['desktop-latest'].children.length, 4);
});

test('history combines system, environment, architecture and branch filters', () => {
    const portal = createPortal();
    const expected = build('macos', 'pre', 'arm64', '1.2.0', 'dev');
    portal.builds = [expected, build('macos', 'production', 'arm64'), build('windows', 'pre', 'x64')];
    for (const [filter, value] of Object.entries({ platform: 'macos', env: 'pre', arch: 'arm64', branch: 'dev' })) {
        portal.els[`desktop-${filter}-filter`].value = value;
    }
    portal.renderHistory();
    assert.deepEqual(Array.from(portal.filteredBuilds()), [expected]);
    assert.equal(portal.els['desktop-history-list'].children.length, 1);
    portal.els['desktop-branch-filter'].value = 'missing';
    portal.renderHistory();
    assert.equal(portal.els['desktop-history-list'].children.length, 0);
    assert.equal(portal.els['desktop-history-empty'].hidden, false);
});

test('local Qt filenames populate explicit production/pre identity and package metadata', () => {
    const portal = createPortal();
    portal.els['upload-file'].files = [{ name: 'IMWE-1.2.0-100-prod-windows-x64.zip' }];
    portal.fillFileMetadata();
    assert.equal(portal.els['upload-env'].value, 'production');
    assert.equal(portal.els['upload-version'].value, '1.2.0');
    assert.equal(portal.els['upload-build'].value, '100');
    assert.equal(portal.els['upload-platform'].value, 'windows');
    assert.equal(portal.els['upload-arch'].value, 'x64');

    portal.els['upload-file'].files = [{ name: 'IMWE-1.3.0-101-pre-macos-arm64.dmg' }];
    portal.fillFileMetadata();
    assert.equal(portal.els['upload-env'].value, 'pre');
    assert.equal(portal.els['upload-platform'].value, 'macos');
    assert.equal(portal.els['upload-arch'].value, 'arm64');
    assert.equal(portal.els['upload-file'].accept, '.dmg,.pkg,.zip');
});

test('upload requires an explicit environment and rejects wrong platform or oversize packages', () => {
    const portal = createPortal();
    portal.els['upload-file'].files = [{ name: 'IMWE.exe', size: 100 }];
    portal.els['upload-platform'].value = 'windows';
    portal.els['upload-version'].value = '1.2.0';
    portal.els['upload-token'].value = 'test-token';
    assert.throws(() => portal.validateUpload(), /请选择预演环境或生产环境/);
    portal.els['upload-env'].value = 'pre';
    assert.equal(portal.validateUpload().name, 'IMWE.exe');
    portal.els['upload-platform'].value = 'macos';
    assert.throws(() => portal.validateUpload(), /格式与所选系统不匹配/);
    portal.els['upload-platform'].value = 'windows';
    portal.uploadMaxBytes = 50;
    assert.throws(() => portal.validateUpload(), /大小限制/);
});

test('upload sends raw bytes with the token only in Authorization and clears the input', async () => {
    let request;
    class UploadRequest {
        constructor() {
            request = this;
            this.listeners = {};
            this.headers = {};
            this.upload = { addEventListener() {} };
        }
        open(method, url) { this.method = method; this.url = url; }
        setRequestHeader(name, value) { this.headers[name] = value; }
        addEventListener(name, listener) { this.listeners[name] = listener; }
        send(file) { this.file = file; }
    }
    const portal = createPortal({ XMLHttpRequest: UploadRequest });
    const file = { name: 'IMWE-1.0.0-100-pre-windows-x64.zip', size: 100 };
    for (const [key, value] of Object.entries({ platform: 'windows', env: 'pre', arch: 'x64', version: '1.0.0', build: '100', token: 'test-token' })) {
        portal.els[`upload-${key}`].value = value;
    }
    const pending = portal.sendUpload(file);
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.Authorization, 'Bearer test-token');
    assert.equal(request.headers['Content-Type'], 'application/octet-stream');
    assert.equal(request.file, file);
    assert.equal(request.url.includes('test-token'), false);
    assert.equal(portal.els['upload-token'].value, '');
    request.status = 200;
    request.responseText = JSON.stringify({ success: true, data: { filename: file.name } });
    request.listeners.load();
    assert.equal((await pending).filename, file.name);
});

test('failed upload displays the server error and unlocks the form', async () => {
    const portal = createPortal();
    portal.uploadEnabled = true;
    portal.validateUpload = () => ({ name: 'IMWE.zip', size: 100 });
    portal.sendUpload = async () => { throw new Error('上传鉴权失败'); };
    await portal.upload();
    assert.equal(portal.uploading, false);
    assert.equal(portal.els['desktop-upload-fields'].disabled, false);
    assert.equal(portal.els['desktop-upload-status'].textContent, '上传鉴权失败');
    assert.equal(portal.els['desktop-upload-status'].dataset.status, 'error');
});
