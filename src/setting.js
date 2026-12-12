const { ipcRenderer, webFrame } = require("electron");

// 可設定為快捷鍵的按鍵（keyCode → 顯示名稱）
const KEY_NAMES = {
    8: "Backspace", 9: "Tab", 13: "Enter", 16: "Shift", 17: "Ctrl", 18: "Alt", 19: "Pause", 20: "CapsLock",
    27: "Esc", 32: "Space", 33: "PgUp", 34: "PgDn", 35: "End", 36: "Home",
    37: "←", 38: "↑", 39: "→", 40: "↓", 45: "Insert", 46: "Delete", 91: "Win", 93: "Menu",
    106: "Num *", 107: "Num +", 109: "Num -", 110: "Num .", 111: "Num /", 144: "NumLock", 145: "ScrollLock",
    186: ";", 187: "=", 188: ",", 189: "-", 190: ".", 191: "/", 192: "`", 219: "[", 220: "\\", 221: "]", 222: "'"
};
for (let i = 0; i <= 9; i++) {
    KEY_NAMES[48 + i] = String(i);
    KEY_NAMES[96 + i] = "Num " + i;
}
for (let i = 65; i <= 90; i++) KEY_NAMES[i] = String.fromCharCode(i);

let uiLanguage = {};
let setting;          // 編輯中的設定，控制項直接修改這份
let defaultSetting;   // 預設設定，用於「恢復預設」與已修改標記
let savedSetting;     // 最後一次儲存的設定，用於計算未儲存的變更
let leaves = {};      // 設定項 id（路徑以 . 串接）→ { node, def, listId }
let rec = null;       // 錄製中的快捷鍵 { id, keys: [], down: Set }
let rowMsg = {};      // 設定項 id → 錯誤訊息
let rematchOpen = false;
let saving = false;

const content = document.getElementById("content");
const nav = document.getElementById("nav");
const search = document.getElementById("search");
const savebar = document.getElementById("savebar");
const savebarInner = document.getElementById("savebarInner");

function getTranslation(name, vars = {}) {
    let text = uiLanguage[name] ? uiLanguage[name] : name;
    for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(v);
    return text;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const clone = v => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const nodeAt = (root, id) => id.split(".").reduce((n, k) => n && n.value && n.value[k], root);
const comboKeys = c => Array.isArray(c) ? c : [c];
const comboText = c => comboKeys(c).map(k => KEY_NAMES[k] || k).join(" + ");
const comboHtml = c => comboKeys(c).map(k => `<kbd>${esc(KEY_NAMES[k] || k)}</kbd>`).join('<span class="plus">+</span>');
const isModified = id => leaves[id].def !== undefined && !same(leaves[id].node.value, leaves[id].def.value);
const dirtyIds = () => Object.keys(leaves).filter(id => !same(leaves[id].node.value, (nodeAt(savedSetting, id) || {}).value));

// ---------- 產生畫面 ----------

function render() {
    leaves = {};
    let navHtml = "", html = "", hasRematch = false;

    // 每個 list 產生一個區塊；第 1、2 層的 list 同時列在側欄
    const walk = (node, path, depth) => {
        const id = path.join(".");
        const entries = Object.entries(node.value);
        const items = entries.filter(([, n]) => n.type !== "list");
        for (const [k, n] of items) {
            leaves[`${id}.${k}`] = { node: n, def: nodeAt(defaultSetting, `${id}.${k}`), listId: id };
        }
        const title = esc(getTranslation(node.text));
        if (depth <= 2) {
            navHtml += `<a href="#sec-${id}" class="depth-${depth}" data-nav="${id}">${title}<span class="dot"></span></a>`;
        }
        const h = `h${Math.min(depth + 1, 4)}`;
        html += `<section class="sec depth-${depth}" id="sec-${id}" data-sec="${id}">
            <div class="sec-head"><${h}>${title}</${h}>${node.desc ? `<p>${esc(getTranslation(node.desc))}</p>` : ""}</div>`;
        if (items.length) html += `<div class="card" data-list="${id}">${renderItems(id)}</div>`;
        if (id === "advanced") {
            html += `<div class="card danger" id="rematchCard">${rematchRow()}</div>`;
            hasRematch = true;
        }
        html += `</section>`;
        for (const [k, n] of entries) {
            if (n.type === "list") walk(n, [...path, k], depth + 1);
        }
    };
    for (const [k, n] of Object.entries(setting.value)) {
        if (n.type === "list") walk(n, [k], 1);
    }
    if (!hasRematch) html += `<div class="card danger" id="rematchCard">${rematchRow()}</div>`;
    html += `<div class="no-result" id="noResult" hidden></div>`;

    nav.innerHTML = navHtml;
    content.innerHTML = html;
    applyFilter();
    updateSavebar();
    observeSections();
}

function renderItems(listId) {
    const ids = Object.keys(leaves).filter(id => leaves[id].listId === listId);
    return ids.map(id => leaves[id].node.type === "key" ? keyRow(id) : settingRow(id)).join("");
}

function modDot(id) {
    return isModified(id) ? `<span class="mod" title="${esc(getTranslation("Changed from default"))}"></span>` : "";
}

function searchText(id) {
    const n = leaves[id].node;
    const parts = [getTranslation(n.text), n.text];
    if (n.desc) parts.push(getTranslation(n.desc), n.desc);
    if (n.type === "key") parts.push(...n.value.map(comboText));
    return esc(parts.join(" ").toLowerCase());
}

function optionLabel(node, opt) {
    return node.labels && node.labels[opt] ? getTranslation(node.labels[opt]) : String(opt);
}

function settingRow(id) {
    const n = leaves[id].node;
    const name = esc(getTranslation(n.text));
    let ctrl = "";
    if (n.type === "bool") {
        ctrl = `<label class="toggle"><input type="checkbox" data-id="${id}" aria-label="${name}"${n.value ? " checked" : ""}><span></span></label>`;
    } else if (n.type === "enum") {
        ctrl = `<select data-id="${id}" aria-label="${name}">` +
            n.options.map((opt, i) => `<option value="${i}"${same(opt, n.value) ? " selected" : ""}>${esc(optionLabel(n, opt))}</option>`).join("") +
            `</select>`;
    } else if (n.type === "number") {
        ctrl = `<input type="number" min="1" data-id="${id}" aria-label="${name}" value="${esc(n.value)}">`;
    }
    const reset = isModified(id) ? `<button class="link-btn" data-reset="${id}">${esc(getTranslation("Reset to default"))}</button>` : "";
    return `<div class="row" data-row="${id}" data-search="${searchText(id)}">
        <div class="text"><div class="label">${modDot(id)}${name}</div>${n.desc ? `<div class="desc">${esc(getTranslation(n.desc))}</div>` : ""}</div>
        <div class="ctrl">${reset}${ctrl}</div></div>`;
}

function keyRow(id) {
    const n = leaves[id].node;
    const name = esc(getTranslation(n.text));
    const recording = rec && rec.id === id;
    const binds = n.value.map((c, i) =>
        `<span class="bind">${comboHtml(c)}<button class="x" data-del="${id}" data-i="${i}" title="${esc(getTranslation("Remove"))}" aria-label="${esc(getTranslation("Remove"))} ${esc(comboText(c))}">✕</button></span>`);
    if (recording) {
        const text = rec.keys.length ? comboText(rec.keys) + " …" : getTranslation("Press shortcut key...");
        binds.push(`<span class="rec-chip" id="rec-${id}">${esc(text)}</span>`);
    }
    const keysHtml = binds.length ? binds.join(`<span class="or">${esc(getTranslation("or"))}</span>`)
        : `<span class="empty-keys">${esc(getTranslation("Not set"))}</span>`;


    const addTitle = esc(getTranslation(recording ? "Cancel recording" : "Add Key"));
    const reset = isModified(id)
        ? `<button class="icon-btn reset-btn" data-reset="${id}" title="${esc(getTranslation("Reset to default"))}" aria-label="${esc(getTranslation("Reset to default"))}">↺</button>` : "";
    return `<div class="krow" data-row="${id}" data-search="${searchText(id)}">
        <div class="label">${modDot(id)}${name}</div>
        <div class="keys">${keysHtml}</div>
        <div class="kactions">${reset}<button class="icon-btn add${recording ? " on" : ""}" data-add="${id}" id="add-${id}" title="${addTitle}" aria-label="${addTitle}">${recording ? "✕" : "+"}</button></div>
        ${rowMsg[id] ? `<div class="note"><span class="err">${esc(rowMsg[id])}</span></div>` : ""}</div>`;
}

function rematchRow() {
    const confirm = rematchOpen ? `<div class="confirm">
            <p>${esc(getTranslation("This deletes the local match results, closes all tabs and clears the cache, then opens the match page."))}</p>
            <button class="btn" data-rematch="cancel">${esc(getTranslation("Cancel"))}</button>
            <button class="btn danger solid" data-rematch="go">${esc(getTranslation("Delete and rematch"))}</button></div>` : "";
    const desc = "Match local folders against the works in ex.db again. This may take a few minutes if you have many folders.";
    return `<div class="row" data-row="rematch" data-search="${esc([getTranslation("Rematch"), "rematch", getTranslation(desc)].join(" ").toLowerCase())}">
        <div class="text"><div class="label">${esc(getTranslation("Rematch"))}</div><div class="desc">${esc(getTranslation(desc))}</div></div>
        <div class="ctrl"><button class="btn danger" data-rematch="open"${rematchOpen ? " hidden" : ""}>${esc(getTranslation("Rematch"))}</button></div>${confirm}</div>`;
}

// 更新單一設定項
function refreshRow(id) {
    const row = content.querySelector(`[data-row="${id}"]`);
    if (row) row.outerHTML = leaves[id].node.type === "key" ? keyRow(id) : settingRow(id);
    applyFilter();
    updateSavebar();
}

function refreshRematch() {
    document.getElementById("rematchCard").innerHTML = rematchRow();
    applyFilter();
}

// ---------- 搜尋與側欄 ----------

function applyFilter() {
    if (!setting) return; // 設定資料尚未載入
    const term = search.value.trim().toLowerCase();
    document.getElementById("searchClear").hidden = !term;
    content.querySelectorAll("[data-row]").forEach(r => { r.hidden = !!term && !r.dataset.search.includes(term); });
    content.querySelectorAll(".card").forEach(c => { c.hidden = !c.querySelector("[data-row]:not([hidden])"); });

    // 區塊或其子區塊仍有符合的項目才顯示
    let total = 0;
    content.querySelectorAll(".sec").forEach(sec => {
        const id = sec.dataset.sec;
        let count = 0;
        content.querySelectorAll(".sec").forEach(s => {
            if (s.dataset.sec === id || s.dataset.sec.startsWith(id + ".")) {
                count += s.querySelectorAll(":scope > .card > [data-row]:not([hidden])").length;
            }
        });
        sec.hidden = count === 0;
        const link = nav.querySelector(`[data-nav="${id}"]`);
        if (link) link.classList.toggle("dim", count === 0);
        if (sec.classList.contains("depth-1")) total += count;
    });
    const noResult = document.getElementById("noResult");
    noResult.hidden = total > 0;
    noResult.textContent = getTranslation("No settings match \"{q}\".", { q: search.value.trim() });
}

let observer;
function observeSections() {
    if (observer) observer.disconnect();
    observer = new IntersectionObserver(entries => {
        for (const e of entries) if (e.isIntersecting) setActiveNav(e.target.dataset.sec);
    }, { rootMargin: "-10% 0px -80% 0px" });
    nav.querySelectorAll("[data-nav]").forEach(a => observer.observe(document.getElementById("sec-" + a.dataset.nav)));
}

function setActiveNav(id) {
    nav.querySelectorAll("[data-nav]").forEach(a => a.classList.toggle("active", a.dataset.nav === id));
}

// 最後一個區塊太短時碰不到偵測範圍，捲到底時直接選取最後一項
window.addEventListener("scroll", () => {
    if (window.innerHeight + window.scrollY < document.documentElement.scrollHeight - 2) return;
    const links = nav.querySelectorAll("[data-nav]:not(.dim)");
    if (links.length) setActiveNav(links[links.length - 1].dataset.nav);
});

// ---------- 儲存列 ----------

function updateSavebar() {
    const dirty = dirtyIds();
    savebar.hidden = dirty.length === 0;
    savebarInner.innerHTML = `<div class="msg"><span class="mod"></span>${esc(getTranslation("{n} unsaved changes", { n: dirty.length }))}</div>
        <button class="btn" data-act="discard">${esc(getTranslation("Discard changes"))}</button>
        <button class="btn primary" data-act="save">${esc(getTranslation("Save"))}<kbd>Ctrl+S</kbd></button>`;
    nav.querySelectorAll("[data-nav]").forEach(a => {
        const id = a.dataset.nav;
        a.classList.toggle("dirty", dirty.some(d => d.startsWith(id + ".")));
    });
}

let toastTimer;
function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

function applyZoom() {
    const zoom = nodeAt(setting, "display.zoom");
    if (zoom) webFrame.setZoomFactor(zoom.value / 100);
}

function save() {
    if (saving || !dirtyIds().length) return;
    saving = true;
    const sent = clone(setting);
    const langChanged = !same((nodeAt(sent, "general.ui_language") || {}).value, (nodeAt(savedSetting, "general.ui_language") || {}).value);
    ipcRenderer.send("put-settingStatus", { setting: sent });
    ipcRenderer.once("put-settingStatus-reply", () => {
        saving = false;
        if (langChanged) return window.location.reload(); // 重新載入以套用新的介面語言
        savedSetting = sent; // 以實際送出的內容為準，儲存期間的新修改仍算未儲存
        rowMsg = {};
        applyZoom();
        render();
        toast(getTranslation("Settings saved"));
    });
}

// ---------- 事件 ----------

content.addEventListener("change", e => {
    const id = e.target.dataset.id;
    if (!id || !leaves[id]) return;
    const n = leaves[id].node;
    if (n.type === "bool") {
        n.value = e.target.checked;
    } else if (n.type === "enum") {
        n.value = n.options[Number(e.target.value)];
    } else if (n.type === "number") {
        const v = parseInt(e.target.value, 10);
        if (Number.isInteger(v) && v > 0) n.value = v;
    }
    refreshRow(id);
    const el = content.querySelector(`[data-id="${id}"]`);
    if (el) el.focus();
});

content.addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const d = btn.dataset;
    if (d.reset) {
        const leaf = leaves[d.reset];
        leaf.node.value = clone(leaf.def.value);
        delete rowMsg[d.reset];
        refreshRow(d.reset);
        toast(getTranslation("{name} was reset to default", { name: getTranslation(leaf.node.text) }));
    } else if (d.del) {
        leaves[d.del].node.value.splice(Number(d.i), 1);
        delete rowMsg[d.del];
        refreshRow(d.del);
    } else if (d.add) {
        if (rec && rec.id === d.add) stopRecording(true);
        else startRecording(d.add);
    } else if (d.rematch) {
        rematchOpen = d.rematch === "open";
        refreshRematch();
        if (d.rematch === "open") content.querySelector('[data-rematch="cancel"]').focus();
        if (d.rematch === "go") ipcRenderer.send("rematch");
    }
});

savebar.addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === "save") save();
    else if (act === "discard") {
        if (saving) return;
        setting = clone(savedSetting);
        rowMsg = {};
        render();
        toast(getTranslation("Changes discarded"));
    }
});

search.addEventListener("input", applyFilter);
search.addEventListener("keydown", e => {
    if (e.key === "Escape") { search.value = ""; applyFilter(); }
});
document.getElementById("searchClear").addEventListener("click", () => {
    search.value = "";
    applyFilter();
    search.focus();
});
nav.addEventListener("click", e => {
    const a = e.target.closest("[data-nav]");
    if (a) setActiveNav(a.dataset.nav);
});

// ---------- 快捷鍵錄製 ----------

function startRecording(id) {
    if (rec) stopRecording(true);
    rec = { id, keys: [], down: new Set() };
    delete rowMsg[id];
    refreshRow(id);
    const btn = document.getElementById("add-" + id);
    btn.focus();
    btn.addEventListener("blur", () => { if (rec && rec.id === id) stopRecording(true); }, { once: true });
}

function stopRecording(redraw) {
    if (!rec) return;
    const id = rec.id;
    rec = null;
    if (redraw) refreshRow(id);
}

function commitRecording() {
    const id = rec.id;
    const combo = rec.keys.length === 1 ? rec.keys[0] : [...rec.keys];
    rec = null;
    const n = leaves[id].node;
    if (n.value.some(c => same(c, combo))) {
        rowMsg[id] = getTranslation("{key} is already in the list", { key: comboText(combo) });
    } else {
        n.value.push(combo);
        delete rowMsg[id];
    }
    refreshRow(id);
    const btn = document.getElementById("add-" + id);
    if (btn) btn.focus();
}

document.addEventListener("keydown", e => {
    if (rec) {
        e.preventDefault();
        e.stopPropagation();
        if (!KEY_NAMES[e.keyCode]) {
            const id = rec.id;
            rec = null;
            rowMsg[id] = getTranslation("Unsupported key: {key}", { key: e.key });
            refreshRow(id);
            return;
        }
        if (rec.keys.length < 2 && !rec.keys.includes(e.keyCode)) rec.keys.push(e.keyCode);
        rec.down.add(e.keyCode);
        const chip = document.getElementById("rec-" + rec.id);
        if (chip) chip.textContent = comboText(rec.keys) + " …";
        return;
    }
    if ((e.ctrlKey || e.metaKey) && e.keyCode === 83) { // Ctrl+S
        e.preventDefault();
        save();
    } else if (e.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
        e.preventDefault();
        search.focus();
    }
}, true);

document.addEventListener("keyup", e => {
    if (!rec) return;
    e.preventDefault();
    rec.down.delete(e.keyCode);
    // 所有按鍵都放開後才記錄，才能錄到組合鍵
    if (rec.down.size === 0 && rec.keys.length) commitRecording();
}, true);

// ---------- 初始化 ----------

ipcRenderer.send("get-pageStatus");
ipcRenderer.once("get-pageStatus-reply", (event, data) => {
    uiLanguage = data.uiLanguage || {};
    setting = data.setting;
    defaultSetting = data.defaultSetting;
    savedSetting = clone(setting);

    document.title = `ex_viewer v${data.appVersion}`;
    document.getElementById("version").textContent = `v${data.appVersion}`;
    document.getElementById("pageTitle").textContent = getTranslation("Settings");
    search.placeholder = getTranslation("Search settings or keys");
    document.getElementById("searchClear").title = getTranslation("Clear search");

    applyZoom();
    render();
});
