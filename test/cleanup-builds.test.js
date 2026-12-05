import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const projectRoot = new URL('..', import.meta.url).pathname;
const cleanupScript = join(projectRoot, 'scripts', 'cleanup-builds.sh');

async function createBuildFile(root, relativePath, timestamp) {
    const filePath = join(root, relativePath);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, 'artifact');
    const date = new Date(timestamp);
    await utimes(filePath, date, date);
    return filePath;
}

function runCleanup(buildsDir, options = {}) {
    return spawnSync('bash', [cleanupScript], {
        cwd: projectRoot,
        encoding: 'utf8',
        env: {
            ...process.env,
            BUILDS_DIR: buildsDir,
            MAX_BUILDS: String(options.maxBuilds ?? 2),
            MAX_AGE_DAYS: String(options.maxAgeDays ?? 9999),
            MIN_KEEP_LATEST: String(options.minKeepLatest ?? 5),
            DRY_RUN: String(options.dryRun ?? true),
            NO_COLOR: 'true',
        },
    });
}

test('cleanup script previews old artifacts in legacy iOS upload layout', async () => {
    const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-cleanup-'));

    try {
        const oldest = await createBuildFile(
            buildsDir,
            'ios/dev/1.2.0/IMWE-1.2.0(100).ipa',
            '2026-01-01T00:00:00Z'
        );
        const newest = await createBuildFile(
            buildsDir,
            'ios/dev/1.2.0/IMWE-1.2.0(102).ipa',
            '2026-01-03T00:00:00Z'
        );
        await createBuildFile(
            buildsDir,
            'ios/dev/1.2.0/IMWE-1.2.0(101).ipa',
            '2026-01-02T00:00:00Z'
        );

        const result = runCleanup(buildsDir, { dryRun: true, maxBuilds: 2 });

        assert.equal(result.status, 0, result.stderr || result.stdout);
        assert.match(result.stdout, /DRY_RUN.*IMWE-1\.2\.0\(100\)\.ipa/);
        assert.doesNotMatch(result.stdout, /IMWE-1\.2\.0\(102\)\.ipa/);
        assert.equal((await stat(oldest)).isFile(), true);
        assert.equal((await stat(newest)).isFile(), true);
    } finally {
        await rm(buildsDir, { recursive: true, force: true });
    }
});

test('cleanup script deletes old artifacts when dry run is disabled', async () => {
    const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-cleanup-'));

    try {
        // 每个 build 号对应独立的 version.build 目录（1.2.0.100 / .101 / .102）
        const oldest = await createBuildFile(
            buildsDir,
            'android/test/1.2.0.100/IMWE_v1.2.0.100_01_01_00_00_online-release.apk',
            '2026-01-01T00:00:00Z'
        );
        const newest = await createBuildFile(
            buildsDir,
            'android/test/1.2.0.102/IMWE_v1.2.0.102_01_03_00_00_online-release.apk',
            '2026-01-03T00:00:00Z'
        );
        await createBuildFile(
            buildsDir,
            'android/test/1.2.0.101/IMWE_v1.2.0.101_01_02_00_00_online-release.apk',
            '2026-01-02T00:00:00Z'
        );

        const result = runCleanup(buildsDir, { dryRun: false, maxBuilds: 2 });

        assert.equal(result.status, 0, result.stderr || result.stdout);
        await assert.rejects(stat(oldest), /ENOENT/);
        assert.equal((await stat(newest)).isFile(), true);
    } finally {
        await rm(buildsDir, { recursive: true, force: true });
    }
});

test('cleanup script keeps iOS quotas independent for pre and production', async () => {
    const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-cleanup-'));

    try {
        const preBuild = await createBuildFile(
            buildsDir,
            'ios/dev/pre/1.2.0/IMWE-1.2.0(100).ipa',
            '2026-01-01T00:00:00Z'
        );
        const productionBuild = await createBuildFile(
            buildsDir,
            'ios/dev/production/1.2.0/IMWE-1.2.0(101).ipa',
            '2026-01-02T00:00:00Z'
        );

        const result = runCleanup(buildsDir, { dryRun: false, maxBuilds: 1 });

        assert.equal(result.status, 0, result.stderr || result.stdout);
        assert.equal((await stat(preBuild)).isFile(), true);
        assert.equal((await stat(productionBuild)).isFile(), true);
    } finally {
        await rm(buildsDir, { recursive: true, force: true });
    }
});

test('cleanup script previews mapping deletion for an APK that will be removed', async () => {
    const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-cleanup-'));

    try {
        // 三个 APK，各自独立的 version.build 目录，maxBuilds=2 时最旧的一个会被删除
        const oldestApk = 'android/test/1.2.0.100/IMWE_v1.2.0.100_01_01_00_00_online-release.apk';
        await createBuildFile(buildsDir, oldestApk, '2026-01-01T00:00:00Z');
        await createBuildFile(
            buildsDir,
            'android/test/1.2.0.101/IMWE_v1.2.0.101_01_02_00_00_online-release.apk',
            '2026-01-02T00:00:00Z'
        );
        await createBuildFile(
            buildsDir,
            'android/test/1.2.0.102/IMWE_v1.2.0.102_01_03_00_00_online-release.apk',
            '2026-01-03T00:00:00Z'
        );

        // 最旧 APK 对应的 mapping，与 APK 同放在 version.build 目录下
        const oldestMapping = join(
            buildsDir,
            'android/test/1.2.0.100/IMWE_v1.2.0.100_01_01_00_00_online-release.mapping.zip'
        );
        await createBuildFile(
            buildsDir,
            'android/test/1.2.0.100/IMWE_v1.2.0.100_01_01_00_00_online-release.mapping.zip',
            '2026-01-01T00:00:00Z'
        );

        const result = runCleanup(buildsDir, { dryRun: true, maxBuilds: 2 });

        assert.equal(result.status, 0, result.stderr || result.stdout);
        // DRY_RUN 必须同时预告 APK 与其 mapping 的删除
        assert.match(result.stdout, /DRY_RUN.*IMWE_v1\.2\.0\.100.*\.apk/);
        assert.match(result.stdout, /DRY_RUN.*orphan mapping.*IMWE_v1\.2\.0\.100.*\.mapping\.zip/);
        // 预览模式不真正删除
        assert.equal((await stat(oldestMapping)).isFile(), true);
    } finally {
        await rm(buildsDir, { recursive: true, force: true });
    }
});

test('cleanup script deletes mapping together with its APK when dry run is disabled', async () => {
    const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-cleanup-'));

    try {
        const oldestApk = await createBuildFile(
            buildsDir,
            'android/test/1.2.0.100/IMWE_v1.2.0.100_01_01_00_00_online-release.apk',
            '2026-01-01T00:00:00Z'
        );
        const newestApk = await createBuildFile(
            buildsDir,
            'android/test/1.2.0.102/IMWE_v1.2.0.102_01_03_00_00_online-release.apk',
            '2026-01-03T00:00:00Z'
        );
        await createBuildFile(
            buildsDir,
            'android/test/1.2.0.101/IMWE_v1.2.0.101_01_02_00_00_online-release.apk',
            '2026-01-02T00:00:00Z'
        );

        const oldestMapping = await createBuildFile(
            buildsDir,
            'android/test/1.2.0.100/IMWE_v1.2.0.100_01_01_00_00_online-release.mapping.zip',
            '2026-01-01T00:00:00Z'
        );
        const newestMapping = await createBuildFile(
            buildsDir,
            'android/test/1.2.0.102/IMWE_v1.2.0.102_01_03_00_00_online-release.mapping.zip',
            '2026-01-03T00:00:00Z'
        );

        const result = runCleanup(buildsDir, { dryRun: false, maxBuilds: 2 });

        assert.equal(result.status, 0, result.stderr || result.stdout);
        // 被删除的 APK 及其 mapping 都应消失
        await assert.rejects(stat(oldestApk), /ENOENT/);
        await assert.rejects(stat(oldestMapping), /ENOENT/);
        // 保留的 APK 及其 mapping 都应存在
        assert.equal((await stat(newestApk)).isFile(), true);
        assert.equal((await stat(newestMapping)).isFile(), true);
    } finally {
        await rm(buildsDir, { recursive: true, force: true });
    }
});

test('cleanup script deletes legacy mapping.txt in old mapping/ subdirectory', async () => {
    const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-cleanup-'));

    try {
        // 旧结构：mapping 放在 android/<branch>/mapping/ 目录下
        const legacyMapping = await createBuildFile(
            buildsDir,
            'android/test/mapping/IMWE_v1.2.0.100_01_01_00_00_online-release.mapping.txt',
            '2026-01-01T00:00:00Z'
        );

        const result = runCleanup(buildsDir, { dryRun: false, maxBuilds: 50 });

        assert.equal(result.status, 0, result.stderr || result.stdout);
        // 旧 mapping.txt 应被删除
        await assert.rejects(stat(legacyMapping), /ENOENT/);
        assert.match(result.stdout, /legacy mapping/);
    } finally {
        await rm(buildsDir, { recursive: true, force: true });
    }
});

test('cleanup script keeps the latest packages on each platform past max age', async () => {
    const buildsDir = await mkdtemp(join(tmpdir(), 'artifact-cleanup-'));

    try {
        const ios = [];
        const android = [];
        for (let offset = 0; offset < 6; offset += 1) {
            const build = 100 + offset;
            const day = String(offset + 1).padStart(2, '0');
            ios.push(await createBuildFile(
                buildsDir,
                `ios/dev/pre/1.2.0/IMWE-1.2.0(${build}).ipa`,
                `2020-01-${day}T00:00:00Z`
            ));
            android.push(await createBuildFile(
                buildsDir,
                `android/test/1.2.0.${build}/IMWE_v1.2.0.${build}_01_${day}_00_00_online-release.apk`,
                `2019-01-${day}T00:00:00Z`
            ));
        }

        const result = runCleanup(buildsDir, {
            dryRun: false,
            maxBuilds: 50,
            maxAgeDays: 1,
            minKeepLatest: 5,
        });

        assert.equal(result.status, 0, result.stderr || result.stdout);
        await assert.rejects(stat(ios[0]), /ENOENT/);
        await assert.rejects(stat(android[0]), /ENOENT/);
        for (const kept of [...ios.slice(1), ...android.slice(1)]) {
            assert.equal((await stat(kept)).isFile(), true, kept);
        }
        assert.match(result.stdout, /kept \(latest 5 on platform\).*IMWE-1\.2\.0\(105\)\.ipa/);
        assert.match(result.stdout, /kept \(latest 5 on platform\).*IMWE_v1\.2\.0\.105_.*\.apk/);
        assert.match(result.stdout, /deleted \(older than 1 days\).*IMWE-1\.2\.0\(100\)\.ipa/);
        assert.match(result.stdout, /deleted \(older than 1 days\).*IMWE_v1\.2\.0\.100_.*\.apk/);
    } finally {
        await rm(buildsDir, { recursive: true, force: true });
    }
});
