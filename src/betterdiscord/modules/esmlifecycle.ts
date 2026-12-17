import type {EsmModuleExports, PluginInstance} from "./pluginmanager";
import type {createModuleRuntime} from "../api/esm";

type Runtime = Pick<ReturnType<typeof createModuleRuntime>, "actions" | "start" | "stop">;

/** Keep synchronous plugins synchronous while allowing module initialization to suspend. */
export function createPluginInstance(
    exports: EsmModuleExports,
    runtime: Runtime,
    ready: Promise<void> | undefined,
    render: (component: React.ComponentType) => React.ReactNode
): PluginInstance {
    let active = false;
    let initialized = false;

    function initialize() {
        if (exports.default) exports = exports.default;
        if (!runtime.actions.start.size && typeof exports.start !== "function") {
            throw new Error("Plugins must have a start function.");
        }
        const Settings = exports.Settings;
        if (Settings) instance.getSettingsPanel = () => render(Settings);
        initialized = true;
    }

    function start() {
        if (!active) return;
        if (!initialized) initialize();
        const hooks = runtime.start();
        if (hooks) return hooks.then(() => active ? exports.start?.() : undefined);
        if (active) return exports.start?.();
    }

    function cleanup() {
        if (!active) return;
        active = false;
        return runtime.stop();
    }

    function fail(error: unknown): never | Promise<never> {
        const pending = cleanup();
        if (pending) return pending.then(() => {throw error;});
        throw error;
    }

    const instance: PluginInstance = {
        start() {
            if (active) return;
            active = true;
            try {
                const result = !initialized && ready ? ready.then(start) : start();
                if (result && typeof result.then === "function") return Promise.resolve(result).catch(fail);
            }
            catch (error) {
                return fail(error);
            }
        },
        stop() {
            if (!active) return;
            try {
                const result = initialized ? exports.stop?.() : undefined;
                if (result && typeof result.then === "function") return Promise.resolve(result).finally(cleanup);
            }
            catch (error) {
                return fail(error);
            }
            return cleanup();
        }
    };

    if (!ready) initialize();
    return instance;
}

export type StopHook = () => void | Promise<void>;
type StartResult = void | StopHook;
export type StartHook = () => StartResult | Promise<StartResult>;

/** Each activation owns its cleanup handles, including those retained by plugin code. */
export function createResources() {
    /** Undo functions for everything the plugin created that BD has to clean up when it stops */
    const cleanups = new Set<StopHook>();

    let stopped = false;
    function assertActive() {
        if (stopped) throw new Error("Cannot register resources after the plugin has stopped");
    }

    /** Tracks an undo so it runs when the plugin stops. Calling the returned function early untracks it */
    function track<T>(undo: T): T {
        if (typeof undo !== "function") return undo;

        let done = false;
        const wrapped = () => {
            if (done) return;
            done = true;
            cleanups.delete(wrapped);
            return undo();
        };

        if (stopped) wrapped();
        else cleanups.add(wrapped);
        return wrapped as T;
    }

    // Module-scope registrations survive toggles as factories. Each activation
    // still gets independent, single-use cleanup handles.
    const registrations = new Set<() => void>();
    let evaluating = true;

    function register<T extends (() => void) | null | undefined>(install: () => T): T {
        assertActive();
        let undo = track(install());
        if (!evaluating || !undo) return undo;

        const restore = () => {undo = track(install());};
        registrations.add(restore);
        return (() => {
            if (registrations.delete(restore)) undo?.();
        }) as T;
    }

    function start(hooks: Iterable<StartHook>) {
        evaluating = false;
        if (stopped) {
            stopped = false;
            for (const restore of registrations) restore();
        }

        const iterator = hooks[Symbol.iterator]();
        function next(): void | Promise<void> {
            for (let hook = iterator.next(); !hook.done; hook = iterator.next()) {
                if (stopped) return;
                const result = hook.value();
                if (result && typeof result !== "function") {
                    return Promise.resolve(result).then(undo => {
                        track(undo);
                        return next();
                    });
                }
                track(result);
            }
        }
        return next();
    }

    return {
        start,
        register,
        assertActive,
        track,
        get stopped() {return stopped;},
        stop(onStop: Iterable<StopHook>, report: (error: unknown) => void) {
            if (stopped) return;
            stopped = true;
            const pending: Array<Promise<void>> = [];
            for (const undo of [...onStop, ...cleanups]) {
                try {
                    const result = undo();
                    if (result && typeof result.then === "function") pending.push(Promise.resolve(result).catch(report));
                }
                catch (error) {
                    report(error);
                }
            }
            cleanups.clear();
            if (pending.length) return Promise.all(pending).then(() => {});
        }
    };
}
