import DOMManager from "@modules/dommanager";


/** The id of the style tag that holds a theme's values, inside `bd-theme-settings`. */
export function settingsTagId(slug: string) {
    return DOMManager.escapeID(slug + "-theme-settings");
}

/** The name of a property that `isClosed` adds after a declaration, to see whether the declaration swallows it. */
const closedMarker = "--bd-closed";

/**
 * Puts a theme's values on a `:root` rule in its own style tag, or removes the tag when there are none. The rule is
 * the tag's text, so DevTools' Elements panel shows the values. Each value first goes through `setProperty()` on a
 * declaration that isn't on the page, and the tag gets that declaration's text, so a value can't end the rule early
 * and add rules of its own.
 *
 * The browser accepts a value that leaves a string or a bracket open, such as `rgb(0 0 0`. As text, that value
 * would take in every value after it, so it's set on the tag's rule through `setProperty()` instead, and the
 * Elements panel doesn't show it.
 */
export function writeSettingsTag(slug: string, values: Readonly<Record<string, string>>) {
    const id = settingsTagId(slug);
    let style = document.getElementById(id) as HTMLStyleElement | null;

    if (!Object.keys(values).length) {
        style?.remove();
        return;
    }

    const declaration = document.createElement("div").style;
    const closed: string[] = [];
    const unclosed: Array<[string, string]> = [];

    for (const [property, value] of Object.entries(values)) {
        declaration.cssText = "";
        declaration.setProperty(property, value);
        const text = declaration.cssText;
        if (!text) continue;

        if (isClosed(text)) closed.push(text);
        else unclosed.push([property, value]);
    }

    if (!style) {
        style = DOMManager.createElement("style", {id}) as HTMLStyleElement;
        DOMManager.bdThemeSettings.append(style);
    }

    // Setting the text replaces the tag's sheet, so nothing may keep the old `style.sheet`
    style.textContent = `:root { ${closed.join(" ")} }`;

    if (!unclosed.length) return;
    const rule = style.sheet!.cssRules[0] as CSSStyleRule;
    for (const [property, value] of unclosed) rule.style.setProperty(property, value);
}

/** Whether a declaration's text ends where it should, which it does when a declaration after it still counts. */
function isClosed(text: string) {
    const check = document.createElement("div").style;
    check.cssText = `${text} ${closedMarker}: 1;`;
    return check.getPropertyValue(closedMarker) === "1";
}
