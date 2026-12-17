import {describe, expect, mock, test} from "bun:test";
import {createPluginInstance, createResources} from "@modules/esmlifecycle";
import {evaluateModule} from "@modules/esmloader";
import {detectModuleType, replaceSectionsWithMap} from "@modules/scan";

const lib = {"value": 42, "default": "ignored"};
const fn = Object.assign((text: string) => text, {named: true});
const modules = new Map<string, unknown>([["lib", lib], ["fn", fn]]);
const run = (code: string) => evaluateModule(code, "test.plugin.js", modules).exports;

describe("ESM loader", () => {
    test("hoists and terminates static imports", () => {
        const result = run(`export const answer = value
            import {value} from "lib"
            import "lib"
            import require from "fn"
            (() => require("test"))()`);
        expect(result.answer).toBe(42);
    });

    test("literal, computed and namespace imports share default and named exports", async () => {
        const result = run(`import * as ns from "fn";
            export {ns};
            export const literal = import("fn");
            export const computed = import("f" + "n");`);
        expect(await result.literal).toBe(result.ns);
        expect(await result.computed).toBe(result.ns);
        expect(result.ns).toMatchObject({"default": fn, "named": true});
    });

    test("explicit exports override stars in either order", () => {
        const star = "export * from \"lib\";";
        const explicit = "export const value = 10;";
        for (const code of [star + explicit, explicit + star]) {
            expect(run(code)).toEqual({value: 10});
        }
    });

    test("uses strict mode and allows a local require", () => {
        expect(run("const require = 5; export {require};").require).toBe(5);
        expect(() => run("undeclaredPluginGlobal = 1;")).toThrow(ReferenceError);
        expect(run("export const context = this;").context).toBeUndefined();
    });

    test("hoisted imports keep their own source locations", () => {
        const result = replaceSectionsWithMap("go();\nimport \"lib\";", {
            hoistImports: true, imports: () => "load();"
        }, {source: "test.js"});
        expect(result.code).toBe("load();go();\n;");
        expect(result.map.mappings.startsWith("AACA,OADA")).toBe(true);
    });
});

describe("plugin detection", () => {
    test("regex after a control statement or block stays opaque", () => {
        for (const prefix of ["if (check(x))", "while (flag)", "if (flag) {}"]) {
            expect(detectModuleType(`${prefix} /import.meta/.test(str); module.exports = {};`)).toBe("commonjs");
        }
    });

    test("division after calls still exposes import.meta", () => {
        expect(detectModuleType("obj.if(x) / import.meta.size / 2")).toBe("module");
        expect(detectModuleType("f() / import.meta.size / 2")).toBe("module");
    });
});

describe("ESM activation", () => {
    function activate(source: string) {
        const runtime = {
            actions: {start: new Set<() => void>(), stop: new Set<() => void>()},
            start: mock(() => {}),
            stop: mock(() => {})
        };
        const connection = evaluateModule(source, "test.plugin.js", modules);
        const instance = createPluginInstance(connection.exports, runtime, connection.ready, () => null);
        return {runtime, instance, connection};
    }

    test("synchronous plugins start synchronously", () => {
        const {runtime, instance, connection} = activate("export function start() {}");
        expect(connection.ready).toBeUndefined();
        expect(instance.start()).toBeUndefined();
        expect(runtime.start).toHaveBeenCalledTimes(1);
    });

    test("waits for top-level await before resolving default exports", async () => {
        const {runtime, instance, connection} = activate(`
            const {value} = await import("lib");
            export let answer;
            export default {start() { answer = value; }};`);
        const result = instance.start();
        expect(runtime.start).not.toHaveBeenCalled();
        await result;
        expect(connection.exports.answer).toBe(42);
    });

    test("re-enabling reuses module state and skips the settled evaluation promise", async () => {
        const {instance, connection} = activate(`
            await import("lib");
            export let starts = 0;
            export function start() { starts++; }
        `);
        await instance.start();
        expect(connection.exports.starts).toBe(1);
        instance.stop();
        expect(instance.start()).toBeUndefined();
        expect(connection.exports.starts).toBe(2);
    });

    test("failed startup can retry using the same module state", () => {
        const {instance, connection} = activate(`
            export let attempts = 0;
            export function start() {
                if (++attempts === 1) throw new Error("first attempt");
            }
        `);
        expect(() => instance.start()).toThrow("first attempt");
        instance.start();
        expect(connection.exports.attempts).toBe(2);
    });

    test("disable during initialization prevents startup", async () => {
        const {runtime, instance} = activate("await import(\"lib\"); export function start() {}");
        const result = instance.start();
        instance.stop();
        await result;
        expect(runtime.start).not.toHaveBeenCalled();
        expect(runtime.stop).toHaveBeenCalledTimes(1);
    });

    test("awaits the exported stop and runtime cleanup before finishing shutdown", async () => {
        const stop = Promise.withResolvers<void>();
        const cleanup = Promise.withResolvers<void>();
        const runtime = {
            actions: {start: new Set<() => void>(), stop: new Set<() => void>()},
            start: () => {},
            stop: mock(() => cleanup.promise)
        };
        const instance = createPluginInstance({start() {}, stop: () => stop.promise}, runtime, undefined, () => null);
        instance.start();
        const finished = mock(() => {});
        const result = Promise.resolve(instance.stop()).then(finished);
        expect(runtime.stop).not.toHaveBeenCalled();
        stop.resolve();
        await Promise.resolve();
        expect(runtime.stop).toHaveBeenCalledTimes(1);
        expect(finished).not.toHaveBeenCalled();
        cleanup.resolve();
        await result;
        expect(finished).toHaveBeenCalledTimes(1);
    });

    test("a rejected stop still cleans up once", async () => {
        const {runtime, instance} = activate(`export function start() {} export async function stop() { throw new Error("stop failed"); }`);
        instance.start();
        await expect(instance.stop()).rejects.toThrow("stop failed");
        expect(runtime.stop).toHaveBeenCalledTimes(1);
    });

    test("rejected initialization or async startup cleans up once", async () => {
        for (const source of [
            "await Promise.reject(new Error(\"failure\")); export function start() {}",
            "export async function start() {throw new Error(\"failure\");}"
        ]) {
            const {runtime, instance} = activate(source);
            await expect(instance.start()).rejects.toThrow("failure");
            instance.stop();
            expect(runtime.stop).toHaveBeenCalledTimes(1);
        }
    });
});

describe("activation resources", () => {
    test("restores module registrations and runs start hooks once per enable", () => {
        const resources = createResources();
        const undo = mock(() => {});
        const install = mock(() => undo);
        const remove = resources.register(install);
        const onStart = mock(() => resources.register(install));
        for (let i = 1; i <= 2; i++) {
            resources.start([onStart]);
            expect(install).toHaveBeenCalledTimes(2 * i);
            resources.stop([], () => {});
            expect(undo).toHaveBeenCalledTimes(2 * i);
        }
        remove();
        resources.start([onStart]);
        expect(install).toHaveBeenCalledTimes(5);
        expect(onStart).toHaveBeenCalledTimes(3);
    });

    test("a pending onStart hook cleans up after disable and skips later hooks", async () => {
        const resources = createResources();
        const undo = mock(() => {});
        const next = mock(() => {});
        const started = resources.start([async () => undo, next]);
        resources.stop([], () => {});
        await started;
        expect(undo).toHaveBeenCalledTimes(1);
        expect(next).not.toHaveBeenCalled();
    });

    test("waits for onStop and async undo handles even if one rejects", async () => {
        const resources = createResources();
        const hook = Promise.withResolvers<void>();
        const undo = Promise.withResolvers<void>();
        const report = mock(() => {});
        resources.track(() => undo.promise);
        const finished = mock(() => {});
        const result = Promise.resolve(resources.stop([() => hook.promise], report)).then(finished);
        hook.reject(new Error("hook failed"));
        await Promise.resolve();
        expect(report).toHaveBeenCalledTimes(1);
        expect(finished).not.toHaveBeenCalled();
        undo.resolve();
        await result;
        expect(finished).toHaveBeenCalledTimes(1);
    });

    test("stale handles cannot undo a replacement resource", () => {
        const resources = createResources();
        const undo = mock(() => {});
        const handle = resources.track(undo);
        resources.stop([handle], () => {});
        handle();
        expect(undo).toHaveBeenCalledTimes(1);
        expect(resources.assertActive).toThrow();
    });

    test("cleanup continues after failures and immediately undoes late handles", () => {
        const resources = createResources();
        const report = mock(() => {});
        const undo = mock(() => {});
        resources.track(() => {throw new Error("test");});
        resources.track(undo);
        resources.stop([], report);
        expect(report).toHaveBeenCalledTimes(1);
        expect(undo).toHaveBeenCalledTimes(1);
        const late = resources.track(undo);
        expect(undo).toHaveBeenCalledTimes(2);
        late();
        expect(undo).toHaveBeenCalledTimes(2);
    });
});
