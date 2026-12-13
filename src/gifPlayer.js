/*jshint esversion: 8 */

const DEFAULT_CACHE_BUDGET_BYTES = 96 * 1024 * 1024; // 96 MB

class GifPlayer {
    constructor(canvas, options = {}) {
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d", { alpha: true });
        this.onFrameChange = options.onFrameChange || (() => {});
        this.onPlayStateChange = options.onPlayStateChange || (() => {});
        this.cacheBudgetBytes = options.cacheBudgetBytes || DEFAULT_CACHE_BUDGET_BYTES;

        this.decoder = null;
        this.abortController = null;
        this.frameCount = 0;
        this.naturalWidth = 0;
        this.naturalHeight = 0;

        this.currentIndex = 0;
        this.playing = false;
        this.destroyed = false;

        this.rafId = null;
        this.lastTickTime = 0;
        this.elapsedMs = 0;
        this.frameDurations = [];

        // 小～中尺寸動圖快取 ImageBitmap（循環省 CPU、切幀零延遲）；超大動圖改按需串流解碼
        this.useBitmapCache = false;
        this.bitmapCache = [];

        // 解碼請求合併，避免快速切幀時排隊卡頓
        this.isDecoding = false;
        this.pendingIndex = null;
    }

    static getMimeType(src, fileName = "") {
        let target = fileName || "";
        if (!target && src) {
            try {
                const parsed = new URL(src);
                target = parsed.protocol === "image:"
                    ? (parsed.searchParams.get("file") || parsed.searchParams.get("path") || "")
                    : parsed.pathname;
            } catch (_) {
                target = src;
            }
        }
        const lower = target.toLowerCase();
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".png")) return "image/png";
        return null;
    }

    static normalizeDelay(durationUs) {
        // 比照 Chromium 對 GIF / WebP / APNG 的慣例：<= 10ms 視為 100ms (10 FPS)，避免影響 60 FPS 動圖
        if (!durationUs || durationUs <= 10000) return 100;
        return durationUs / 1000;
    }

    static async readSourceBytes(src, signal) {
        const response = await fetch(src, { signal });
        if (!response.ok) {
            throw new Error(`讀取圖片失敗 (${response.status}): ${src}`);
        }
        return new Uint8Array(await response.arrayBuffer());
    }

    /**
     * 載入並初始化動圖解碼器
     * @param {{ url?: string, data?: Uint8Array | ArrayBuffer, mimeType?: string }} source
     * @returns {Promise<{ isAnimated: boolean, width?: number, height?: number, frameCount?: number }>}
     */
    async load({ url, data, mimeType } = {}) {
        if (this.destroyed) {
            return { isAnimated: false };
        }
        if (typeof ImageDecoder === "undefined") {
            return { isAnimated: false };
        }

        const resolvedMime = mimeType || GifPlayer.getMimeType(url);
        if (!resolvedMime) {
            return { isAnimated: false };
        }

        const supported = await ImageDecoder.isTypeSupported(resolvedMime);
        if (!supported || this.destroyed) {
            return { isAnimated: false };
        }

        let bytes = data;
        if (!bytes) {
            if (!url) return { isAnimated: false };
            this.abortController = new AbortController();
            try {
                bytes = await GifPlayer.readSourceBytes(url, this.abortController.signal);
            } finally {
                this.abortController = null;
            }
        }
        if (this.destroyed) {
            return { isAnimated: false };
        }

        const decoder = new ImageDecoder({ data: bytes, type: resolvedMime });
        this.decoder = decoder;

        await decoder.tracks.ready;
        await decoder.completed;
        if (this.destroyed) {
            this._closeDecoder();
            return { isAnimated: false };
        }

        const track = decoder.tracks.selectedTrack;
        this.frameCount = track ? track.frameCount : 0;
        if (this.frameCount <= 1) {
            this._closeDecoder();
            return { isAnimated: false };
        }

        const firstResult = await decoder.decode({ frameIndex: 0 });
        const firstFrame = firstResult.image;
        try {
            if (this.destroyed) {
                return { isAnimated: false };
            }

            this.naturalWidth = firstFrame.displayWidth;
            this.naturalHeight = firstFrame.displayHeight;
            this.canvas.width = this.naturalWidth;
            this.canvas.height = this.naturalHeight;

            const estimatedBytes = this.naturalWidth * this.naturalHeight * 4 * this.frameCount;
            this.useBitmapCache = estimatedBytes <= this.cacheBudgetBytes;
            this.bitmapCache = this.useBitmapCache ? new Array(this.frameCount).fill(null) : [];
            this.frameDurations = new Array(this.frameCount).fill(null);
            this.frameDurations[0] = GifPlayer.normalizeDelay(firstFrame.duration);

            this.ctx.clearRect(0, 0, this.naturalWidth, this.naturalHeight);
            this.ctx.drawImage(firstFrame, 0, 0);

            if (this.useBitmapCache) {
                const bitmap = await createImageBitmap(firstFrame);
                if (!this.destroyed) {
                    this.bitmapCache[0] = bitmap;
                } else {
                    bitmap.close();
                }
            }
        } finally {
            firstFrame.close();
        }

        if (this.destroyed) {
            return { isAnimated: false };
        }

        this.currentIndex = 0;
        this.onFrameChange(0, this.frameCount);

        return {
            isAnimated: true,
            width: this.naturalWidth,
            height: this.naturalHeight,
            frameCount: this.frameCount,
        };
    }

    play() {
        if (this.destroyed || this.frameCount <= 1 || this.playing) return;
        this.playing = true;
        this.lastTickTime = performance.now();
        this.elapsedMs = 0;
        this.onPlayStateChange(true);
        this._scheduleTick();
    }

    pause() {
        if (!this.playing) return;
        this.playing = false;
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        this.onPlayStateChange(false);
    }

    togglePlay() {
        if (this.playing) {
            this.pause();
        } else {
            this.play();
        }
    }

    step(delta) {
        if (this.destroyed || this.frameCount <= 1) return;
        this.pause();
        const target = ((this.currentIndex + delta) % this.frameCount + this.frameCount) % this.frameCount;
        this.seekTo(target);
    }

    seekTo(index) {
        if (this.destroyed || this.frameCount <= 1) return;
        const target = Math.max(0, Math.min(this.frameCount - 1, index));
        this.currentIndex = target;
        this.onFrameChange(target, this.frameCount);
        this._renderFrame(target);
    }

    _scheduleTick() {
        if (!this.playing || this.destroyed) return;
        this.rafId = requestAnimationFrame((now) => {
            if (!this.playing || this.destroyed) return;

            if (this.isDecoding) {
                this.lastTickTime = now;
                this._scheduleTick();
                return;
            }

            const dt = Math.min(now - this.lastTickTime, 100);
            this.lastTickTime = now;
            this.elapsedMs += dt;

            const curDelay = this.frameDurations[this.currentIndex] ?? 100;
            if (this.elapsedMs >= curDelay) {
                this.elapsedMs = Math.min(Math.max(0, this.elapsedMs - curDelay), curDelay);
                const nextIndex = (this.currentIndex + 1) % this.frameCount;
                this.currentIndex = nextIndex;
                this.onFrameChange(nextIndex, this.frameCount);
                this._renderFrame(nextIndex);
            }

            this._scheduleTick();
        });
    }

    async _renderFrame(index) {
        if (this.destroyed || !this.decoder) return;

        // 正在解碼時一律排入 pendingIndex，避免命中快取直接繪製後被舊解碼結果覆蓋
        if (this.isDecoding) {
            this.pendingIndex = index;
            return;
        }

        const cached = this.useBitmapCache ? this.bitmapCache[index] : null;
        if (cached) {
            this.ctx.clearRect(0, 0, this.naturalWidth, this.naturalHeight);
            this.ctx.drawImage(cached, 0, 0);
            return;
        }

        this.isDecoding = true;
        let target = index;
        try {
            while (!this.destroyed && this.decoder) {
                const hit = this.useBitmapCache ? this.bitmapCache[target] : null;
                if (hit) {
                    this.ctx.clearRect(0, 0, this.naturalWidth, this.naturalHeight);
                    this.ctx.drawImage(hit, 0, 0);
                } else {
                    const result = await this.decoder.decode({ frameIndex: target });
                    const frame = result.image;
                    try {
                        if (this.destroyed) return;
                        this.frameDurations[target] = GifPlayer.normalizeDelay(frame.duration);

                        if (this.pendingIndex === null || this.pendingIndex === target) {
                            this.ctx.clearRect(0, 0, this.naturalWidth, this.naturalHeight);
                            this.ctx.drawImage(frame, 0, 0);
                        }

                        if (this.useBitmapCache && !this.bitmapCache[target]) {
                            const bitmap = await createImageBitmap(frame);
                            if (!this.destroyed) {
                                this.bitmapCache[target] = bitmap;
                            } else {
                                bitmap.close();
                            }
                        }
                    } finally {
                        frame.close();
                    }
                }

                if (this.pendingIndex !== null && this.pendingIndex !== target) {
                    target = this.pendingIndex;
                    this.pendingIndex = null;
                } else {
                    this.pendingIndex = null;
                    break;
                }
            }
        } catch (error) {
            if (!this.destroyed) {
                console.error("[GifPlayer] 解碼幀失敗:", error);
            }
        } finally {
            this.isDecoding = false;
        }
    }

    _closeDecoder() {
        if (this.decoder) {
            try {
                this.decoder.close();
            } catch (_) {}
            this.decoder = null;
        }
    }

    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.pause();

        if (this.abortController) {
            try {
                this.abortController.abort();
            } catch (_) {}
            this.abortController = null;
        }

        this._closeDecoder();

        for (const bitmap of this.bitmapCache) {
            if (bitmap) {
                try {
                    bitmap.close();
                } catch (_) {}
            }
        }
        this.bitmapCache = [];
        this.canvas.width = 0;
        this.canvas.height = 0;
    }
}

module.exports = GifPlayer;
