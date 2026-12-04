import {describe, test, expect} from "bun:test";
import {findControlFallbacks, findRootDefaults, readRegisteredProperties, removeDroppedSettings, type RegisteredProperty} from "@modules/themes/browsercheck";
import {parseThemeSettings} from "@modules/themes/settings";

const source = `@property --a {
    syntax: "light  |  dark | <color>";
    inherits: true;
    initial-value: dark;
    name: "A";
}
@property --b {
    syntax: "<length>";
    inherits: true;
    initial-value: /* a comment */ 8px;
    name: "B";
}`;

const {settings} = parseThemeSettings(source);

/** The rules as Chromium reports them for `source`, with the syntax quoted and comments gone. */
const registered: RegisteredProperty[] = [
    {name: "--a", syntax: `"light  |  dark | <color>"`, inherits: true, initialValue: "dark"},
    {name: "--b", syntax: `"<length>"`, inherits: true, initialValue: "8px"}
];

describe("removeDroppedSettings", () => {
    test("keeps every setting the browser registered", () => {
        expect(removeDroppedSettings(settings, registered)).toEqual({settings, warnings: []});
    });

    test("removes a setting the browser dropped, with a warning", () => {
        const result = removeDroppedSettings(settings, [registered[0]]);
        expect(result.settings.map(s => s.property)).toEqual(["--a"]);
        expect(result.warnings).toEqual([{property: "--b", line: 7, message: expect.stringContaining("dropped by the browser")}]);
    });

    test("removes a setting whose last copy was dropped while an earlier one was kept", () => {
        const earlier = [{...registered[0], initialValue: "light"}, registered[1]];
        expect(removeDroppedSettings(settings, earlier).settings.map(s => s.property)).toEqual(["--b"]);

        const otherSyntax = [registered[0], {...registered[1], syntax: `"<length> | auto"`}];
        expect(removeDroppedSettings(settings, otherSyntax).settings.map(s => s.property)).toEqual(["--a"]);

        const otherInherits = [registered[0], {...registered[1], inherits: false}];
        expect(removeDroppedSettings(settings, otherInherits).settings.map(s => s.property)).toEqual(["--a"]);
    });

    test("compares against the last registered rule of each name", () => {
        const twice = [{...registered[0], initialValue: "light"}, ...registered];
        expect(removeDroppedSettings(settings, twice).warnings).toEqual([]);
    });

    test("ignores differences in whitespace", () => {
        const spaced = [{...registered[0], syntax: `'light | dark | <color>'`}, registered[1]];
        expect(removeDroppedSettings(settings, spaced).warnings).toEqual([]);
    });

    test("removes everything when the browser registered nothing", () => {
        const result = removeDroppedSettings(settings, []);
        expect(result.settings).toEqual([]);
        expect(result.warnings).toHaveLength(2);
    });
});

describe("findRootDefaults", () => {
    const rootSource = `@property --accent { syntax: "<color>"; inherits: true; initial-value: #ffffff; name: "Accent"; }
@property --radius { syntax: "<length>"; inherits: true; initial-value: 4px; name: "Radius"; }
:root {
    --accent: #fff;
    --radius: 8px;
    --accent: nonsense;
}`;
    const parsed = parseThemeSettings(rootSource);

    /** Treats `#fff` as the default and `nonsense` as invalid, like the browser would for a `<color>`. */
    const probe = (entries: Array<[unknown, string]>) => entries.map(([, value]) => value === "#fff" ? "default" as const : value === "nonsense" ? "invalid" as const : "changed" as const);

    test("warns only about a value that computes to something else than the default", () => {
        const warnings = findRootDefaults(parsed.settings, parsed.rootValues, probe);
        expect(warnings.map(w => [w.property, w.line])).toEqual([["--radius", 5]]);
        expect(warnings[0].message).toContain("`8px`");
        expect(warnings[0].message).toContain("`4px`");
    });

    test("skips values for settings the browser dropped, and doesn't probe without values", () => {
        let probed = false;
        const spy = (entries: Array<[unknown, string]>) => {
            probed = true;
            return probe(entries);
        };
        expect(findRootDefaults(parsed.settings.slice(0, 1), [], spy)).toEqual([]);
        expect(probed).toBe(false);
        expect(findRootDefaults([], parsed.rootValues, spy)).toEqual([]);
        expect(probed).toBe(false);
    });
});

describe("findControlFallbacks", () => {
    /** Stands in for the canvas: reads `gray`, refuses everything else. */
    const readColor = (value: string) => value === "gray" ? "#808080" : null;

    function property(name: string, descriptors: string) {
        return `@property ${name} { inherits: true; name: "Setting"; ${descriptors} }\n`;
    }

    function fallbacksFor(css: string) {
        return findControlFallbacks(parseThemeSettings(css).settings, readColor);
    }

    test("warns about a number with a unit the setting doesn't offer", () => {
        const warnings = fallbacksFor(property("--a", `syntax: "<length>"; initial-value: 1cm;`));
        expect(warnings).toEqual([{property: "--a", line: 1, message: expect.stringContaining("`1cm`, which isn't a plain number in `px`, `rem`, `vw`, `vh`, so users get a text field instead of a number field")}]);
    });

    test("warns about a number outside the unit its range locks", () => {
        const [warning] = fallbacksFor(property("--a", `syntax: "<length>"; initial-value: 10vw; min: 0px; max: 24px;`));
        expect(warning.message).toContain("in `px`, so users get a text field instead of a slider");
    });

    test("warns about calc() on a number", () => {
        const [warning] = fallbacksFor(property("--a", `syntax: "<number>"; initial-value: calc(1 + 1);`));
        expect(warning.message).toContain("`calc(1 + 1)`, which isn't a plain number without a unit");
    });

    test("doesn't warn about a number the control can show", () => {
        const shown = [
            property("--a", `syntax: "<length>"; initial-value: 8px;`),
            property("--b", `syntax: "<length>"; initial-value: 0;`),
            property("--c", `syntax: "<number>"; initial-value: 0.5; min: 0; max: 1;`),
            property("--d", `syntax: "<time>"; initial-value: 200MS;`)
        ];
        expect(fallbacksFor(shown.join(""))).toEqual([]);
    });

    test("warns about a color the picker can't show", () => {
        const warnings = fallbacksFor(property("--a", `syntax: "<color>"; initial-value: oklch(70% 0.15 250);`));
        expect(warnings).toEqual([{property: "--a", line: 1, message: expect.stringContaining("`oklch(70% 0.15 250)`, which the color picker can't show, so users get a text field")}]);
        expect(fallbacksFor(property("--a", `syntax: "<color>"; initial-value: currentcolor;`))).toHaveLength(1);
    });

    test("doesn't warn about a hex or a color the browser reads", () => {
        const shown = property("--a", `syntax: "<color>"; initial-value: #5865f2;`) + property("--b", `syntax: "<color>"; initial-value: gray;`);
        expect(fallbacksFor(shown)).toEqual([]);
    });

    test("warns once about the palette colors the picker leaves out", () => {
        const warnings = fallbacksFor(property("--a", `syntax: "<color>"; initial-value: #fff; palette: #000, oklch(70% 0.15 250), gray, color-mix(in srgb, red, blue);`));
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toContain("has `oklch(70% 0.15 250)`, `color-mix(in srgb, red, blue)` in its `palette`");
        expect(warnings[0].message).toContain("leaves them out");
    });

    test("doesn't warn about a default that is a keyword, but still checks the palette", () => {
        expect(fallbacksFor(property("--a", `syntax: "auto | <length>"; initial-value: auto;`))).toEqual([]);

        const warnings = fallbacksFor(property("--a", `syntax: "none | <color>"; initial-value: none; palette: light-dark(red, blue);`));
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toContain("leaves it out");
    });

    test("skips settings without a number or a color", () => {
        const others = property("--a", `syntax: "<string>"; initial-value: "calc(1px)";`) + property("--b", `syntax: "true | false"; initial-value: true;`);
        expect(fallbacksFor(others)).toEqual([]);
    });
});

describe("readRegisteredProperties", () => {
    test("returns nothing without a sheet", () => {
        expect(readRegisteredProperties(null)).toEqual([]);
        expect(readRegisteredProperties(undefined)).toEqual([]);
    });
});
