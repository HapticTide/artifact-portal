/**
 * IMWE Desktop 安装包上传与下载。
 * 独立于移动端页面，安装包始终由本地电脑打包。
 */

class DesktopPortal {
    constructor() {
        this.builds = [];
        this.uploadEnabled = false;
        this.uploadMaxBytes = 0;
        this.uploading = false;
        this.els = {};
    }

    async init() {
        this.cacheElements();
        this.setupTheme();
        this.bindEvents();
        await this.loadBuilds();
    }

    cacheElements() {
        const ids = [
            'theme-toggle', 'desktop-loading', 'desktop-load-error', 'desktop-load-error-text',
            'desktop-retry', 'desktop-latest', 'desktop-history', 'desktop-build-count',
            'desktop-platform-filter', 'desktop-env-filter', 'desktop-arch-filter', 'desktop-branch-filter',
            'desktop-history-list', 'desktop-history-empty', 'desktop-upload-form', 'desktop-upload-fields',
            'desktop-upload-disabled', 'desktop-upload-submit', 'desktop-upload-status', 'desktop-file-hint',
            'desktop-upload-progress-wrap', 'desktop-upload-progress', 'desktop-upload-progress-text',
            'upload-platform', 'upload-env', 'upload-arch', 'upload-branch', 'upload-version', 'upload-build',
            'upload-token', 'upload-file',
        ];
        for (const id of ids) {
            this.els[id] = document.getElementById(id);
        }
    }

    setupTheme() {
        const theme = localStorage.getItem('theme');
        if (theme === 'light' || theme === 'dark') {
            document.documentElement.setAttribute('data-theme', theme);
        }
        this.updateThemeIcon();
    }

    updateThemeIcon() {
        const theme = document.documentElement.getAttribute('data-theme');
        const isDark = theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
        this.els['theme-toggle'].querySelector('.theme-icon').textContent = isDark ? '☀️' : '🌙';
    }

    bindEvents() {
        this.els['theme-toggle'].addEventListener('click', () => {
            const theme = document.documentElement.getAttribute('data-theme');
            const isDark = theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
            const nextTheme = isDark ? 'light' : 'dark';
            document.documentElement.setAttribute('data-theme', nextTheme);
            localStorage.setItem('theme', nextTheme);
            this.updateThemeIcon();
        });
        this.els['desktop-retry'].addEventListener('click', () => this.loadBuilds());
        for (const filter of ['platform', 'env', 'arch', 'branch']) {
            this.els[`desktop-${filter}-filter`].addEventListener('change', () => this.renderHistory());
        }
        this.els['upload-platform'].addEventListener('change', () => this.updateUploadPlatform());
        this.els['upload-file'].addEventListener('change', () => this.fillFileMetadata());
        this.els['desktop-upload-form'].addEventListener('submit', event => {
            event.preventDefault();
            this.upload();
        });
    }

    async loadBuilds() {
        this.els['desktop-loading'].hidden = false;
        this.els['desktop-load-error'].hidden = true;
        this.els['desktop-retry'].disabled = true;
        try {
            const response = await fetch('/api/desktop/builds', { cache: 'no-store' });
            const payload = await response.json();
            if (!response.ok || !payload.success || !Array.isArray(payload.data?.builds)) {
                throw new Error(payload.error || '加载版本失败');
            }
            this.builds = payload.data.builds.slice().sort((a, b) =>
                new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime()
            );
            this.uploadEnabled = payload.data.uploadEnabled === true;
            this.uploadMaxBytes = payload.data.uploadMaxBytes || 0;
            this.els['desktop-upload-disabled'].hidden = this.uploadEnabled;
            this.els['desktop-upload-fields'].disabled = !this.uploadEnabled || this.uploading;
            this.updateUploadHint();
            this.updateBranches();
            this.renderLatest();
            this.renderHistory();
            this.els['desktop-latest'].hidden = false;
            this.els['desktop-history'].hidden = false;
            return true;
        } catch (err) {
            this.els['desktop-load-error-text'].textContent = err.message || '无法加载版本，请稍后重试';
            this.els['desktop-load-error'].hidden = false;
            return false;
        } finally {
            this.els['desktop-loading'].hidden = true;
            this.els['desktop-retry'].disabled = false;
        }
    }

    createElement(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    }

    platformLabel(platform) {
        return platform === 'windows' ? 'Windows' : 'macOS';
    }

    archLabel(build) {
        if (build.arch === 'universal') return 'Universal';
        if (build.arch === 'arm64') return build.platform === 'macos' ? 'Apple Silicon · ARM64' : 'ARM64';
        return build.platform === 'macos' ? 'Intel · x64' : 'x64';
    }

    createEnvBadge(env) {
        return this.createElement('span', `env-badge env-badge-${env}`,
            env === 'pre' ? '预演环境 · pre' : '生产环境 · production');
    }

    formatTime(value) {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { hour12: false });
    }

    formatSize(bytes) {
        if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
        return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
    }

    formatVersion(build) {
        // version 与 build 分开存储，展示时补齐四段；已有完整版本不重复追加。
        const version = String(build.version ?? '');
        const buildNumber = String(build.build ?? '');
        const fullVersion = /^\d+\.\d+\.\d+$/.test(version) && /^\d+$/.test(buildNumber)
            ? `${version}.${buildNumber}` : version;
        return `v${fullVersion}`;
    }

    createDownloadLink(build, compact = false) {
        const link = this.createElement('a', `btn ${compact ? 'btn-secondary' : 'btn-primary'}`,
            compact ? '下载' : `下载 ${this.platformLabel(build.platform)} 安装包`);
        // 安装包 URL 由服务端生成，额外限制协议以避免把非法链接挂到页面。
        try {
            const url = new URL(build.downloadUrl, window.location.origin);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
            link.href = url.href;
        } catch {
            return null;
        }
        link.download = build.filename;
        return link;
    }

    packageMeta(build) {
        const buildNumber = build.build ? `构建 ${build.build} · ` : '';
        return `${buildNumber}${build.branch || 'local'} · ${build.sizeFormatted || this.formatSize(build.size)} · ${this.formatTime(build.uploadedAt)}`;
    }

    latestPackages(platform, env) {
        const latest = new Map();
        for (const build of this.builds) {
            if (build.platform === platform && build.env === env && !latest.has(build.arch)) {
                latest.set(build.arch, build);
            }
        }
        return [...latest.values()];
    }

    renderLatest() {
        const container = this.els['desktop-latest'];
        container.replaceChildren();
        for (const platform of ['windows', 'macos']) {
            for (const env of ['production', 'pre']) {
                const card = this.createElement('article', 'card');
                const header = this.createElement('div', 'card-header');
                header.appendChild(this.createElement('h3', 'card-title', this.platformLabel(platform)));
                header.appendChild(this.createEnvBadge(env));
                card.appendChild(header);
                const packages = this.latestPackages(platform, env);
                if (!packages.length) {
                    card.appendChild(this.createElement('p', 'desktop-message', '暂无安装包'));
                }
                for (const build of packages) {
                    const item = this.createElement('div', 'desktop-package');
                    const heading = this.createElement('div', 'desktop-package-heading');
                    heading.appendChild(this.createElement('span', 'desktop-package-version', this.formatVersion(build)));
                    heading.appendChild(this.createElement('span', 'desktop-package-arch', this.archLabel(build)));
                    item.appendChild(heading);
                    item.appendChild(this.createElement('p', 'desktop-package-meta', this.packageMeta(build)));
                    item.appendChild(this.createElement('p', 'desktop-package-filename', build.filename));
                    const link = this.createDownloadLink(build);
                    if (link) item.appendChild(link);
                    card.appendChild(item);
                }
                container.appendChild(card);
            }
        }
    }

    updateBranches() {
        const select = this.els['desktop-branch-filter'];
        const current = select.value;
        select.replaceChildren();
        const all = this.createElement('option', '', '全部分支');
        all.value = '';
        select.appendChild(all);
        const branches = [...new Set(this.builds.map(build => build.branch || 'local'))].sort();
        for (const branch of branches) {
            const option = this.createElement('option', '', branch);
            option.value = branch;
            select.appendChild(option);
        }
        select.value = branches.includes(current) ? current : '';
    }

    filteredBuilds() {
        return this.builds.filter(build => ['platform', 'env', 'arch', 'branch'].every(filter => {
            const value = this.els[`desktop-${filter}-filter`].value;
            return !value || (build[filter] || (filter === 'branch' ? 'local' : '')) === value;
        }));
    }

    renderHistory() {
        const container = this.els['desktop-history-list'];
        container.replaceChildren();
        const builds = this.filteredBuilds();
        this.els['desktop-build-count'].textContent = `${builds.length} 个安装包`;
        this.els['desktop-history-empty'].hidden = builds.length > 0;
        for (const build of builds) {
            const row = this.createElement('div', 'desktop-history-item');
            const info = this.createElement('div', 'desktop-history-info');
            const title = this.createElement('div', 'desktop-history-title');
            title.appendChild(this.createElement('strong', '', `${this.platformLabel(build.platform)} ${this.formatVersion(build)}`));
            title.appendChild(this.createEnvBadge(build.env));
            title.appendChild(this.createElement('span', 'desktop-package-arch', this.archLabel(build)));
            info.appendChild(title);
            info.appendChild(this.createElement('p', 'desktop-package-meta', this.packageMeta(build)));
            info.appendChild(this.createElement('p', 'desktop-package-filename', build.filename));
            row.appendChild(info);
            const link = this.createDownloadLink(build, true);
            if (link) row.appendChild(link);
            container.appendChild(row);
        }
    }

    updateUploadPlatform(arch) {
        const platform = this.els['upload-platform'].value;
        const select = this.els['upload-arch'];
        select.replaceChildren();
        const arches = platform === 'macos' ? ['arm64', 'x64', 'universal'] : ['x64', 'arm64'];
        for (const value of arches) {
            const option = this.createElement('option', '', this.archLabel({ platform, arch: value }));
            option.value = value;
            select.appendChild(option);
        }
        select.value = arches.includes(arch) ? arch : arches[0];
        this.els['upload-file'].accept = platform === 'macos' ? '.dmg,.pkg,.zip' : '.exe,.msi,.zip';
        this.updateUploadHint();
    }

    updateUploadHint() {
        const platform = this.els['upload-platform'].value;
        const formats = platform === 'macos' ? 'macOS 支持 .dmg、.pkg、.zip' : 'Windows 支持 .exe、.msi、.zip';
        const limit = this.uploadMaxBytes ? `，单文件上限 ${this.formatSize(this.uploadMaxBytes)}` : '';
        this.els['desktop-file-hint'].textContent = formats + limit;
    }

    fillFileMetadata() {
        const file = this.els['upload-file'].files[0];
        if (!file) return;
        // 与本地 Qt 打包脚本的命名约定一致，环境来自明确的文件名标记。
        const match = file.name.match(/^IMWE-(.+)-(\d+)-(pre|prod|production)-(windows|macos)-(x64|arm64|universal)\.(exe|msi|zip|dmg|pkg)$/i);
        if (!match) return;
        this.els['upload-version'].value = match[1];
        this.els['upload-build'].value = match[2];
        this.els['upload-env'].value = match[3].toLowerCase() === 'pre' ? 'pre' : 'production';
        this.els['upload-platform'].value = match[4].toLowerCase();
        this.updateUploadPlatform(match[5].toLowerCase());
    }

    setUploadStatus(message, status) {
        this.els['desktop-upload-status'].textContent = message;
        this.els['desktop-upload-status'].dataset.status = status;
        this.els['desktop-upload-status'].hidden = !message;
    }

    validateUpload() {
        const file = this.els['upload-file'].files[0];
        const platform = this.els['upload-platform'].value;
        if (!file) throw new Error('请选择安装包');
        if (!['windows', 'macos'].includes(platform)) throw new Error('请选择系统');
        if (!['pre', 'production'].includes(this.els['upload-env'].value)) throw new Error('请选择预演环境或生产环境');
        if (!this.els['upload-version'].value.trim()) throw new Error('请输入版本号');
        if (!this.els['upload-token'].value.trim()) throw new Error('请输入上传 Token');
        const allowed = platform === 'macos' ? /\.(dmg|pkg|zip)$/i : /\.(exe|msi|zip)$/i;
        if (!allowed.test(file.name)) throw new Error('安装包格式与所选系统不匹配');
        if (!file.size) throw new Error('安装包不能为空');
        if (this.uploadMaxBytes && file.size > this.uploadMaxBytes) {
            throw new Error(`安装包超过 ${this.formatSize(this.uploadMaxBytes)} 大小限制`);
        }
        return file;
    }

    sendUpload(file) {
        const params = new URLSearchParams({ filename: file.name });
        for (const key of ['platform', 'env', 'arch', 'branch', 'version', 'build']) {
            const value = this.els[`upload-${key}`].value.trim();
            if (value) params.set(key, value);
        }
        const token = this.els['upload-token'].value.trim();
        // Token 仅用于当前请求，不写入浏览器存储或 URL。
        this.els['upload-token'].value = '';
        return new Promise((resolve, reject) => {
            const request = new XMLHttpRequest();
            request.open('POST', `/api/upload/desktop?${params}`);
            request.setRequestHeader('Content-Type', 'application/octet-stream');
            request.setRequestHeader('Authorization', `Bearer ${token}`);
            request.timeout = 30 * 60 * 1000;
            request.upload.addEventListener('progress', event => {
                if (!event.lengthComputable) return;
                const percent = Math.min(100, Math.round(event.loaded / event.total * 100));
                this.els['desktop-upload-progress'].value = percent;
                this.els['desktop-upload-progress-text'].textContent = percent === 100
                    ? '上传完成，正在保存安装包...' : `正在上传 ${percent}%`;
            });
            request.addEventListener('load', () => {
                let payload;
                try {
                    payload = JSON.parse(request.responseText);
                } catch {
                    reject(new Error(`上传失败（HTTP ${request.status}），请检查服务状态`));
                    return;
                }
                if (request.status >= 200 && request.status < 300 && payload.success) {
                    resolve(payload.data);
                } else {
                    reject(new Error(payload.error || `上传失败（HTTP ${request.status}）`));
                }
            });
            request.addEventListener('error', () => reject(new Error('网络连接失败，请检查网络后重试')));
            request.addEventListener('timeout', () => reject(new Error('上传超时，请重试')));
            request.addEventListener('abort', () => reject(new Error('上传已取消')));
            request.send(file);
        });
    }

    async upload() {
        if (this.uploading || !this.uploadEnabled) return;
        let file;
        try {
            file = this.validateUpload();
        } catch (err) {
            this.setUploadStatus(err.message, 'error');
            return;
        }
        this.uploading = true;
        this.els['desktop-upload-fields'].disabled = true;
        this.els['desktop-upload-submit'].textContent = '正在上传...';
        this.els['desktop-upload-progress-wrap'].hidden = false;
        this.els['desktop-upload-progress'].value = 0;
        this.els['desktop-upload-progress-text'].textContent = '正在上传 0%';
        this.setUploadStatus('', '');
        try {
            await this.sendUpload(file);
            this.els['upload-file'].value = '';
            this.els['desktop-upload-progress'].value = 100;
            this.els['desktop-upload-progress-text'].textContent = '上传完成';
            const loaded = await this.loadBuilds();
            this.setUploadStatus(loaded ? '上传成功，版本列表已更新。' : '上传成功。版本列表刷新失败，请点击重新加载。', 'success');
        } catch (err) {
            this.setUploadStatus(err.message || '上传失败，请重试', 'error');
        } finally {
            this.uploading = false;
            this.els['desktop-upload-fields'].disabled = !this.uploadEnabled;
            this.els['desktop-upload-submit'].textContent = '上传安装包';
            this.els['desktop-upload-progress-wrap'].hidden = true;
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.desktopPortal = new DesktopPortal();
    window.desktopPortal.init();
});
