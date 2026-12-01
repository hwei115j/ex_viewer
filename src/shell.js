/*jshint esversion: 8 */
const { ipcRenderer } = require("electron");

const tabBar = document.getElementById("tabBar");
const tabList = document.getElementById("tabList");
const scrollLeftBtn = document.getElementById("scrollLeftBtn");
const scrollRightBtn = document.getElementById("scrollRightBtn");
const newTabBtn = document.getElementById("newTabBtn");

const SCROLL_STEP = 260+3; // 單一分頁寬度 (160px) + 間距 (3px)
let lastActiveTabId = null;

function updateScrollButtons() {
    const extra = scrollLeftBtn.classList.contains("hidden")
        ? 0
        : scrollLeftBtn.offsetWidth + scrollRightBtn.offsetWidth + 8;
    const overflow = tabList.scrollWidth > tabList.clientWidth + extra + 1;

    scrollLeftBtn.classList.toggle("hidden", !overflow);
    scrollRightBtn.classList.toggle("hidden", !overflow);

    if (overflow) {
        const maxScroll = tabList.scrollWidth - tabList.clientWidth;
        scrollLeftBtn.disabled = tabList.scrollLeft <= 1;
        scrollRightBtn.disabled = tabList.scrollLeft >= maxScroll - 1;
    }
}

function renderTabs(payload) {
    if (!payload) return;

    const prevScrollLeft = tabList.scrollLeft;
    tabBar.classList.toggle("hidden", Boolean(payload.hidden));
    tabList.innerHTML = "";

    const items = Array.isArray(payload.tabs) ? payload.tabs : [];
    let activeEl = null;
    let activeTabId = null;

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
            activeTabId = tab.id;
        }
    }

    tabList.scrollLeft = prevScrollLeft;

    const shouldRevealActive = activeEl && activeTabId !== lastActiveTabId;
    lastActiveTabId = activeTabId;

    requestAnimationFrame(() => {
        updateScrollButtons();
        if (shouldRevealActive) {
            activeEl.scrollIntoView({ block: "nearest", inline: "nearest" });
            updateScrollButtons();
        }
    });
}

scrollLeftBtn.addEventListener("click", () => {
    tabList.scrollBy({ left: -SCROLL_STEP, behavior: "smooth" });
});

scrollRightBtn.addEventListener("click", () => {
    tabList.scrollBy({ left: SCROLL_STEP, behavior: "smooth" });
});

newTabBtn.addEventListener("click", () => {
    ipcRenderer.invoke("tab:create", { page: "home.html", activate: true });
});

tabList.addEventListener("scroll", updateScrollButtons);
window.addEventListener("resize", updateScrollButtons);

tabList.addEventListener("wheel", (event) => {
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        tabList.scrollLeft += event.deltaY;
        updateScrollButtons();
        event.preventDefault();
    }
}, { passive: false });

ipcRenderer.on("tabs:update", (event, payload) => {
    renderTabs(payload);
});

ipcRenderer.invoke("tab:list").then(renderTabs).catch(err => {
    console.error("Failed to load tab list:", err);
});
