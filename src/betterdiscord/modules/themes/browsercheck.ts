import {pickControl, pickerHex, readNumber, type ReadColor} from "./panel";
import {collapseWhitespace} from "./scanner";
import type {RootValue} from "./settings";
import type {ThemeSetting, ThemeSettingWarning} from "./types";
import type {ProbeVerdict} from "./values";

/** What the browser registered for one `@property` rule. */
export interface RegisteredProperty {
    name: string;

    /** The syntax as the browser serializes it, with its quotes. */
    syntax: string;

    inherits: boolean;
    initialValue: string | null;
}

/**
 * Lists the `@property` rules the browser kept from a theme's sheet, in order, including those inside
 * `@layer` and `@scope`. Rules inside conditional at-rules are left out, because they never become settings.
 */
export function readRegisteredProperties(sheet: CSSStyleSheet | null | undefined): RegisteredProperty[] {
    const registered: RegisteredProperty[] = [];
    if (!sheet) return registered;

    const walk = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
            if (typeof CSSPropertyRule !== "undefined" && rule instanceof CSSPropertyRule) {
                registered.push({name: rule.name, syntax: rule.syntax, inherits: rule.inherits, initialValue: rule.initialValue});
            }
            else if (isGroupingRule(rule)) {
                walk(rule.cssRules);
            }
        }
    };

    walk(sheet.cssRules);
    return registered;
}

function isGroupingRule(rule: CSSRule): rule is CSSGroupingRule {
    const {CSSLayerBlockRule, CSSScopeRule} = globalThis as unknown as Record<string, (abstract new () => CSSGroupingRule) | undefined>;
    return Boolean((CSSLayerBlockRule && rule instanceof CSSLayerBlockRule) || (CSSScopeRule && rule instanceof CSSScopeRule));
}

/**
 * Removes the settings whose rule the browser dropped, with a warning for each. A setting counts as kept when
 * the last registered rule with its name has the same syntax and initial value, and `inherits: true`. That
 * catches a last copy the browser dropped while it kept an earlier one.
 */
export function removeDroppedSettings(settings: ThemeSetting[], registered: RegisteredProperty[]) {
    const lastByName = new Map<string, RegisteredProperty>();
    for (const rule of registered) lastByName.set(rule.name, rule);

    const kept: ThemeSetting[] = [];
    const warnings: ThemeSettingWarning[] = [];

    for (const setting of settings) {
        const rule = lastByName.get(setting.property);
        const isKept = rule
            && collapseWhitespace(rule.syntax.replace(/^["']|["']$/g, "")) === collapseWhitespace(setting.syntax.raw)
            && rule.inherits
            && collapseWhitespace(rule.initialValue ?? "") === collapseWhitespace(setting.initialValue);

        if (isKept) {
            kept.push(setting);
            continue;
        }

        warnings.push({
            property: setting.property,
            line: setting.line,
            message: "was dropped by the browser, so it gets no setting. Check that the name starts with `--`, that `inherits` is there, and that `initial-value` fits the syntax (keywords are case-sensitive) without `em`, `rem`, `ch` or `var()`. The syntax can't use keywords such as `inherit` or `default`."
        });
    }

    return {settings: kept, warnings};
}

/**
 * Warns about each plain `:root` or `html` value that computes to something else than its setting's
 * `initial-value`. The page shows that value while the panel shows the default, and picking the default in the
 * panel brings that value back instead of the `initial-value`. `probe` compares values the way the browser
 * computes them, so `#fff` against `#ffffff` doesn't warn. A value that doesn't fit the syntax is left out,
 * because the browser drops it.
 */
export function findRootDefaults(settings: ThemeSetting[], rootValues: RootValue[], probe: (entries: Array<[ThemeSetting, string]>) => ProbeVerdict[]) {
    const entries: Array<[ThemeSetting, RootValue]> = [];
    for (const rootValue of rootValues) {
        const setting = settings.find(s => s.property === rootValue.property);
        if (setting) entries.push([setting, rootValue]);
    }
    if (!entries.length) return [];

    const verdicts = probe(entries.map(([setting, rootValue]) => [setting, rootValue.value]));
    const warnings: ThemeSettingWarning[] = [];
    entries.forEach(([setting, rootValue], i) => {
        if (verdicts[i] !== "changed") return;
        warnings.push({
            property: setting.property,
            line: rootValue.line,
            message: `is set to \`${rootValue.value}\` here, which differs from its \`initial-value\` of \`${setting.initialValue}\`. The page shows \`${rootValue.value}\` while the panel shows the default, and picking the default brings this value back. Remove this line, or move the value into \`initial-value\`.`
        });
    });
    return warnings;
}

/**
 * Warns about each default the panel can't show in its usual control, and each `palette` color the picker leaves
 * out. A number that isn't a plain number in one of the setting's units, such as `calc()`, gets a text field, and
 * so does a color the picker can't show, such as `oklch()`. A default that is one of the setting's keywords shows
 * in the keyword control, so it never warns. `readColor` is the one `pickerHex` takes, and defaults to a canvas.
 */
export function findControlFallbacks(settings: ThemeSetting[], readColor?: ReadColor) {
    const warnings: ThemeSettingWarning[] = [];

    for (const setting of settings) {
        const {property, line, initialValue} = setting;
        const picked = pickControl(setting);
        const control = picked.kind === "custom" ? picked.control : picked;
        const isKeyword = setting.syntax.keywords.includes(initialValue);

        if (control.kind === "slider" || control.kind === "number") {
            if (isKeyword || readNumber(initialValue, control.units)) continue;
            const units = control.units.length ? `in ${control.units.map(u => `\`${u}\``).join(", ")}` : "without a unit";
            const usual = control.kind === "slider" ? "a slider" : "a number field";
            warnings.push({
                property,
                line,
                message: `has the initial value \`${initialValue}\`, which isn't a plain number ${units}, so users get a text field instead of ${usual} until they type one.`
            });
        }

        if (control.kind === "color") {
            if (!isKeyword && !pickerHex(initialValue, readColor)) {
                warnings.push({
                    property,
                    line,
                    message: `has the initial value \`${initialValue}\`, which the color picker can't show, so users get a text field instead until they type a color it can show, such as a hex color.`
                });
            }

            const hidden = (control.palette ?? []).filter(color => !pickerHex(color, readColor));
            if (hidden.length) {
                warnings.push({
                    property,
                    line,
                    message: `has ${hidden.map(color => `\`${color}\``).join(", ")} in its \`palette\`, which the color picker can't show, so BD leaves ${hidden.length > 1 ? "them" : "it"} out of the swatches.`
                });
            }
        }
    }

    return warnings;
}
