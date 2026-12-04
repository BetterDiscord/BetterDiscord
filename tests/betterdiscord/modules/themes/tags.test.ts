import {describe, test, expect, afterEach} from "bun:test";
import DOMManager from "@modules/dommanager";
import {settingsTagId, writeSettingsTag} from "@modules/themes/tags";

function tag(slug: string) {
    return document.getElementById(settingsTagId(slug)) as HTMLStyleElement | null;
}

function rootRule(slug: string) {
    return tag(slug)!.sheet!.cssRules[0] as CSSStyleRule;
}

function settingsOrder() {
    return Array.from(DOMManager.bdThemeSettings.children).map(c => c.id);
}

afterEach(() => {
    DOMManager.bdThemes.replaceChildren();
    DOMManager.bdThemeSettings.replaceChildren();
});

describe("the settings container", () => {
    test("sits after the themes and before Custom CSS", () => {
        const order = Array.from(DOMManager.bdHead.children).map(child => child.id || child.tagName.toLowerCase());
        expect(order).toEqual(["bd-scripts", "bd-styles", "bd-themes", "bd-theme-settings", "customcss"]);
    });
});

describe("writeSettingsTag", () => {
    test("adds a tag with a :root rule holding the values", () => {
        writeSettingsTag("Midnight", {"--accent": "blue", "--radius": "0.5rem"});
        expect(tag("Midnight")!.parentNode).toBe(DOMManager.bdThemeSettings);
        expect(rootRule("Midnight").selectorText).toBe(":root");
        expect(rootRule("Midnight").style.getPropertyValue("--accent")).toBe("blue");
        expect(rootRule("Midnight").style.getPropertyValue("--radius")).toBe("0.5rem");
    });

    test("replaces the values on a later write", () => {
        writeSettingsTag("Midnight", {"--accent": "blue", "--radius": "0.5rem"});
        writeSettingsTag("Midnight", {"--accent": "green"});
        expect(DOMManager.bdThemeSettings.children).toHaveLength(1);
        expect(rootRule("Midnight").style.getPropertyValue("--accent")).toBe("green");
        expect(rootRule("Midnight").style.getPropertyValue("--radius")).toBe("");
    });

    test("writes the values into the tag's text, where DevTools shows them", () => {
        writeSettingsTag("Midnight", {"--accent": "blue", "--radius": "0.5rem"});
        expect(tag("Midnight")!.textContent).toBe(":root { --accent: blue; --radius: 0.5rem; }");

        writeSettingsTag("Midnight", {"--accent": "green"});
        expect(tag("Midnight")!.textContent).toBe(":root { --accent: green; }");
    });

    test("keeps a string holding } or ; as one value in the text", () => {
        writeSettingsTag("Midnight", {"--label": `"a } body { color: red"`, "--other": `"a ; b"`, "--last": "1px"});
        expect(tag("Midnight")!.textContent).toBe(`:root { --label: "a } body { color: red"; --other: "a ; b"; --last: 1px; }`);
    });

    test("removes the tag when there are no values", () => {
        writeSettingsTag("Midnight", {"--accent": "blue"});
        writeSettingsTag("Midnight", {});
        expect(tag("Midnight")).toBeNull();

        writeSettingsTag("Plain", {});
        expect(DOMManager.bdThemeSettings.children).toHaveLength(0);
    });

    test("appends the tag of a theme that has no style tag", () => {
        DOMManager.injectTheme("Second-theme-container", "");
        writeSettingsTag("Second", {"--b": "2px"});
        writeSettingsTag("First", {"--a": "1px"});
        writeSettingsTag("Second", {"--b": "3px"});
        expect(settingsOrder()).toEqual(["Second-theme-settings", "First-theme-settings"]);
    });

    test("keeps the tags in the order of the themes' style tags, whichever got values first", () => {
        DOMManager.injectTheme("First-theme-container", "");
        DOMManager.injectTheme("Second-theme-container", "");
        writeSettingsTag("Second", {"--a": "2px"});
        writeSettingsTag("First", {"--a": "1px"});
        expect(settingsOrder()).toEqual(["First-theme-settings", "Second-theme-settings"]);
    });

    test("skips a later theme that has no tag yet", () => {
        for (const slug of ["First", "Second", "Third"]) DOMManager.injectTheme(`${slug}-theme-container`, "");
        writeSettingsTag("Third", {"--a": "3px"});
        writeSettingsTag("First", {"--a": "1px"});
        writeSettingsTag("Second", {"--a": "2px"});
        expect(settingsOrder()).toEqual(["First-theme-settings", "Second-theme-settings", "Third-theme-settings"]);
    });

    test("finds the next theme's tag when the slugs need escaping", () => {
        DOMManager.injectTheme("1.First-theme-container", "");
        DOMManager.injectTheme("2(Second)-theme-container", "");
        writeSettingsTag("2(Second)", {"--a": "2px"});
        writeSettingsTag("1.First", {"--a": "1px"});
        expect(settingsOrder()).toEqual([settingsTagId("1.First"), settingsTagId("2(Second)")]);
    });
});
