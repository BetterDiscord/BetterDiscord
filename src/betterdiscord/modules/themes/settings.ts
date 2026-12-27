import {collapseWhitespace, parseCssString, readDimension, scanCss, splitTopLevel, type ScanContext, type ScannedDeclaration, type ScannedPropertyRule} from "./scanner";
import type {ThemeSetting, ThemeSettingRange, ThemeSettingSyntax, ThemeSettingType, ThemeSettingWarning} from "./types";

/**
 * A plain `:root` or `html` declaration of a setting's variable whose text differs from the setting's
 * `initial-value`. The page shows this value until the user changes the setting, so the browser check warns when
 * it computes to something else than the `initial-value`.
 */
export interface RootValue {
    property: string;
    value: string;
    line: number;
}

export interface ThemeSettingsResult {
    settings: ThemeSetting[];
    warnings: ThemeSettingWarning[];
    rootValues: RootValue[];
}

/** Data types that get a control, by the name inside `<…>`. */
const supportedTypes = new Set<string>(["color", "length", "percentage", "length-percentage", "number", "integer", "angle", "time", "string", "url"]);

const numericTypes = new Set<ThemeSettingType>(["length", "percentage", "length-percentage", "number", "integer", "angle", "time"]);

/**
 * Units the unit picker offers for each type. `em` is left out because a registered property resolves it
 * against the root, which makes it the same as `rem`.
 */
const typeUnits: Partial<Record<ThemeSettingType, string[]>> = {
    "length": ["px", "rem", "vw", "vh"],
    "percentage": ["%"],
    "length-percentage": ["px", "rem", "vw", "vh", "%"],
    "angle": ["deg", "turn"],
    "time": ["ms", "s"]
};

/** At-rules whose `@property` rules the browser always registers. */
const groupingAtRules = new Set(["layer", "scope"]);

const identPattern = /^(?:--|-?(?:[a-zA-Z_]|[^\0-\x7F]|\\.))(?:[\w-]|[^\0-\x7F]|\\.)*$/;

const ignoredRuleSuffix = "so the browser ignores this rule";

/**
 * Reads a theme's source and returns the `@property` rules that become settings, in the order they appear,
 * along with a warning for each named rule that can't be one.
 *
 * A rule needs a `name` to be a setting. A rule without one is the theme's own helper and is skipped without
 * a warning.
 */
export function parseThemeSettings(source: string): ThemeSettingsResult {
    const {properties, declarations} = scanCss(source);
    const warnings: ThemeSettingWarning[] = [];
    const winners: ScannedPropertyRule[] = [];

    const copiesByName = new Map<string, ScannedPropertyRule[]>();
    const ruleIndex = new Map<ScannedPropertyRule, number>();
    for (let i = 0; i < properties.length; i++) {
        const rule = properties[i];
        ruleIndex.set(rule, i);
        const copies = copiesByName.get(rule.property);
        if (copies) copies.push(rule);
        else copiesByName.set(rule.property, [rule]);
    }

    for (const [property, copies] of copiesByName) {
        if (!copies.some(copy => "name" in copy.descriptors)) continue;
        const winner = pickWinner(property, copies, warnings);
        if (winner) winners.push(winner);
    }

    // A setting sits where its winning copy sits in the file
    winners.sort((a, b) => ruleIndex.get(a)! - ruleIndex.get(b)!);

    const declarationsByProperty = new Map<string, ScannedDeclaration[]>();
    for (let i = 0; i < declarations.length; i++) {
        const declaration = declarations[i];
        const list = declarationsByProperty.get(declaration.property);
        if (list) list.push(declaration);
        else declarationsByProperty.set(declaration.property, [declaration]);
    }

    const settings: ThemeSetting[] = [];
    const rootValues: RootValue[] = [];
    for (const rule of winners) {
        const setting = validateRule(rule, warnings);
        if (!setting) continue;

        settings.push(setting);
        const propDeclarations = declarationsByProperty.get(setting.property);
        if (!propDeclarations) continue;

        collectDeclarationDiagnostics(setting, propDeclarations, warnings, rootValues);
    }

    // Warnings follow the file, the way a theme dev reads it
    warnings.sort((a, b) => a.line - b.line);
    return {settings, warnings, rootValues};
}

/**
 * Picks the copy of a property that the browser registers, or returns null when there's no reliable one.
 * The browser registers the last copy at the top level or inside `@layer` or `@scope`. It ignores a copy
 * inside a style rule. A copy inside `@media`, `@supports` or another conditional at-rule only applies while
 * its condition matches, so no copy is reliable then.
 */
function pickWinner(property: string, copies: ScannedPropertyRule[], warnings: ThemeSettingWarning[]) {
    const registered: ScannedPropertyRule[] = [];

    for (const copy of copies) {
        const styleRule = copy.context.find(c => c.kind === "style");
        if (styleRule) {
            warnings.push({property, line: copy.line, message: `is inside the style rule \`${styleRule.selector}\`, ${ignoredRuleSuffix}.`});
            continue;
        }

        const conditional = copy.context.find(c => c.kind === "at-rule" && !groupingAtRules.has(c.name));
        if (conditional?.kind === "at-rule") {
            warnings.push({
                property,
                line: copy.line,
                message: `is inside \`@${conditional.name}\`, which the browser only applies while its condition matches, so it gets no setting.`
            });
            return null;
        }

        registered.push(copy);
    }

    if (registered.length > 1) {
        const earlier = registered.slice(0, -1).map(copy => copy.line).join(", ");
        warnings.push({
            property,
            line: registered[registered.length - 1].line,
            message: `is declared more than once, so BD uses this last copy and ignores the one on line ${earlier}.`
        });
    }

    return registered[registered.length - 1] ?? null;
}

/**
 * Checks one rule's descriptors and builds its setting, or adds a warning and returns null. It only checks what
 * BD needs on top of the browser's own checks. The browser drops a rule with a bad name, a missing `inherits`, a
 * reserved keyword in its syntax, or an `initial-value` that doesn't fit its syntax, and the browser check then
 * removes its setting.
 */
function validateRule(rule: ScannedPropertyRule, warnings: ThemeSettingWarning[]): ThemeSetting | null {
    const {property, descriptors, line} = rule;
    const warn = (message: string) => {
        warnings.push({property, line, message});
        return null;
    };

    if (!("name" in descriptors)) return null;
    const name = readText(descriptors.name);
    if (!name) return warn("has an empty `name`, so it gets no setting.");

    // Without a quoted `syntax` and an `initial-value` there's nothing to build a setting from, so the rule never
    // reaches the browser check and the warning has to come from here
    const rawSyntax = "syntax" in descriptors ? parseCssString(descriptors.syntax) : null;
    const initialValue = descriptors["initial-value"];
    if (rawSyntax === null || !initialValue) return warn(`needs a quoted \`syntax\` and an \`initial-value\`, ${ignoredRuleSuffix}.`);

    if (descriptors.inherits?.trim().toLowerCase() === "false") {
        return warn("has `inherits: false`, so it gets no setting, because BD sets values on `:root` and only an inheriting property passes them down to the page.");
    }

    const syntax = parseSyntax(rawSyntax.trim());
    if ("problem" in syntax) return warn(syntax.problem);

    const setting: ThemeSetting = {
        property,
        syntax,
        initialValue,
        name,
        units: [],
        line
    };

    if ("note" in descriptors) setting.note = readText(descriptors.note) || undefined;
    if ("group" in descriptors) setting.group = readText(descriptors.group) || undefined;

    if ("palette" in descriptors) {
        if (syntax.type === "color") setting.palette = splitTopLevel(descriptors.palette, ",").filter(Boolean);
        else warnings.push({property, line, message: "has a `palette`, which only works on a `<color>` syntax, so BD ignores it."});
    }

    let units = typeUnits[syntax.type!] ?? [];

    const range = readRange(rule, syntax, units, warnings);
    if (range) {
        setting.range = range;
        if (range.unit) units = [range.unit];
    }

    setting.units = units;

    const outside = outsideRangeMessage(setting);
    if (outside) warnings.push({property, line, message: outside});

    return setting;
}

/** Reads a `name`, `note` or `group` value, which may be a quoted string or plain text. */
function readText(raw: string) {
    return (parseCssString(raw) ?? raw).trim();
}

/** Splits a syntax into its keywords and its one data type, or explains why it gets no setting. */
function parseSyntax(raw: string): ThemeSettingSyntax | {problem: string;} {
    if (raw === "*") return {problem: "has the universal syntax `*`, which has no type to build a control from, so it gets no setting."};

    const keywords: string[] = [];
    const types = new Set<string>();

    for (const component of splitTopLevel(raw, "|")) {
        if (component.endsWith("+") || component.endsWith("#")) {
            const inner = component.slice(0, -1);
            if (inner.startsWith("<") || identPattern.test(inner)) return {problem: `has the list syntax \`${component}\`, and lists of values aren't supported, so it gets no setting.`};
        }

        if (component.startsWith("<") && component.endsWith(">")) {
            const type = component.slice(1, -1).trim();
            if (!supportedTypes.has(type)) return {problem: `uses \`<${type}>\`, which isn't a type BD has a control for, so it gets no setting.`};
            types.add(type);
            continue;
        }

        // Keeps `keywords` to real identifiers. This also catches an empty option and a hex color.
        if (!identPattern.test(component)) {
            const hint = component.startsWith("#") ? " Preset colors go in `palette`." : "";
            return {problem: `has an option in its syntax \`${raw}\` that isn't a \`<type>\` or a keyword, ${ignoredRuleSuffix}.${hint}`};
        }

        keywords.push(component);
    }

    if (types.has("length") && types.has("percentage")) {
        types.delete("length");
        types.delete("percentage");
        types.add("length-percentage");
    }

    if (types.size > 1) return {problem: `mixes more than one data type in \`${raw}\`, which has no single control, so it gets no setting.`};

    const syntax: ThemeSettingSyntax = {raw, keywords};
    const [type] = types;
    if (type) syntax.type = type as ThemeSettingType;
    return syntax;
}

type ParsedRange = Partial<Record<"min" | "max" | "step", {value: number; unit: string;}>>;

/**
 * Reads `min`, `max` and `step` for a numeric type. A range whose ends use different units, or a unit the
 * picker can't offer, has no meaning that a slider could show, so it's dropped with a warning. A step may be a
 * plain number. A step with a unit must use the range's unit, and a range without a unit takes no unit on its
 * step. Without a range, the step's unit must be one the setting offers.
 */
function readRange(rule: ScannedPropertyRule, syntax: ThemeSettingSyntax, units: string[], warnings: ThemeSettingWarning[]): ThemeSettingRange | null {
    const {property, descriptors, line} = rule;
    const keys = (["min", "max", "step"] as const).filter(key => key in descriptors);
    if (!keys.length) return null;

    const warn = (message: string) => {
        warnings.push({property, line, message});
        return null;
    };

    if (!syntax.type || !numericTypes.has(syntax.type)) {
        return warn(`has \`${keys.join("`, `")}\`, which only work on a numeric syntax, so BD ignores them.`);
    }

    const parsed: ParsedRange = {};
    for (const key of keys) {
        const dimension = readDimension(descriptors[key]);
        if (!dimension) return warn(`has \`${key}: ${descriptors[key]}\`, which isn't a number, so BD ignores its range.`);
        parsed[key] = dimension;
    }

    const isNumberType = syntax.type === "number" || syntax.type === "integer";
    const offered = isNumberType ? "no unit" : units.map(u => `\`${u}\``).join(", ");

    let step = parsed.step;
    if (step && step.value <= 0) {
        warn(`has \`step: ${descriptors.step}\`, which must be more than 0, so BD ignores it.`);
        step = undefined;
    }

    const ends = readRangeEnds(parsed, isNumberType ? [] : units, offered, warn);
    const range: ThemeSettingRange = ends ?? {};

    if (step?.unit && ends && step.unit !== (ends.unit ?? "")) {
        warn(`has \`step\` in \`${step.unit}\` but its range ${ends.unit ? `in \`${ends.unit}\`` : "without a unit"}, so BD ignores the step.`);
    }
    else if (step?.unit && !ends && (isNumberType || !units.includes(step.unit))) {
        warn(`has \`step\` in \`${step.unit}\`, but this setting takes ${offered}, so BD ignores the step.`);
    }
    else if (step) {
        range.step = step.value;
    }

    return Object.keys(range).length ? range : null;
}

/**
 * Reads `min` and `max` and the unit they share. Returns null when neither is given, and when they can't make a
 * range, which adds a warning.
 */
function readRangeEnds(parsed: ParsedRange, units: string[], offered: string, warn: (message: string) => null): ThemeSettingRange | null {
    const ends = [parsed.min, parsed.max].filter(end => end !== undefined);
    if (!ends.length) return null;

    const endUnits = new Set(ends.map(end => end.unit).filter(Boolean));
    if (endUnits.size > 1) {
        return warn("has `min` and `max` in different units, which can't be compared, so it gets a number field instead of a slider.");
    }

    const [unit] = endUnits;
    if (unit && !units.includes(unit)) {
        return warn(`has a range in \`${unit}\`, but this setting takes ${offered}, so BD ignores its range.`);
    }

    if (parsed.min && parsed.max && parsed.min.value > parsed.max.value) {
        return warn("has a `min` larger than its `max`, so BD ignores its range.");
    }

    const range: ThemeSettingRange = {};
    if (unit) range.unit = unit;
    if (parsed.min) range.min = parsed.min.value;
    if (parsed.max) range.max = parsed.max.value;
    return range;
}

/**
 * Explains which end of its range a setting's `initial-value` lies past. Returns null when the value is inside
 * the range, and when it isn't a plain number in one of the setting's units, such as a keyword or `calc()`.
 */
function outsideRangeMessage(setting: ThemeSetting) {
    const {range, units, initialValue} = setting;
    const dimension = range && readDimension(initialValue);
    if (!dimension) return null;

    const {value, unit} = dimension;
    const isInUnits = units.length ? units.includes(unit) || (unit === "" && value === 0) : unit === "";
    if (!isInUnits) return null;

    const isBelow = range.min !== undefined && value < range.min;
    const isAbove = range.max !== undefined && value > range.max;
    if (!isBelow && !isAbove) return null;

    const end = `${isBelow ? range.min : range.max}${range.unit ?? ""}`;
    const side = isBelow ? "below its `min`" : "above its `max`";
    return `has the initial value \`${initialValue}\`, which is ${side} of \`${end}\`. The page still uses \`${initialValue}\`, while the control stops at \`${end}\`.`;
}

/** Selectors whose plain declarations lose to BD's `:root` rule, because BD's comes later. */
const weakSelectors = new Set([":root", "html"]);

/**
 * Collects override warnings and plain `:root` / `html` values whose text differs from `initial-value` in one pass
 * over the setting's declarations. Overrides are `!important`, selectors stronger than `:root`, nested rules,
 * rules inside `@scope`, and any element below the root.
 */
function collectDeclarationDiagnostics(
    setting: ThemeSetting,
    declarations: ScannedDeclaration[],
    warnings: ThemeSettingWarning[],
    rootValues: RootValue[]
) {
    const places: string[] = [];
    const initialCollapsed = collapseWhitespace(setting.initialValue);

    for (let i = 0; i < declarations.length; i++) {
        const declaration = declarations[i];
        if (isInKeyframes(declaration)) continue;

        const reason = overrideReason(declaration);
        if (reason) {
            places.push(`line ${declaration.line} (${reason})`);
        }
        else if (collapseWhitespace(declaration.value) !== initialCollapsed) {
            rootValues.push({property: declaration.property, value: declaration.value, line: declaration.line});
        }
    }

    if (!places.length) return;

    const shown = places.slice(0, 3).join(", ");
    const more = places.length > 3 ? ` and ${places.length - 3} more` : "";
    warnings.push({
        property: setting.property,
        line: setting.line,
        message: `is also set where it beats BD's \`:root\` rule, so the user's value won't show there: ${shown}${more}. Leave the default to \`initial-value\`, or set it on \`:root\` without \`!important\`.`
    });
}

function isInKeyframes(declaration: ScannedDeclaration) {
    return declaration.context.some(c => c.kind === "at-rule" && c.name === "keyframes");
}

function overrideReason(declaration: ScannedDeclaration) {
    if (declaration.important) return "`!important`";

    const styleRules = declaration.context.filter((c): c is Extract<ScanContext, {kind: "style";}> => c.kind === "style");
    const selector = styleRules.map(c => c.selector).join(" ");

    if (declaration.context.some(c => c.kind === "at-rule" && c.name === "scope")) return `\`${selector}\` inside \`@scope\``;
    if (styleRules.length !== 1) return `\`${selector}\``;

    const isWeak = splitTopLevel(styleRules[0].selector, ",").every(part => weakSelectors.has(part.replace(/\s+/g, " ").toLowerCase()));
    return isWeak ? null : `\`${styleRules[0].selector}\``;
}

const namedPropertyPattern = /@property\s[^{]*\{(?:[^}]*?[\s;])?name\s*:/i;

/**
 * A quick check for whether a theme that hasn't started yet has settings, for its settings button. It looks
 * for an `@property` rule with a `name` in the source text without parsing it, so a commented-out rule also
 * counts.
 */
export function hasThemeSettings(source: string) {
    return namedPropertyPattern.test(source);
}
