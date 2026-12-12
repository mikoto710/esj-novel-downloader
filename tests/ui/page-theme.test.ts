// @vitest-environment jsdom

import { expect, it, vi } from "vitest";
import { injectStyles } from "../../src/ui/styles";

it("restores the light page theme when a dark stylesheet is removed despite a dark browser preference", async () => {
    vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: true }));
    const isDark = () => document.documentElement.hasAttribute("data-esj-dark");
    const site = document.createElement("style");
    site.textContent = "body { background: white }";
    document.head.append(site);
    injectStyles();
    expect(isDark()).toBe(false);

    const dark = document.createElement("style");
    dark.textContent = "html { background: #181a1b } body { background: transparent }";
    document.head.append(dark);
    await Promise.resolve();
    expect(isDark()).toBe(true);

    dark.remove();
    await Promise.resolve();
    expect(isDark()).toBe(false);
});
