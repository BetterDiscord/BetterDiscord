/**
 * Patcher that can patch other functions allowing you to run code before, after or
 * instead of the original function. Can also alter arguments and return values.
 */

import Logger from "@common/logger";

import DiscordModules from "./discordmodules";
import {getByKeys} from "@webpack";
import type {StringKeys} from "@typed/util";

export interface GenericPatch {
    name: string;
    module: object;
    functionName: string;
    originalFunction: (...a: any[]) => any;
    proxyFunction?: any;
    revert: () => void;
    counter: number;
    children: GenericChildPatch[];
    before: GenericChildPatch[];
    instead: GenericChildPatch[];
    after: GenericChildPatch[];
}

export interface Patch<M extends object, K extends StringKeys<M>> extends GenericPatch {
    module: M;
    functionName: K;
    originalFunction: M[K] extends (...a: any[]) => any ? M[K] : never;
}

const TEST_PLUGIN_REGEX = /betterdiscord:\/\/plugins\/(.*?\.plugin\.js)/;

export interface GenericChildPatch {
    caller: string;
    pluginSource: string | null;
    type: "before" | "instead" | "after";
    id: number;
    callback: (...a: any[]) => any;
    unpatch: () => void;
}

export type BeforeCallback<F extends (...a: any[]) => any = (...a: any[]) => any> = (thisObject: ThisType<F>, args: Parameters<F>) => void;
export type InsteadCallback<F extends (...a: any[]) => any = (...a: any[]) => any> = (thisObject: ThisType<F>, args: Parameters<F>, originalFunction: F) => any;
export type AfterCallback<F extends (...a: any[]) => any = (...a: any[]) => any> = (thisObject: ThisType<F>, args: Parameters<F>, returnValue: ReturnType<F>) => any;
export type PatchCallback<F extends (...a: any[]) => any = (...a: any[]) => any> = BeforeCallback<F> | InsteadCallback<F> | AfterCallback<F>;

export interface PatchOptions {
    /**
     * A meaningful name for the class/object provided in the `what` param for logging purposes.
     * By default, this function will be determined automatically.
     */
    displayName?: string;
    /** Set to `true` to patch even if the function doesnt exist. (Adds noop function in place). Defaults to true. */
    forcePatch?: boolean;
    /** The type of patch */
    type?: "before" | "instead" | "after";
}

export default class Patcher {

    private static _patches: GenericPatch[] = [];
    private static _patchMap = new WeakMap<object, Map<string, GenericPatch>>();
    static get patches() {return this._patches || (this._patches = []);}

    /**
     * Returns all the patches done by a specific caller
     * @param name Name of the patch caller
     */
    static getPatchesByCaller(name: string) {
        if (!name) return [];
        const patches = [];
        for (const patch of this.patches) {
            for (const childPatch of patch.children) {
                if (childPatch.caller === name) patches.push(childPatch);
            }
        }
        return patches;
    }

    /**
     * Unpatches all patches passed, or when a string is passed unpatches all
     * patches done by that specific caller.
     * @param patches Either an array of patches to unpatch or a caller name
     */
    static unpatchAll(patches: string | GenericChildPatch[]) {
        if (typeof patches === "string") patches = this.getPatchesByCaller(patches);

        for (const patch of patches) {
            patch.unpatch();
        }
    }

    static resolveModule<M>(module: object | ((...a: any) => any) | string[]): M | null {
        if (!module || typeof (module) === "function" || (typeof (module) === "object" && !Array.isArray(module))) return module as M;
        if (typeof module === "string") return DiscordModules[module];
        if (Array.isArray(module)) return getByKeys(module) as M;
        return null;
    }

    private static syncChildLists(patch: GenericPatch) {
        patch.before = patch.children.filter(c => c.type === "before");
        patch.instead = patch.children.filter(c => c.type === "instead");
        patch.after = patch.children.filter(c => c.type === "after");
    }

    static makeOverride<M extends object, K extends StringKeys<M>>(patch: Patch<M, K>) {
        return function BDPatcher(this: any, ...args: any[]) {
            if (!patch.children.length) return patch.originalFunction.apply(this, args);

            const befores = patch.before;
            for (let i = 0; i < befores.length; i++) {
                const superPatch = befores[i];
                try {
                    superPatch.callback(this, args);
                }
                catch (err) {
                    Logger.err("Patcher", `Could not fire before callback of ${patch.functionName} for ${superPatch.caller}`, err);
                }
            }

            let returnValue: unknown;
            const insteads = patch.instead;
            if (!insteads.length) {
                returnValue = patch.originalFunction.apply(this, args);
            }
            else {
                const getPatch = (index: number) => {
                    const insteadPatch = insteads[index];
                    if (!insteadPatch) {
                        return function (this: any, ...innerArgs: any[]) {
                            if (typeof returnValue === "undefined") return returnValue = patch.originalFunction.apply(this, innerArgs);
                            return patch.originalFunction.apply(this, innerArgs);
                        };
                    }

                    return function (this: any, ...innerArgs: any[]) {
                        try {
                            const tempReturn = insteadPatch.callback(this, innerArgs, getPatch(index + 1));
                            if (typeof (tempReturn) !== "undefined") returnValue = tempReturn;
                        }
                        catch (err) {
                            Logger.err("Patcher", `Could not fire instead callback of ${patch.functionName} for ${insteadPatch.caller}`, err);
                        }

                        return returnValue;
                    };
                };

                getPatch(0).apply(this, args);
            }

            const afters = patch.after;
            for (let i = 0; i < afters.length; i++) {
                const slavePatch = afters[i];
                try {
                    const tempReturn = slavePatch.callback(this, args, returnValue);
                    if (typeof (tempReturn) !== "undefined") returnValue = tempReturn;
                }
                catch (err) {
                    Logger.err("Patcher", `Could not fire after callback of ${patch.functionName} for ${slavePatch.caller}`, err);
                }
            }
            return returnValue;
        };
    }

    static rePatch<M extends object, K extends StringKeys<M>>(patch: Patch<M, K>) {
        this.syncChildLists(patch);
        const override = this.makeOverride(patch) as M[K];
        patch.proxyFunction = override;
        patch.module[patch.functionName] = override;
    }

    static makePatch<M extends object, K extends StringKeys<M>>(module: M, functionName: K, name: string) {
        const patch: Patch<M, K> = {
            name,
            module,
            functionName,
            originalFunction: module[functionName] as M[K] extends (...a: any[]) => any ? M[K] : never,
            proxyFunction: undefined,
            revert: () => { // Calling revert will destroy any patches added to the same module after this
                patch.module[patch.functionName] = patch.originalFunction;
                patch.proxyFunction = undefined;
                patch.children = [];
                patch.before = [];
                patch.instead = [];
                patch.after = [];
            },
            counter: 0,
            children: [],
            before: [],
            instead: [],
            after: []
        };
        patch.proxyFunction = module[functionName] = this.makeOverride(patch) as M[K];
        Object.assign(module[functionName] as any, patch.originalFunction);
        (module[functionName] as any).__originalFunction = patch.originalFunction;
        (module[functionName] as any).toString = () => patch.originalFunction.toString();
        let byName = this._patchMap.get(module);
        if (!byName) {
            byName = new Map();
            this._patchMap.set(module, byName);
        }
        byName.set(functionName, patch);
        this.patches.push(patch);
        return patch;
    }

    /**
     * This method patches onto another function, allowing your code to run beforehand.
     * Using this, you are also able to modify the incoming arguments before the original method is run.
     *
     * @param caller Name of the caller of the patch function. Using this you can undo all patches with the same name using {@link module:Patcher.unpatchAll}. Use `""` if you don't care.
     * @param moduleToPatch Object with the function to be patched. Can also patch an object's prototype.
     * @param functionName Name of the method to be patched
     * @param callback Function to run before the original method
     * @param options Object used to pass additional options.
     * @returns Function with no arguments and no return value that should be called to cancel (unpatch) this patch. You should save and run it when your plugin is stopped.
     */
    static before<M extends object, K extends StringKeys<M>>(
        caller: string,
        moduleToPatch: M,
        functionName: K,
        callback: M[K] extends (...a: any[]) => any ? BeforeCallback<M[K]> : never,
        options: PatchOptions = {}
    ) {
        return this.pushChildPatch(caller, moduleToPatch, functionName, callback, Object.assign(options, {type: "before"}));
    }

    /**
     * This method patches onto another function, allowing your code to run after.
     * Using this, you are also able to modify the return value, using the return of your code instead.
     *
     * @param caller Name of the caller of the patch function. Using this you can undo all patches with the same name using {@link module:Patcher.unpatchAll}. Use `""` if you don't care.
     * @param moduleToPatch Object with the function to be patched. Can also patch an object's prototype.
     * @param functionName Name of the method to be patched
     * @param callback Function to run instead of the original method
     * @param options Object used to pass additional options.
     * @returns Function with no arguments and no return value that should be called to cancel (unpatch) this patch. You should save and run it when your plugin is stopped.
     */
    static after<M extends object, K extends StringKeys<M>>(caller: string,
        moduleToPatch: M,
        functionName: K,
        callback: M[K] extends (...a: any[]) => any ? AfterCallback<M[K]> : never,
        options: PatchOptions = {}
    ) {
        return this.pushChildPatch(caller, moduleToPatch, functionName, callback, Object.assign(options, {type: "after"}));
    }

    /**
     * This method patches onto another function, allowing your code to run instead.
     * Using this, you are also able to modify the return value, using the return of your code instead.
     *
     * @param caller Name of the caller of the patch function. Using this you can undo all patches with the same name using {@link module:Patcher.unpatchAll}. Use `""` if you don't care.
     * @param moduleToPatch Object with the function to be patched. Can also patch an object's prototype.
     * @param functionName Name of the method to be patched
     * @param callback Function to run after the original method
     * @param options Object used to pass additional options.
     * @returns Function with no arguments and no return value that should be called to cancel (unpatch) this patch. You should save and run it when your plugin is stopped.
     */
    static instead<M extends object, K extends StringKeys<M>>(
        caller: string,
        moduleToPatch: M,
        functionName: K,
        callback: M[K] extends (...a: any[]) => any ? InsteadCallback<M[K]> : never,
        options: PatchOptions = {}
    ) {
        return this.pushChildPatch(caller, moduleToPatch, functionName, callback, Object.assign(options, {type: "instead"}));
    }

    /**
     * This method patches onto another function, allowing your code to run before, instead or after the original function.
     * Using this you are able to modify the incoming arguments before the original function is run as well as the return
     * value before the original function actually returns.
     *
     * @param caller Name of the caller of the patch function. Using this you can undo all patches with the same name using {@link module:Patcher.unpatchAll}. Use `""` if you don't care.
     * @param moduleToPatch Object with the function to be patched. Can also patch an object's prototype.
     * @param functionName Name of the method to be patched
     * @param callback Function to run after the original method
     * @param options Object used to pass additional options.
     * @returns Function with no arguments and no return value that should be called to cancel (unpatch) this patch. You should save and run it when your plugin is stopped.
     */
    static pushChildPatch<M extends object, K extends StringKeys<M>>(
        caller: string,
        moduleToPatch: M,
        functionName: K,
        callback: M[K] extends (...a: any[]) => any ? PatchCallback<M[K]> : never,
        options: PatchOptions = {}
    ) {
        const {type = "after", forcePatch = true} = options;
        const module = this.resolveModule<M>(moduleToPatch);
        if (!module) return null;
        if (!module[functionName] && forcePatch) module[functionName] = (function () {}) as M[K];
        if (!(module[functionName] instanceof Function)) return null;

        if (typeof moduleToPatch === "string") options.displayName = moduleToPatch;
        const displayName = options.displayName || (module as any).displayName || (module as any).name || (module.constructor as any)?.displayName || module.constructor?.name || "anonymous";

        const patchId = `${displayName}.${functionName}`;
        const patch: Patch<M, K> = (this._patchMap.get(module)?.get(functionName) || this.makePatch(module, functionName, patchId)) as Patch<M, K>;
        if (!patch.proxyFunction) this.rePatch<M, K>(patch);
        const child: GenericChildPatch = {
            caller,
            pluginSource: new Error().stack?.match(TEST_PLUGIN_REGEX)?.[1] || null,
            type,
            id: patch.counter,
            callback,
            unpatch: () => {
                const index = patch.children.findIndex(cpatch => cpatch.id === child.id && cpatch.type === type);

                if (index === -1) return;

                patch.children.splice(index, 1);
                patch[type] = patch[type].filter(cpatch => cpatch.id !== child.id);

                if (patch.children.length <= 0) {
                    const patchNum = this.patches.indexOf(patch);
                    if (patchNum < 0) return;
                    this.patches[patchNum].revert();
                    this.patches.splice(patchNum, 1);
                    const byName = this._patchMap.get(module);
                    if (byName?.get(functionName) === patch) {
                        byName.delete(functionName);
                        if (byName.size === 0) this._patchMap.delete(module);
                    }
                }
            }
        };
        patch.children.push(child);
        patch[type] = [...patch[type], child];
        patch.counter++;
        return child.unpatch;
    }

    static getPatches(item: any) {
        return this.patches.find(x => x.originalFunction === item || x.proxyFunction === item);
    }
}
