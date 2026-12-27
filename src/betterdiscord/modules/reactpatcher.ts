import type {Fiber} from "react-reconciler";
import Logger from "@common/logger";
import DiscordModules from "./discordmodules";
import {BD_PATCHER_KEY} from "./patcher";

type Reconciler = Pick<typeof DiscordModules.ReactConciler, "beginWork" | "createFiberFromTypeAndProps">;
const PLACEMENT = 2;
const CHILD_DELETION = 16;
const FORWARD_REF = 11;
const MEMO_COMPONENT = 14;
const LAZY_COMPONENT = 16;

function getHook(fiber: Fiber) {
    const type = fiber.tag === FORWARD_REF ? fiber.type.render : fiber.type;
    return typeof type === "function" ? type[BD_PATCHER_KEY] : undefined;
}

// Follow React's development-only remountFiber path so React runs the old
// component's effect cleanups and mounts the replacement with fresh hook state.
function remount(current: Fiber, work: Fiber, createFiber: NonNullable<Reconciler["createFiberFromTypeAndProps"]>) {
    const parent = work.return;
    if (!parent) return;

    let previous = null;
    if (parent.child !== work) {
        previous = parent.child;
        while (previous && previous.sibling !== work) previous = previous.sibling;
        if (!previous) return;
    }

    const fresh = createFiber(work.type, work.key, work.pendingProps, null, work.mode, work.lanes);
    fresh.elementType = work.elementType;
    fresh.tag = work.tag;
    fresh.ref = work.ref;
    fresh.index = work.index;
    fresh.sibling = work.sibling;
    fresh.return = parent;
    fresh.flags |= PLACEMENT;

    current.alternate = work.alternate = null;
    if (previous) previous.sibling = fresh;
    else parent.child = fresh;
    (parent.deletions ??= []).push(current);
    parent.flags |= CHILD_DELETION;
    return fresh;
}

export function patchReactReconciler() {
    const beginWork = DiscordModules.ReactConciler?.beginWork;
    const createFiber = DiscordModules.ReactConciler?.createFiberFromTypeAndProps;
    if (beginWork?.length !== 3 || createFiber?.length !== 6) {
        Logger.warn("Patcher", "Could not find React's fiber helpers. Patched components will not remount automatically.");
        return;
    }

    // Both alternates can point at the same proxy. Keep the instance used by
    // each render separately, including when a once patch removes itself.
    const instances = new WeakMap<Fiber, symbol>();

    // React throws during normal Suspense handling. Let those exceptions go
    // straight through instead of catching them in a Patcher callback.
    DiscordModules.ReactConciler.beginWork = function (current, work, lanes) {
        if (!current && (work.tag === MEMO_COMPONENT || work.tag === LAZY_COMPONENT)) {
            // The function is only known after React resolves the wrapper.
            const next = beginWork(current, work, lanes);
            const rendered = getHook(work)?.lastInvocation;
            if (rendered) instances.set(work, rendered);
            return next;
        }

        if (typeof work.type !== "function" && work.tag !== FORWARD_REF) return beginWork(current, work, lanes);
        const instance = getHook(work)?.instance;
        if (current && instances.get(current) !== instance) {
            const fresh = remount(current, work, createFiber);
            if (fresh) return fresh;
        }

        if (instance) instances.set(work, instance);
        return beginWork(current, work, lanes);
    };
}
