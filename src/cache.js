/*jshint esversion: 8 */
const { ipcRenderer } = require("electron");

function getCandidateAnimatedMime(src) {
    if (!src) return null;
    let target = src;
    try {
        const parsed = new URL(src);
        target = parsed.protocol === "image:"
            ? (parsed.searchParams.get("file") || parsed.searchParams.get("path") || "")
            : parsed.pathname;
    } catch (_) {}
    const lower = target.toLowerCase();
    if (lower.endsWith(".gif")) return "image/gif";
    if (lower.endsWith(".webp")) return "image/webp";
    if (lower.endsWith(".png")) return "image/png";
    return null;
}

// 檢查 WebP 檔頭的 VP8X 動畫旗標（0x02）
function isAnimatedWebp(bytes) {
    if (bytes.length < 21) return false;
    // "RIFF" .... "WEBP" "VP8X"
    const isRiffWebp =
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
    if (!isRiffWebp) return false;
    const isVp8x =
        bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58;
    return isVp8x && (bytes[20] & 0x02) !== 0;
}

// 檢查 PNG 在第一個 IDAT 前是否存在 acTL chunk 且幀數 > 1（APNG）
function isAnimatedPng(bytes) {
    if (bytes.length < 33) return false;
    // PNG 簽章：89 50 4E 47 0D 0A 1A 0A
    if (
        bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4E || bytes[3] !== 0x47 ||
        bytes[4] !== 0x0D || bytes[5] !== 0x0A || bytes[6] !== 0x1A || bytes[7] !== 0x0A
    ) {
        return false;
    }

    let offset = 8;
    while (offset + 8 <= bytes.length) {
        const length = (
            (bytes[offset] << 24) |
            (bytes[offset + 1] << 16) |
            (bytes[offset + 2] << 8) |
            bytes[offset + 3]
        ) >>> 0;
        const t0 = bytes[offset + 4];
        const t1 = bytes[offset + 5];
        const t2 = bytes[offset + 6];
        const t3 = bytes[offset + 7];

        // "acTL"
        if (t0 === 0x61 && t1 === 0x63 && t2 === 0x54 && t3 === 0x4C) {
            if (length >= 4 && offset + 12 <= bytes.length) {
                const numFrames = (
                    (bytes[offset + 8] << 24) |
                    (bytes[offset + 9] << 16) |
                    (bytes[offset + 10] << 8) |
                    bytes[offset + 11]
                ) >>> 0;
                return numFrames > 1;
            }
            return false;
        }
        // 遇到 "IDAT" 或 "IEND" 代表沒有 acTL，即靜態 PNG
        if (
            (t0 === 0x49 && t1 === 0x44 && t2 === 0x41 && t3 === 0x54) ||
            (t0 === 0x49 && t1 === 0x45 && t2 === 0x4E && t3 === 0x44)
        ) {
            return false;
        }

        const nextOffset = offset + 12 + length;
        if (nextOffset <= offset) break;
        offset = nextOffset;
    }
    return false;
}

function isAnimatedBytes(bytes, mimeType) {
    if (mimeType === "image/gif") return true;
    if (mimeType === "image/webp") return isAnimatedWebp(bytes);
    if (mimeType === "image/png") return isAnimatedPng(bytes);
    return false;
}

function loadImageElement(src, key) {
    const img = new Image();
    return new Promise((resolve, reject) => {
        img.onload = () => resolve(img);
        img.onerror = (error) => reject(new Error(`圖片載入失敗: ${key} - ${error}`));
        img.src = src;
    });
}

class ImageCache {
    constructor(options = {}) {
        // 快取配置
        this.config = {
            // 同一資料夾中往前往後快取的圖片數量
            sameGroupPreloadCount: options.sameGroupPreloadCount || 3,
            // 其他資料夾往前往後快取的數量
            otherGroupPreloadCount: options.otherGroupPreloadCount || 1,
            // 在第一頁時的快取窗口大小
            firstPageWindowSize: options.firstPageWindowSize || 1,
            // 最大重試次數
            maxRetries: options.maxRetries || 3,
            // 重試間隔（毫秒）
            retryDelay: options.retryDelay || 1000
        };

        // 快取存儲
        this.cache = new Map();
        // 進行中的載入請求（同 key 合併去重）
        this.inFlight = new Map();
        // 快取版本號（clearCache 時遞增，用來丟棄過期中的非同步請求）
        this.generation = 0;
        
        // 當前狀態
        this.currentbookId = null;
        this.currentImageId = null;
        this.lastVisitedBookId = null;
        this.groupsCount = 0; // 改為僅存儲數量，而非整個陣列
        this.currentBookInfo = null;
    }

    // 初始化快取，設置資料夾數量
    initialize(groupsCount) {
        this.groupsCount = typeof groupsCount === 'number' ? groupsCount : 
                          (Array.isArray(groupsCount) ? groupsCount.length : 0);
    }

    // 設定當前書本信息
    setCurrentBookInfo(bookInfo, bookId) {
        this.currentBookInfo = bookInfo;
        this.currentbookId = bookId;
    }

    // 取得快取鍵
    getCacheKey(bookId, imageId) {
        return `${bookId}:${imageId}`;
    }

    // 檢查圖片是否在快取中
    hasImage(bookId, imageId) {
        const key = this.getCacheKey(bookId, imageId);
        return this.cache.has(key);
    }

    // 從快取獲取圖片
    getImage(bookId, imageId) {
        const key = this.getCacheKey(bookId, imageId);
        if (this.cache.has(key)) {
            console.log(`Cache hit: ${key}`);
            return this.cache.get(key);
        }
        return null;
    }

    // 獲取並快取單張圖片（合併同 key 併發請求）
    fetchAndCacheImage(bookId, imageId) {
        const key = this.getCacheKey(bookId, imageId);
        if (this.inFlight.has(key)) {
            return this.inFlight.get(key);
        }

        const gen = this.generation;
        const promise = this._fetchWithRetry(bookId, imageId, key, gen, 0).finally(() => {
            if (this.inFlight.get(key) === promise) {
                this.inFlight.delete(key);
            }
        });
        this.inFlight.set(key, promise);
        return promise;
    }

    async _fetchWithRetry(bookId, imageId, key, gen, retryCount = 0) {
        console.log(`Fetching image: ${key}`);

        try {
            // 通過 IPC 從主進程獲取圖片路徑
            const response = await ipcRenderer.invoke('image:getImagePath', {
                index: bookId,
                page: imageId
            });

            if (gen !== this.generation) {
                return null;
            }

            if (!response || !response.path) {
                throw new Error(`無法獲取圖片路徑: ${key}`);
            }

            // 可能為動圖的格式（GIF / WebP / APNG）：一次 fetch 並依檔頭分流，避免重複讀檔或解 ZIP
            const candidateMime = getCandidateAnimatedMime(response.path);
            if (candidateMime) {
                const res = await fetch(response.path);
                if (!res.ok) {
                    throw new Error(`圖片載入失敗 (${res.status}): ${key}`);
                }
                const data = new Uint8Array(await res.arrayBuffer());
                if (gen !== this.generation) {
                    return null;
                }

                if (isAnimatedBytes(data, candidateMime)) {
                    const entry = { type: "animated", mimeType: candidateMime, data, url: response.path };
                    this._setCacheEntry(key, entry);
                    return entry;
                }

                // 靜態 WebP / PNG：用已取得的 bytes 轉 Blob URL 交給原生 <img>，不重讀檔案
                const blobUrl = URL.createObjectURL(new Blob([data], { type: candidateMime }));
                try {
                    const loadedImg = await loadImageElement(blobUrl, key);
                    if (gen !== this.generation) {
                        URL.revokeObjectURL(blobUrl);
                        return null;
                    }
                    const entry = { type: "image", element: loadedImg, url: response.path, blobUrl };
                    this._setCacheEntry(key, entry);
                    return entry;
                } catch (imgErr) {
                    URL.revokeObjectURL(blobUrl);
                    throw imgErr;
                }
            }

            const loadedImg = await loadImageElement(response.path, key);
            if (gen !== this.generation) {
                return null;
            }
            const entry = { type: "image", element: loadedImg, url: response.path };
            this._setCacheEntry(key, entry);
            return entry;

        } catch (error) {
            if (gen !== this.generation) {
                return null;
            }
            console.error(`圖片載入錯誤 (${key}):`, error);

            // 實現重試邏輯
            if (retryCount < this.config.maxRetries) {
                console.log(`重試 (${retryCount + 1}/${this.config.maxRetries}): ${key}`);

                // 等待重試間隔
                await new Promise(resolve => setTimeout(resolve, this.config.retryDelay));
                if (gen !== this.generation) {
                    return null;
                }

                // 遞迴調用自身進行重試
                return this._fetchWithRetry(bookId, imageId, key, gen, retryCount + 1);
            } else {
                console.error(`已達到最大重試次數，無法載入圖片: ${key}`);
                throw error; // 重試失敗後拋出錯誤
            }
        }
    }

    // 根據當前位置更新快取窗口
    async updateCacheWindow(bookId, imageId) {
        const isFirstEntryIntoBook = this.lastVisitedBookId !== bookId;

        this.currentbookId = bookId;
        this.currentImageId = imageId;
        
        // 清除可能不再需要的快取項目
        this.pruneCache(isFirstEntryIntoBook);
        
        // 計算需要快取的圖片清單
        const imagesToCache = this.calculateCacheList(bookId, imageId, isFirstEntryIntoBook);
        
        // 非同步載入所有需要的圖片
        const cachePromises = [];
        for (const item of imagesToCache) {
            if (!this.hasImage(item.bookId, item.imageId)) {
                cachePromises.push(this.fetchAndCacheImage(item.bookId, item.imageId));
            }
        }
        
        // 等待所有快取操作完成
        if (cachePromises.length > 0) {
            await Promise.allSettled(cachePromises);
        }

        this.lastVisitedBookId = bookId;
    }
    
    // 計算需要快取的圖片列表
    calculateCacheList(bookId, imageId, isFirstEntryIntoBook = false) {
        const result = [];
        
        if (this.groupsCount <= 0 || !this.currentBookInfo) {
            return result;
        }
        
        const totalGroups = this.groupsCount; // 使用存儲的數量，而非陣列長度
        const totalImages = this.currentBookInfo.length;
        
        // 圖片數量為 0 時直接返回，避免模數運算產生 NaN
        if (totalImages === 0) {
            return result;
        }
        
        const useFirstPageWindow = isFirstEntryIntoBook;
        
        // 同一資料夾內的快取範圍
        let sameGroupRange = useFirstPageWindow 
            ? this.config.firstPageWindowSize 
            : this.config.sameGroupPreloadCount;
        
        // 其他資料夾的快取範圍
        let otherGroupRange = this.config.otherGroupPreloadCount;
        
        // 限制範圍不超過可用數量的一半，避免環繞時產生重複
        sameGroupRange = Math.min(sameGroupRange, Math.floor((totalImages - 1) / 2));
        otherGroupRange = Math.min(otherGroupRange, Math.floor((totalGroups - 1) / 2));
        
        // 1. 快取當前圖片
        result.push({ bookId, imageId });
        
        // 2. 同一資料夾內往前往後的圖片
        for (let i = 1; i <= sameGroupRange; i++) {
            // 往前
            const prevImageId = (imageId - i + totalImages) % totalImages;
            if (prevImageId !== imageId) {
                result.push({ bookId, imageId: prevImageId });
            }
            
            // 往後
            const nextImageId = (imageId + i) % totalImages;
            if (nextImageId !== imageId) {
                result.push({ bookId, imageId: nextImageId });
            }
        }
        
        for (let j = 1; j <= otherGroupRange; j++) {
            // 往前的資料夾
            const prevGroupId = (bookId - j + totalGroups) % totalGroups;
            if (prevGroupId !== bookId) {
                result.push({ bookId: prevGroupId, imageId: 0 });
            }
            
            // 往後的資料夾
            const nextGroupId = (bookId + j) % totalGroups;
            if (nextGroupId !== bookId) {
                result.push({ bookId: nextGroupId, imageId: 0 });
            }
        }
        
        // 使用 Set 去重，處理偶數 totalImages/totalGroups 時中點重複的情況
        const seen = new Set();
        const uniqueResult = [];
        for (const item of result) {
            const key = this.getCacheKey(item.bookId, item.imageId);
            if (!seen.has(key)) {
                seen.add(key);
                uniqueResult.push(item);
            }
        }
        
        return uniqueResult;
    }
    
    _releaseEntry(entry) {
        if (entry && entry.blobUrl) {
            URL.revokeObjectURL(entry.blobUrl);
        }
    }

    _setCacheEntry(key, entry) {
        if (this.cache.has(key)) {
            this._releaseEntry(this.cache.get(key));
        }
        this.cache.set(key, entry);
    }

    // 清理不再需要的快取項目
    pruneCache(isFirstEntryIntoBook = false) {
        if (this.currentbookId === null || this.currentImageId === null) {
            return;
        }
        
        const neededItems = this.calculateCacheList(this.currentbookId, this.currentImageId, isFirstEntryIntoBook);
        const neededKeys = new Set();
        
        for (const item of neededItems) {
            neededKeys.add(this.getCacheKey(item.bookId, item.imageId));
        }
        
        // 使用簡單的 LRU 策略：移除不在需要範圍內的項目
        for (const key of this.cache.keys()) {
            if (!neededKeys.has(key)) {
                this._releaseEntry(this.cache.get(key));
                this.cache.delete(key);
                console.log(`Removed from cache: ${key}`);
            }
        }
    }
    
    // 使用快取獲取媒體項目（靜態圖或 GIF 原始資料），如果沒有則載入
    async getMedia(bookId, imageId) {
        // 首先嘗試從快取獲取
        let media = this.getImage(bookId, imageId);
        
        if (!media) {
            // 若不在快取中，則載入並快取
            media = await this.fetchAndCacheImage(bookId, imageId);
        }

        if (!media) {
            return null;
        }
        
        // 更新快取窗口（非同步，不阻塞返回）
        this.updateCacheWindow(bookId, imageId).catch(err => {
            console.error("更新快取窗口時出錯:", err);
        });
        
        return media;
    }
    
    // 清空所有快取（若傳入 excludeElement，保留其 blobUrl 交由呼叫端於換頁時釋放）
    clearCache(excludeElement = null) {
        this.generation++;
        this.inFlight.clear();
        let preservedBlobUrl = null;
        for (const entry of this.cache.values()) {
            if (excludeElement && entry.element === excludeElement && entry.blobUrl) {
                preservedBlobUrl = entry.blobUrl;
            } else {
                this._releaseEntry(entry);
            }
        }
        this.cache.clear();
        console.log("已清空圖片快取");
        return preservedBlobUrl;
    }
    
    // 更新配置
    updateConfig(newConfig) {
        this.config = { ...this.config, ...newConfig };
        console.log("快取配置已更新:", this.config);
    }
}

module.exports = ImageCache;
