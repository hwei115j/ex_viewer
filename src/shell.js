/*jshint esversion: 8 */
const { ipcRenderer } = require("electron");

const tabBar = document.getElementById("tabBar");
const tabList = document.getElementById("tabList");
const newTabBtn = document.getElementById("newTabBtn");

function renderTabs(payload) {
    if (!payload) return;

    tabBar.classList.toggle("hidden", Boolean(payload.hidden));
    tabList.innerHTML = "";

    const items = Array.isArray(payload.tabs) ? payload.tabs : [];
    let activeEl = null;

    for (const tab of items) {
        const item = document.createElement("div");
        item.className = tab.active ? "tab-item active" : "tab-item";
        item.setAttribute("role", "tab");
        item.setAttribute("aria-selected", tab.active ? "true" : "false");
        item.title = tab.title || "";

        const titleSpan = document.createElement("span");
        titleSpan.className = "tab-title";
        titleSpan.textContent = tab.title || "";

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "tab-close";
        closeBtn.textContent = "×";
        closeBtn.setAttribute("aria-label", "Close tab");
        closeBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            ipcRenderer.invoke("tab:close", { tabId: tab.id });
        });

        item.addEventListener("click", () => {
            ipcRenderer.invoke("tab:switch", { tabId: tab.id });
        });

        // 防止 Windows 中鍵點擊觸發自動捲動圖示
        item.addEventListener("mousedown", (event) => {
            if (event.button === 1) {
                event.preventDefault();
            }
        });

        item.addEventListener("auxclick", (event) => {
            if (event.button === 1) {
                event.preventDefault();
                ipcRenderer.invoke("tab:close", { tabId: tab.id });
            }
        });

        item.appendChild(titleSpan);
        item.appendChild(closeBtn);
        tabList.appendChild(item);

        if (tab.active) {
            activeEl = item;
        }
    }

    if (activeEl) {
        activeEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
}

newTabBtn.addEventListener("click", () => {
    ipcRenderer.invoke("tab:create", { page: "home.html", activate: true });
});

tabList.addEventListener("wheel", (event) => {
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        tabList.scrollLeft += event.deltaY;
        event.preventDefault();
    }
}, { passive: false });

ipcRenderer.on("tabs:update", (event, payload) => {
    renderTabs(payload);
});

ipcRenderer.invoke("tab:list").then(renderTabs).catch(err => {
    console.error("Failed to load tab list:", err);
});
