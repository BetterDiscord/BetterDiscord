import Logger from "@common/logger";

export type KeysMatching<T, ForcePatch extends boolean = true> = ForcePatch extends true ? {
    [K in keyof T]-?: NonNullable<T[K]> extends FunctionType ? K : never
}[keyof T] : {
    [K in keyof T]-?: T[K] extends FunctionType ? K : never
}[keyof T];

export type FunctionType = ((this: any, ...args: any) => any) | ((...args: any) => any);
type FunctionReturnType<T extends FunctionType> = T extends (this: any, ...args: any) => infer P ? P : never;
type FunctionParameters<T extends FunctionType> = T extends (this: any, ...args: infer P) => any ? P : T extends (...args: infer P) => any ? P : never;
type FunctionThisParameterType<T extends FunctionType> = T extends (this: infer P, ...args: any) => any ? P : never;

export interface Options<ForcePatch extends boolean = boolean> {
    /** Remove the patch after its first invocation. */
    once?: boolean;
    /** Supply a no-op for a missing function. Defaults to true. */
    forcePatch?: ForcePatch;
    /** Name to use in error logs. */
    displayName?: string;
    /** Higher priorities run first. Defaults to zero. */
    priority?: number;
    /** Exclude this patch from caller lookup and unpatchAll. */
    detached?: boolean;
}

function adaptOptions(options: Options | undefined | null, displayName: string): Required<Options> {
    if (!options) {
        options = {};
    }

    return {
        once: typeof options.once === "boolean" ? options.once : false,
        forcePatch: typeof options.forcePatch === "boolean" ? options.forcePatch : true,
        displayName: typeof options.displayName === "string" ? options.displayName : displayName,
        priority: typeof options.priority === "number" ? isNaN(options.priority) ? 0 : options.priority : 0,
        detached: typeof options.detached === "boolean" ? options.detached : false
    };
}

export type AfterCallback<F extends FunctionType> = (that: FunctionThisParameterType<F>, args: FunctionParameters<F>, result: FunctionReturnType<F>) => void | FunctionReturnType<F>;
export type InsteadCallback<F extends FunctionType> = (that: FunctionThisParameterType<F>, args: FunctionParameters<F>, original: F) => FunctionReturnType<F>;
export type BeforeCallback<F extends FunctionType> = (that: FunctionThisParameterType<F>, args: FunctionParameters<F>) => void;

const map = new WeakMap<FunctionType, WeakMap<FunctionType, FunctionType>>();
const originals = new WeakMap<FunctionType, FunctionType>();

const TEST_PLUGIN_REGEX = /betterdiscord:\/\/betterdiscord\/plugins\/(.*?\.plugin\.js)(?::\d+:\d+)/;
export const BD_PATCHER_KEY = Symbol.for("betterdiscord.patcher");

function createReplacer<T extends FunctionType>(fn: T, apply: (target: T, thisArg: FunctionThisParameterType<T>, argsArray: FunctionParameters<T>) => FunctionReturnType<T>, hook?: Hook<T>) {
    const replacer = new Proxy(fn, {
        apply(target, thisArg, argsArray) {
            return apply(target, thisArg, argsArray as FunctionParameters<T>);
        },
        get(target, p, receiver) {
            if (typeof hook === "object" && p === BD_PATCHER_KEY) {
                return hook;
            }

            if (hook && p === "__originalFunction") return target;

            const $value = Reflect.get(target, p, receiver);

            if (typeof $value === "function") {
                const value = $value as FunctionType;

                let sub = map.get(target);
                if (typeof sub === "undefined") {
                    sub = new WeakMap();
                    map.set(target, sub);
                }

                if (sub.has(value)) {
                    return sub.get(value);
                }

                const childReplacer = createReplacer(value, (func, thisArg, argsArray) => {
                    switch (func) {
                        case Function.prototype.apply:
                        case Function.prototype.call:
                        case Function.prototype.bind:
                            return Reflect.apply(func, thisArg, argsArray);
                    }

                    if (originals.get(thisArg)) {
                        thisArg = originals.get(thisArg);
                    }

                    return Reflect.apply(func, thisArg, argsArray);
                });

                sub.set(value, childReplacer);

                return childReplacer;
            }

            return $value;
        }
    });

    originals.set(replacer, fn);

    return replacer;
}

type PatchType = "before" | "instead" | "after";
type Undo = () => void;

export interface Patch<T extends PatchType = PatchType, F extends FunctionType = FunctionType> {
    readonly type: T;
    readonly callerName: string;
    readonly caller: string;
    readonly pluginSource: string | null;
    readonly undo: Undo;
    readonly callback: T extends "before" ? BeforeCallback<F> : T extends "instead" ? InsteadCallback<F> : AfterCallback<F>;
    readonly options: Required<Options>;
}
interface Hook<T extends FunctionType> {
    readonly original: T;
    readonly before: Array<Patch<"before", T>>;
    readonly instead: Array<Patch<"instead", T>>;
    readonly after: Array<Patch<"after", T>>;
    readonly callers: Record<string, Patch[]>;
    instance: symbol;
    lastInvocation?: symbol;
}

// Reuse the symbol when a temporary patch is removed before a fiber renders.
// Weak keys let removed registrations and their sequences be collected.
interface PatchSequence {
    instance: symbol;
    next: WeakMap<object, PatchSequence>;
}

const sequences: PatchSequence = {instance: Symbol(), next: new WeakMap()};

function refreshInstance<T extends FunctionType>(hook: Hook<T>) {
    let sequence = sequences;
    for (const key of [hook, ...hook.before, ...hook.instead, ...hook.after]) {
        let child = sequence.next.get(key);
        if (!child) {
            child = {instance: Symbol(), next: new WeakMap()};
            sequence.next.set(key, child);
        }
        sequence = child;
    }
    hook.instance = sequence.instance;
}

const hooks = new WeakMap<FunctionType, Hook<FunctionType>>();

function createHook<
    M extends Record<PropertyKey, any>,
    K extends KeysMatching<M>,
    T extends M[K]
>(module: M, key: K, options: Required<Options>): Hook<T> | null {
    if (!module) return null;

    let original: T = module[key];
    if (!original && options.forcePatch) {
        original = (() => {}) as T;
    }

    if (!((original as any) instanceof Function)) return null;

    if (hooks.has(original)) {
        return hooks.get(original) as unknown as Hook<T>;
    }

    const hook: Hook<T> = {
        before: [],
        instead: [],
        after: [],
        original,
        get callers() {
            const callers: Record<string, Patch[]> = Object.create(null);

            for (const type of ["before", "instead", "after"] as const) {
                for (const patch of this[type]) {
                    (callers[patch.callerName] ??= []).push(patch as Patch);
                }
            }

            return callers;
        },
        instance: Symbol()
    };

    const replacer = module[key] = createReplacer(original, (target, thisArg, argsArray) => {
        // A once patch can change the instance before React finishes resolving a lazy or memo component.
        hook.lastInvocation = hook.instance;
        for (const patch of hook.before.slice()) {
            try {
                patch.callback(thisArg, argsArray);
            }
            catch (err) {
                Logger.err("Patcher", `Could not fire before callback ${patch.options.displayName} for ${patch.callerName}`, err);
            }
            finally {
                if (patch.options.once) {
                    patch.undo();
                }
            }
        }

        let returnValue: FunctionReturnType<T>;

        if (hook.instead.length) {
            const insteadPatches: Array<(this: FunctionThisParameterType<T>, ...args: FunctionParameters<T>) => FunctionReturnType<T>> = [];

            for (let index = 0; index < hook.instead.length; index++) {
                const patch = hook.instead[index];

                insteadPatches.push(function (this: FunctionThisParameterType<T>, ...args: FunctionParameters<T>): FunctionReturnType<T> {
                    try {
                        const nextPatch = insteadPatches[index + 1];

                        if (typeof nextPatch === "function") {
                            return patch.callback(this, args, createReplacer(original, (_target, that, argsList) => nextPatch.apply(that, argsList)));
                        }

                        return patch.callback(this, args, createReplacer(original, (t, that = thisArg, argsList) => t.apply(that, argsList)));
                    }
                    catch (err) {
                        Logger.err("Patcher", `Could not fire instead callback ${patch.options.displayName} for ${patch.callerName}`, err);
                        return undefined as FunctionReturnType<T>;
                    }
                    finally {
                        if (patch.options.once) {
                            patch.undo();
                        }
                    }
                });
            }

            returnValue = insteadPatches[0].apply(thisArg, argsArray);
        }
        else {
            returnValue = Reflect.apply(target, thisArg, argsArray) as FunctionReturnType<T>;
        }

        for (const patch of hook.after.slice()) {
            try {
                const ret = patch.callback(thisArg, argsArray, returnValue);

                if (typeof ret !== "undefined") {
                    returnValue = ret;
                }
            }
            catch (err) {
                Logger.err("Patcher", `Could not fire after callback ${patch.options.displayName} for ${patch.callerName}`, err);
            }
            finally {
                if (patch.options.once) {
                    patch.undo();
                }
            }
        }

        return returnValue;
    }, hook);

    hooks.set(replacer, hook as unknown as Hook<FunctionType>);

    return hook;
}

const patches: Record<string, Patch[]> = Object.create(null);

// Recovery can encounter either the original component or its proxy.
type RecoveryPatch = Pick<Patch, "caller" | "pluginSource">;
const patchesByFunction = new WeakMap<object, Set<RecoveryPatch>>();

function indexPatch(fn: FunctionType, patch: RecoveryPatch) {
    let entries = patchesByFunction.get(fn);
    if (!entries) {
        entries = new Set();
        patchesByFunction.set(fn, entries);
    }
    entries.add(patch);
}

class BasePatcher {
    private addPatch<
        T extends PatchType,
        M extends Record<PropertyKey, any>,
        K extends KeysMatching<M>
    >(type: T, callerName: string, module: M, key: K, callback: T extends "before" ? BeforeCallback<M[K]> : T extends "instead" ? InsteadCallback<M[K]> : AfterCallback<M[K]>, options?: Options) {
        const adaptedOptions = adaptOptions(options, module?.[key]?.name || "Anonymous");

        const hook = createHook(module, key, adaptedOptions);
        if (!hook) return () => {};

        const proxy = module[key];
        const patch: Patch<T, M[K]> = {
            callback,
            options: adaptedOptions,
            callerName,
            caller: callerName,
            pluginSource: new Error().stack?.match(TEST_PLUGIN_REGEX)?.[1] || null,
            type,
            undo: () => {
                if (patches[callerName]) {
                    const index = patches[callerName].indexOf(patch as unknown as Patch);

                    if (index !== -1) {
                        patches[callerName]!.splice(index, 1);
                    }
                }

                const index = hook[type].indexOf(patch as any);

                if (index === -1) {
                    return;
                }

                hook[type].splice(index, 1);
                patchesByFunction.get(hook.original)?.delete(patch);
                patchesByFunction.get(proxy)?.delete(patch);

                refreshInstance(hook);
            }
        };

        if (!adaptedOptions.detached) {
            (patches[callerName] ??= []).push(patch as unknown as Patch);
        }

        indexPatch(hook.original, patch);
        indexPatch(proxy, patch);
        hook[type].push(patch as any);

        hook[type].sort((a, b) => {
            if (b.options.priority > a.options.priority) return 1;
            if (b.options.priority < a.options.priority) return -1;
            return 0;
        });

        refreshInstance(hook);
        return patch.undo;
    }

    public before<
        M extends Record<PropertyKey, any>,
        K extends KeysMatching<M>
    >(callerName: string, module: M, key: K, callback: BeforeCallback<M[K]>, options?: Options) {
        return this.addPatch("before", callerName, module, key, callback, options);
    }
    public instead<
        M extends Record<PropertyKey, any>,
        K extends KeysMatching<M>
    >(callerName: string, module: M, key: K, callback: InsteadCallback<M[K]>, options?: Options) {
        return this.addPatch("instead", callerName, module, key, callback, options);
    }
    public after<
        M extends Record<PropertyKey, any>,
        K extends KeysMatching<M>
    >(callerName: string, module: M, key: K, callback: AfterCallback<M[K]>, options?: Options) {
        return this.addPatch("after", callerName, module, key, callback, options);
    }

    public unpatchAll(callerName: string) {
        const $patches = patches[callerName];

        if (!$patches) return;

        while ($patches.length) {
            $patches[0]!.undo();
        }

        delete patches[callerName];
    }

    public getPatchesByCaller(callerName: string) {
        return patches[callerName]?.slice() || [];
    }

    public getPatches(item: object | null) {
        const children = item && patchesByFunction.get(item);
        if (children?.size) return {children: Array.from(children)};
    }

    public getOriginal<T extends FunctionType>(fn: T): T {
        return (originals.get(fn) || fn) as T;
    }
}

export default new BasePatcher();