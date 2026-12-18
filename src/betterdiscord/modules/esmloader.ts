import {inlineSourceMap, replaceSectionsWithMap} from "./scan";

const IDENT = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;
const prop = (name: string) => (IDENT.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

export function pluginSourceURL(filename: string) {
    return `betterdiscord://betterdiscord/plugins/${encodeURIComponent(filename)}`;
}

export type CompiledModule = (connection: object, require: () => never) => Promise<void> | undefined;

/** Only cache executable code. The connection and all its bindings belong to one enable. */
export function compileModule(content: string, source: string): CompiledModule {
    const connectionKey = `__betterdiscord_esm_connect_${crypto.randomUUID().replaceAll("-", "_")}`;
    const dynamic = `${connectionKey}.import`;
    const require = `${connectionKey}.require`;
    const exports = `${connectionKey}.exports`;
    const meta = `${connectionKey}.meta`;

    const {code, map} = replaceSectionsWithMap(content, {
        hoistImports: true,
        imports(imp, text) {
            if (imp.dynamic) {
                // Resolve both literal and computed imports against the current instance.
                // Keep an identifier after "await" so the sync compiler cannot parse it as await(...).
                const args = text.slice("import".length);
                return `${dynamic}${args}`;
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

    const footer = `\n${inlineSourceMap(map)}\n//# sourceURL=${source}`;
    try {
        return new Function(connectionKey, "require", `"use strict"; {\n${code}\n}${footer}`) as CompiledModule; // eslint-disable-line no-new-func
    }
    catch (error) {
        // Only retry compilation. Executing the body twice would duplicate side effects.
        if (!(error instanceof SyntaxError) || !/\bawait\b/.test(code)) throw error;
        // Keep the first line of plugin code at the same source-map offset.
        return new Function(connectionKey, "require", `"use strict"; return (async () => {\n${code}\n})();${footer}`) as CompiledModule; // eslint-disable-line no-new-func
    }
}

export function evaluateModule(wrapped: CompiledModule, modules: Map<string, unknown>) {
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
        import(path: string, options?: ImportCallOptions) {
            return modules.has(path) ? Promise.resolve(this.namespace(path)) : import(path, options);
        },
        star(value: object) {
            stars.add(value);
        }
    };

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
