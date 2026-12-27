import {memoize} from "@common/utils";
import type {RemoteModule, UserAgentInfo, Dispatcher, InviteActions, SimpleMarkdown, ReactSpring, MessageUtils, PromptToUpload, DiscordTooltip, SimpleMarkdownWrapper} from "@typed/discord/modules";
import {Filters, getBulkKeyed, getByKeys, getBySource, getByStrings, getModule} from "@webpack";
import type React from "react";
import type {Fiber} from "react-reconciler";

interface Modules {
    React: typeof React;
    ReactSpring: ReactSpring;
    SimpleMarkdown: SimpleMarkdown;
    Dispatcher: Dispatcher;
    Tooltip: DiscordTooltip;
    AccessibilityContext: React.Context<{reducedMotion: {enabled: boolean;};}>;
    ChannelActions: {selectPrivateChannel(id: string): void; selectVoiceChannel(a: any, b: any): void;};
    LayerProvider: {
        AppLayerContainer: React.ComponentType<{children: React.ReactNode;}>;
        AppLayerProvider: React.ComponentType<{children: React.ReactNode;}>;
        AppLayer: React.ComponentType<{children: React.ReactNode;}>;
    }
    ReactConciler: {
        stack: React.ComponentType<{children: React.ReactNode;}>;
        errorStack: (e: string) => string;
        beginWork?: (current: Fiber | null, work: Fiber, lanes: number) => Fiber | null;
        createFiberFromTypeAndProps?: (type: unknown, key: string | null, props: unknown, owner: Fiber | null, mode: number, lanes: number) => Fiber;
        enqueueConcurrentRenderForLane?: (fiber: Fiber, lane: number) => object | null;
        scheduleUpdateOnFiber?: (root: object, fiber: Fiber, lane: number) => void;
    }
}

const SyncModules = getBulkKeyed<Modules>({
    React: {
        filter: Filters.byKeys(["createElement", "cloneElement"]),
        firstId: 483362,
        cacheId: "core-React"
    },
    ReactSpring: {
        filter: Filters.byKeys(["useTransition", "animated"]),
        firstId: 429783,
        cacheId: "core-ReactSpring"
    },
    SimpleMarkdown: {
        filter: Filters.byKeys(["defaultReactOutput"]),
        firstId: 791332,
        searchExports: true,
        cacheId: "core-SimpleMarkdown"
    },
    Dispatcher: {
        filter: Filters.byKeys(["dispatch", "subscribe", "register"]),
        searchExports: true,
        firstId: 570140,
        cacheId: "core-Dispatcher"
    },
    Tooltip: {
        filter: Filters.byPrototypeKeys(["renderTooltip"]),
        searchExports: true,
        firstId: 481060,
        cacheId: "core-Tooltip"
    },
    AccessibilityContext: {
        filter: m => m?._currentValue?.reducedMotion,
        searchExports: true,
        firstId: 159691,
        cacheId: "core-AccessibilityContext"
    },
    ChannelActions: {
        filter: Filters.byKeys(["selectPrivateChannel"]),
        firstId: 287734,
        cacheId: "core-ChannelActions"
    },
    LayerProvider: {
        filter: Filters.bySource(`.Ay)("App")`),
        firstId: 750506,
        searchExports: true,
        cacheId: "core-LayerProvider",
        map: {
            AppLayerContainer: m => m.displayName == "AppLayerContainer",
            AppLayerProvider: m => m.displayName == "AppLayerProvider",
            AppLayer: m => m.displayName == "AppLayer"
        }
    },
    ReactConciler: {
        filter: Filters.bySource(".errorRecoveryDisabledLanes|="),
        cacheId: "core-ReactConciler",
        map: {
            stack: Filters.byStrings("value:", ".set"),
            errorStack: Filters.byStrings("react.dev/errors/"),
            beginWork: Filters.byStrings(".memoizedProps", ".pendingProps", ".elementType", ".lanes", "131072"),
            createFiberFromTypeAndProps: Filters.byStrings(".elementType", ".$$typeof", ".lanes", "(130,"),
            enqueueConcurrentRenderForLane: Filters.byRegex(/\((\w+),(\w+)\)\{return \w+\(\1,null,null,\2\),\w+\(\1\)\}$/),
            scheduleUpdateOnFiber: Filters.byStrings(".cancelPendingCommit)&&(")
        },
        mapDeclarations: true
    }
});

SyncModules.Tooltip ??= (props => props.children?.({}) ?? null) as DiscordTooltip;

const MemoModules = memoize({
    get InviteActions(): InviteActions | undefined {return getByKeys(["createInvite"], {firstId: 846293, cacheId: "core-InviteActions"});},
    get SimpleMarkdownWrapper(): SimpleMarkdownWrapper | undefined {return getByKeys(["reactParserFor"], {firstId: 46054, cacheId: "core-SimpleMarkdownWrapper"});},
    get promptToUpload() {return getByStrings<PromptToUpload>(["getUploadCount", ".UPLOAD_FILE_LIMIT_ERROR"], {searchExports: true, firstId: 518960, cacheId: "core-promptToUpload"});},
    get RemoteModule(): RemoteModule | undefined {return getByKeys(["setBadge"], {firstId: 837921, cacheId: "core-RemoteModule"});},
    get UserAgentInfo(): UserAgentInfo | undefined {return getByKeys(["os", "layout"], {firstId: 214958, cacheId: "core-UserAgentInfo"});},
    get MessageUtils() {return getByKeys<MessageUtils>(["sendMessage"], {firstId: 843472, cacheId: "core-MessageUtils"});},
    get LinkParser(): any {return getModule(m => m.html && m.requiredFirstCharacters?.[0] === "[", {firstId: 694403, cacheId: "core-LinkParser"});},
    get DiscordMarkdown(): any {return getModule(m => m?.prototype?.render && m.rules, {firstId: 558179, cacheId: "core-DiscordMarkdown"});},
    get Layout(): Record<string, any> {return getBySource(["$Root", "buildLayout"], {searchDefault: false, firstId: 419954, cacheId: "core-Layout"})!;},
    get NoticesBaseClasses(): {base: string;} | undefined {return getByKeys(["container", "base", "sidebar"], {cacheId: "core-NoticesBaseClasses"});},
    get NoticesPageClasses(): {errorPage: string;} | undefined {return getByKeys(["errorPage"], {cacheId: "core-NoticesPageClasses"});},
    get ViewClasses(): {standardSidebarView: string;} | undefined {return getByKeys(["standardSidebarView"], {cacheId: "core-ViewClasses"});},
});

const DiscordModules = Object.assign(MemoModules, SyncModules);
export default DiscordModules;
