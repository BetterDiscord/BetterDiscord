import {describe, expect, mock, test} from "bun:test";
import {createPluginInstance, createResources} from "@modules/esmlifecycle";
import {compileModule, evaluateModule, pluginSourceURL} from "@modules/esmloader";
import {detectModuleType, replaceSectionsWithMap} from "@modules/scan";

const lib = {"value": 42, "default": "ignored"};
const fn = Object.assign((text: string) => text, {named: true});
const modules = new Map<string, unknown>([["lib", lib], ["fn", fn]]);
const run = (code: string) => evaluateModule(compileModule(code, "test.plugin.js"), modules).exports;

describe("ESM loader", () => {
    test("sourceURL and inline maps share an encoded plugin filename", () => {
        const url = pluginSourceURL("My Plugin #1? 100%.plugin.js");
        expect(url).toBe("betterdiscord://betterdiscord/plugins/My%20Plugin%20%231%3F%20100%25.plugin.js");
        for (const source of ["export function start() {}", "await Promise.resolve(); export function start() {}"]) {
            const code = compileModule(source, url).toString();
            expect(code).toContain(`//# sourceURL=${url}`);
            const encoded = code.match(/sourceMappingURL=data:application\/json;base64,(\S+)/)![1];
            const map = JSON.parse(atob(encoded));
            expect(map.sources).toEqual([url]);
            expect(map.sourcesContent).toEqual([source]);
        }
    });

    test("hoists and terminates static imports", () => {
        const result = run(`export const answer = value
            import {value} from "lib"
            import "lib"
            import require from "fn"
            (() => require("test"))()`);
        expect(result.answer).toBe(42);
    });

    test("awaits parenthesized operands even when they parse as calls in a script", async () => {
        const source = `await (Promise.resolve());
            export const answer = await /* comment */ (Promise.resolve(42));`;
        const connection = evaluateModule(compileModule(source, "test.plugin.js"), modules);
        expect(connection.ready).toBeDefined();
        await connection.ready;
        expect(connection.exports.answer).toBe(42);
    });

    test("recognizes for-await and await outside a concise arrow", async () => {
        for (const source of [
            "export let answer; for await (const n of [42]) { answer = n; }",
            "export const answer = false ? async () => await (0) : await (42);"
        ]) {
            const connection = evaluateModule(compileModule(source, "test.plugin.js"), modules);
            await connection.ready;
            expect(connection.exports.answer).toBe(42);
        }
    });

    test("nested await and property names keep module evaluation synchronous", () => {
        const source = `const obj = {await() {}, async read() { await (0); }};
            obj.await();
            export const read = async () => await (42);
            export async function start() { await (read()); }`;
        expect(evaluateModule(compileModule(source, "test.plugin.js"), modules).ready).toBeUndefined();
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

    test("regex after a function declaration stays opaque", () => {
        for (const prefix of ["function helper() {}", "async function helper(x = fn()) {}", "function* gen() {}"]) {
            expect(detectModuleType(`${prefix}\n/import.meta/.test(str); module.exports = {};`)).toBe("commonjs");
        }
    });

    test("division after a function expression still exposes import.meta", () => {
        expect(detectModuleType("const ratio = function helper() {} / import.meta.size / 2")).toBe("module");
    });

    test("division after calls still exposes import.meta", () => {
        expect(detectModuleType("obj.if(x) / import.meta.size / 2")).toBe("module");
        expect(detectModuleType("f() / import.meta.size / 2")).toBe("module");
    });
});

describe("ESM activation", () => {
    function activate(source: string) {
        const runtime = {
            abort: mock(() => {}),
            start: mock(createResources().start),
            stop: mock(() => {})
        };
        const connection = evaluateModule(compileModule(source, "test.plugin.js"), modules);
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

    test("cached code evaluates with fresh imports, state and top-level await on each enable", async () => {
        const calls: string[] = [];
        const compiled = compileModule(`
            import {signal, onStop} from "@betterdiscord/self";
            import calls from "calls";
            const self = await import("@betterdiscord/self");
            calls.push("eval");
            export {signal, self};
            export const meta = import.meta;
            export let starts = 0;
            onStop(() => { calls.push("module stop"); });
            export function start() {
                starts++;
                import.meta.onStop(() => { calls.push("start cleanup"); });
            }
        `, "test.plugin.js");
        async function enable() {
            const resources = createResources();
            const self = {signal: resources.signal, onStop: resources.onStop};
            const connection = evaluateModule(compiled, new Map<string, unknown>([["@betterdiscord/self", self], ["calls", calls]]));
            const runtime = {abort: resources.abort, start: resources.start, stop: () => resources.stop(error => {throw error;})};
            const instance = createPluginInstance(connection.exports, runtime, connection.ready, () => null);
            await instance.start();
            expect(connection.exports.meta).toBe(self);
            expect(connection.exports.signal).toBe(resources.signal);
            expect(connection.exports.self).toMatchObject({signal: resources.signal});
            expect(connection.exports.starts).toBe(1);
            return {instance, resources, exports: connection.exports};
        }
        const first = await enable();
        await first.instance.stop();
        const second = await enable();
        expect(first.resources.signal.aborted).toBe(true);
        expect(second.resources.signal.aborted).toBe(false);
        expect(first.exports.meta).not.toBe(second.exports.meta);
        expect(first.exports.self).not.toBe(second.exports.self);
        first.instance.start();
        expect(first.exports.starts).toBe(1);
        await second.instance.stop();
        expect(calls).toEqual(["eval", "module stop", "start cleanup", "eval", "module stop", "start cleanup"]);
    });

    test("failed startup cannot restart the discarded instance", () => {
        const {instance, connection} = activate(`
            export let attempts = 0;
            export function start() { attempts++; throw new Error("failed"); }
        `);
        expect(() => instance.start()).toThrow("failed");
        instance.start();
        expect(connection.exports.attempts).toBe(1);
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
            abort: mock(() => {}),
            start: createResources().start,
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
    test("a stopped runtime cannot register resources or restart", () => {
        const resources = createResources();
        const undo = mock(() => {});
        const install = mock(() => undo);
        resources.register(install);
        resources.start(() => {resources.register(install);});
        resources.stop(() => {});
        expect(undo).toHaveBeenCalledTimes(2);
        expect(() => resources.start(() => {})).toThrow();
        expect(() => resources.register(install)).toThrow();
        expect(install).toHaveBeenCalledTimes(2);
    });

    // test("a pending onStart hook cleans up after disable and skips later hooks", async () => {
    //     const resources = createResources();
    //     const undo = mock(() => {});
    //     const next = mock(() => {});
    //     resources.onStart(async () => undo);
    //     resources.onStart(next);
    //     const started = resources.start(() => {});
    //     resources.stop(() => {});
    //     await started;
    //     expect(undo).toHaveBeenCalledTimes(1);
    //     expect(next).not.toHaveBeenCalled();
    // });

    test("failed startup removes its one-time listeners even when cleanup throws", () => {
        const resources = createResources();
        const report = mock(() => {});
        const runtime = {abort: resources.abort, start: resources.start, stop: () => resources.stop(report)};
        let first = true;
        const instance = createPluginInstance({
            start() {
                if (!first) return;
                first = false;
                resources.onStop(() => {throw new Error("cleanup failed");});
                throw new Error("start failed");
            }
        }, runtime, undefined, () => null);
        expect(() => instance.start()).toThrow("start failed");
        instance.start();
        instance.stop();
        expect(report).toHaveBeenCalledTimes(1);
    });

    test("waits for onStop and async undo handles even if one rejects", async () => {
        const resources = createResources();
        const hook = Promise.withResolvers<void>();
        const undo = Promise.withResolvers<void>();
        const report = mock(() => {});
        resources.track(() => undo.promise);
        const finished = mock(() => {});
        resources.onStop(() => hook.promise);
        const result = Promise.resolve(resources.stop(report)).then(finished);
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
        resources.onStop(handle);
        resources.stop(() => {});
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
        resources.stop(report);
        expect(report).toHaveBeenCalledTimes(1);
        expect(undo).toHaveBeenCalledTimes(1);
        const late = resources.track(undo);
        expect(undo).toHaveBeenCalledTimes(2);
        late();
        expect(undo).toHaveBeenCalledTimes(2);
    });
});

function setup() {
    const resources = createResources();
    const runtime = {
        start: resources.start,
        abort: resources.abort,
        stop: () => resources.stop(error => {throw error;})
    };
    return {resources, runtime};
}

describe("ESM cancellation", () => {
    test("aborts the instance signal before async stop and isolates later instances", async () => {
        const {resources, runtime} = setup();
        const first = resources.signal;
        const stopping = Promise.withResolvers<void>();
        const instance = createPluginInstance({
            start() {},
            stop() {
                expect(first.aborted).toBe(true);
                return stopping.promise;
            }
        }, runtime, undefined, () => null);
        instance.start();
        const stopped = instance.stop();
        expect(first.aborted).toBe(true);
        stopping.resolve();
        await stopped;
        const replacement = setup();
        expect(replacement.resources.signal).not.toBe(first);
        expect(replacement.resources.signal.aborted).toBe(false);
        expect(resources.signal.aborted).toBe(true);
    });

    test("aborting a pending start leaves cleanup to the in-progress stop", async () => {
        const {runtime, resources} = setup();
        const gate = Promise.withResolvers<void>();
        let stops = 0;
        let cleaned = false;
        resources.onStop(() => {cleaned = true;});
        const instance = createPluginInstance({
            start() {
                return new Promise<void>((_, reject) => {
                    resources.signal.addEventListener("abort", () => reject(resources.signal.reason), {once: true});
                });
            },
            stop() {
                stops++;
                return gate.promise;
            }
        }, runtime, undefined, () => null);
        const starting = instance.start();
        const stopping = instance.stop();
        instance.stop();
        await starting;
        expect(cleaned).toBe(false);
        expect(stops).toBe(1);
        gate.resolve();
        await stopping;
        expect(cleaned).toBe(true);
    });

    test("uses the plugin signal directly when there is no separate caller signal", () => {
        const {signal, combineSignal} = createResources();
        expect(combineSignal()).toBe(signal);
        expect(combineSignal(signal)).toBe(signal);
        expect(combineSignal(null)).toBe(signal);
    });

    test("either signal cancels the operation without aborting the other", () => {
        const {runtime, resources} = setup();
        const caller = new AbortController();
        const first = resources.combineSignal(caller.signal);
        caller.abort();
        expect(first.reason).toBe(caller.signal.reason);
        expect(resources.signal.aborted).toBe(false);

        const other = new AbortController();
        const second = resources.combineSignal(other.signal);
        runtime.stop();
        expect(second.reason).toBe(resources.signal.reason);
        expect(other.signal.aborted).toBe(false);
        expect(first.reason).toBe(caller.signal.reason);
    });

    test("startup failure aborts only that plugin's work", async () => {
        const {runtime, resources} = setup();
        const other = setup();
        const instance = createPluginInstance({
            async start() {throw new Error("failed");}
        }, runtime, undefined, () => null);
        await expect(instance.start()).rejects.toThrow("failed");
        expect(resources.signal.aborted).toBe(true);
        expect(other.resources.signal.aborted).toBe(false);
    });
});
