/*jshint esversion: 6 */
const electron = require("electron");
const join = require("path").join;
const { ipcMain, dialog } = require("electron");
const { protocol } = require("electron");
const imageManager = require("./imageManager.js");
const levenshtein = require("fast-levenshtein");
const {convertQuery} = require('./eh-search-parser.js');
const { recordSearch, sortHistoryList } = require('./searchHistory.js');

// 聲明一個BrowserWindow對象實例
let mainWindow;
/*jshint esversion: 8 */
const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const { pathToFileURL, fileURLToPath } = require("url");
const { app, BrowserWindow, WebContentsView, Menu, shell, net } = require('electron');

// 註冊自訂協議（必須在 app ready 之前）
protocol.registerSchemesAsPrivileged([
    {
        scheme: 'image',
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            stream: true
        }
    }
]);


const ex_db_path = join(".", "setting", "ex.db");
const dir_path = join(".", "setting", "local", "dir.json");
const local_db_path = join(".", "setting", "local", "local.db");
const setting_path = join(".", "setting", "local", "setting.json");
const historyList_json = join(".", "setting", "local", "historyList.json");
const language_dir = join(".", "setting", "language");
const default_setting_path = join(".", "setting", "default_setting.json");
const appVersion = require(join("..", "package.json")).version;
let db;
let imageManagerInstance = new imageManager();

/**
 * 根據設定載入 UI 語言檔
 * @param {object} settingObj - setting.json 的解析結果
 * @returns {object} UI 翻譯物件
 */
function loadUiLanguage(settingObj) {
    const langMap = { '臺灣正體': 'zh-TW', '簡体中文': 'zh-CN' , 'English': 'en-US'};
    const raw = settingObj.value.general.value.ui_language ? settingObj.value.general.value.ui_language.value : '臺灣正體';
    const lang = langMap[raw] || 'zh-TW';
    const filePath = join(language_dir, `ui_${lang}.json`);

    try {
        return JSON.parse(fs.readFileSync(filePath).toString());
    } catch (err) {
        return {};
    }
}

/**
 * 根據設定載入標籤定義檔
 * @param {object} settingObj - setting.json 的解析結果
 * @returns {object} 定義檔物件
 */
function loadDefinition(settingObj) {
    const langMap = { '臺灣正體': 'zh-TW', '簡体中文': 'zh-CN' , 'English': 'en-US'};
    const raw = settingObj.value.general.value.ui_language ? settingObj.value.general.value.ui_language.value : '臺灣正體';
    const lang = langMap[raw] || 'zh-TW';
    const filePath = join(language_dir, `definition_${lang}.json`);
    try {
        return JSON.parse(fs.readFileSync(filePath).toString());
    } catch (err) {
        return {};
    }
}

function createWindow() {

    // 註冊 image 自訂協議處理器
    registerImageProtocol();

    // 創建一個瀏覽器窗口對象，並指定窗口的大小
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        backgroundColor: '#303238',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            //enableRemoteModule: true
        }
    });
    //隱藏工具列
    electron.Menu.setApplicationMenu(null);

    // 檢查 ex.db 是否存在
    if (!fs.existsSync(ex_db_path)) {
        dialog.showMessageBoxSync(mainWindow, {
            type: 'warning',
            buttons: [getTranslation('OK')],
            defaultId: 0,
            noLink: true,
            title: getTranslation('Warning'),
            message: getTranslation('Cannot find ex.db database file. Please place ex.db in the setting folder and restart.')
        });
        app.quit();
        return;
    }

    if (settingFileBroken) {
        settingFileBroken = false;
        dialog.showMessageBoxSync(mainWindow, {
            type: 'warning',
            buttons: [getTranslation('OK')],
            defaultId: 0,
            noLink: true,
            title: getTranslation('Warning'),
            message: getTranslation('Failed to read setting.json. Default settings are used, and the original file was saved as setting.json.broken.')
        });
    }

    mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    attachTabShortcutHandler(mainWindow.webContents);
    isFullScreen = false;
    mainWindow.on("resize", layoutActiveView);
    mainWindow.on("resized", layoutActiveView);
    mainWindow.on("maximize", layoutActiveView);
    mainWindow.on("unmaximize", layoutActiveView);
    mainWindow.on("restore", layoutActiveView);
    mainWindow.on("enter-full-screen", () => {
        isFullScreen = true;
        syncFullScreenLayout();
    });
    mainWindow.on("leave-full-screen", () => {
        isFullScreen = false;
        syncFullScreenLayout();
    });
    mainWindow.on("closed", function () {
        if (fullScreenLayoutTimer) {
            clearTimeout(fullScreenLayoutTimer);
            fullScreenLayoutTimer = null;
        }
        isFullScreen = false;
        destroyAllTabs();
        mainWindow = null;
    });

    const shellHtmlPath = join(__dirname, "html", "shell.html");
    hasShell = fs.existsSync(shellHtmlPath);
    if (hasShell) {
        mainWindow.loadURL("file://" + shellHtmlPath);
    }

    fs.access(local_db_path, fs.constants.F_OK, (err) => {
        if (err) {
            isMatchMode = true;
            createTab({ page: "match.html", skipInitialSearch: true, activate: true });
        } else {
            isMatchMode = false;
            openLocalDb();
            createTab({ page: "home.html", activate: true });
        }
    });
}

// 確保 local 目錄存在，並在首次啟動時從預設設定複製 setting.json
fs.mkdirSync(join(".", "setting", "local"), { recursive: true });
if (!fs.existsSync(setting_path)) {
    fs.copyFileSync(default_setting_path, setting_path);
}

// 預設設定：作為合併基底，並提供設定頁「恢復預設」比對使用（不可直接修改）
const defaultSetting = JSON.parse(fs.readFileSync(default_setting_path).toString());

// setting.json 解析失敗並已另存為 .broken 時設為 true，待主視窗建立後提示使用者
let settingFileBroken = false;

/**
 * 檢查使用者設定中的值能否套用到對應的預設設定項
 * @param {object} defItem - 預設設定中的設定項
 * @param {*} value - 使用者設定中的值
 * @returns {boolean}
 */
function isValidSettingValue(defItem, value) {
    switch (defItem.type) {
        case "enum":
            return defItem.options.includes(value);
        case "key":
            // 每個快捷鍵為單一按鍵碼，或兩鍵的組合；空陣列代表使用者清空了快捷鍵
            return Array.isArray(value) && value.every(k =>
                Number.isInteger(k) ||
                (Array.isArray(k) && k.length === 2 && k.every(Number.isInteger)));
        default:
            return typeof value === typeof defItem.value;
    }
}

/**
 * 以預設設定為基底，依路徑套用使用者設定中合法的值。
 * 結構與 text/type/options 一律以預設設定為準，使用者設定只提供值。
 * @param {object} defNode - 預設設定節點（會被直接修改）
 * @param {object} userNode - 使用者設定中相同路徑的節點
 * @param {boolean} [isRoot=true] - 是否為根節點
 * @returns {object} 合併後的 defNode
 */
function mergeSetting(defNode, userNode, isRoot = true) {
    if (!userNode || typeof userNode !== "object") return defNode;
    if (defNode.type === "list") {
        if (userNode.value && typeof userNode.value === "object") {
            for (const key in defNode.value) {
                let userChild = userNode.value[key];
                // 舊版設定檔沒有分類 list，設定項直接放在根層：此時改從根層找同名設定項
                if (isRoot && userChild === undefined && defNode.value[key].type === "list") {
                    userChild = userNode;
                }
                mergeSetting(defNode.value[key], userChild, false);
            }
        }
    } else if (isValidSettingValue(defNode, userNode.value)) {
        defNode.value = userNode.value;
    }
    return defNode;
}

/**
 * 讀取 setting.json 並與預設設定合併；合併結果與檔案不同時才寫回。
 * 檔案無法解析時另存為 setting.json.broken，改用預設設定。
 * @returns {object} 合併後的設定
 */
function loadSetting() {
    const base = structuredClone(defaultSetting);
    let userSetting;
    try {
        // 去掉部分編輯器存檔時加上的 UTF-8 BOM，避免被當成損壞
        userSetting = JSON.parse(fs.readFileSync(setting_path).toString().replace(/^\uFEFF/, ""));
    } catch (err) {
        console.error("讀取設定檔失敗，改用預設設定:", err);
        try {
            fs.renameSync(setting_path, setting_path + ".broken");
            fs.writeFileSync(setting_path, JSON.stringify(base, null, 4));
            settingFileBroken = true;
        } catch (renameErr) {
            console.error("備份損壞的設定檔失敗:", renameErr);
        }
        return base;
    }

    const merged = mergeSetting(base, userSetting);
    if (JSON.stringify(merged) !== JSON.stringify(userSetting)) {
        try {
            fs.writeFileSync(setting_path, JSON.stringify(merged, null, 4));
        } catch (err) {
            // 寫回失敗（例如檔案唯讀）不影響啟動，沿用記憶體中的設定
            console.error("寫回設定檔失敗:", err);
        }
    }
    return merged;
}

let appState = {
    setting: loadSetting(),
    get definition_db() {
        if (!this._definition_db) {
            this._definition_db = loadDefinition(this.setting);
        }
        return this._definition_db;
    },
    set definition_db(val) {
        this._definition_db = val;
    },
    get uiLanguage() {
        if (!this._uiLanguage) {
            this._uiLanguage = loadUiLanguage(this.setting);
        }
        return this._uiLanguage;
    },
    set uiLanguage(val) {
        this._uiLanguage = val;
    },
    dir: (() => {
        try {
            return JSON.parse(fs.readFileSync(dir_path).toString());
        } catch (err) {
            fs.writeFileSync(
                dir_path,
                JSON.stringify(JSON.parse('{"dir":[], "layers":[]}'), null, 4)
            );
            return JSON.parse('{"dir":[], "layers":[]}');
        }
    })(),
    historyList: (() => {
        let list;
        try {
            list = JSON.parse(fs.readFileSync(historyList_json).toString());
        } catch (err) {
            fs.writeFileSync(
                historyList_json,
                JSON.stringify(JSON.parse('[]'), null, 4)
            );
            return JSON.parse('[]');
        }
        return sortHistoryList(list);
    })(),
};

const defineCategory = [
    "Doujinshi",
    "Manga",
    "Artist CG",
    "Game CG",
    "Western",
    "Non-H",
    "Image Set",
    "Cosplay",
    "Asian Porn",
    "Misc"
];

// ========== Tab Management ==========
let tabBarHeight = 44;
let nextTabId = 1;
let tabs = [];
let activeTabId = null;
const webContentsToTab = new Map();
let isMatchMode = false;
let isFullScreen = false;
let fullScreenLayoutTimer = null;
let hasShell = false;

function createTabState(id) {
    return {
        id,
        view: null,
        webContentsId: null,
        title: getTranslation("All books"),
        fullTitle: `ex_viewer v${appVersion}`,
        book_id: 0,
        img_id: 0,
        full: false,
        sort_flag: false,
        home_scrollTop: 0,
        book_scrollTop: 0,
        search_str: "",
        currentSort: appState.setting.value.general.value.default_sort.value,  // 追蹤當前排序模式: "name", "random", "chronology"
        category: [...defineCategory],
        group: [],
        gifHudPinned: true,
    };
}

function getTabById(tabId) {
    return tabs.find(t => t.id === tabId) || null;
}

function getActiveTab() {
    return getTabById(activeTabId);
}

function getTabBySender(sender) {
    return (sender && webContentsToTab.get(sender.id)) || null;
}

function getTabBarHeight() {
    if (!hasShell || isMatchMode || !mainWindow || isFullScreen) {
        return 0;
    }
    return tabBarHeight;
}

function getViewBounds() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        return { x: 0, y: 0, width: 1200, height: 800 };
    }
    const [width, height] = mainWindow.getContentSize();
    const top = getTabBarHeight();
    return {
        x: 0,
        y: top,
        width: Math.max(0, width),
        height: Math.max(0, height - top),
    };
}

function layoutActiveView() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const tab = getActiveTab();
    if (!tab || !tab.view) return;
    tab.view.setBounds(getViewBounds());
}

function syncFullScreenLayout() {
    layoutActiveView();
    notifyTabsUpdated();
    if (fullScreenLayoutTimer) {
        clearTimeout(fullScreenLayoutTimer);
    }
    // Windows 進出全螢幕後視窗尺寸與狀態可能延遲一拍才穩定，補一次重算確保分頁列與視圖對齊
    fullScreenLayoutTimer = setTimeout(() => {
        fullScreenLayoutTimer = null;
        if (!mainWindow || mainWindow.isDestroyed()) return;
        isFullScreen = mainWindow.isFullScreen();
        layoutActiveView();
        notifyTabsUpdated();
    }, 100);
}

function toggleFullScreen() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const next = !mainWindow.isFullScreen();
    isFullScreen = next;
    mainWindow.setFullScreen(next);
    syncFullScreenLayout();
}

function formatTabTitle(tab, rawTitle) {
    const cleaned = (rawTitle || "").trim();
    if (cleaned.startsWith("ex_viewer - ")) {
        return cleaned.slice("ex_viewer - ".length) || getTranslation("All books");
    }
    if (!cleaned || cleaned === "ex_viewer" || cleaned === `ex_viewer v${appVersion}`) {
        if (isMatchMode) return "ex_viewer";
        if (tab.search_str === ".null") return getTranslation("Unmatched");
        if (tab.search_str) return tab.search_str;
        return getTranslation("All books");
    }
    return cleaned;
}

function getTabPageName(tab) {
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return "";
    const url = tab.view.webContents.getURL();
    if (!url) return "";
    return url.split(/[?#]/)[0].split("/").pop().toLowerCase();
}

function canTabGoBack(tab) {
    const page = getTabPageName(tab);
    return Boolean(page) && page !== "home.html" && page !== "match.html";
}

function getTabListPayload() {
    return {
        tabs: tabs.map(t => ({
            id: t.id,
            title: t.title,
            active: t.id === activeTabId,
        })),
        hidden: isMatchMode,
        canGoBack: canTabGoBack(getActiveTab()),
    };
}

function notifyTabsUpdated() {
    if (!hasShell || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send("tabs:update", getTabListPayload());
}

function broadcastHistoryList(excludeSender = null) {
    const sorted = sortHistoryList(appState.historyList);
    for (const tab of tabs) {
        if (tab.view && !tab.view.webContents.isDestroyed() && tab.view.webContents !== excludeSender) {
            tab.view.webContents.send("historyList-updated", sorted);
        }
    }
}

function attachTabShortcutHandler(webContents) {
    webContents.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown" || isMatchMode) return;
        if (!input.control || input.alt || input.meta) return;

        // 在設定頁錄製快捷鍵時不攔截，避免干擾設定
        const url = webContents.getURL().toLowerCase();
        if (url.endsWith("/setting.html")) return;

        const key = (input.key || "").toLowerCase();
        if (!input.shift && key === "t") {
            event.preventDefault();
            createTab({ page: "home.html", activate: true });
        } else if (!input.shift && key === "w") {
            event.preventDefault();
            closeTab(activeTabId);
        } else if (input.key === "Tab") {
            event.preventDefault();
            switchTabByOffset(input.shift ? -1 : 1);
        }
    });
}

function createTab(options = {}) {
    if (!mainWindow || mainWindow.isDestroyed()) return null;

    const {
        page = "home.html",
        searchStr = "",
        category = null,
        sortMode = appState.setting.value.general.value.default_sort.value,
        recordHistory = false,
        group = null,
        book_id = 0,
        img_id = 0,
        activate = true,
        skipInitialSearch = false,
        sourceSender = null,
    } = options;

    const tab = createTabState(nextTabId++);
    tab.search_str = searchStr || "";
    tab.category = Array.isArray(category) ? [...category] : [...defineCategory];
    tab.book_id = book_id;
    tab.img_id = img_id;

    if (recordHistory && tab.search_str.trim()) {
        appState.historyList = recordSearch(appState.historyList, tab.search_str);
        saveHistoryList();
        broadcastHistoryList();
    }

    if (Array.isArray(group)) {
        tab.group = [...group];
        tab.currentSort = sortMode;
    } else if (!skipInitialSearch && db) {
        search(tab, tab.search_str, tab.category, () => { }, sortMode);
        tab.book_id = book_id;
    }

    tab.title = formatTabTitle(tab, "");

    const view = new WebContentsView({
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        }
    });
    view.setBackgroundColor("#34353b");
    view.setBounds(getViewBounds());

    tab.view = view;
    tab.webContentsId = view.webContents.id;
    tabs.push(tab);
    webContentsToTab.set(tab.webContentsId, tab);

    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    attachTabShortcutHandler(view.webContents);

    view.webContents.on("page-title-updated", (event, title) => {
        tab.fullTitle = title || `ex_viewer v${appVersion}`;
        tab.title = formatTabTitle(tab, title);
        if (tab.id === activeTabId && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.setTitle(tab.fullTitle);
        }
        notifyTabsUpdated();
    });

    view.webContents.on("did-navigate", (event, url) => {
        if (isMatchMode && !url.toLowerCase().endsWith("/match.html")) {
            isMatchMode = false;
            layoutActiveView();
        }
        if (tab.id === activeTabId) {
            notifyTabsUpdated();
        }
    });

    if (appState.setting.value.advanced.value.debug.value && tabs.length === 1) {
        view.webContents.openDevTools();
    }

    if (activate || activeTabId === null) {
        switchTab(tab.id);
    } else {
        notifyTabsUpdated();
    }

    view.webContents.loadURL("file://" + join(__dirname, "html", page));
    return tab;
}

function focusActiveTab() {
    const tab = getActiveTab();
    if (tab && tab.view && !tab.view.webContents.isDestroyed()) {
        tab.view.webContents.focus();
    }
}

function switchTab(tabId) {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const nextTab = getTabById(tabId);
    if (!nextTab || !nextTab.view) return false;

    const prevTab = getActiveTab();
    if (prevTab && prevTab.id !== nextTab.id && prevTab.view) {
        try {
            mainWindow.contentView.removeChildView(prevTab.view);
        } catch (err) {
            console.error("移除分頁視圖失敗:", err);
        }
    }

    if (!prevTab || prevTab.id !== nextTab.id) {
        mainWindow.contentView.addChildView(nextTab.view);
    }

    activeTabId = nextTab.id;
    layoutActiveView();
    focusActiveTab();
    mainWindow.setTitle(nextTab.fullTitle || `ex_viewer v${appVersion}`);
    notifyTabsUpdated();
    return true;
}

function switchTabByOffset(offset) {
    if (tabs.length <= 1) return;
    const currentIndex = tabs.findIndex(t => t.id === activeTabId);
    if (currentIndex === -1) return;
    const nextIndex = (currentIndex + offset + tabs.length) % tabs.length;
    switchTab(tabs[nextIndex].id);
}

function closeTab(tabId = activeTabId) {
    if (isMatchMode) return false;
    const index = tabs.findIndex(t => t.id === tabId);
    if (index === -1) return false;

    const tab = tabs[index];

    // 只剩最後一個分頁時不關空，重置回全部本本主頁
    if (tabs.length === 1) {
        tab.book_id = 0;
        tab.img_id = 0;
        tab.search_str = "";
        tab.category = [...defineCategory];
        if (db) {
            search(tab, "", tab.category, () => { }, appState.setting.value.general.value.default_sort.value);
        } else {
            tab.group = [];
        }
        tab.title = formatTabTitle(tab, "");
        if (tab.view && !tab.view.webContents.isDestroyed()) {
            tab.view.webContents.loadURL("file://" + join(__dirname, "html", "home.html"));
        }
        focusActiveTab();
        notifyTabsUpdated();
        return true;
    }

    const wasActive = tab.id === activeTabId;
    tabs.splice(index, 1);
    if (tab.webContentsId !== null) {
        webContentsToTab.delete(tab.webContentsId);
    }

    if (wasActive) {
        const nextTab = tabs[Math.min(index, tabs.length - 1)];
        if (mainWindow && !mainWindow.isDestroyed() && tab.view) {
            try {
                mainWindow.contentView.removeChildView(tab.view);
            } catch (err) {
                console.error("移除關閉分頁視圖失敗:", err);
            }
        }
        activeTabId = null;
        switchTab(nextTab.id);
    } else {
        focusActiveTab();
        notifyTabsUpdated();
    }

    if (tab.view && !tab.view.webContents.isDestroyed()) {
        tab.view.webContents.close();
    }
    return true;
}

function destroyAllTabs() {
    for (const tab of tabs) {
        if (tab.view) {
            if (mainWindow && !mainWindow.isDestroyed()) {
                try {
                    mainWindow.contentView.removeChildView(tab.view);
                } catch (err) { }
            }
            try {
                if (tab.view.webContents && !tab.view.webContents.isDestroyed()) {
                    tab.view.webContents.close();
                }
            } catch (err) { }
        }
    }
    webContentsToTab.clear();
    tabs = [];
    activeTabId = null;
}

imageManagerInstance.setGroupByExtension(appState.setting.value.display.value.group_by_extension.value);

function saveHistoryList() {
    // 同步寫入，避免連續搜尋時較舊的非同步寫入覆蓋新統計。
    try {
        fs.writeFileSync(historyList_json, JSON.stringify(appState.historyList, null, 4), 'utf8');
    } catch (err) {
        console.error('寫入文件時發生錯誤:', err);
    }
}

function openLocalDb() {
    if (!db) {
        db = new DatabaseSync(local_db_path, { enableDoubleQuotedStringLiterals: true });
    }
}

function sortGroup(tab, mode) {
    if (mode == "name") {
        tab.group.sort((a, b) =>
            a.local_name.localeCompare(b.local_name, "zh-Hant-TW", { numeric: true })
        );
    }
    if (mode == "random") {
        tab.group.sort(() => Math.random() - 0.5);
    }
    if (mode == "chronology") {
        tab.group.sort((a, b) => {
            return b.posted - a.posted;
        });
    }
    tab.currentSort = mode;
}

function search(tab, searchStr, category, func_cb, sortMode = appState.setting.value.general.value.default_sort.value) {
    tab.book_id = 0;

    try {
        // 使用 convertQuery 解析搜尋字串
        const result = convertQuery(searchStr);

        if (result.error) {
            console.log('Search parse error:', result.error);
            func_cb();
            return;
        }

        let sql = result.sql;

        // 如果搜尋字串以 '.' 開頭（特殊命令如 .null），則忽略 category 過濾條件
        const isSpecialCommand = searchStr.trim().startsWith('.');

        // 如果有 category 過濾條件，添加到 SQL（特殊命令除外）
        if (!isSpecialCommand && category.length && category.length != defineCategory.length) {
            let categoryCondition = "(";
            for (let i in category) {
                categoryCondition += `category LIKE '%${category[i]}%'`;
                if (i < category.length - 1) {
                    categoryCondition += " OR ";
                }
            }
            categoryCondition += ")";

            // 根據原始 SQL 是否已有 WHERE 來決定連接方式
            if (sql.includes('WHERE')) {
                sql += ` AND ${categoryCondition}`;
            } else {
                sql += ` WHERE ${categoryCondition}`;
            }
        }

        console.log('Search SQL:', sql);

        try {
            const rows = db.prepare(sql).all();
            tab.group = rows || [];
        } catch (e) {
            console.log(e);
            tab.group = [];
        }
        sortGroup(tab, sortMode);
        func_cb();
    } catch (err) {
        console.log(err);
        func_cb();
        return;
    }
}

function getTranslation(name) {
    return appState.uiLanguage[name] ? appState.uiLanguage[name] : name;
}


/**
 * 註冊 image:// 自訂協議，統一處理本機檔案與壓縮檔內的圖片請求
 */
function registerImageProtocol() {
    protocol.handle('image', async (request) => {
        try {
            const reqUrl = new URL(request.url);
            const localPath = reqUrl.searchParams.get('path');
            if (localPath) {
                return await net.fetch(pathToFileURL(localPath).href);
            }

            const zipPath = reqUrl.searchParams.get('zip');
            const fileName = reqUrl.searchParams.get('file');

            if (!zipPath || !fileName) {
                return new Response('Missing path, or zip and file parameter', { status: 400 });
            }

            const { buffer, contentType } = await imageManagerInstance.getZipImageData(zipPath, fileName);
            return new Response(buffer, {
                status: 200,
                headers: { 'Content-Type': contentType }
            });
        } catch (error) {
            console.error('[image] 處理請求時發生錯誤:', error);
            return new Response('Internal error', { status: 500 });
        }
    });
}

function getLocalImagePathFromUrl(imageUrl) {
    if (!imageUrl) return null;
    if (imageUrl.startsWith('file:')) {
        return fileURLToPath(imageUrl);
    }
    if (imageUrl.startsWith('image:')) {
        try {
            return new URL(imageUrl).searchParams.get('path');
        } catch (_) {
            return null;
        }
    }
    return null;
}

ipcMain.on("open-file-dialog", event => {
    event.sender.send(
        "selected-directory",
        dialog.showOpenDialogSync({
            properties: ["openDirectory"]
        })
    );
});


ipcMain.on('put-search', (event, arg) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    if (arg.recordHistory && arg.str.trim()) {
        appState.historyList = recordSearch(appState.historyList, arg.str);
        saveHistoryList();
        broadcastHistoryList(event.sender);
    }
    tab.search_str = arg.str;
    if (arg.category) {
        tab.category = [...arg.category];
    } else {
        tab.category = [...defineCategory];
    }
    search(tab, tab.search_str, tab.category, () => {
        tab.title = formatTabTitle(tab, "");
        notifyTabsUpdated();
        event.reply('put-search-reply', {
            book_id: tab.book_id,
            group: tab.group,
            search_str: tab.search_str,
            currentSort: tab.currentSort,
            historyList: sortHistoryList(appState.historyList),
        });
    });
})

ipcMain.handle('search:openWeb', async (event, query) => {
    if (typeof query !== 'string' || !query.trim()) {
        return { error: 'Please select at least one tag.' };
    }
    if (query.length > 200) {
        return { error: 'Web searches support up to 5 tags and 200 characters.' };
    }

    const site = appState.setting.value.general.value.web_search_site.value === 'exhentai.org' ? 'exhentai.org' : 'e-hentai.org';
    const url = new URL(`https://${site}/`);
    url.searchParams.set('f_search', query);
    try {
        await shell.openExternal(url.toString());
        return {};
    } catch (err) {
        return { error: 'Could not open the system browser. Please try again.' };
    }
});

ipcMain.on('get-pageStatus', (event, arg) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    if (arg != undefined) {
        tab.book_id = arg;
    }
    event.reply('get-pageStatus-reply', {
        home_max: appState.setting.value.display.value.home_max.value,
        page_max: appState.setting.value.display.value.page_max.value,
        book_id: tab.book_id,
        img_id: tab.img_id,
        dir: appState.dir,
        search_str: tab.search_str,
        group: tab.group,
        currentSort: tab.currentSort,
        uiLanguage: appState.uiLanguage,
        definition: appState.definition_db,
        globalHotkeys: appState.setting.value.keyboard_setting.value.global.value,
        homeHotkeys: appState.setting.value.keyboard_setting.value.home.value,
        bookHotkeys: appState.setting.value.keyboard_setting.value.book.value,
        viewHotkeys: appState.setting.value.keyboard_setting.value.view.value,
        historyList: sortHistoryList(appState.historyList),
        setting: appState.setting,
        defaultSetting: defaultSetting,
        category: tab.category,
        appVersion: appVersion,
        gifHudPinned: tab.gifHudPinned,
    });
});

ipcMain.on('rematch', (event) => {
    const deleteAndNavigate = () => {
        try {
            if (fs.existsSync(local_db_path)) {
                fs.unlinkSync(local_db_path);
                console.log('已刪除本地資料庫: ' + local_db_path);
            }
        } catch (err) {
            console.error('刪除資料庫文件時發生錯誤:', err);
        }
        
        destroyAllTabs();
        imageManagerInstance.clearCache();
        isMatchMode = true;
        createTab({ page: "match.html", skipInitialSearch: true, activate: true });
    };
    
    if (db) {
        try {
            db.close();
        } catch (err) {
            console.error('關閉資料庫時發生錯誤:', err);
        }
        db = null;
    }
    deleteAndNavigate();
});

ipcMain.on('put-settingStatus', (event, arg) => {
    const groupByExtensionChanged =
        appState.setting.value.display.value.group_by_extension.value !== arg.setting.value.display.value.group_by_extension.value;
    appState.setting = arg.setting;
    imageManagerInstance.setGroupByExtension(appState.setting.value.display.value.group_by_extension.value);
    //console.log(arg.setting);
    fs.writeFileSync(setting_path, JSON.stringify(appState.setting, null, 4));
    // 即時更新語言設定
    appState.uiLanguage = loadUiLanguage(appState.setting);
    appState.definition_db = loadDefinition(appState.setting);
    if (groupByExtensionChanged) {
        // 切換後所有分頁從第一張開始，並重載停留在首頁／書本／閱讀頁的分頁以同步最新圖片清單與封面。
        const reloadPages = new Set(["home.html", "book.html", "naiveviewer.html", "scrollviewer.html"]);
        for (const tab of tabs) {
            tab.img_id = 0;
            if (tab.view && !tab.view.webContents.isDestroyed() && reloadPages.has(getTabPageName(tab))) {
                tab.view.webContents.reload();
            }
        }
    }
    event.reply('put-settingStatus-reply');
});

ipcMain.on('put-homeStatus', (event, arg) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    if (typeof arg.book_id === "number") {
        tab.book_id = arg.book_id;
    }
    tab.img_id = 0;
    console.log(arg.book_id);
    event.reply('put-homeStatus-reply');
});

ipcMain.on('put-bookStatus', (event, arg) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    if (typeof arg.img_id === "number") {
        tab.img_id = arg.img_id;
    }
    if (typeof arg.book_id === "number") {
        tab.book_id = arg.book_id;
    }
    event.reply('put-bookStatus-reply');
});

ipcMain.on('put-gifHudPinned', (event, pinned) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    tab.gifHudPinned = Boolean(pinned);
});

ipcMain.on('put-img_id', (event, arg) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    if (typeof arg.img_id === "number") {
        tab.img_id = arg.img_id;
    }
    console.log(arg.img_id);
    event.reply('put-img_id-reply');
});

ipcMain.on('put-historyList', (event, arg) => {
    if (arg.clear) {
        appState.historyList = appState.historyList.filter(item => item.pinned !== false);
    } else {
        appState.historyList = appState.historyList.map(item =>
            item.text === arg.text ? { ...item, pinned: arg.pinned } : item
        );
    }
    saveHistoryList();
    broadcastHistoryList(event.sender);
    event.reply('put-historyList-reply', sortHistoryList(appState.historyList));
})

ipcMain.on('get-book', (event, arg) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    let r = [];
    let page_max = appState.setting.value.display.value.home_max.value;
    for (let i = 0; tab.group[arg + i] && i < page_max; i++) {
        r.push(tab.group[arg + i]);
    }
    event.reply('book-data', r);
});

ipcMain.on('put-match', async (event, arg) => {
    const path_list = arg.path_list;
    const layers_list = arg.layers_list;
    const t_start = new Date().getTime();
    if(global.gc) {
        global.gc();
    }
    let book_count = 0;
    let book_list = [];
    let debug = [];
    let debug1 = [];

    // 掃描改用非同步的 isBookAsync：只讀壓縮檔目錄，且每次檢查都會讓出執行緒，避免視窗凍結
    async function create_book_list(path, layers) {
        function max_string(str) {
            str = str.replace(/\.(zip|cbz|rar|cbr|7z|tar|gz|bz2)$/i, "");
            let r = str; //保留原始檔名以供除錯使用
            str = str.replace(/\[[^\]]*\]/g, "%");
            str = str.replace(/\([^)]*\)/g, "%");
            str = str.replace(/\{[^}]*\}/g, "%");
            str = str.replace(/\【[^】]*\】/g, "%");
            str = str.replace(/\（[^）]*\）/g, "%");

            let arr = str.split("%");
            let max = 0, maxs;
            for (let i in arr) {
                if (max < arr[i].length) {
                    max = arr[i].length;
                    maxs = i;
                }
            }

            if (!arr[maxs]) {
                console.log(r);
                return r;
            }
            return arr[maxs].replace(/(^[\s]*)|([\s]*$)|/g, "").replace(/^-/g, '');
        }
        let files;
        let list = [];

        try {
            files = fs.readdirSync(path);
        } catch (e) {
            return list;
        }
        for (let i in files) {
            let title = files[i];
            let bookPath = join(path, title);

            if (await imageManagerInstance.isBookAsync(bookPath)) {
                list.push([title, max_string(files[i]), path]);
            }
            if (layers != 1) {
                list = list.concat(await create_book_list(bookPath, layers - 1));
            }
        }

        return list;
    }
    function levens(rows, str) {
        //去除ex下載&H@H下載時的後綴
        str = str.replace(/\[\d+\]|\[\d+\-\d+x\]|\-\d+x/g, "");
        //去除副檔名
        str = str.replace(/\.(zip|cbz|rar|cbr|7z|tar|gz|bz2)$/i, "");
        if (!Array.isArray(rows) || rows.length === 0) {
            return null;
        }
        let min = Infinity;
        let reg = null;
        rows.forEach(row => {
            let title = levenshtein.get(row.title, str);
            let title_jpn = levenshtein.get(row.title_jpn, str);

            if (title <= min) {
                min = title;
                reg = row;
            }
            if (title_jpn <= min) {
                min = title_jpn;
                reg = row;
            }
        });
        return reg;
    }
    //推入local資料庫
    function push_local_db(exdb_row, name, path) {
        let columns = ["local_name", "local_path"];
        let values = [name, join(path, name)];
        for (let i in exdb_row) {
            columns.push(i);
            values.push(exdb_row[i]);
        }
        let placeholders = columns.map(() => "?").join(", ");
        book_count++;
        db.prepare(`INSERT INTO data (${columns.join(", ")}) VALUES (${placeholders})`).run(...values);
    }
    async function sql_where() {
        function fullwidth(str) {
            str = str.replace(/！/g, "!");
            str = str.replace(/？/g, "?");
            str = str.replace(/：/g, ":");
            str = str.replace(/＆/g, "&amp;");
            str = str.replace(/&/g, "&amp;");
            str = str.replace(/　/g, " ");
            str = str.replace(/-/g, " ");
            return str;
        }
        if (book_list.length == 0) {
            console.log("sql_where: book_list is empty");
            event.reply("put-match-reply", { totalBooks: 0, currentBooks: 0, matchedBooks: 0 });
            return;
        }
        let meta_db = new DatabaseSync(ex_db_path, { readOnly: true, enableDoubleQuotedStringLiterals: true });
        meta_db.exec("PRAGMA cache_size = -65536;"); // 64MB 快取（負數單位為 KB），避免每次查詢都重讀 FTS 索引
        meta_db.exec("PRAGMA mmap_size = 0;");

        db.exec(
            "CREATE TABLE IF NOT EXISTS  data(" +
            "local_id INTEGER PRIMARY KEY AUTOINCREMENT," +
            "local_name nvarchar," +
            "local_path nvarchar," +
            "gid    int," +
            "token  nvarchar," +
            //                "archiver_key nvarchar," +
            "title  nvarchar," +
            "title_jpn  nvarchar," +
            "category nvarchar," +
            //                "thumb  nvarchar," +
            //                "uploader nvarchar," +
            "posted nvarchar," +
            "filecount nvarchar," +
            //                "filesize  int," +
            //                "expunged   bool," +
            //                "rating    nvarchar," +
            //                "torrentcount   nvarchar," +
            //                "torrents   nvarchar," +
            "tags   nvarchar," +
            "error   nvarchar" +
            ");"
        );
        db.exec("BEGIN TRANSACTION;");

        // SQL 第一次用到時才編譯，之後重複使用；編譯放在每本的 try 內，ex.db 異常時只會記為未匹配
        // 全形轉換後書名沒變時，後兩個 MATCH 和前兩個相同，改用只查兩個的版本
        let stmt2, stmt4;

        let i = 0;
        let matched = 0; // 有對應到 ex.db 資料的本數
        for (let book of book_list) {
            // 最後一次回報（N / N）留到全部完成後才送，畫面才不會提前顯示結果
            if (++i % 10 === 0 && i < book_list.length) {
                event.reply("put-match-reply", { totalBooks: book_list.length, currentBooks: i });
            }
            // 每本都讓出執行緒；setImmediate 沒有 setTimeout 的最低延遲，不會拖慢匹配
            await new Promise(resolve => setImmediate(resolve));
            //console.log(book[1]);
            //console.log(fullwidth(book[1]));
            /*
            let sql =
                "SELECT * FROM data " +
                `WHERE title_jpn LIKE "%${book[1]}%"`+
                `OR title LIKE "%${book[1]}%"`+
                `OR title_jpn LIKE "%${fullwidth(book[1])}"`+
                `OR title LIKE "%${fullwidth(book[1])}%"`;
            */
            let fw = fullwidth(book[1]);
            let params = fw === book[1] ? [book[1], book[1]] : [book[1], book[1], fw, fw];
            let rows;
            try {
                rows = fw === book[1]
                    ? (stmt2 ??= meta_db.prepare("SELECT * FROM data WHERE title_jpn MATCH ? OR title MATCH ?")).all(...params)
                    : (stmt4 ??= meta_db.prepare("SELECT * FROM data WHERE title_jpn MATCH ? OR title MATCH ? OR title_jpn MATCH ? OR title MATCH ?")).all(...params);
            } catch (err) {
                console.log(params);
                push_local_db(null, book[0], book[2]);
                continue;
            }
            //把候選檔名和原始檔名做比對
            let r = levens(rows, book[0]);
            if (r === null) {
                debug.push(params);
                debug1.push(book[2]);
            } else {
                matched++;
            }
            push_local_db(r, book[0], book[2]);
        }

        db.exec("COMMIT");
        meta_db.close();

        let end = new Date().getTime();
        console.log((end - t_start) / 1000 + "sec");
        event.reply("put-match-reply", { totalBooks: book_list.length, currentBooks: book_list.length, matchedBooks: matched });
    }

    imageManagerInstance.clearCache();
    appState.dir.dir = path_list;
    appState.dir.layers = layers_list;
    db = new DatabaseSync(local_db_path, { enableDoubleQuotedStringLiterals: true });

    let j = 0;
    for (let i in path_list) {
        if (j++ % 10 === 0) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        book_list = book_list.concat(
            await create_book_list(path_list[i], layers_list[i])
        );
    }
    book_list = [...new Set(book_list.map(JSON.stringify))].map(JSON.parse);
    await sql_where();

    console.log(path_list);
    console.log(layers_list);
    fs.writeFileSync(dir_path, JSON.stringify(appState.dir, null, 4));
});

ipcMain.on("sort", (event, arg) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    sortGroup(tab, arg);

    event.reply("sort-reply", {
        group: tab.group,
        book_id: tab.book_id
    });
});

// main
ipcMain.on('show-context-menu', (event, arg) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return;
    const template = [];
    // 在群組之間插入分隔線（避免開頭或連續的分隔線）
    const separator = () => {
        if (template.length && template[template.length - 1].type !== 'separator') {
            template.push({ type: 'separator' });
        }
    };

    if (arg.imagePos || arg.copyCanvasImage) {
        template.push({
            label: getTranslation('Copy Image'),
            click: () => {
                if (arg.copyCanvasImage) {
                    event.sender.send('context-menu-command', 'copyCanvasImage');
                } else {
                    event.sender.copyImageAt(arg.imagePos.x, arg.imagePos.y);
                }
            }
        });
    }

    if (arg.isInput && arg.selectedText) {
        template.push({ label: getTranslation('Cut'), role: 'cut' });
    }

    if (arg.selectedText) {
        template.push({
            label: getTranslation('Copy'),
            click: () => { event.sender.send('context-menu-command', 'copy', arg.selectedText); }
        });
    }

    if (arg.isInput) {
        template.push({
            label: getTranslation('paste'),
            click: () => { event.sender.send('context-menu-command', 'Paste'); }
        }, { label: getTranslation('Select All'), role: 'selectAll' });
    }

    if (arg.fileName) {
        template.push({
            label: getTranslation('Copy Name'),
            click: () => { event.sender.send('context-menu-command', 'copy', arg.fileName); }
        });
    }

    separator();
    if (arg.allowSearch && arg.selectedText && arg.selectedText.trim()) {
        template.push({
            label: getTranslation('Search Locally'),
            click: () => { event.sender.send('context-menu-command', 'searchLocal', arg.selectedText); }
        }, {
            label: getTranslation('Search in New Tab'),
            click: () => { event.sender.send('context-menu-command', 'searchLocalNewTab', arg.selectedText); }
        }, {
            label: getTranslation('Search Web'),
            click: () => { event.sender.send('context-menu-command', 'searchWeb', arg.selectedText); }
        });
    }

    separator();
    if (typeof arg.bookIndex === 'number' && !arg.selectedText) {
        template.push({
            label: getTranslation('Open in New Tab'),
            click: () => { event.sender.send('context-menu-command', 'openInNewTab', arg.bookIndex); }
        });
    }
    if (arg.previousPage) {
        template.push({
            label: getTranslation('Previous page'),
            click: () => { event.sender.send('context-menu-command', 'previousPage'); }
        });
    }

    if (arg.bookNav) {
        template.push({
            label: getTranslation('Previous Book'),
            click: () => { event.sender.send('context-menu-command', 'prevBook'); }
        }, {
            label: getTranslation('Next Book'),
            click: () => { event.sender.send('context-menu-command', 'nextBook'); }
        });
    }

    if (arg.filePath && !arg.selectedText) {
        template.push({
            label: getTranslation('open'),
            click: () => {
                try {
                    // 資料夾裡的圖片：進到書的資料夾並選取該圖
                    const localImagePath = getLocalImagePathFromUrl(arg.imageUrl);
                    if (localImagePath) {
                        shell.showItemInFolder(localImagePath);
                    } else if (fs.statSync(arg.filePath, { throwIfNoEntry: false })?.isDirectory()) {
                        shell.openPath(arg.filePath); // 資料夾型的書：直接進到資料夾內
                    } else {
                        shell.showItemInFolder(arg.filePath); // zip/cbz：在外層選取壓縮檔
                    }
                } catch (err) {
                    // 路徑無權限、過長等狀況：退回原本開外層的方式，避免主程式跳錯誤視窗
                    console.error('Failed to open folder:', err);
                    shell.showItemInFolder(arg.filePath);
                }
            }
        });
    }

    separator();
    if (!arg.isInput && !arg.selectedText) {
        template.push({
            label: getTranslation('Full Screen'),
            click: () => {
                toggleFullScreen();
                event.sender.send('context-menu-command', 'fullScreen');
            }
        });
        // 添加排序子菜單
        template.push({
            label: getTranslation('Sort'),
            submenu: [
                {
                    label: getTranslation('Name'),
                    type: 'checkbox',
                    checked: tab.currentSort === 'name',
                    click: () => { event.sender.send('context-menu-command', 'sort', 'name'); }
                },
                {
                    label: getTranslation('Random'),
                    type: 'checkbox',
                    checked: tab.currentSort === 'random',
                    click: () => { event.sender.send('context-menu-command', 'sort', 'random'); }
                },
                {
                    label: getTranslation('Chronology'),
                    type: 'checkbox',
                    checked: tab.currentSort === 'chronology',
                    click: () => { event.sender.send('context-menu-command', 'sort', 'chronology'); }
                }
            ]
        });
    }
    
    if (template.length && template[template.length - 1].type === 'separator') template.pop();
    // 輸入框選單項目都很短，補空白讓選單寬一點
    if (arg.isInput) template.forEach(item => { if (item.label) item.label += ' '.repeat(4); });
    const menu = Menu.buildFromTemplate(template)
    menu.popup({ window: mainWindow })
})

// ========== Tab IPC Handlers ==========
ipcMain.handle('tab:list', () => {
    return getTabListPayload();
});

ipcMain.handle('tab:create', (event, arg = {}) => {
    if (isMatchMode) return null;
    const opts = {
        page: arg.page || "home.html",
        searchStr: arg.searchStr || "",
        category: arg.category || null,
        sortMode: arg.sortMode || appState.setting.value.general.value.default_sort.value,
        recordHistory: Boolean(arg.recordHistory),
        book_id: typeof arg.book_id === "number" ? arg.book_id : 0,
        img_id: typeof arg.img_id === "number" ? arg.img_id : 0,
        activate: arg.activate !== false,
        sourceSender: event.sender,
    };
    if (arg.fromSender) {
        const sourceTab = getTabBySender(event.sender);
        if (sourceTab) {
            opts.group = sourceTab.group;
            opts.searchStr = sourceTab.search_str;
            opts.category = sourceTab.category;
            opts.sortMode = sourceTab.currentSort;
        }
    }
    const tab = createTab(opts);
    return tab ? { id: tab.id } : null;
});

ipcMain.handle('tab:switch', (event, arg = {}) => {
    return switchTab(arg.tabId);
});

ipcMain.handle('tab:close', (event, arg = {}) => {
    return closeTab(arg.tabId !== undefined ? arg.tabId : activeTabId);
});

ipcMain.handle('tab:back', () => {
    const tab = getActiveTab();
    if (!canTabGoBack(tab)) return false;
    const page = getTabPageName(tab);
    if (page === "setting.html") {
        tab.view.webContents.loadURL("file://" + join(__dirname, "html", "home.html"));
    } else {
        tab.view.webContents.send("context-menu-command", "previousPage");
    }
    focusActiveTab();
    return true;
});

ipcMain.handle('tab:focusActive', () => {
    focusActiveTab();
    return true;
});

ipcMain.handle('tab:setBarHeight', (event, height) => {
    if (typeof height === 'number' && height >= 0) {
        tabBarHeight = height;
        layoutActiveView();
    }
    return tabBarHeight;
});

ipcMain.on("exit", event => {
    app.quit();
});

ipcMain.on('toggle-fullscreen', () => {
    toggleFullScreen();
});

// ========== ImageManager IPC Handlers ==========
function getBookPathByIndex(group, index) {
    if (typeof index !== 'number' || index < 0 || index >= group.length) {
        return null;
    }
    return group[index]?.local_path || null;
}

// 獲取書本資訊 (檔案列表, 路徑列表, 頁數)
ipcMain.handle('image:getBookInfo', async (event, { index }) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return null;
    return await imageManagerInstance.getBookInfoByPath(getBookPathByIndex(tab.group, index));
});

// 獲取單一圖片的路徑
ipcMain.handle('image:getImagePath', async (event, { index, page }) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return null;
    return await imageManagerInstance.getImagePathByPath(getBookPathByIndex(tab.group, index), page);
});

// 查詢 ZIP 內 WebP/PNG 是否在解壓時已偵測為動圖
ipcMain.handle('image:getZipAnimatedMime', (event, { url: imageUrl }) => {
    return imageManagerInstance.getDetectedZipAnimatedMime(imageUrl);
});

// 獲取封面圖片路徑
ipcMain.handle('image:getFirstImagePath', async (event, { index }) => {
    const tab = getTabBySender(event.sender);
    if (!tab) return null;
    return await imageManagerInstance.getFirstImagePathByPath(getBookPathByIndex(tab.group, index));
});

// 判斷指定路徑是否為有效的書本資料夾 (非同步)
ipcMain.handle('image:isBook', async (event, { path: targetPath }) => {
    return await imageManagerInstance.isBookAsync(targetPath);
});

// 更新書本列表
ipcMain.handle('image:setGroup', async (event, { group }) => {
    return imageManagerInstance.setGroup(group);
});

// 清除快取
ipcMain.handle('image:clearCache', async (event, { index } = {}) => {
    if (typeof index === 'number') {
        const tab = getTabBySender(event.sender);
        if (!tab) return true;
        const bookPath = getBookPathByIndex(tab.group, index);
        if (bookPath) imageManagerInstance.clearCache(bookPath);
        return true;
    }
    imageManagerInstance.clearCache();
    return true;
});

app.on("ready", createWindow);

app.on("window-all-closed", function () {
    if (process.platform != "darwin") {
        app.quit();
    }
});

app.on("activate", function () {
    if (mainWindow === null) {
        createWindow();
    }
});
