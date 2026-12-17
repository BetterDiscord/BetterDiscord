import {inlineSourceMap, replaceSectionsWithMap} from "./scan";

const IDENT = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;
const prop = (name: string) => (IDENT.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

export function evaluateModule(content: string, source: string, modules: Map<string, unknown>) {
    const connectionKey = `__betterdiscord_esm_connect_${crypto.randomUUID().replaceAll("-", "_")}`;
    const dynamic = `${connectionKey}.import`;
    const require = `${connectionKey}.require`;
    const exports = `${connectionKey}.exports`;
    const meta = `${connectionKey}.meta`;

    const {code, map} = replaceSectionsWithMap(content, {
        hoistImports: true,
        imports(imp, text) {
            if (imp.dynamic) {
                if (imp.expression) {
                    // Keep the transformed arguments, including nested imports and import.meta.
                    const args = text.slice("import".length);
                    return `((path, options) => ${dynamic}(path, () => import(path, options)))${args}`;
                }

                if (modules.has(imp.source!)) {
                    return `Promise.resolve(${connectionKey}.namespace(${JSON.stringify(imp.source)}))`;
                }

                return null;
            }

            const path = JSON.stringify(imp.source);
            const req = `${require}(${path})`;
            if (!imp.specifiers.length) return `${req};`;

            const decls = imp.specifiers.map(({kind, imported, local}) => {
                if (kind === "namespace") return `${local}=${connectionKey}.namespace(${path})`;
                return `${local}=${req}${imported === "default" ? "" : prop(imported)}`;
            });
            return `const ${decls.join(",")};`;
        },
        exports(info, _text, declaration) {
            const set = (name: string, value: string) => `${exports}${prop(name)} = ${value};`;
            const mod = info.source === null ? "" : `${require}(${JSON.stringify(info.source)})`;
            const lines: string[] = [];

            for (const s of info.specifiers) {
                if (s.kind === "all") lines.push(`${connectionKey}.star(${mod});`); // export * from "foo"
                else if (s.kind === "namespace") lines.push(set(s.exported, `${connectionKey}.namespace(${JSON.stringify(info.source)})`)); // export * as ns from "foo"
                else if (mod) lines.push(set(s.exported, s.local === "default" ? mod : mod + prop(s.local!))); // export { a as b } from "foo"
                else if (s.local === null || info.declaration === "expression") return set("default", declaration ?? "undefined"); // export default <anonymous / expression>
                else lines.push(`Object.defineProperty(${exports}, ${JSON.stringify(s.exported)}, {enumerable: true, get: () => ${s.local}});`);
            }

            if (declaration === null || info.declaration === "expression") return lines.join("\n");
            const semi = info.declaration === "function" || info.declaration === "class" ? "" : ";";
            return `${declaration}${semi}\n${lines.join("\n")}`;
        },
        importMeta: () => meta
    }, {
        source,
        lineOffset: 3
    });

    const namespaces = new Map<string, object>();
    const stars = new Set<object>();
    const connection = {
        exports: Object.create(null) as Record<string, unknown>,
        meta: modules.get("@betterdiscord/self"),
        require(path: string) {
            if (!modules.has(path)) throw new Error(`Unable to find "${path}"!`);
            return modules.get(path);
        },
        namespace(path: string) {
            const cached = namespaces.get(path);
            if (cached) return cached;
            const value = this.require(path);
            const ns = Object.create(null);
            Object.defineProperty(ns, "default", {value, enumerable: true});
            for (const name of Object.keys(value as object)) {
                if (name !== "default") Object.defineProperty(ns, name, {enumerable: true, get: () => Reflect.get(value as object, name)});
            }
            namespaces.set(path, ns);
            return ns;
        },
        import(path: string, originalImport: () => Promise<unknown>) {
            return modules.has(path) ? Promise.resolve(this.namespace(path)) : originalImport();
        },
        star(value: object) {
            stars.add(value);
        }
    };

    const footer = `\n${inlineSourceMap(map)}\n//# sourceURL=${source}`;
    let wrapped: (context: typeof connection, require: () => never) => Promise<void> | undefined;
    try {
        wrapped = new Function(connectionKey, "require", `"use strict"; {\n${code}\n}${footer}`) as typeof wrapped; // eslint-disable-line no-new-func
    }
    catch (error) {
        // Only retry compilation. Executing the body twice would duplicate side effects.
        if (!(error instanceof SyntaxError) || !/\bawait\b/.test(code)) throw error;
        // Keep the first line of plugin code at the same source-map offset.
        wrapped = new Function(connectionKey, "require", `"use strict"; return (async () => {\n${code}\n})();${footer}`) as typeof wrapped; // eslint-disable-line no-new-func
    }
    const pending: Promise<void> | undefined = wrapped(connection, () => {throw new Error("require is not supported");});

    const finish = () => {
        // Explicit exports take precedence regardless of their order in the source.
        const names = new Map<string, object | null>();
        for (const mod of stars) {
            for (const name of Object.keys(mod)) {
                if (name === "default" || Object.hasOwn(connection.exports, name)) continue;
                names.set(name, names.has(name) ? null : mod);
            }
        }
        for (const [name, mod] of names) {
            if (mod) Object.defineProperty(connection.exports, name, {enumerable: true, get: () => Reflect.get(mod, name)});
        }
    };
    if (!pending) finish();
    return {...connection, ready: pending?.then(finish)};
}
