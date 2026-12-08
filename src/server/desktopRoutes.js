/**
 * IMWE Desktop 上传 / 下载路由。
 * 桌面产物不进入移动端构建扫描，也不修改 iOS / Android 的鉴权与下载白名单。
 */

import { Router } from 'express';
import { timingSafeEqual, randomUUID } from 'crypto';
import { createWriteStream } from 'fs';
import { mkdir, rename, rm, stat } from 'fs/promises';
import { join } from 'path';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import config from './config.js';
import {
    buildDesktopUploadTarget,
    desktopTargetFromPath,
    getDesktopBuildsDir,
    isDesktopPathContained,
    listDesktopBuilds,
    normalizeDesktopEnv,
    normalizeDesktopPlatform,
    serializeDesktopBuild,
} from './desktopArtifacts.js';

const router = Router();

function tokenMatches(value) {
    if (!value || !config.desktopUploadToken) return false;
    const received = Buffer.from(value);
    const expected = Buffer.from(config.desktopUploadToken);
    return received.length === expected.length && timingSafeEqual(received, expected);
}

function isDesktopUploadAuthorized(req) {
    const authorization = req.get('authorization') || '';
    const bearerToken = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    return [bearerToken, req.get('x-upload-token'), req.get('x-upload-password')].some(tokenMatches);
}

async function receiveDesktopFile(req, tempPath) {
    let size = 0;
    const limiter = new Transform({
        transform(chunk, encoding, callback) {
            size += chunk.length;
            if (size > config.uploadMaxBytes) {
                const error = new Error('上传文件超过大小限制');
                error.status = 413;
                callback(error);
            } else {
                callback(null, chunk);
            }
        },
    });
    const onAbort = () => limiter.destroy(new Error('上传已中断'));
    const onError = error => limiter.destroy(error);
    req.once('aborted', onAbort);
    req.once('error', onError);

    try {
        // 请求流不加入 pipeline，超限时仍可返回 413 JSON，并回收临时文件。
        const writing = pipeline(limiter, createWriteStream(tempPath, { flags: 'wx' }));
        req.pipe(limiter);
        await writing;
        return size;
    } finally {
        req.unpipe(limiter);
        req.removeListener('aborted', onAbort);
        req.removeListener('error', onError);
        if (!req.destroyed) req.resume();
    }
}

/**
 * POST /api/upload/desktop
 * 兼容 Qt 本地流水线：POST /api/upload?platform=windows|macos&env=pre|prod&fileName=...
 * 原始二进制；Bearer / X-Upload-Token / X-Upload-Password。
 */
async function uploadDesktop(req, res) {
    let tempPath = null;
    try {
        if (!config.desktopUploadToken) {
            return res.status(503).json({ success: false, error: '桌面端上传功能未配置' });
        }
        if (!isDesktopUploadAuthorized(req)) {
            return res.status(401).json({ success: false, error: '上传鉴权失败' });
        }

        let target;
        try {
            target = buildDesktopUploadTarget({
                ...req.query,
                filename: req.query.filename ?? req.query.fileName ?? req.get('x-artifact-filename'),
            });
        } catch (err) {
            return res.status(400).json({ success: false, error: err.message });
        }

        const contentLength = Number(req.get('content-length') || 0);
        if (contentLength > config.uploadMaxBytes) {
            return res.status(413).json({ success: false, error: '上传文件超过大小限制' });
        }
        if ((req.get('content-type') || '').toLowerCase().startsWith('multipart/')) {
            return res.status(415).json({ success: false, error: '请以原始二进制上传安装包（application/octet-stream）' });
        }

        const tempDir = join(getDesktopBuildsDir(), '.uploads');
        await mkdir(tempDir, { recursive: true });
        await mkdir(target.directory, { recursive: true });
        if (!await isDesktopPathContained(tempDir) || !await isDesktopPathContained(target.directory)) {
            return res.status(403).json({ success: false, error: '非法存储路径' });
        }
        tempPath = join(tempDir, `${randomUUID()}.tmp`);
        const size = await receiveDesktopFile(req, tempPath);
        if (!size) {
            await rm(tempPath, { force: true });
            tempPath = null;
            return res.status(400).json({ success: false, error: '上传文件为空' });
        }

        // 文件接收完整后原子替换，相同文件重传不会暴露半成品。
        const fileStats = await stat(tempPath);
        await rename(tempPath, target.absolutePath);
        tempPath = null;
        const build = serializeDesktopBuild(target, fileStats);
        res.json({ success: true, data: build, downloadUrl: build.downloadUrl });
    } catch (err) {
        if (tempPath) await rm(tempPath, { force: true }).catch(() => {});
        console.error('上传 IMWE Desktop 安装包失败:', err.message);
        if (!res.headersSent && !res.destroyed) {
            res.status(err.status || 500).json({ success: false, error: err.status ? err.message : '上传失败，请重试' });
        }
    }
}

router.post('/api/upload/desktop', uploadDesktop);
router.post('/api/upload', uploadDesktop);

router.get('/api/desktop/builds', async (req, res) => {
    try {
        let platform;
        let env;
        try {
            if (req.query.platform !== undefined) platform = normalizeDesktopPlatform(req.query.platform);
            if (req.query.env !== undefined) env = normalizeDesktopEnv(req.query.env);
        } catch (err) {
            return res.status(400).json({ success: false, error: err.message });
        }
        const builds = await listDesktopBuilds({ platform, env });
        res.json({
            success: true,
            data: {
                builds,
                uploadEnabled: Boolean(config.desktopUploadToken),
                uploadMaxBytes: config.uploadMaxBytes,
            },
        });
    } catch (err) {
        console.error('读取 IMWE Desktop 安装包失败:', err.message);
        res.status(500).json({ success: false, error: '读取桌面端版本失败' });
    }
});

router.get('/download/imwe-desktop/*', async (req, res) => {
    let target;
    try {
        target = desktopTargetFromPath(req.params[0]);
    } catch {
        return res.status(403).json({ success: false, error: '非法下载路径' });
    }
    try {
        if (!await isDesktopPathContained(target.absolutePath) || !(await stat(target.absolutePath)).isFile()) {
            return res.status(404).json({ success: false, error: '安装包不存在' });
        }
        // Express sendFile 原生支持 HEAD、Range 和断点续传。
        res.download(target.absolutePath, target.filename, err => {
            if (!err) return;
            if (!res.headersSent) {
                res.status(err.status || 500).json({ success: false, error: '安装包下载失败' });
            } else {
                res.destroy();
            }
        });
    } catch (err) {
        const status = err.code === 'ENOENT' ? 404 : 500;
        res.status(status).json({ success: false, error: status === 404 ? '安装包不存在' : '安装包下载失败' });
    }
});

export default router;
