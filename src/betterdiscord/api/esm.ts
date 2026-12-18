import clsx from "clsx";

import {pluginSourceURL} from "@modules/esmloader";
import {createResources} from "@modules/esmlifecycle";
import PluginManager, {type Plugin} from "@modules/pluginmanager";
import ThemeManager from "@modules/thememanager";
import DiscordModules from "@modules/discordmodules";
import CommandManager, {CommandTypes, InputTypes, MessageEmbedTypes, OptionTypes, type Command} from "@modules/commandmanager";
import DOMManager from "@modules/dommanager";
import ReactDOM from "@modules/reactdom";
import JsonStore from "@stores/json";
import {forceLoad, loadEntry, modules as webpackModules, Stores} from "@webpack";
import type {Webpack as WebpackTypes} from "@typed/discord";

import AddonAPI from "./addonapi";
import ReactUtils from "./reactutils";
import UI from "./ui";
import Utils from "./utils";
import Webpack from "./webpack";
import ContextMenu, {type PatchCallback} from "./contextmenu";
import Net from "./net";
import type {NativeRequestInit} from "@common/native-fetch";
import {BoundLogger} from "./logger";
import {BaseDOM} from "./dom";
import {BoundData} from "./data";
import {BoundPatcher} from "./patcher";
import {BoundHooks} from "./hooks";

import EventEmitter from "@common/events";
import Remote from "@polyfill/remote";
import fs from "@polyfill/fs";
import vm from "@polyfill/vm";
import Module from "@polyfill/module";
import Buffer from "@polyfill/buffer";
import crypto from "@polyfill/crypto";
import https from "@polyfill/https";
import request from "@polyfill/request";
import {originalFs} from "@polyfill/index";

import ErrorBoundary from "@ui/errorboundary";
import Spinner from "@ui/spinner";
import Button from "@ui/base/button";
import Text from "@ui/base/text";
import Flex from "@ui/base/flex";
import Modal from "@ui/modals/modal";
import SettingItem from "@ui/settings/components/item";
import SettingGroup from "@ui/settings/group";
import CheckBox from "@ui/settings/components/checkbox";
import ColorInput from "@ui/settings/components/color";
import KeybindInput from "@ui/settings/components/keybind";
import NumberInput from "@ui/settings/components/number";
import RadioInput from "@ui/settings/components/radio";
import DropdownInput from "@ui/settings/components/dropdown";
import SearchInput from "@ui/settings/components/search";
import SliderInput from "@ui/settings/components/slider";
import TextInput from "@ui/settings/components/textbox";
import SwitchInput from "@ui/settings/components/switch";

type AnyFunction = (...args: any[]) => any;
type MethodKeys<T> = {[K in keyof T]: T[K] extends AnyFunction ? K : never}[keyof T];

/**
 * Plugins import with destructuring (`const {after} = require(...)`), which drops `this`.
 * Every function exported to a plugin must be bound to its instance.
 */
function bind<T extends object, K extends MethodKeys<T>>(source: T, keys: readonly K[]): Pick<T, K> {
    const out = {} as Pick<T, K>;
    for (const key of keys) out[key] = (source[key] as AnyFunction).bind(source) as T[K];
    return out;
}

/**
 * Copies values as is. For components, classes and functions that don't use `this`.
 * Binding these would break them, a bound function has no `prototype` so it can't be extended and React can't detect class components.
 */
function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
    const out = {} as Pick<T, K>;
    for (const key of keys) out[key] = source[key];
    return out;
}

/** Freezes every module so plugins can't modify what other plugins import */
function freezeAll(entries: ReadonlyArray<readonly [string, object]>) {
    return entries.map(([id, value]) => [id, Object.freeze(value)] as [string, unknown]);
}

// --- Shared, unbound modules ---

const React = DiscordModules.React;

const ReactUtilsInstance = new ReactUtils();
const UIInstance = new UI();
const UtilsInstance = new Utils();
const WebpackInstance = new Webpack();
const NetInstance = new Net();
const baseDOM = new BaseDOM();
const baseMenu = new ContextMenu();

const jsxRuntime = {
    Fragment: React.Fragment,
    jsx(type: React.ElementType, props: Record<string, unknown>, key?: React.Key) {
        return React.createElement(type, key === undefined ? props : {...props, key});
    },
    jsxs(type: React.ElementType, props: Record<string, unknown>, key?: React.Key) {
        return React.createElement(type, key === undefined ? props : {...props, key});
    }
};

// Created on first access. PluginManager imports this file, so it isn't initialized yet when this file runs
let addonAPIs: {themes: AddonAPI<any>, plugins: AddonAPI<any>;} | undefined;
const getAddonAPIs = () => addonAPIs ??= {
    themes: new AddonAPI(ThemeManager),
    plugins: new AddonAPI(PluginManager)
};

const filters = {
    ...pick(WebpackInstance.Filters, [
        "byKeys",
        "byDestructure",
        "byDisplayName",
        "byComponentType",
        "byPrototypeKeys",
        "byRegex",
        "bySource",
        "byStrings",
        "not"
    ]),
    every: WebpackInstance.Filters.combine,
    some(...list: WebpackTypes.ModuleFilter[]): WebpackTypes.ModuleFilter {
        return (exports, module, id) => list.some(filter => filter(exports, module, id));
    }
};

// A default import is the whole module, so `clsx` has to be callable and also have a `clsx` export
const clsxModule = Object.assign((...args: Parameters<typeof clsx>) => clsx(...args), {clsx});

const webpackMethods = bind(WebpackInstance, [
    "getModule",
    "getModules",
    "getById",
    "getProxy",
    "getByKeys",
    "getByPrototypeKeys",
    "getByRegex",
    "getBySource",
    "getByStrings",
    "getAllByKeys",
    "getAllByPrototypeKeys",
    "getAllByRegex",
    "getAllBySource",
    "getAllByStrings",
    "getBulk",
    "getBulkKeyed"
]);

const unboundEntries = [
    ["react/jsx-runtime", jsxRuntime],
    ["clsx", clsxModule],

    ["@betterdiscord/components", {
        Button,
        Flex,
        ErrorBoundary,
        Modal,
        Spinner,
        Tooltip: DiscordModules.Tooltip,
        Text
    }],
    ["@betterdiscord/components/inputs", {
        Checkbox: CheckBox,
        ColorPicker: ColorInput,
        Keybind: KeybindInput,
        NumberInput,
        Radio: RadioInput,
        Dropdown: DropdownInput,
        Searchbar: SearchInput,
        Slider: SliderInput,
        Textbox: TextInput,
        Switch: SwitchInput
    }],
    ["@betterdiscord/components/settings", {
        Item: SettingItem,
        Group: SettingGroup
    }],

    ["@betterdiscord/menu", {
        ...bind(baseMenu, ["open", "close", "buildItem", "buildMenu"]),
        buildMenuWithChildren: baseMenu.buildMenuChildren.bind(baseMenu)
    }],
    ["@betterdiscord/menu/components", pick(baseMenu, ["Menu", "Item", "Separator", "Group", "ControlItem", "CheckboxItem", "RadioItem"])],

    ["@betterdiscord/utils", {
        ...pick(UtilsInstance, ["Store", "cache", "debounce", "findInTree", "semverCompare", "mapObject"]),
        className: clsx
    }],
    ["@betterdiscord/utils/react", pick(ReactUtilsInstance, ["getInternalInstance", "getOwnerInstance", "getType", "wrapElement", "wrapInHooks"])],

    ["@betterdiscord/addons", {
        get themes() {return getAddonAPIs().themes;},
        get plugins() {return getAddonAPIs().plugins;}
    }],

    ["@betterdiscord/ui", bind(UIInstance, [
        "alert",
        "createTooltip",
        "openFloatingWindow",
        "showChangelogModal",
        "showConfirmationModal",
        "showInviteModal",
        "showNotice",
        "showNotification",
        "showToast"
    ])],
    ["@betterdiscord/ui/settings", bind(UIInstance, ["buildSettingItem", "buildSettingsPanel"])],

    ["@betterdiscord/webpack/filters", filters],
    ["@betterdiscord/webpack/utils", {loadEntry, forceLoad}]
] as const;

const unboundModules = new Map<string, unknown>(freezeAll(unboundEntries));

// Shared with Discord and the rest of BD, so these are not frozen
unboundModules.set("react", React);
unboundModules.set("react-dom", ReactDOM);
unboundModules.set("react-dom/client", ReactDOM);
// A proxy that looks up stores by name
unboundModules.set("@betterdiscord/webpack/stores", Stores);
unboundModules.set("@betterdiscord/webpack/modules", webpackModules);

// Node polyfills, the same objects `require` returns. Not frozen, `require` hands out the same objects
const nodeEntries = [
    ["fs", fs],
    ["path", Remote.path],
    ["events", EventEmitter],
    ["process", window.process],
    ["vm", vm],
    ["module", Module],
    // Typed as Node's Buffer, the declaration bundler can't follow the polyfill's import of the `buffer` package. They share an API
    ["buffer", {Buffer: Buffer as unknown as typeof globalThis.Buffer}],
    ["crypto", crypto],
    ["https", https]
] as const;

// Not part of Node, so they have no `node:` prefix
const electronEntries = [
    ["original-fs", originalFs],
    ["electron", Remote.electron],
    ["request", request]
] as const;

for (const [name, value] of nodeEntries) {
    unboundModules.set(name, value);
    unboundModules.set(`node:${name}`, value);
}

for (const [name, value] of electronEntries) unboundModules.set(name, value);

// --- Per plugin modules ---

function createSelf(plugin: Plugin, runtime: ReturnType<typeof generateRuntime>) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const {fileContent, exports, instance, ...manifest} = plugin;

    return Object.freeze({
        manifest: Object.freeze(manifest),
        url: pluginSourceURL(plugin.filename),
        /** Aborted when this instance starts shutting down. */
        signal: runtime.signal,
        // Temporarily disabled until the onStart API is finalized.
        // onStart: runtime.onStart,
        /** Runs once when this instance stops. */
        onStop: runtime.onStop
    });
}

export type PluginSelfInstance = ReturnType<typeof createSelf>;

declare global {
    /** `import.meta` in a plugin is the same object as `@betterdiscord/self` */
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface ImportMeta extends PluginSelfInstance {}
}

function generateRuntime(pluginId: string) {
    const patcher = new BoundPatcher(pluginId);
    const data = new BoundData(pluginId);
    const logger = new BoundLogger(pluginId);
    const hooks = new BoundHooks(pluginId);

    const resources = createResources();
    const {assertActive, track} = resources;

    /** Styles are namespaced so plugins can't overwrite or remove each others */
    const styleId = (id = "") => `bd-module-${pluginId.length}-${pluginId}-${id}`;

    function removeStyle(id?: string) {
        if (!resources.stopped) DOMManager.removeStyle(styleId(id));
    }

    function addStyle(css: string): () => void;
    function addStyle(id: string, css: string): () => void;
    function addStyle(id: string, css?: string) {
        let name: string | undefined = id;

        if (typeof css !== "string") {
            css = id;
            name = undefined;
        }

        const key = styleId(name);
        return resources.register(() => {
            DOMManager.injectStyle(key, css);
            return () => DOMManager.removeStyle(key);
        });
    }

    // Both observers stop after firing once, so they untrack themselves when they fire
    function onAdded(selector: string, callback: (element: Element) => void) {
        assertActive();
        const ref: {fired?: boolean, undo?: () => void;} = {};

        const result = DOMManager.onAdded(selector, (element) => {
            ref.fired = true;
            ref.undo?.();
            callback(element);
        });

        // The element already existed, there is nothing to stop
        if (ref.fired) return () => {};

        ref.undo = track(result as () => void);
        return ref.undo;
    }

    function onRemoved(node: HTMLElement, callback: () => void) {
        assertActive();
        const ref: {undo?: () => void;} = {};

        ref.undo = track(DOMManager.onRemoved(node, () => {
            ref.undo?.();
            callback();
        }));

        return ref.undo;
    }

    function register(command: Command) {
        assertActive();
        if (pluginId === "BetterDiscord") throw new Error("Plugins cannot register commands as BetterDiscord");
        if (typeof command !== "object" || !command?.id || !command?.name || !command?.execute) return;

        return resources.register(() => CommandManager.registerCommand(pluginId, command));
    }

    const pluginEntries = [
        ["@betterdiscord/net", {
            async fetch(input: string | URL | Request, init?: NativeRequestInit) {
                // An explicit init.signal (including null) overrides the Request signal.
                let caller = init?.signal;
                if (caller === undefined && input instanceof Request) caller = input.signal;
                const signal = resources.combineSignal(caller);
                signal.throwIfAborted();
                return NetInstance.fetch(input, {...init, signal});
            }
        }],
        ["@betterdiscord/webpack", {
            modules: webpackModules,
            ...webpackMethods,
            waitForModule<T>(filter: WebpackTypes.ModuleFilter, options?: WebpackTypes.LazyOptions) {
                const signal = resources.combineSignal(options?.signal);
                return WebpackInstance.waitForModule<T>(filter, {...options, signal});
            }
        }],
        ["@betterdiscord/patcher", {
            before: ((...args: Parameters<BoundPatcher["before"]>) => resources.register(() => patcher.before(...args))) as BoundPatcher["before"],
            instead: ((...args: Parameters<BoundPatcher["instead"]>) => resources.register(() => patcher.instead(...args))) as BoundPatcher["instead"],
            after: ((...args: Parameters<BoundPatcher["after"]>) => resources.register(() => patcher.after(...args))) as BoundPatcher["after"]
        }],
        ["@betterdiscord/menu/patcher", {
            patch: (navId: string | RegExp, callback: PatchCallback) => resources.register(() => baseMenu.patch(navId, callback))
        }],
        ["@betterdiscord/utils/dom", {
            ...bind(baseDOM, ["parseHTML", "createElement"]),
            animate(...args: Parameters<typeof baseDOM.animate>) {
                assertActive();
                return track(baseDOM.animate(...args));
            },
            onAdded,
            onRemoved
        }],
        ["@betterdiscord/storage", {
            load: <T>(key: string) => data.load<T>(key),
            save(key: string, value: unknown) {
                if (value === undefined) data.delete(key);
                else data.save(key, value);
            },
            remove: (key: string) => data.delete(key),
            loadAll: () => JsonStore.getAllData(pluginId)
        }],
        ["@betterdiscord/hooks", bind(hooks, ["useForceUpdate", "useStateFromStores", "useData"])],
        ["@betterdiscord/styles", {addStyle, removeStyle}],
        ["@betterdiscord/logger", bind(logger, ["debug", "error", "info", "log", "stacktrace", "warn"])],
        ["@betterdiscord/commands", {
            register,
            OptionTypes,
            CommandTypes,
            InputTypes,
            MessageEmbedTypes
        }]
    ] as const;

    const modules = new Map<string, unknown>([
        ...unboundModules,
        ...freezeAll(pluginEntries)
    ]);

    return {
        signal: resources.signal,
        abort: resources.abort,
        start: resources.start,
        // onStart: resources.onStart,
        // startHooks: resources.startHooks,
        onStop: resources.onStop,
        /** Undoes everything the plugin registered through the runtime. Called when the plugin stops */
        stop(): void | Promise<void> {
            if (resources.stopped) return;
            const pending = resources.stop(error => logger.stacktrace("Failed to clean up", error as Error));

            // Catch anything that slipped past tracking
            patcher.unpatchAll();
            if (pluginId !== "BetterDiscord") CommandManager.unregisterAll(pluginId);
            return pending;
        },
        modules,
        /** Only here so the exported module types can be derived from it, see {@link ESMModules} */
        pluginEntries
    };
}

type EntriesToRecord<T extends ReadonlyArray<readonly [string, unknown]>> = {[E in T[number]as E[0]]: E[1]};

type NodeModules = EntriesToRecord<typeof nodeEntries>;

/**
 * The polyfilled Node and Electron modules.
 * Their declarations go in a separate opt in file of `@betterdiscord/types`, they would clash with `@types/node` and `electron`
 */
export type PolyfillModules =
    NodeModules &
    {[K in keyof NodeModules as `node:${K}`]: NodeModules[K]} &
    EntriesToRecord<typeof electronEntries>;

/**
 * Every module a plugin can import and its type.
 * `scripts/types.ts` turns this into the `declare module` blocks of `@betterdiscord/types`, so exporting a module here is enough to type it.
 */
export type ESMModules = CoreModules & PolyfillModules;

export type CoreModules =
    EntriesToRecord<typeof unboundEntries> &
    EntriesToRecord<ReturnType<typeof generateRuntime>["pluginEntries"]> & {
        "@betterdiscord/self": PluginSelfInstance;
        "@betterdiscord/webpack/stores": typeof Stores;
        "@betterdiscord/webpack/modules": typeof webpackModules;
    };

export function createModuleRuntime(plugin: Plugin) {
    const runtime = generateRuntime(plugin.id);
    runtime.modules.set("@betterdiscord/self", createSelf(plugin, runtime));

    return runtime;
}
