import DOMManager from "@modules/dommanager";


/** What `ThemeManager` adds to a theme's slug to name the style tag that holds the theme's CSS, inside `bd-themes`. */
const styleTagSuffix = "-theme-container";

const settingsTagSuffix = "-theme-settings";

/** The id of the style tag that holds a theme's values, inside `bd-theme-settings`. */
export function settingsTagId(slug: string) {
    return DOMManager.escapeID(slug + settingsTagSuffix);
}

/** The name of a property that `isClosed` adds after a declaration, to see whether the declaration swallows it. */
const closedMarker = "--bd-closed";

let scratchStyle: CSSStyleDeclaration | undefined;

function getScratchStyle() {
    return scratchStyle ??= document.createElement("div").style;
}

/**
 * Puts a theme's values on a `:root` rule in its own style tag, or removes the tag when there are none. The rule is
 * the tag's text, so DevTools' Elements panel shows the values. Each value first goes through `setProperty()` on a
 * declaration that isn't on the page, and the tag gets that declaration's text, so a value can't end the rule early
 * and add rules of its own.
 *
 * The browser accepts a value that leaves a string or a bracket open, such as `rgb(0 0 0`. As text, that value
 * would take in every value after it, so it's set on the tag's rule through `setProperty()` instead, and the
 * Elements panel doesn't show it.
 *
 * The tags stay in the order of the themes' own style tags in `bd-themes`, which is the order the themes started
 * in. A later tag wins, so when two themes have a setting with the same name, the theme that started last decides
 * the value, whichever theme got a value first.
 */
export function writeSettingsTag(slug: string, values: Readonly<Record<string, string>>) {
    const id = settingsTagId(slug);
    let style = document.getElementById(id) as HTMLStyleElement | null;

    if (!Object.keys(values).length) {
        style?.remove();
        return;
    }

    const declaration = getScratchStyle();
    const closed: string[] = [];
    const unclosed: Array<[string, string]> = [];

    for (const [property, value] of Object.entries(values)) {
        declaration.cssText = "";
        declaration.setProperty(property, value);
        const text = declaration.cssText;
        if (!text) continue;

        if (isClosed(declaration, text)) closed.push(text);
        else unclosed.push([property, value]);
    }

    if (!style) {
        style = DOMManager.createElement("style", {id}) as HTMLStyleElement;
        DOMManager.bdThemeSettings.insertBefore(style, findNextSettingsTag(slug));
    }

    // Setting the text replaces the tag's sheet, so nothing may keep the old `style.sheet`
    style.textContent = `:root { ${closed.join(" ")} }`;

    if (!unclosed.length) return;
    const rule = style.sheet!.cssRules[0] as CSSStyleRule;
    for (const [property, value] of unclosed) rule.style.setProperty(property, value);
}

/**
 * Finds the settings tag that a new tag for this theme goes before, which is the tag of the first theme that
 * started after this one and has a tag. It's null when there is none, or when the theme has no style tag, and the
 * new tag then goes last.
 */
function findNextSettingsTag(slug: string) {
    const styleTag = document.getElementById(DOMManager.escapeID(slug + styleTagSuffix));
    if (styleTag?.parentNode !== DOMManager.bdThemes) return null;

    for (let next = styleTag.nextElementSibling; next; next = next.nextElementSibling) {
        if (!next.id.endsWith(styleTagSuffix)) continue;

        // The id is already escaped, and escaping a slug doesn't depend on the suffix after it
        const settingsTag = document.getElementById(next.id.slice(0, -styleTagSuffix.length) + settingsTagSuffix);
        if (settingsTag?.parentNode === DOMManager.bdThemeSettings) return settingsTag;
    }

    return null;
}

/** Whether a declaration's text ends where it should, which it does when a declaration after it still counts. */
function isClosed(check: CSSStyleDeclaration, text: string) {
    check.cssText = `${text} ${closedMarker}: 1;`;
    return check.getPropertyValue(closedMarker) === "1";
}
