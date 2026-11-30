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
const { app, BrowserWindow, Menu, shell } = require('electron');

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
    const raw = settingObj.value.ui_language ? settingObj.value.ui_language.value : '臺灣正體';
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
    const raw = settingObj.value.ui_language ? settingObj.value.ui_language.value : '臺灣正體';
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
    registerZipImageProtocol();

    // 創建一個瀏覽器窗口對象，並指定窗口的大小
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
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

    //appInit();

    if (pageStatus.setting.value.debug.value) {
        mainWindow.webContents.openDevTools();
    }

    mainWindow.on("closed", function () {
        mainWindow = null;
    });

    fs.access(local_db_path, fs.constants.F_OK, (err) => {
        if (err) {
            mainWindow.loadURL("file://" + join(__dirname, "html", "match.html"));
        } else {
            appInit();
            mainWindow.loadURL("file://" + join(__dirname, "html", "home.html"));
        }
    });
}

// 確保 local 目錄存在，並在首次啟動時從預設設定複製 setting.json
fs.mkdirSync(join(".", "setting", "local"), { recursive: true });
if (!fs.existsSync(setting_path)) {
    fs.copyFileSync(default_setting_path, setting_path);
}

let pageStatus = {
    book_id: 0,
    img_id: 0,
    full: false,
    sort_flag: false,
    home_scrollTop: 0,
    book_scrollTop: 0,
    search_str: "",
    currentSort: "name",  // 追蹤當前排序模式: "name", "random", "chronology"
    category: [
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
    ],
    group: [],
    setting: (() => {
        try {
            const setting = JSON.parse(fs.readFileSync(setting_path).toString());
            if (!setting.value.web_search_site) {
                setting.value.web_search_site = JSON.parse(fs.readFileSync(default_setting_path).toString()).value.web_search_site;
            }
            if (!setting.value.hide_same_stem_images) {
                setting.value.hide_same_stem_images = JSON.parse(fs.readFileSync(default_setting_path).toString()).value.hide_same_stem_images;
            }
            if (!setting.value.default_sort) {
                setting.value.default_sort = JSON.parse(fs.readFileSync(default_setting_path).toString()).value.default_sort;
            } else if (!["name", "random", "chronology"].includes(setting.value.default_sort.value)) {
                setting.value.default_sort.value = "name";
            }
            return setting;
        } catch (err) {
            throw err;
        }
    })(),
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

imageManagerInstance.setHideSameStemImages(pageStatus.setting.value.hide_same_stem_images.value);

function saveHistoryList() {
    // 同步寫入，避免連續搜尋時較舊的非同步寫入覆蓋新統計。
    try {
        fs.writeFileSync(historyList_json, JSON.stringify(pageStatus.historyList, null, 4), 'utf8');
    } catch (err) {
        console.error('寫入文件時發生錯誤:', err);
    }
}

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

function appInit() {
    db = new DatabaseSync(local_db_path, { enableDoubleQuotedStringLiterals: true });
    search(pageStatus.search_str, pageStatus.category, () => { }, pageStatus.setting.value.default_sort.value);
}

function sortGroup(mode) {
    if (mode == "name") {
        pageStatus.group.sort((a, b) =>
            a.local_name.localeCompare(b.local_name, "zh-Hant-TW", { numeric: true })
        );
    }
    if (mode == "random") {
        pageStatus.group.sort(() => Math.random() - 0.5);
    }
    if (mode == "chronology") {
        pageStatus.group.sort((a, b) => {
            return b.posted - a.posted;
        });
    }
    pageStatus.currentSort = mode;
}

function search(searchStr, category, func_cb, sortMode = pageStatus.setting.value.default_sort.value) {
    pageStatus.book_id = 0;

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
            pageStatus.group = rows || [];
        } catch (e) {
            console.log(e);
            pageStatus.group = [];
        }
        sortGroup(sortMode);
        func_cb();
    } catch (err) {
        console.log(err);
        func_cb();
        return;
    }
}

function getTranslation(name) {
    return pageStatus.uiLanguage[name] ? pageStatus.uiLanguage[name] : name;
}


/**
 * 註冊 image:// 自訂協議，用於從壓縮檔中讀取圖片並回傳給渲染進程
 */
function registerZipImageProtocol() {
    protocol.handle('image', async (request) => {
        try {
            const reqUrl = new URL(request.url);
            const zipPath = decodeURIComponent(reqUrl.searchParams.get('zip'));
            const fileName = decodeURIComponent(reqUrl.searchParams.get('file'));

            if (!zipPath || !fileName) {
                return new Response('Missing zip or file parameter', { status: 400 });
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

ipcMain.on("open-file-dialog", event => {
    event.sender.send(
        "selected-directory",
        dialog.showOpenDialogSync({
            properties: ["openDirectory"]
        })
    );
});


ipcMain.on('put-search', (event, arg) => {
    if (arg.recordHistory && arg.str.trim()) {
        pageStatus.historyList = recordSearch(pageStatus.historyList, arg.str);
        saveHistoryList();
    }
    pageStatus.search_str = arg.str;
    if (arg.category) {
        pageStatus.category = arg.category;
    } else {
        pageStatus.category = defineCategory;
    }
    search(pageStatus.search_str, pageStatus.category, () => {
        event.reply('put-search-reply', {
            book_id: pageStatus.book_id,
            group: pageStatus.group,
            search_str: pageStatus.search_str,
            currentSort: pageStatus.currentSort,
            historyList: sortHistoryList(pageStatus.historyList),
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

    const site = pageStatus.setting.value.web_search_site.value === 'exhentai.org' ? 'exhentai.org' : 'e-hentai.org';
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
    if (arg != undefined) {
        pageStatus.book_id = arg;
    }
    //let r = [];
    let page_max = pageStatus.setting.value.home_max.value;
    /*
    for (let i = 0; pageStatus.group[pageStatus.book_id + i] && i < page_max; i++) {
        let n = JSON.parse(JSON.stringify(pageStatus.group[pageStatus.book_id + i]));
        //n.local_path = getHead(pageStatus.group[pageStatus.book_id + i].local_path);
        r.push(n);
    }
        */
    event.reply('get-pageStatus-reply', {
        home_max: pageStatus.setting.value.home_max.value,
        page_max: pageStatus.setting.value.page_max.value,
        book_id: pageStatus.book_id,
        img_id: pageStatus.img_id,
        dir: pageStatus.dir,
        search_str: pageStatus.search_str,
        group: pageStatus.group,
        currentSort: pageStatus.currentSort,
        uiLanguage: pageStatus.uiLanguage,
        definition: pageStatus.definition_db,
        globalHotkeys: pageStatus.setting.value.keyboard_setting.value.global.value,
        homeHotkeys: pageStatus.setting.value.keyboard_setting.value.home.value,
        bookHotkeys: pageStatus.setting.value.keyboard_setting.value.book.value,
        viewHotkeys: pageStatus.setting.value.keyboard_setting.value.view.value,
        historyList: sortHistoryList(pageStatus.historyList),
        setting: pageStatus.setting,
        category: pageStatus.category,
        appVersion: appVersion,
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
        
        pageStatus.book_id = 0;
        pageStatus.img_id = 0;
        pageStatus.group = [];
        
        mainWindow.loadURL("file://" + join(__dirname, "html", "match.html"));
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
    if (pageStatus.setting.value.hide_same_stem_images.value !== arg.setting.value.hide_same_stem_images.value) {
        // 切換後從第一張開始，避免沿用過濾前的頁碼。
        pageStatus.img_id = 0;
    }
    pageStatus.setting = arg.setting;
    imageManagerInstance.setHideSameStemImages(pageStatus.setting.value.hide_same_stem_images.value);
    //console.log(arg.setting);
    fs.writeFileSync(setting_path, JSON.stringify(pageStatus.setting, null, 4));
    // 即時更新語言設定
    pageStatus.uiLanguage = loadUiLanguage(pageStatus.setting);
    pageStatus.definition_db = loadDefinition(pageStatus.setting);
    event.reply('put-settingStatus-reply');
});

ipcMain.on('put-homeStatus', (event, arg) => {
    pageStatus.book_id = arg.book_id;
    console.log(arg.book_id);
    event.reply('put-homeStatus-reply');
});

ipcMain.on('put-bookStatus', (event, arg) => {
    pageStatus.img_id = arg.img_id;
    pageStatus.book_id = arg.book_id;
    event.reply('put-bookStatus-reply');
});

ipcMain.on('put-img_id', (event, arg) => {
    pageStatus.img_id = arg.img_id;
    console.log(arg.img_id);
    event.reply('put-img_id-reply');
});

ipcMain.on('put-historyList', (event, arg) => {
    if (arg.clear) {
        pageStatus.historyList = pageStatus.historyList.filter(item => item.pinned !== false);
    } else {
        pageStatus.historyList = pageStatus.historyList.map(item =>
            item.text === arg.text ? { ...item, pinned: arg.pinned } : item
        );
    }
    saveHistoryList();
    event.reply('put-historyList-reply', sortHistoryList(pageStatus.historyList));
})

ipcMain.on('get-book', (event, arg) => {
    let r = [];
    let page_max = pageStatus.setting.value.home_max.value;
    for (let i = 0; pageStatus.group[arg + i] && i < page_max; i++) {
        r.push(pageStatus.group[arg + i]);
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

    function create_book_list(path, layers) {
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

            if (imageManagerInstance.isBook(bookPath)) {
                list.push([title, max_string(files[i]), path]);
            }
            if (layers != 1) {
                list = list.concat(create_book_list(bookPath, layers - 1));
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
            event.reply("put-match-reply", { totalBooks: 0, currentBooks: 0 });
            return;
        }
        let meta_db = new DatabaseSync(ex_db_path, { readOnly: true, enableDoubleQuotedStringLiterals: true });
        meta_db.exec("PRAGMA cache_size = 0;");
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

        let i = 0;
        for (let book of book_list) {
            if(++i % 10 === 0) {
                event.reply("put-match-reply", { totalBooks: book_list.length, currentBooks: i });
                await new Promise(resolve => setTimeout(resolve, 0));
            }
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
            let sql = "SELECT * FROM data WHERE title_jpn MATCH ? OR title MATCH ? OR title_jpn MATCH ? OR title MATCH ?";
            let params = [book[1], book[1], fullwidth(book[1]), fullwidth(book[1])];
            let rows;
            try {
                rows = meta_db.prepare(sql).all(...params);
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
            }
            push_local_db(r, book[0], book[2]);
        }

        db.exec("COMMIT");
        meta_db.close();

        let end = new Date().getTime();
        console.log((end - t_start) / 1000 + "sec");
        event.reply("put-match-reply", { totalBooks: book_list.length, currentBooks: book_list.length });
    }

    pageStatus.dir.dir = path_list;
    pageStatus.dir.layers = layers_list;
    db = new DatabaseSync(local_db_path, { enableDoubleQuotedStringLiterals: true });

    let j = 0;
    for (let i in path_list) {
        if (j++ % 10 === 0) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        book_list = book_list.concat(
            create_book_list(path_list[i], layers_list[i])
        );
    }
    book_list = [...new Set(book_list.map(JSON.stringify))].map(JSON.parse);
    await sql_where();

    console.log(path_list);
    console.log(layers_list);
    fs.writeFileSync(dir_path, JSON.stringify(pageStatus.dir, null, 4));
});

ipcMain.on("sort", (event, arg) => {
    sortGroup(arg);
    //pageStatus.book_id = pageStatus.group.findIndex(element => element.local_id === id);

    event.reply("sort-reply", {
        group: pageStatus.group,
        book_id: pageStatus.book_id
    });
});

// main
ipcMain.on('show-context-menu', (event, arg) => {
    const template = [];
    // 在群組之間插入分隔線（避免開頭或連續的分隔線）
    const separator = () => {
        if (template.length && template[template.length - 1].type !== 'separator') {
            template.push({ type: 'separator' });
        }
    };

    if (arg.imagePos) {
        template.push({
            label: getTranslation('Copy Image'),
            click: () => { event.sender.copyImageAt(arg.imagePos.x, arg.imagePos.y); }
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
            label: getTranslation('Search Web'),
            click: () => { event.sender.send('context-menu-command', 'searchWeb', arg.selectedText); }
        });
    }

    separator();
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
                    if (arg.imageUrl && arg.imageUrl.startsWith('file:')) {
                        shell.showItemInFolder(require('url').fileURLToPath(arg.imageUrl));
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
                mainWindow.setFullScreen(!mainWindow.isFullScreen());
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
                    checked: pageStatus.currentSort === 'name',
                    click: () => { event.sender.send('context-menu-command', 'sort', 'name'); }
                },
                {
                    label: getTranslation('Random'),
                    type: 'checkbox',
                    checked: pageStatus.currentSort === 'random',
                    click: () => { event.sender.send('context-menu-command', 'sort', 'random'); }
                },
                {
                    label: getTranslation('Chronology'),
                    type: 'checkbox',
                    checked: pageStatus.currentSort === 'chronology',
                    click: () => { event.sender.send('context-menu-command', 'sort', 'chronology'); }
                }
            ]
        });
    }
    
    if (template.length && template[template.length - 1].type === 'separator') template.pop();
    // 輸入框選單項目都很短，補空白讓選單寬一點
    if (arg.isInput) template.forEach(item => { if (item.label) item.label += ' '.repeat(4); });
    const menu = Menu.buildFromTemplate(template)
    menu.popup({ window: BrowserWindow.fromWebContents(event.sender) })
})

ipcMain.on("exit", event => {
    app.quit();
});

ipcMain.on('toggle-fullscreen', () => {
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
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
    return await imageManagerInstance.getBookInfoByPath(getBookPathByIndex(pageStatus.group, index));
});

// 獲取單一圖片的路徑
ipcMain.handle('image:getImagePath', async (event, { index, page }) => {
    return await imageManagerInstance.getImagePathByPath(getBookPathByIndex(pageStatus.group, index), page);
});

// 獲取封面圖片路徑
ipcMain.handle('image:getFirstImagePath', async (event, { index }) => {
    return await imageManagerInstance.getFirstImagePathByPath(getBookPathByIndex(pageStatus.group, index));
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
        const bookPath = getBookPathByIndex(pageStatus.group, index);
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
