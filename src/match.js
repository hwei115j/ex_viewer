const { ipcRenderer, webUtils } = require("electron");
const fs = require("fs");

let uiLanguage = {};
let folders = [];   // 已選的資料夾 { path, depth }

const list = document.getElementById("list");
const startBtn = document.getElementById("start");

function getTranslation(name, vars = {}) {
    let text = uiLanguage[name] ? uiLanguage[name] : name;
    for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(v);
    return text;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function render() {
    const empty = folders.length === 0;
    list.innerHTML = empty
        ? `<button class="drop" id="dropZone"><b>${esc(getTranslation("Drag folders here"))}</b>${esc(getTranslation("or click to choose a folder"))}</button>`
        : `<div class="card">${folders.map((f, i) => `
            <div class="row">
                <div class="path" title="${esc(f.path)}">${esc(f.path)}</div>
                <label class="depth">${esc(getTranslation("Search depth"))}
                    <select data-i="${i}">${[1, 2, 3].map(d => `<option value="${d}"${d === f.depth ? " selected" : ""}>${d}</option>`).join("")}</select>
                </label>
                <button class="remove" data-i="${i}" title="${esc(getTranslation("Remove"))}">✕</button>
            </div>`).join("")}</div>`;
    // 空的時候放置區本身就能選資料夾，按鈕列與說明一起隱藏
    document.getElementById("actions").hidden = empty;
    document.getElementById("hint").hidden = empty;
}

function addFolder(path) {
    if (!path || folders.some(f => f.path === path)) return;
    folders.push({ path, depth: 1 });
    render();
}

list.addEventListener("change", e => {
    folders[Number(e.target.dataset.i)].depth = Number(e.target.value);
});

list.addEventListener("click", e => {
    if (e.target.closest("#dropZone")) return ipcRenderer.send("open-file-dialog");
    const btn = e.target.closest(".remove");
    if (!btn) return;
    folders.splice(Number(btn.dataset.i), 1);
    render();
});

document.getElementById("selectDir").addEventListener("click", () => {
    ipcRenderer.send("open-file-dialog");
});

// 取消對話框時會收到 undefined
ipcRenderer.on("selected-directory", (event, paths) => {
    if (paths && paths.length) addFolder(paths[0]);
});

// 拖曳資料夾到頁面任何位置即可加入；只接受資料夾
const setup = document.getElementById("setup");
document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", e => {
    e.preventDefault(); // 避免 Electron 直接開啟拖進來的檔案
    if (setup.hidden) return;
    for (const file of e.dataTransfer.files) {
        const path = webUtils.getPathForFile(file);
        try {
            if (fs.statSync(path).isDirectory()) addFolder(path);
        } catch (err) {
            // 路徑無法讀取就略過
        }
    }
});

startBtn.addEventListener("click", () => {
    if (!folders.length) return;
    document.getElementById("setup").hidden = true;
    document.getElementById("progress").hidden = false;
    document.getElementById("count").textContent = getTranslation("Scanning folders...");
    const startTime = Date.now();

    ipcRenderer.on("put-match-reply", (event, ret) => {
        const percent = ret.totalBooks ? ret.currentBooks / ret.totalBooks * 100 : 100;
        document.getElementById("bar").style.width = percent + "%";
        document.getElementById("count").textContent =
            getTranslation("Processing {current} / {total}", { current: ret.currentBooks, total: ret.totalBooks });
        if (ret.currentBooks == ret.totalBooks) {
            // 處理完成後先顯示結果，按「進入書庫」才回首頁
            document.getElementById("progress").hidden = true;
            document.getElementById("result").hidden = false;
            const total = ret.totalBooks;
            const matched = ret.matchedBooks || 0;
            const percent = n => (n / total * 100).toFixed(1);
            document.getElementById("resultText").textContent = total
                ? getTranslation("{total} books: {matched} matched ({matchedPercent}%), {unmatched} unmatched ({unmatchedPercent}%)", {
                    total, matched, matchedPercent: percent(matched),
                    unmatched: total - matched, unmatchedPercent: percent(total - matched)
                })
                : getTranslation("{total} books", { total });
            document.getElementById("resultTime").textContent =
                getTranslation("Time taken: {seconds} s", { seconds: ((Date.now() - startTime) / 1000).toFixed(1) });
            document.getElementById("enter").focus();
        }
    });
    ipcRenderer.send("put-match", {
        path_list: folders.map(f => f.path),
        layers_list: folders.map(f => f.depth)
    });
});

document.getElementById("enter").addEventListener("click", () => {
    window.location.href = "home.html";
});

ipcRenderer.send("get-pageStatus");
ipcRenderer.once("get-pageStatus-reply", (event, data) => {
    uiLanguage = data.uiLanguage || {};
    document.title = `ex_viewer v${data.appVersion}`;
    document.getElementById("title").textContent = getTranslation("Choose your book folders");
    document.getElementById("lead").textContent =
        getTranslation("Add the folders that contain your books, then click 'Start' to match them against ex.db and build your library.");
    document.getElementById("selectDir").textContent = "+ " + getTranslation("Select Directory");
    startBtn.textContent = getTranslation("Start");
    document.getElementById("resultTitle").textContent = getTranslation("Processing complete");
    document.getElementById("enter").textContent = getTranslation("Enter library");
    document.getElementById("hint").textContent =
        getTranslation("Search depth: how many levels of subfolders to search. The default 1 only looks inside the folder itself.");

    // 還原上次選過的資料夾與搜尋深度
    const dir = data.dir || {};
    [...new Set(dir.dir || [])].forEach((path, i) => {
        folders.push({ path, depth: (dir.layers && dir.layers[i]) || 1 });
    });
    render();
});
