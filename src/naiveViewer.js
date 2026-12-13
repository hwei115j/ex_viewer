/*jshint esversion: 8 */
const { ipcRenderer, clipboard, nativeImage, webFrame } = require("electron");
const ImageCache = require("../cache.js"); // 修正快取模組路徑
const MediaViewport = require("../mediaViewport.js");
const GifPlayer = require("../gifPlayer.js");

const GIF_ICON_PAUSE = '<rect x="3" y="2" width="3.5" height="12" rx="1"/><rect x="9.5" y="2" width="3.5" height="12" rx="1"/>';
const GIF_ICON_PLAY = '<path d="M4 2.5v11l9.5-5.5z"/>';
const GIF_ICON_PIN = '<path d="M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1 0 .707c-.48.48-1.072.588-1.503.588-.177 0-.335-.018-.46-.039l-3.134 3.134a6 6 0 0 1 .16 1.013c.046.702-.032 1.687-.72 2.375a.5.5 0 0 1-.707 0l-2.829-2.828-3.182 3.182c-.195.195-1.219.902-1.414.707s.512-1.22.707-1.414l3.182-3.182-2.828-2.829a.5.5 0 0 1 0-.707c.688-.688 1.673-.767 2.375-.72a6 6 0 0 1 1.013.16l3.134-3.133a3 3 0 0 1-.04-.461c0-.43.108-1.022.589-1.503a.5.5 0 0 1 .353-.146"/>';

let viewer = null;
let element = null;
let gifPlayer = null;
let loadingGifPlayer = null;
let gifHudPinned = true;
let pausedByVisibility = false;
let viewSessionId = 0;
let sizeWidth = 0;
let gifHudElements = null;

let book_id;
let img_id;
let group;
let uiLanguage;
let globalHotkeys;
let viewHotkeys;
let bookInfo = null; // 存儲當前書本的信息 {length, names, filePaths}

// 初始化快取
let imageCache = new ImageCache({
    sameGroupPreloadCount: 3,  // 同一資料夾往前往後快取3張
    otherGroupPreloadCount: 2,  // 其他資料夾往前往後快取1個
    firstPageWindowSize: 1,     // 第一頁時的窗口大小
    maxRetries: 3,              // 最大重試次數
    retryDelay: 1000            // 重試間隔
});

function updateSortedGroup(sortedGroup) {
    const currentId = group[book_id].local_id;

    group = sortedGroup;
    book_id = group.findIndex(book => book.local_id === currentId);

    imageCache.clearCache();
    imageCache = new ImageCache(imageCache.config);
    imageCache.initialize(group.length);
    imageCache.setCurrentBookInfo(bookInfo, book_id);

    if (pendingRequest) {
        pendingRequest.bookId = book_id;
    }
    if (viewerUpdateInProgress) {
        viewSessionId++;
        pendingRequest = {
            bookId: book_id,
            imgId: pendingRequest ? pendingRequest.imgId : img_id,
            force: true,
        };
    }
}

function handleResize() {
    if (!sizeWidth && viewer && viewer.hasMedia()) {
        viewer.fit(0);
    }
}

function eventEnable() {
    window.onkeydown = hotkeyHandle;
    window.onwheel = mouse;
    window.onresize = handleResize;
    window.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        const selectedText = window.getSelection().toString();
        const zoom = webFrame.getZoomFactor();
        const isImg = e.target.tagName === 'IMG';
        const isCanvas = e.target.tagName === 'CANVAS';
        const isMedia = isImg || isCanvas;
        ipcRenderer.send('show-context-menu', {
            selectedText: selectedText,
            previousPage: true,
            bookNav: true,
            imagePos: isImg
                ? { x: Math.round(e.clientX * zoom), y: Math.round(e.clientY * zoom) }
                : null,
            copyCanvasImage: isCanvas,
            fileName: isMedia ? bookInfo?.names?.[img_id] : null,
            imageUrl: isMedia ? bookInfo?.filePaths?.[img_id] : null,
            filePath: group[book_id].local_path
        });
    })
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeunload', destroyGifPlayer);
}

function eventDisable() {
    window.onkeydown = null;
    window.onwheel = null;
    window.onresize = null;
    document.removeEventListener('visibilitychange', handleVisibilityChange);
}

function getTranslation(name) {
    return uiLanguage[name] ? uiLanguage[name] : name;
}

function handleVisibilityChange() {
    if (!gifPlayer) return;
    if (document.hidden) {
        if (gifPlayer.playing) {
            pausedByVisibility = true;
            gifPlayer.pause();
        }
    } else if (pausedByVisibility) {
        pausedByVisibility = false;
        gifPlayer.play();
    }
}

function updateGifPlayState(isPlaying) {
    if (!gifHudElements) return;
    gifHudElements.playIcon.innerHTML = isPlaying ? GIF_ICON_PAUSE : GIF_ICON_PLAY;
    gifHudElements.playBtn.classList.toggle("paused", !isPlaying);
}

function applyGifHudPinState() {
    if (!gifHudElements) return;
    gifHudElements.zone.classList.toggle("unpinned", !gifHudPinned);
    gifHudElements.pinBtn.classList.toggle("pinned", gifHudPinned);
}

function showGifHud() {
    if (!gifHudElements) return;
    gifHudElements.zone.classList.add("active");
    applyGifHudPinState();
}

function hideGifHud() {
    if (!gifHudElements) return;
    gifHudElements.zone.classList.remove("active");
}

function destroyGifPlayer() {
    pausedByVisibility = false;
    if (loadingGifPlayer) {
        loadingGifPlayer.destroy();
        loadingGifPlayer = null;
    }
    if (gifPlayer) {
        gifPlayer.destroy();
        gifPlayer = null;
    }
    hideGifHud();
}

function bindGifHud() {
    const zone = document.getElementById("gif-hud-zone");
    const hud = document.getElementById("gif-hud");
    const playBtn = document.getElementById("gif-hud-play");
    const playIcon = document.getElementById("gif-hud-play-icon");
    const curSpan = document.getElementById("gif-hud-cur");
    const totalSpan = document.getElementById("gif-hud-total");
    const prevBtn = document.getElementById("gif-hud-prev");
    const nextBtn = document.getElementById("gif-hud-next");
    const pinBtn = document.getElementById("gif-hud-pin");

    gifHudElements = { zone, hud, playBtn, playIcon, curSpan, totalSpan, prevBtn, nextBtn, pinBtn };
    updateGifPlayState(true);
    applyGifHudPinState();

    playBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (gifPlayer) {
            pausedByVisibility = false;
            gifPlayer.togglePlay();
        }
        playBtn.blur();
    });

    function bindStepButton(btn, delta) {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (gifPlayer) {
                pausedByVisibility = false;
                gifPlayer.step(delta);
            }
            btn.blur();
        });
    }

    bindStepButton(prevBtn, -1);
    bindStepButton(nextBtn, 1);

    pinBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        gifHudPinned = !gifHudPinned;
        applyGifHudPinState();
        ipcRenderer.send("put-gifHudPinned", gifHudPinned);
        pinBtn.blur();
    });

    hud.addEventListener("wheel", (e) => {
        if (!gifPlayer || e.deltaY === 0) return;
        e.preventDefault();
        e.stopPropagation();
        pausedByVisibility = false;
        gifPlayer.step(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });
}

function showMediaElement(imgEl) {
    if (!viewer || !imgEl) {
        return;
    }
    viewer.setMedia(imgEl, imgEl.naturalWidth, imgEl.naturalHeight);
    viewer.fit(sizeWidth);
}

// 使用快取獲取指定書頁的媒體資料（靜態圖或動圖原始資料）
async function getMedia(targetBookId, pageId) {
    try {
        const media = await imageCache.getMedia(targetBookId, pageId);
        if (media) return media;
    } catch (error) {
        console.error("透過快取獲取圖片時出錯", error);
    }
    const img = new Image();
    img.id = "pic";
    img.src = "?";
    return { type: "image", element: img, url: "?" };
}

let viewerUpdateInProgress = false;
let pendingRequest = null;
let bookNavigationInProgress = false;

function commitStaticElement(imgEl) {
    destroyGifPlayer();
    showMediaElement(imgEl);
}

async function image_view() {
    // 如果有更新正在進行中，記錄最新的書本與頁碼請求並退出
    if (viewerUpdateInProgress) {
        pendingRequest = {
            bookId: book_id,
            imgId: img_id,
            force: Boolean(pendingRequest && pendingRequest.force),
        };
        return;
    }

    viewerUpdateInProgress = true;

    // 取消前一次尚未觸發的圖片事件監聽，但保留當前畫面直到新媒體就緒再切換
    if (element) {
        element.onload = null;
        element.onerror = null;
    }

    // 捕獲當前的 book_id、img_id 與載入序號，避免在等待期間被改變
    const currentBookId = book_id;
    const currentImgId = img_id;
    const session = ++viewSessionId;

    try {
        const fileName = bookInfo && bookInfo.names ? bookInfo.names[currentImgId] : `${currentImgId + 1}`;
        document.title = "ex_viewer - " + group[currentBookId].local_name + "【" + fileName + "】";

        if (currentImgId == 0) {
            let ttt = document.getElementById("ttt");
            ttt.style =
                "position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            ttt.value = getTranslation("first page");
            setTimeout(() => {
                ttt.style =
                    "display:none;position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            }, 700);
        } else {
            let ttt = document.getElementById("ttt");
            ttt.style =
                "display:none;position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
        }

        // 統一從快取取得媒體項目（靜態圖或預載好的動圖原始資料）
        let media = await getMedia(currentBookId, currentImgId);
        if (session !== viewSessionId) {
            return;
        }

        // 若為 ZIP 內剛解壓的 WebP / PNG 且主進程偵測為動圖，升級為動圖資料播放
        if (media.type === "image" && media.url && media.url.startsWith("image://host?zip=") && /\.(webp|png)$/i.test(fileName)) {
            const zipAnimMime = await ipcRenderer.invoke("image:getZipAnimatedMime", { url: media.url });
            if (session !== viewSessionId) {
                return;
            }
            if (zipAnimMime) {
                try {
                    media = await imageCache.promoteToAnimated(currentBookId, currentImgId, zipAnimMime, media.url);
                } catch (promoteErr) {
                    console.warn("[GifPlayer] 升級 ZIP 動圖失敗，維持原生 <img>:", promoteErr);
                }
                if (session !== viewSessionId) {
                    return;
                }
            }
        }

        // 動圖（GIF / 動圖 WebP / APNG）走 ImageDecoder + <canvas> 播放控制；單幀或失敗時退回原本 <img>
        if (media.type === "animated") {
            const canvas = document.createElement("canvas");
            const player = new GifPlayer(canvas, {
                onFrameChange: (index, total) => {
                    if (gifPlayer !== player || !gifHudElements) return;
                    gifHudElements.curSpan.textContent = index + 1;
                    gifHudElements.totalSpan.textContent = total;
                },
                onPlayStateChange: (isPlaying) => {
                    if (gifPlayer !== player) return;
                    updateGifPlayState(isPlaying);
                },
            });
            loadingGifPlayer = player;

            try {
                const info = await player.load({ data: media.data, mimeType: media.mimeType });
                if (loadingGifPlayer === player) {
                    loadingGifPlayer = null;
                }
                if (session !== viewSessionId) {
                    player.destroy();
                    return;
                }
                if (info.isAnimated && viewer) {
                    destroyGifPlayer();
                    element = null;
                    gifPlayer = player;
                    viewer.setMedia(canvas, info.width, info.height);
                    viewer.fit(sizeWidth);
                    if (gifHudElements) {
                        gifHudElements.curSpan.textContent = 1;
                        gifHudElements.totalSpan.textContent = info.frameCount;
                    }
                    showGifHud();
                    if (!document.hidden) {
                        player.play();
                    } else {
                        pausedByVisibility = true;
                        updateGifPlayState(false);
                    }
                    return;
                }
            } catch (gifErr) {
                if (loadingGifPlayer === player) {
                    loadingGifPlayer = null;
                }
                console.warn("[GifPlayer] 載入失敗，退回原生 <img>:", gifErr);
            }

            player.destroy();
            if (session !== viewSessionId) {
                return;
            }

            const fallbackImg = new Image();
            fallbackImg.src = media.url;
            element = fallbackImg;
        } else {
            element = media.element;
        }

        // 圖片就緒後才切換畫面並釋放舊動圖；載入失敗則清空視口避免殘留上一頁
        if (element.complete) {
            if (element.naturalWidth > 0) {
                commitStaticElement(element);
            } else {
                destroyGifPlayer();
                if (viewer) viewer.clear();
            }
        } else {
            console.log("element is not complete, waiting for load event");
            const targetEl = element;
            targetEl.onload = () => {
                if (element === targetEl && session === viewSessionId) {
                    commitStaticElement(targetEl);
                }
            };
            targetEl.onerror = () => {
                if (element === targetEl && session === viewSessionId) {
                    destroyGifPlayer();
                    if (viewer) viewer.clear();
                }
            };
        }

    } finally {
        // 完成後無條件取出並清空待處理請求，避免舊值殘留，且不覆寫全域 book_id
        viewerUpdateInProgress = false;
        const nextReq = pendingRequest;
        pendingRequest = null;
        if (
            nextReq &&
            nextReq.bookId === book_id &&
            (nextReq.force || nextReq.bookId !== currentBookId || nextReq.imgId !== currentImgId)
        ) {
            console.log("有待處理的請求，切換至:", nextReq);
            img_id = nextReq.imgId;
            setTimeout(() => image_view(), 0); // 使用 setTimeout 避免遞迴調用堆疊過深
        }
    }
}

function bindBookNavigationButtons() {
    const prevBookBtn = document.getElementById("prev-book-btn");
    const nextBookBtn = document.getElementById("next-book-btn");

    if (prevBookBtn) {
        prevBookBtn.addEventListener("click", () => navigateBook(-1));
    }
    if (nextBookBtn) {
        nextBookBtn.addEventListener("click", () => navigateBook(1));
    }
}

async function navigateBook(direction) {
    if (bookNavigationInProgress || !group || group.length === 0) {
        return;
    }

    bookNavigationInProgress = true;

    try {
        if (direction > 0) {
            console.log("next_book");
            book_id = (book_id + 1 == group.length) ? 0 : (book_id + 1);
        } else {
            console.log("prev_book");
            book_id = (book_id - 1 < 0) ? (group.length - 1) : (book_id - 1);
        }

        img_id = 0;
        book_scrollTop = 0;
        pendingRequest = null;
        viewSessionId++;

        const nextBookInfo = await loadBookInfo();
        if (nextBookInfo) {
            await image_view();
        }
    } finally {
        bookNavigationInProgress = false;
    }
}

async function hotkeyHandle(event) {
    event.preventDefault();
    function move(x, y) {
        if (!viewer || !viewer.hasMedia()) return;
        let clienWidth = document.documentElement.clientWidth;
        let clienHeight = document.documentElement.clientHeight;
        let width = viewer.imageData.width;
        let height = viewer.imageData.height;
        let min_x = clienWidth - width;
        let max_x = 0;
        let min_y = clienHeight - height;
        let max_y = 0;
        let img_x = viewer.imageData.x;
        let img_y = viewer.imageData.y;

        if (max_x <= min_x) {
        } else if (img_x + x >= min_x && img_x + x <= max_x) {
            viewer.move(x, 0);
        } else if (img_x + x < min_x) {
            viewer.moveTo(min_x, img_y);
        } else if (img_x + x > max_x) {
            viewer.moveTo(max_x, img_y);
        }
        if (max_y <= min_y) {
        } else if (img_y + y >= min_y && img_y + y <= max_y) {
            viewer.move(0, y);
        } else if (img_y + y < min_y) {
            viewer.moveTo(img_x, min_y);
        } else if (img_y + y > max_y) {
            viewer.moveTo(img_x, max_y);
        }
    }

    const imageData = viewer ? viewer.imageData : { width: 0, height: 0 };
    const xMove = imageData.width / 10;
    const yMove = imageData.height / 10;
    const MF = imageData.width > document.documentElement.clientWidth;

    function isSame(list) {
        const pressedKeys = new Set();

        // 將 event 中的 keycode 加入到 pressedKeys 中
        if (event.ctrlKey) pressedKeys.add(17); // Control keycode
        if (event.shiftKey) pressedKeys.add(16); // Shift keycode
        if (event.altKey) pressedKeys.add(18); // Alt keycode
        if (event.metaKey) pressedKeys.add(91); // Meta keycode (Command on Mac)
        pressedKeys.add(event.keyCode); // 事件的 keycode

        // 先檢查組合鍵
        for (const item of list) {
            if (Array.isArray(item)) {
                if (pressedKeys.has(item[0]) && pressedKeys.has(item[1])) {
                    return true;
                }
            }
        }

        if (pressedKeys.size == 2) {
            return false;
        }
        // 再檢查單一按鍵
        for (const item of list) {
            if (!Array.isArray(item)) {
                if (pressedKeys.has(item)) {
                    return true;
                }
            }
        }

        return false;
    }

    function isKey(command) {
        for (i in globalHotkeys) {
            if (i === command) {
                return isSame(globalHotkeys[i].value);
            }
        }
        for (i in viewHotkeys) {
            if (i === command) {
                return isSame(viewHotkeys[i].value);
            }
        }
        return null;
    }

    if (isKey("move_up")) {
        move(0, yMove);
        return;
    }
    if (isKey("move_down")) {
        move(0, -yMove);
        return;
    }
    if (isKey("move_left") && MF) {
        move(xMove, 0);
        return;
    }
    if (isKey("move_right") && MF) {
        move(-xMove, 0);
        return;
    }
    if (isKey("zoom_in")) {
        if (!viewer || !viewer.hasMedia()) return;
        viewer.zoom(0.1, true);
        sizeWidth = viewer.imageData.width;
        return;
    }
    if (isKey("zoom_out")) {
        if (!viewer || !viewer.hasMedia()) return;
        viewer.zoom(-0.1, true);
        sizeWidth = viewer.imageData.width;
        return;
    }
    if (isKey("zoom")) {
        sizeWidth = 0;
        if (viewer) viewer.fit(0);
        return;
    }
    if (isKey("next_book")) {
        await navigateBook(1);
        return;
    }
    if (isKey("prev_book")) {
        await navigateBook(-1);
        return;
    }
    if (isKey("prev")) {
        //上一頁
        if (!bookInfo) return;
        img_id = img_id < 1 ? bookInfo.length - 1 : img_id - 1;
        await image_view();
        return;
    }
    if (isKey("next")) {
        //下一頁
        if (!bookInfo) return;
        img_id = img_id < bookInfo.length - 1 ? img_id + 1 : 0;
        await image_view();
        return;
    }
    if (isKey("end")) {
        //END
        if (!bookInfo) return;
        img_id = bookInfo.length - 1;
        await image_view();
        return;
    }
    if (isKey("home")) {
        //HOME
        img_id = 0;
        await image_view();
        return;
    }
    if (isKey("full_screen")) {
        //全螢幕
        console.log("full_screen");
        sizeWidth = 0;
        ipcRenderer.send('toggle-fullscreen');
        return;
    }
    if (isKey("back")) {
        //back
        ipcRenderer.send('put-bookStatus', { img_id: img_id, book_id: book_id });
        ipcRenderer.once('put-bookStatus-reply', (e) => {
            console.log("back");
            destroyGifPlayer();
            if (viewer) {
                viewer.destroy();
            }
            eventDisable();
            window.location.href = "book.html";
        });
        return;
    }
    if (isKey("name_sort")) {
        ipcRenderer.send("sort", "name");
        ipcRenderer.once("sort-reply", (e, data) => {
            console.log("name_sort");
            let ttt = document.getElementById("ttt");
            ttt.style =
                "position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            ttt.value = getTranslation("Name");
            setTimeout(() => {
                ttt.style =
                    "display:none;position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            }, 2000);
            updateSortedGroup(data.group);
        });
        return;
    }
    if (isKey("random_sort")) {
        ipcRenderer.send("sort", "random");
        ipcRenderer.once("sort-reply", (e, data) => {
            console.log("random_sort");
            let ttt = document.getElementById("ttt");
            ttt.style =
                "position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            ttt.value = getTranslation("Random");
            setTimeout(() => {
                ttt.style =
                    "display:none;position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            }, 2000);
            updateSortedGroup(data.group);
        });
        return;
    }
    if (isKey("chronology")) {
        ipcRenderer.send("sort", "chronology");
        ipcRenderer.once("sort-reply", (e, data) => {
            console.log("chronology");
            let ttt = document.getElementById("ttt");
            ttt.style =
                "position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            ttt.value = getTranslation("Chronology");
            setTimeout(() => {
                ttt.style =
                    "display:none;position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            }, 2000);
            updateSortedGroup(data.group);
        });
        return;
    }
    if (isKey("exit")) {
        ipcRenderer.send("exit");
        return;
    }
}

// 修改滑鼠滾輪事件處理，防止快速連續觸發
let wheelTimeout = null;
function mouse(e) {
    if (!bookInfo) return;
    if (e.target && e.target.closest && e.target.closest("#gif-hud")) return;

    // 如果已經有正在處理的滾動事件，則忽略當前滾動
    if (wheelTimeout) return;

    wheelTimeout = setTimeout(() => {
        if (e.deltaY < 0) {
            //上一頁
            img_id = img_id < 1 ? bookInfo.length - 1 : img_id - 1;
            image_view();
        } else if (e.deltaY > 0) {
            //下一頁
            img_id = img_id < bookInfo.length - 1 ? img_id + 1 : 0;
            image_view();
        }
        wheelTimeout = null;
    }, 50); // 50毫秒的節流
}

// 通過 IPC 加載書本資訊
async function loadBookInfo() {
    try {
        bookInfo = await ipcRenderer.invoke('image:getBookInfo', { index: book_id });
        console.log(`書本 ${book_id} 載入完成，共 ${bookInfo ? bookInfo.length : 0} 頁`);
        
        // 更新快取中的書本信息
        imageCache.setCurrentBookInfo(bookInfo, book_id);
        console.log(bookInfo);
        return bookInfo;
    } catch (error) {
        console.error("載入書本資訊失敗:", error);
        bookInfo = null;
        return null;
    }
}

function load_viewer() {
    eventEnable();
    let body = document.getElementsByTagName("body");
    body[0].innerHTML =
        `<div id="viewer-viewport"><div id="viewer-stage"></div></div>` +
        `<div id="zoom-tooltip"></div>` +
        `<div id="gif-hud-zone">` +
        `<div id="gif-hud">` +
        `<button id="gif-hud-play" class="gif-hud-btn"><svg viewBox="0 0 16 16" id="gif-hud-play-icon"></svg></button>` +
        `<div id="gif-hud-counter"><span id="gif-hud-cur">1</span><span class="sep">/</span><span id="gif-hud-total" class="total">1</span></div>` +
        `<button id="gif-hud-prev" class="gif-hud-btn">−</button>` +
        `<button id="gif-hud-next" class="gif-hud-btn">+</button>` +
        `<button id="gif-hud-pin" class="gif-hud-btn"><svg viewBox="0 0 16 16" aria-hidden="true">${GIF_ICON_PIN}</svg></button>` +
        `</div></div>` +
        `<div style="position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999">
        <input  type="button" id="ttt" style="display:none" value=${getTranslation("First Page")} ></div>` +
        `<button id="prev-book-btn" class="nav-btn">◀</button>` +
        `<button id="next-book-btn" class="nav-btn">▶</button>`;

    viewer = new MediaViewport(
        document.getElementById("viewer-viewport"),
        document.getElementById("viewer-stage"),
        document.getElementById("zoom-tooltip")
    );

    bindGifHud();
    bindBookNavigationButtons();

    loadBookInfo().then(() => {
        image_view();
    });
}

function calcCacheConfig(rawValue) {
    if (rawValue < 10) {
        rawValue = 10;
    }
    let r = (rawValue - 10)/2;

    return {
        sameGroupPreloadCount: 3 + Math.trunc(r/10 * 7),
        otherGroupPreloadCount: 2 + Math.trunc(r/10 * 3),
    };
}

ipcRenderer.send('get-pageStatus');
ipcRenderer.on('get-pageStatus-reply', (event, data) => {
    book_id = data.book_id;
    img_id = data.img_id;
    page_max = data.page_max;
    group = data.group;
    uiLanguage = data.uiLanguage;
    globalHotkeys = data.globalHotkeys;
    viewHotkeys = data.viewHotkeys;
    cacheValue = data.setting.value.advanced.value.cache.value;
    if (typeof data.gifHudPinned === "boolean") {
        gifHudPinned = data.gifHudPinned;
    }

    
    imageCache.updateConfig(calcCacheConfig(cacheValue));
    // 初始化快取，僅設置資料夾數量
    imageCache.initialize(group.length);
    
    load_viewer();
});

ipcRenderer.on('context-menu-command', (e, command, text) => {
    if (command === 'copy') {
        try {
            clipboard.writeText(text);
            console.log('Text copied to clipboard');
        } catch (err) {
            console.error('Failed to copy text: ', err);
        }
    } else if (command === 'copyCanvasImage') {
        if (gifPlayer && gifPlayer.canvas) {
            try {
                const img = nativeImage.createFromDataURL(gifPlayer.canvas.toDataURL("image/png"));
                clipboard.writeImage(img);
            } catch (err) {
                console.error('Failed to copy canvas image: ', err);
            }
        }
    } else if (command === 'prevBook') {
        navigateBook(-1);
    } else if (command === 'nextBook') {
        navigateBook(1);
    } else if (command === 'fullScreen') {
        // 與全螢幕快捷鍵相同：切換後圖片重新貼齊視窗
        sizeWidth = 0;
        if (viewer && viewer.hasMedia()) {
            viewer.fit(0);
        }
    } else if (command === 'previousPage') {
        if (typeof book_id !== "number") {
            destroyGifPlayer();
            if (viewer) {
                viewer.destroy();
            }
            eventDisable();
            window.location.href = "book.html";
            return;
        }
        ipcRenderer.send('put-bookStatus', { img_id: img_id, book_id: book_id });
        ipcRenderer.once('put-bookStatus-reply', (e) => {
            console.log("back");
            destroyGifPlayer();
            if (viewer) {
                viewer.destroy();
            }
            eventDisable();
            window.location.href = "book.html";
        });
    } else if (command === 'sort') {
        ipcRenderer.send("sort", text);
        ipcRenderer.once("sort-reply", (e, data) => {
            console.log("sort:", text);
            let ttt = document.getElementById("ttt");
            ttt.style = "position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            ttt.value = getTranslation(text.charAt(0).toUpperCase() + text.slice(1));
            setTimeout(() => {
                ttt.style = "display:none;position:fixed;top:0;left:0;padding:5px;margin:10px 10px 10px 10px;z-index:9999999999";
            }, 2000);
            updateSortedGroup(data.group);
        });
    }
});