import type {EsmModuleExports, PluginInstance} from "./pluginmanager";
import type {createModuleRuntime} from "../api/esm";

// Include "startHooks" in Runtime when re-enabling onStart.
type Runtime = Pick<ReturnType<typeof createModuleRuntime>, "start" | "stop" | "abort">;

/** Keep synchronous plugins synchronous while allowing module initialization to suspend. */
export function createPluginInstance(
    exports: EsmModuleExports,
    runtime: Runtime,
    ready: Promise<void> | undefined,
    render: (component: React.ComponentType) => React.ReactNode
): PluginInstance {
    let phase: "new" | "active" | "stopping" | "stopped" = "new";
    let initialized = false;

    function initialize() {
        if (exports.default) exports = exports.default;
        // if (!runtime.startHooks.size && typeof exports.start !== "function") {
        if (typeof exports.start !== "function") {
            throw new Error("Plugins must have a start function.");
        }
        const Settings = exports.Settings;
        if (Settings) instance.getSettingsPanel = () => render(Settings);
        initialized = true;
    }

    function start() {
        if (phase !== "active") return;
        if (!initialized) initialize();
        // return runtime.start(() => phase === "active" ? exports.start?.() : undefined);
        return runtime.start(() => exports.start!());
    }

    function cleanup() {
        if (phase === "stopped") return;
        phase = "stopped";
        return runtime.stop();
    }

    function fail(error: unknown): never | Promise<never> {
        const pending = cleanup();
        if (pending) return pending.then(() => {throw error;});
        throw error;
    }

    const instance: PluginInstance = {
        start() {
            if (phase !== "new") return;
            phase = "active";
            try {
                const result = ready ? ready.then(start) : start();
                if (result && typeof result.then === "function") {
                    return Promise.resolve(result).catch(error => {
                        // A reload can abort startup while the exported stop() is still running.
                        if (phase !== "active") return;
                        return fail(error);
                    });
                }
            }
            catch (error) {
                return fail(error);
            }
        },
        stop() {
            if (phase !== "active") return;
            phase = "stopping";
            try {
                // Cancel pending work before stop() can wait on it.
                runtime.abort();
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

type StopHook = () => void | Promise<void>;
// type StartResult = void | StopHook;
// export type StartHook = () => StartResult | Promise<StartResult>;

/** Each activation owns its cleanup handles, including those retained by plugin code. */
export function createResources() {
    /** Undo functions for everything the plugin created that BD has to clean up when it stops */
    const cleanups = new Set<StopHook>();

    // const startHooks = new Set<StartHook>();
    // function onStart(callback: StartHook) {
    //     startHooks.add(callback);
    // }

    const controller = new AbortController();
    const stopHooks = new Set<StopHook>();
    let stopped = false;
    function assertActive() {
        if (controller.signal.aborted) throw new Error("Cannot register resources after the plugin has stopped");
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

    function register<T extends (() => void) | null | undefined>(install: () => T): T {
        assertActive();
        return track(install());
    }

    function start(run: () => void | Promise<void>) {
        assertActive();
        // const iterator = startHooks[Symbol.iterator]();
        // function next(): void | Promise<void> {
        //     for (let hook = iterator.next(); !hook.done; hook = iterator.next()) {
        //         if (stopped) return;
        //         const result = hook.value();
        //         if (result && typeof result !== "function") {
        //             return Promise.resolve(result).then(undo => {
        //                 track(undo);
        //                 return next();
        //             });
        //         }
        //         track(result);
        //     }
        //     if (!stopped) return run();
        // }
        // return next();
        return run();
    }

    function onStop(callback: StopHook) {
        assertActive();
        stopHooks.add(callback);
    }

    return {
        start,
        // startHooks,
        // onStart,
        onStop,
        register,
        assertActive,
        track,
        signal: controller.signal,
        combineSignal(caller?: AbortSignal | null) {
            if (!caller || caller === controller.signal) return controller.signal;
            return AbortSignal.any([controller.signal, caller]);
        },
        abort() {controller.abort();},
        get stopped() {return stopped;},
        stop(report: (error: unknown) => void) {
            if (stopped) return;
            stopped = true;
            controller.abort(); // Also covers failed evaluation and startup.
            const pending: Array<Promise<void>> = [];
            const callbacks = [...stopHooks, ...cleanups];
            stopHooks.clear();
            cleanups.clear();
            for (const undo of callbacks) {
                try {
                    const result = undo();
                    if (result && typeof result.then === "function") pending.push(Promise.resolve(result).catch(report));
                }
                catch (error) {
                    report(error);
                }
            }
            if (pending.length) return Promise.all(pending).then(() => {});
        }
    };
}
