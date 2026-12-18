import Logger from "@common/logger";

import Config from "@stores/config";
import Toasts from "@stores/toasts";

import AddonManager from "./addonmanager";
import {type Addon} from "@typed/addon";
import {t} from "@common/i18n";
import Events from "./emitter";
import {detectModuleType, type ModuleType} from "./scan";
import {createPluginInstance} from "./esmlifecycle";
import {compileModule, evaluateModule, pluginSourceURL, type CompiledModule} from "./esmloader";
import {createModuleRuntime} from "../api/esm";
import {createElement} from "react";

type PluginLoadPoint = "connection" | "idle";

// Do not rename
export interface PluginInstance {
    /**
     * Custom icon for slash commands
     */
    icon?: React.FunctionComponent | React.ComponentClass | string;
    /**
     * Runs when your plugin is enabled
     */
    start(): void | Promise<void>;
    /**
     * Runs when your plugin is disabled
     */
    stop(): void | Promise<void>;
    /**
     * @returns A React functional (not exotic react components like memo) / class component or React Node or a DOM node or a string
     */
    getSettingsPanel?(): React.ComponentClass | React.FunctionComponent | React.ReactNode | Element;
    /** @deprecated Create your own [MutationObserver](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver) instead */
    observer?(m: MutationRecord): void;
    /** @deprecated Use the [Navigation: navigate event](https://developer.mozilla.org/en-US/docs/Web/API/Navigation/navigate_event) event instead */
    onSwitch?(): void;
}

// Do not rename
// Why does ts have no way to do classes properly without extending a real class?
/**
 * For both class and function (non arrow) exports
 * @example
 * const MyPlugin: BetterDiscord.PluginConstructor = class implements BetterDiscord.PluginInstance {
 *      constructor(meta: BetterDiscord.Addon) {}
 *      start() {}
 *      stop() {}
 * }
 */
type PluginConstructor = new (meta: Addon) => PluginInstance;
// Do not rename
/**
 * Technically only arrows functions are treated as functions
 * @example
 * const MyPlugin: BetterDiscord.PluginFactory = (meta) => ({
 *      start() {},
 *      stop() {}
 * });
 */
type PluginFactory = (meta: Addon) => PluginInstance;
// Do not rename
type PluginExport = PluginConstructor | PluginFactory;

export interface EsmModuleExports {
    /**
     * Runs when your plugin is enabled
     */
    start?(): void | Promise<void>;
    /**
     * Runs when your plugin is disabled
     */
    stop?(): void | Promise<void>;
    /**
     * A React component shown as the plugin's settings panel
     */
    Settings?: React.ComponentType;

    /**
     * If present this will be used instead of base exports
     */
    default?: EsmModuleExports;
}

export interface Plugin extends Addon {
    exports?: PluginExport | EsmModuleExports;
    instance?: PluginInstance;
    hasObserver: boolean;
    type: ModuleType;
}

export interface PluginModule {
    exports: PluginExport;
    filename: string;
}

const normalizeExports = `
if (module.exports.default) {
    module.exports = module.exports.default;
}`;

class PluginManager extends AddonManager<Plugin> {
    name = "PluginManager";
    extension = ".plugin.js";
    duplicatePattern = /\.plugin\s?\([0-9]+\)\.js/;
    addonFolder = Config.get("pluginsPath");
    prefix = "plugin" as const;
    language = "javascript";
    order = 3;

    // Reloading creates a new plugin record, so it cannot reuse stale code.
    private readonly compiled = new WeakMap<Plugin, CompiledModule>();
    private readonly pending = new Map<string, Promise<void>>();

    override isPending(id: string) {
        return this.pending.has(id);
    }

    private awaitModule(plugin: Plugin, task: Promise<void>, success: () => void, failure: (error: unknown) => void) {
        const settle = (callback: () => void) => {
            if (this.pending.get(plugin.id) !== task) return;
            this.pending.delete(plugin.id);
            if (this.addonList.includes(plugin)) callback();
            else this.emitChange();
        };
        this.pending.set(plugin.id, task);
        task.then(() => settle(success), error => settle(() => failure(error)));
        this.emitChange();
    }

    private observerRef = -1;
    private observer: MutationObserver | undefined;
    private onObserverMutations: MutationCallback = (mutations) => {
        // Possible speed increase
        if (!this.addonList.length) return;

        for (let i = 0, mlen = mutations.length; i < mlen; i++) {
            this.onMutation(mutations[i]);
        }
    };

    constructor() {
        super();
        this.onSwitch = this.onSwitch.bind(this);
    }

    initialize() {
        const errors = super.initialize();
        this.setupFunctions();
        return errors;
    }

    startAddons(point: PluginLoadPoint) {
        Logger.log("PluginManager", `Loading addons at point: ${point}`);

        for (const addon of this.addonList) {
            if (addon.runAt !== point || !(this.state[addon.id] || addon.filename === "0BDFDB.plugin.js")) continue;
            this.startAddon(addon);
        }

        if (point === "idle") this.finishInit();
    }

    commonjs(plugin: Plugin) {
        // Evaluate the plugin
        try {
            const module = {
                filename: plugin.filename,
                exports: {} as PluginExport
            } as PluginModule;

            plugin.fileContent += normalizeExports + `\n//# sourceURL=${pluginSourceURL(plugin.filename)}`;

            // Wrap the plugin in a function and run it
            const wrappedPlugin = new Function("require", "module", "exports", "__filename", "__dirname", plugin.fileContent!); // eslint-disable-line no-new-func
            wrappedPlugin(window.require, module, module.exports, module.filename, this.addonFolder);

            plugin.exports = module.exports as PluginExport;
            delete plugin.fileContent;
        }
        catch (err) {
            this.showAddonError(plugin, t("Addons.compileError"), {
                message: (err as Error).message,
                stack: (err as Error).stack
            });
            return false;
        }

        if (!plugin.exports) {
            this.showAddonError(plugin, "Plugin had no exports", {
                message: "Plugin had no exports.",
                stack: ""
            });
            return false;
        }

        // Confirm the exports are valid
        if (typeof plugin.exports !== "function") {
            this.showAddonError(plugin, "Plugin not a valid format.", {
                message: "Plugins should be either a function or a class",
                stack: ""
            });
            return false;
        }

        const {exports: _exports, ...meta} = Object.assign({}, plugin);

        const exports = _exports as PluginExport;

        try {
            // Load the plugin instance
            const instance = exports.prototype ? new (exports as PluginConstructor)(meta) : (exports as PluginFactory)(meta);

            // Confirm the required methods are present
            if (typeof instance.start !== "function" || typeof instance.stop !== "function") {
                this.showAddonError(plugin, "Missing start or stop function.", {
                    message: "Plugins must have both a start and stop function.",
                    stack: ""
                });
                return false;
            }

            plugin.instance = instance;

            return true;
        }
        catch (err) {
            this.showAddonError(plugin, t("Addons.methodError", {method: "Plugin constructor()"}), {
                message: (err as Error).message,
                stack: (err as Error).stack
            });
            return false;
        }
    }

    private compile(plugin: Plugin) {
        try {
            const source = pluginSourceURL(plugin.filename);
            this.compiled.set(plugin, compileModule(plugin.fileContent!, source));
            delete plugin.fileContent;
        }
        catch (err) {
            this.showAddonError(plugin, t("Addons.compileError"), {
                message: (err as Error).message,
                stack: (err as Error).stack
            });
            return false;
        }

        return true;
    }

    private startModule(plugin: Plugin, compiled: CompiledModule) {
        const runtime = createModuleRuntime(plugin);
        try {
            const connection = evaluateModule(compiled, runtime.modules);
            const instance = createPluginInstance(connection.exports, runtime, connection.ready, Settings => createElement(Settings));
            if (Config.isDevelopment) Object.defineProperty(plugin, "connection", {value: {...connection, runtime}, configurable: true});
            plugin.exports = connection.exports;
            plugin.instance = instance;
        }
        catch (error) {
            const cleanup = runtime.stop();
            if (cleanup) return cleanup.then(() => {throw error;});
            throw error;
        }
        return plugin.instance.start();
    }

    private releaseModule(plugin: Plugin) {
        if (plugin.type !== "module") return;
        delete plugin.instance;
        delete plugin.exports;
        if (Config.isDevelopment) Reflect.deleteProperty(plugin, "connection");
    }

    initAddon(plugin: Plugin) {
        if (!plugin.name || !plugin.author || !plugin.description || !plugin.version) {
            this.showAddonError(plugin, "Plugin is missing name, author, description, or version", {
                message: "Plugin must provide name, author, description, and version.",
                stack: ""
            });
            return false;
        }

        if (plugin.type !== "module" && plugin.type !== "commonjs") {
            plugin.type = detectModuleType(plugin.fileContent!);
        }

        return plugin.type === "module" ? this.compile(plugin) : this.commonjs(plugin);
    }

    /** A plugin that hasn't started yet has no instance, so its source text stands in for it. */
    hasSettings(plugin: Plugin) {
        if (plugin.instance) return typeof plugin.instance.getSettingsPanel === "function";
        return Boolean(plugin.fileContent?.includes("getSettingsPanel"));
    }

    startAddon(idOrAddon: string | Plugin) {
        const plugin = this.resolveAddon(idOrAddon);
        if (!plugin) return false;

        const pending = this.pending.get(plugin.id);
        if (pending) {
            if (plugin.instance) return false;
            // A reload may have replaced the addon while its previous instance is stopping.
            const resume = () => {
                if (this.addonList.includes(plugin) && this.state[plugin.id] && !plugin.instance) this.startAddon(plugin);
            };
            pending.then(resume, resume);
            return true;
        }

        if (!plugin.instance && !this.compiled.has(plugin) && !this.loadAddon(plugin)) return false;
        if (plugin.type === "module" && plugin.instance) return false;

        try {
            const started = plugin.type === "module"
                ? this.startModule(plugin, this.compiled.get(plugin)!)
                : plugin.instance!.start();
            if (plugin.type === "module" && started && typeof started.then === "function") {
                this.awaitModule(plugin, started, () => this.finishStart(plugin), error => {
                    this.failStart(plugin, error);
                    this.saveState();
                });
                return true;
            }
        }
        catch (err) {
            return this.failStart(plugin, err);
        }

        if (!plugin.instance) return false;
        this.finishStart(plugin);
        return true;
    }

    private failStart(plugin: Plugin, error: unknown) {
        this.releaseModule(plugin);
        const err = error instanceof Error ? error : new Error(String(error));
        // Disable the addon if it can't be started
        this.state[plugin.id] = false;
        this.trigger("disabled", plugin);
        Toasts.warning(t("Addons.couldNotStart", {name: plugin.name, version: plugin.version}));
        Logger.stacktrace(this.name, `${plugin.name} v${plugin.version} could not be started.`, err);
        this.showAddonError(plugin, t("Addons.methodError", {method: "start()"}), {
            message: err.message,
            stack: err.stack
        });
        return false;
    }

    private finishStart(plugin: Plugin) {
        plugin.hasObserver = typeof plugin.instance?.observer === "function";

        if (plugin.hasObserver) {
            this.observerRef++;

            if (typeof this.observer === "undefined") {
                this.observer = new MutationObserver(this.onObserverMutations);

                this.observer.observe(document, {
                    childList: true,
                    subtree: true
                });
            }
        }

        this.trigger("started", plugin.id);
        if (this.hasInitialized) Toasts.success(t("Addons.enabled", {name: plugin.name, version: plugin.version}));
        else this.initialAddonsLoaded++;
    }

    stopAddon(idOrAddon: string | Plugin) {
        const plugin = this.resolveAddon(idOrAddon);
        if (!plugin) return false;

        if (plugin.hasObserver) {
            this.observerRef = this.observerRef <= 0 ? -1 : this.observerRef - 1;

            if (this.observerRef === -1) {
                this.observer?.disconnect();
                this.observer = undefined;
            }
        }

        const instance = plugin.instance;
        if (plugin.type === "module" && instance) {
            this.pending.delete(plugin.id);
            this.releaseModule(plugin);
        }
        try {
            const stopped = instance?.stop();
            if (plugin.type === "module" && stopped && typeof stopped.then === "function") {
                this.awaitModule(plugin, stopped, () => this.finishStop(plugin), error => this.failStop(plugin, error));
                return true;
            }
        }
        catch (error) {
            return this.failStop(plugin, error);
        }

        this.finishStop(plugin);
        return true;
    }

    private failStop(plugin: Plugin, error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.state[plugin.id] = false;
        this.emitChange();
        Toasts.warning(t("Addons.couldNotStop", {name: plugin.name, version: plugin.version}));
        Logger.stacktrace(this.name, `${plugin.name} v${plugin.version} could not be stopped.`, err);
        this.showAddonError(plugin, t("Addons.methodError", {method: "stop()"}), {
            message: err.message,
            stack: err.stack
        });
        return false;
    }

    private finishStop(plugin: Plugin) {
        this.trigger("stopped", plugin.id);
        Toasts.error(t("Addons.disabled", {name: plugin.name, version: plugin.version}));
    }

    setupFunctions() {
        Events.on("navigate", this.onSwitch);
    }

    onSwitch() {
        for (let i = 0; i < this.addonList.length; i++) {
            if (!this.state[this.addonList[i].id]) continue;
            const plugin = this.addonList[i].instance;
            try {
                if (typeof plugin?.onSwitch === "function") {
                    plugin.onSwitch();
                }
            }
            catch (err) {Logger.stacktrace(this.name, `Unable to fire onSwitch for ${this.addonList[i].name} v${this.addonList[i].version}`, err as Error);}
        }
    }

    onMutation(mutation: MutationRecord) {
        for (let i = 0; i < this.addonList.length; i++) {
            if (!this.state[this.addonList[i].id]) continue;
            const plugin = this.addonList[i].instance;
            try {
                if (typeof plugin?.observer === "function") {
                    plugin.observer(mutation);
                }
            }
            catch (err) {Logger.stacktrace(this.name, `Unable to fire observer for ${this.addonList[i].name} v${this.addonList[i].version}`, err as Error);}
        }
    }
}

export default new PluginManager();
