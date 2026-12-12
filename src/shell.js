/*jshint esversion: 8 */
const { ipcRenderer } = require("electron");

const tabBar = document.getElementById("tabBar");
const tabList = document.getElementById("tabList");
const backBtn = document.getElementById("backBtn");
const scrollLeftBtn = document.getElementById("scrollLeftBtn");
const scrollRightBtn = document.getElementById("scrollRightBtn");
const newTabBtn = document.getElementById("newTabBtn");

const TAB_BAR_HEIGHT = 44;
const TAB_WIDTH = 200;
const TAB_GAP = 3;
const SCROLL_STEP = TAB_WIDTH + TAB_GAP;
let lastActiveTabId = null;
let pendingRevealActive = false;
let layoutRafId = null;

document.documentElement.style.setProperty("--tab-bar-height", `${TAB_BAR_HEIGHT}px`);
document.documentElement.style.setProperty("--tab-width", `${TAB_WIDTH}px`);
document.documentElement.style.setProperty("--tab-gap", `${TAB_GAP}px`);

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
    backBtn.disabled = !payload.canGoBack;
    tabList.innerHTML = "";

    const items = Array.isArray(payload.tabs) ? payload.tabs : [];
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
            activeTabId = tab.id;
        }
    }

    tabList.scrollLeft = prevScrollLeft;

    if (activeTabId !== null && activeTabId !== lastActiveTabId) {
        pendingRevealActive = true;
    }
    lastActiveTabId = activeTabId;

    if (layoutRafId !== null) {
        cancelAnimationFrame(layoutRafId);
    }
    layoutRafId = requestAnimationFrame(() => {
        layoutRafId = null;
        updateScrollButtons();
        if (pendingRevealActive) {
            pendingRevealActive = false;
            const currentActiveEl = tabList.querySelector(".tab-item.active");
            if (currentActiveEl) {
                currentActiveEl.scrollIntoView({ block: "nearest", inline: "nearest" });
                updateScrollButtons();
            }
        }
    });
}

backBtn.addEventListener("click", () => {
    ipcRenderer.invoke("tab:back");
});

scrollLeftBtn.addEventListener("click", () => {
    tabList.scrollBy({ left: -SCROLL_STEP, behavior: "smooth" });
    ipcRenderer.invoke("tab:focusActive");
});

scrollRightBtn.addEventListener("click", () => {
    tabList.scrollBy({ left: SCROLL_STEP, behavior: "smooth" });
    ipcRenderer.invoke("tab:focusActive");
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

ipcRenderer.invoke("tab:setBarHeight", TAB_BAR_HEIGHT);
ipcRenderer.invoke("tab:list").then(renderTabs).catch(err => {
    console.error("Failed to load tab list:", err);
});
