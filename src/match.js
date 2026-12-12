const { ipcRenderer } = require("electron");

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
    list.innerHTML = folders.length
        ? folders.map((f, i) => `
            <div class="row">
                <div class="path" title="${esc(f.path)}">${esc(f.path)}</div>
                <label class="depth">${esc(getTranslation("Search depth"))}
                    <select data-i="${i}">${[1, 2, 3].map(d => `<option value="${d}"${d === f.depth ? " selected" : ""}>${d}</option>`).join("")}</select>
                </label>
                <button class="remove" data-i="${i}" title="${esc(getTranslation("Remove"))}">✕</button>
            </div>`).join("")
        : `<div class="empty">${esc(getTranslation("No folders selected"))}</div>`;
    startBtn.disabled = folders.length === 0;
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

startBtn.addEventListener("click", () => {
    if (!folders.length) return;
    document.getElementById("setup").hidden = true;
    document.getElementById("progress").hidden = false;

    ipcRenderer.on("put-match-reply", (event, ret) => {
        const percent = ret.totalBooks ? ret.currentBooks / ret.totalBooks * 100 : 100;
        document.getElementById("bar").style.width = percent + "%";
        document.getElementById("count").textContent =
            getTranslation("Processing {current} / {total}", { current: ret.currentBooks, total: ret.totalBooks });
        if (ret.currentBooks == ret.totalBooks) {
            window.location.href = "home.html";
        }
    });
    ipcRenderer.send("put-match", {
        path_list: folders.map(f => f.path),
        layers_list: folders.map(f => f.depth)
    });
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
    document.getElementById("hint").textContent =
        getTranslation("Search depth: how many levels of subfolders to search. The default 1 only looks inside the folder itself.");

    // 還原上次選過的資料夾與搜尋深度
    const dir = data.dir || {};
    [...new Set(dir.dir || [])].forEach((path, i) => {
        folders.push({ path, depth: (dir.layers && dir.layers[i]) || 1 });
    });
    render();
});
