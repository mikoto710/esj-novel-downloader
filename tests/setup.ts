import "fake-indexeddb/auto";
import { afterEach, beforeEach } from "vitest";
import { cleanupTestEnvironment, resetTestEnvironment } from "./support/environment";

// jsdom 尚未实现原生对话框的显示和关闭；键盘与焦点在浏览器中验收
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
        this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new Event("close"));
    };
}

beforeEach(() => {
    resetTestEnvironment();
});

afterEach(cleanupTestEnvironment);
