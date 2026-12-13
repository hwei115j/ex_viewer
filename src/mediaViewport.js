/*jshint esversion: 8 */

class MediaViewport {
    constructor(viewportEl, stageEl, tooltipEl) {
        this.viewportEl = viewportEl;
        this.stageEl = stageEl;
        this.tooltipEl = tooltipEl;
        this.mediaEl = null;
        this.tooltipTimer = null;
        this.imageData = {
            naturalWidth: 0,
            naturalHeight: 0,
            width: 0,
            height: 0,
            x: 0,
            y: 0,
            ratio: 1,
        };
    }

    hasMedia() {
        return Boolean(this.mediaEl && this.imageData.naturalWidth > 0 && this.imageData.naturalHeight > 0);
    }

    setMedia(el, naturalWidth, naturalHeight) {
        this.stageEl.replaceChildren(el);
        this.mediaEl = el;
        this.imageData.naturalWidth = naturalWidth || 0;
        this.imageData.naturalHeight = naturalHeight || 0;
    }

    clear() {
        this.stageEl.replaceChildren();
        this.mediaEl = null;
        this.imageData = {
            naturalWidth: 0,
            naturalHeight: 0,
            width: 0,
            height: 0,
            x: 0,
            y: 0,
            ratio: 1,
        };
    }

    destroy() {
        clearTimeout(this.tooltipTimer);
        this.tooltipTimer = null;
        if (this.tooltipEl) {
            this.tooltipEl.classList.remove("show");
        }
        this.clear();
    }

    fit(targetWidth = 0) {
        if (!this.hasMedia()) {
            this.stageEl.style.width = "";
            this.stageEl.style.height = "";
            this.stageEl.style.transform = "";
            return;
        }

        const { naturalWidth, naturalHeight } = this.imageData;
        const clientWidth = Math.max(1, document.documentElement.clientWidth - 3);
        const clientHeight = Math.max(1, document.documentElement.clientHeight - 3);

        let ratio;
        if (targetWidth > 0) {
            ratio = targetWidth / naturalWidth;
        } else if (clientHeight / clientWidth >= naturalHeight / naturalWidth) {
            ratio = clientWidth / naturalWidth;
        } else {
            ratio = clientHeight / naturalHeight;
        }

        const width = naturalWidth * ratio;
        const height = naturalHeight * ratio;
        const x = (clientWidth - width) / 2;
        const y = clientHeight - height > 0 ? (clientHeight - height) / 2 : 0;

        this.imageData.ratio = ratio;
        this.imageData.width = width;
        this.imageData.height = height;
        this.imageData.x = x;
        this.imageData.y = y;
        this._render();
    }

    zoom(delta, showTooltip = false) {
        if (!this.hasMedia()) return;

        const factor = delta < 0 ? 1 / (1 - delta) : 1 + delta;
        const nextRatio = Math.max(0.01, Math.min(100, this.imageData.ratio * factor));
        this.zoomTo(nextRatio);

        if (showTooltip) {
            this._showTooltip(`${Math.round(this.imageData.ratio * 100)}%`);
        }
    }

    zoomTo(ratio) {
        if (!this.hasMedia()) return;

        const oldWidth = this.imageData.width;
        const oldHeight = this.imageData.height;
        const newWidth = this.imageData.naturalWidth * ratio;
        const newHeight = this.imageData.naturalHeight * ratio;

        this.imageData.ratio = ratio;
        this.imageData.width = newWidth;
        this.imageData.height = newHeight;
        this.imageData.x -= (newWidth - oldWidth) / 2;
        this.imageData.y -= (newHeight - oldHeight) / 2;
        this._render();
    }

    move(dx, dy) {
        this.moveTo(this.imageData.x + dx, this.imageData.y + dy);
    }

    moveTo(x, y) {
        if (!this.hasMedia()) return;
        this.imageData.x = x;
        this.imageData.y = y;
        this._render();
    }

    _render() {
        const { width, height, x, y } = this.imageData;
        this.stageEl.style.width = `${width}px`;
        this.stageEl.style.height = `${height}px`;
        this.stageEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    }

    _showTooltip(text) {
        if (!this.tooltipEl) return;
        this.tooltipEl.textContent = text;
        this.tooltipEl.classList.add("show");
        clearTimeout(this.tooltipTimer);
        this.tooltipTimer = setTimeout(() => {
            this.tooltipEl.classList.remove("show");
        }, 1000);
    }
}

module.exports = MediaViewport;
