import Logger from "@common/logger";

import Config from "@stores/config";
import Toasts from "@stores/toasts";

import AddonManager from "./addonmanager";
import {type Addon} from "@typed/addon";
import {t} from "@common/i18n";
import Events from "./emitter";
import {detectModuleType, inlineSourceMap, replaceSectionsWithMap, type ModuleType} from "./scan";
import {createModuleRuntime, type PluginSelfInstance} from "../api/esm";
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
    start(): void;
    /**
     * Runs when your plugin is disabled
     */
    stop(): void;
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

interface EsmModuleExports {
    /**
     * Runs when your plugin is enabled
     */
    start?(): void;
    /**
     * Runs when your plugin is disabled
     */
    stop?(): void;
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
    exports: PluginExport | EsmModuleExports;
    instance: PluginInstance;
    hasObserver: boolean;
    type: ModuleType;
}

export interface PluginModule {
    exports: PluginExport;
    filename: string;
}

interface EsmRuntimeConnection {
    require<T>(key: string): T;
    import<T>(key: string, dynamic: () => Promise<T>): Promise<T>;
    runtime: ReturnType<typeof createModuleRuntime>;
    exports: EsmModuleExports;
    meta: PluginSelfInstance;
}

const normalizeExports = `
if (module.exports.default) {
    module.exports = module.exports.default;
}`;

const IDENT = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;
const key = (k: string) => (IDENT.test(k) ? k : JSON.stringify(k));
const prop = (name: string) => (IDENT.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

class PluginManager extends AddonManager<Plugin> {
    name = "PluginManager";
    extension = ".plugin.js";
    duplicatePattern = /\.plugin\s?\([0-9]+\)\.js/;
    addonFolder = Config.get("pluginsPath");
    prefix = "plugin" as const;
    language = "javascript";
    order = 3;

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

            plugin.fileContent += normalizeExports + `\n//# sourceURL=betterdiscord://betterdiscord/plugins/${plugin.filename}`;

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

    private convertModuleToCJS(plugin: Plugin, exports: EsmModuleExports, runtime: ReturnType<typeof createModuleRuntime>): PluginInstance | null {
        if (exports.default) exports = exports.default;

        const hasStart = runtime.actions.start.size || typeof exports.start === "function";

        if (!hasStart) {
            this.showAddonError(plugin, "Missing start function.", {
                message: "Plugins must have a start function.",
                stack: ""
            });

            return null;
        }

        return {
            start() {
                try {
                    runtime.start();
                    if (typeof exports.start === "function") exports.start();
                }
                catch (err) {
                    runtime.stop();
                    throw err;
                }
            },
            stop() {
                try {
                    if (typeof exports.stop === "function") exports.stop();
                }
                finally {
                    // Always clean up, even if the plugin's own stop throws
                    runtime.stop();
                }
            },
            getSettingsPanel: exports.Settings ? () => createElement(exports.Settings as never) : undefined
        };
    }

    module(plugin: Plugin) {
        const runtime = createModuleRuntime(plugin);

        const connectionKey = `__betterdiscord_esm_connect_${crypto.randomUUID().replaceAll("-", "_")}`;
        const dynamic = `${connectionKey}.import`;
        const require = `${connectionKey}.require`;
        const exports = `${connectionKey}.exports`;
        const meta = `${connectionKey}.meta`;

        const source = `betterdiscord://betterdiscord/plugins/${plugin.filename}`;

        const {code, map} = replaceSectionsWithMap(plugin.fileContent!, {
            imports(imp, text) {
                if (imp.dynamic) {
                    if (imp.expression) {
                        // Keep the transformed arguments, including nested imports and import.meta.
                        const args = text.slice("import".length);
                        return `((path, options) => ${dynamic}(path, () => import(path, options)))${args}`;
                    }

                    if (runtime.modules.has(imp.source!)) {
                        return `Promise.resolve(${require}(${JSON.stringify(imp.source)}))`;
                    }

                    return null;
                }

                const req = `${require}(${JSON.stringify(imp.source)})`;
                if (!imp.specifiers.length) return req;

                const [first, ...rest] = imp.specifiers.flatMap((s) => (s.kind !== "named" && s.local ? [s.local] : []));
                const keys = imp.specifiers
                    .filter((s) => s.kind === "named")
                    .map((s) => (s.imported === s.local ? s.imported : `${key(s.imported)}:${s.local}`));

                if (!first) return `const {${keys.join(",")}}=${req}`;
                const decls = [`${first}=${req}`, ...rest.map((name) => `${name}=${first}`)];
                if (keys.length) decls.push(`{${keys.join(",")}}=${first}`);
                return `const ${decls.join(",")}`;
            },
            exports(info, _text, declaration) {
                const set = (name: string, value: string) => `${exports}${prop(name)} = ${value};`;
                const mod = info.source === null ? "" : `${require}(${JSON.stringify(info.source)})`;
                const lines: string[] = [];

                for (const s of info.specifiers) {
                    if (s.kind === "all") lines.push(`Object.assign(${exports}, ${mod});`); // export * from "foo"
                    else if (s.kind === "namespace") lines.push(set(s.exported, mod)); // export * as ns from "foo"
                    else if (mod) lines.push(set(s.exported, mod + prop(s.local ?? "default"))); // export { a as b } from "foo"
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
            lineOffset: 2
        });

        const connection: EsmRuntimeConnection = {
            require(path) {
                const module = runtime.modules.get(path);
                if (module) return module as never;
                throw new Error(`Unable to find "${path}"!`);
            },
            import(path, originalImport) {
                const module = runtime.modules.get(path);
                if (module) return Promise.resolve(module as never);
                return originalImport();
            },
            meta: runtime.modules.get("@betterdiscord/self") as PluginSelfInstance,
            exports: {} as EsmModuleExports,
            runtime
        };

        // Evaluate the plugin
        try {
            const updatedCode = `${code}\n${inlineSourceMap(map)}\n//# sourceURL=${source}`;

            // Wrap the plugin in a function and run it
            const wrappedPlugin = new Function(connectionKey, "require", updatedCode); // eslint-disable-line no-new-func
            wrappedPlugin(connection, function () {throw new Error("require is not supported");});

            const instance = this.convertModuleToCJS(plugin, connection.exports, runtime);
            if (!instance) {
                runtime.stop();
                return false;
            }

            plugin.exports = connection.exports;
            plugin.instance = instance;
            delete plugin.fileContent;
        }
        catch (err) {
            runtime.stop();
            this.showAddonError(plugin, t("Addons.compileError"), {
                message: (err as Error).message,
                stack: (err as Error).stack
            });
            return false;
        }

        if (Config.isDevelopment) Object.defineProperty(plugin, "connection", {value: connection});

        return true;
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

        return plugin.type === "module" ? this.module(plugin) : this.commonjs(plugin);
    }

    /** A plugin that hasn't started yet has no instance, so its source text stands in for it. */
    hasSettings(plugin: Plugin) {
        if (plugin.instance) return typeof plugin.instance.getSettingsPanel === "function";
        return Boolean(plugin.fileContent?.includes("getSettingsPanel"));
    }

    startAddon(idOrAddon: string | Plugin) {
        const plugin = this.resolveAddon(idOrAddon);
        if (!plugin) return false;

        if (!plugin.instance) {
            const loaded = this.loadAddon(plugin);
            if (!loaded) return false;
        }

        try {
            plugin.instance.start();

            plugin.hasObserver = typeof plugin.instance.observer === "function";
        }
        catch (err) {
            // Disable the addon if it can't be started
            this.state[plugin.id] = false;
            this.trigger("disabled", plugin);
            Toasts.warning(t("Addons.couldNotStart", {name: plugin.name, version: plugin.version}));
            Logger.stacktrace(this.name, `${plugin.name} v${plugin.version} could not be started.`, err as Error);

            this.showAddonError(plugin, t("Addons.methodError", {method: "start()"}), {
                message: (err as Error).message,
                stack: (err as Error).stack
            });

            return false;
        }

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

        return true;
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

        try {
            plugin.instance?.stop();
        }
        catch (err) {
            this.state[plugin.id] = false;
            Toasts.warning(t("Addons.couldNotStop", {name: plugin.name, version: plugin.version}));
            Logger.stacktrace(this.name, `${plugin.name} v${plugin.version} could not be stopped.`, err as Error);

            this.showAddonError(plugin, t("Addons.methodError", {method: "stop()"}), {
                message: (err as Error).message,
                stack: (err as Error).stack
            });

            return false;
        }

        this.trigger("stopped", plugin.id);
        Toasts.error(t("Addons.disabled", {name: plugin.name, version: plugin.version}));

        return true;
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
