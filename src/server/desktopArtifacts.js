/**
 * IMWE Desktop 安装包管理。
 * 与 iOS / Android 的扫描、数据库和缓存独立，仅接收本地打包后的安装包。
 * 目录：imwe-desktop/<platform>/<env>/<arch>/<branch>/<version>/<filename>
 */

import { createHash } from 'crypto';
import { readdir, realpath, stat } from 'fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'path';
import { fileURLToPath } from 'url';
import config from './config.js';
import { formatFileSize } from './utils/format.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const extensions = {
    windows: ['.exe', '.msi', '.zip'],
    macos: ['.dmg', '.pkg', '.zip'],
};

export function getDesktopBuildsDir() {
    return resolve(projectRoot, config.buildsDir, 'imwe-desktop');
}

function requiredString(value, name) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`${name} 参数必填且必须为字符串`);
    }
    return value.trim();
}

export function normalizeDesktopEnv(value) {
    const env = requiredString(value, 'env').toLowerCase();
    if (env === 'prod') return 'production';
    if (!['pre', 'production'].includes(env)) {
        throw new Error('env 仅接受 pre / production（兼容 prod）');
    }
    return env;
}

export function normalizeDesktopPlatform(value) {
    const platform = requiredString(value, 'platform').toLowerCase();
    if (!Object.hasOwn(extensions, platform)) {
        throw new Error('platform 仅接受 windows / macos');
    }
    return platform;
}

/** 本地 Qt 流水线命名：IMWE-1.0.0-100-pre-macos-arm64.dmg。 */
export function parseDesktopFilename(filename) {
    if (typeof filename !== 'string') return null;
    const match = /^IMWE-(\d+\.\d+\.\d+)-(\d+)-(pre|prod|production)-(windows|macos)-(x64|arm64|universal)\.(zip|dmg|pkg|exe|msi)$/i.exec(filename);
    if (!match) return null;
    return {
        version: match[1],
        build: match[2],
        env: normalizeDesktopEnv(match[3]),
        platform: match[4].toLowerCase(),
        arch: match[5].toLowerCase(),
    };
}

export function buildDesktopUploadTarget({ platform, env, arch, branch, version, build, filename }) {
    const safePlatform = normalizeDesktopPlatform(platform);
    const safeEnv = normalizeDesktopEnv(env);
    // 同时拒绝 POSIX / Windows 路径、控制字符及响应头非法字符。
    if (typeof filename !== 'string' || !filename || filename.length > 240 ||
        /[\\/\x00-\x1f\x7f<>:"|?*]/.test(filename) || filename.includes('..') ||
        filename !== filename.trim() || !extensions[safePlatform].includes(extname(filename).toLowerCase())) {
        throw new Error(`文件名非法，${safePlatform} 仅支持 ${extensions[safePlatform].join(' / ')} 安装包`);
    }

    const parsed = parseDesktopFilename(filename);
    const safeArch = requiredString(arch === undefined ? parsed?.arch : arch, 'arch').toLowerCase();
    if (!['x64', 'arm64', 'universal'].includes(safeArch) ||
        (safePlatform === 'windows' && safeArch === 'universal')) {
        throw new Error('arch 仅接受 x64 / arm64（macOS 另支持 universal）');
    }
    const safeVersion = requiredString(version === undefined ? parsed?.version : version, 'version');
    if (!/^\d+\.\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.-]+)?$/.test(safeVersion) ||
        safeVersion.length > 80 || safeVersion.includes('..')) {
        throw new Error('version 格式非法，如 1.0.0 或 1.0.0.100');
    }
    if (parsed && (parsed.platform !== safePlatform || parsed.env !== safeEnv || parsed.arch !== safeArch ||
        (parsed.version !== safeVersion && `${parsed.version}.${parsed.build}` !== safeVersion))) {
        throw new Error('上传参数与安装包文件名中的平台、环境、架构或版本不一致');
    }

    const versionParts = /^(\d+\.\d+\.\d+)\.(\d+)$/.exec(safeVersion);
    if (build !== undefined && (typeof build !== 'string' || !/^\d{1,20}$/.test(build))) {
        throw new Error('build 必须为数字构建号');
    }
    const safeBuild = build || parsed?.build || versionParts?.[2] || '';
    if ((parsed && safeBuild !== parsed.build) || (versionParts && safeBuild !== versionParts[2])) {
        throw new Error('build 与文件名或版本号中的构建号不一致');
    }
    // 自定义文件名也用版本目录保存构建号，扫描后仍可还原，且不同构建不会互相覆盖。
    if (!parsed && safeBuild && !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(safeVersion)) {
        throw new Error('指定 build 时 version 需为三段或四段数字版本号');
    }
    const versionDir = !parsed && safeBuild && !versionParts ? `${safeVersion}.${safeBuild}` : safeVersion;

    if (branch !== undefined && (typeof branch !== 'string' || branch.length > 200)) {
        throw new Error('branch 参数非法');
    }
    const safeBranch = (branch || 'local').trim().replace(/^origin\//, '')
        .replace(/[\\/]+/g, '-').replace(/[^\p{L}\p{N}._() -]+/gu, '-')
        .replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^[.-]+|[.-]+$/g, '') || 'local';
    const relativePath = [safePlatform, safeEnv, safeArch, safeBranch, versionDir, filename].join('/');

    return {
        platform: safePlatform,
        env: safeEnv,
        arch: safeArch,
        branch: safeBranch,
        version: parsed?.version || versionParts?.[1] || safeVersion,
        build: safeBuild,
        filename,
        relativePath,
        directory: join(getDesktopBuildsDir(), safePlatform, safeEnv, safeArch, safeBranch, versionDir),
        absolutePath: join(getDesktopBuildsDir(), relativePath),
    };
}

export function serializeDesktopBuild(target, fileStats) {
    const downloadPath = `/download/imwe-desktop/${target.relativePath.split('/').map(encodeURIComponent).join('/')}`;
    return {
        id: createHash('sha256').update(target.relativePath).digest('hex').slice(0, 24),
        platform: target.platform,
        env: target.env,
        arch: target.arch,
        branch: target.branch,
        version: target.version,
        build: target.build,
        filename: target.filename,
        size: fileStats.size,
        sizeFormatted: formatFileSize(fileStats.size),
        uploadedAt: fileStats.mtime.toISOString(),
        relativePath: `imwe-desktop/${target.relativePath}`,
        downloadUrl: `${config.publicBaseUrl.replace(/\/$/, '')}${downloadPath}`,
    };
}

/** 不跟随安装包目录中的符号链接，避免分发构建目录外的文件。 */
export async function isDesktopPathContained(path) {
    const root = await realpath(getDesktopBuildsDir());
    const actual = await realpath(path);
    const fromRoot = relative(root, actual);
    return Boolean(fromRoot && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot));
}

export function desktopTargetFromPath(relativePath) {
    if (typeof relativePath !== 'string' || relativePath.includes('..') || relativePath.includes('\\')) {
        throw new Error('非法下载路径');
    }
    const parts = relativePath.split('/');
    if (parts.length !== 6) throw new Error('非法下载路径');
    const [platform, env, arch, branch, version, filename] = parts;
    const target = buildDesktopUploadTarget({ platform, env, arch, branch, version, filename });
    if (target.relativePath !== relativePath) throw new Error('非法下载路径');
    return target;
}

export async function listDesktopBuilds({ platform, env } = {}) {
    const builds = [];
    const root = getDesktopBuildsDir();

    async function walk(directory, segments = []) {
        let entries;
        try {
            entries = await readdir(directory, { withFileTypes: true });
        } catch (err) {
            if (err.code === 'ENOENT') return;
            throw err;
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
            if (segments.length === 0 && (platform ? entry.name !== platform : !Object.hasOwn(extensions, entry.name))) continue;
            if (segments.length === 1 && (env ? entry.name !== env : !['pre', 'production'].includes(entry.name))) continue;
            const parts = [...segments, entry.name];
            const path = join(directory, entry.name);
            if (entry.isDirectory() && parts.length < 6) {
                await walk(path, parts);
            } else if (entry.isFile() && parts.length === 6) {
                let target;
                try {
                    target = desktopTargetFromPath(parts.join('/'));
                } catch {
                    continue;
                }
                try {
                    const fileStats = await stat(path);
                    if (fileStats.size > 0) builds.push(serializeDesktopBuild(target, fileStats));
                } catch (err) {
                    if (err.code !== 'ENOENT') throw err;
                }
            }
        }
    }

    await walk(root);
    return builds.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || a.filename.localeCompare(b.filename));
}
