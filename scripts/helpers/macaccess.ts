import {dlopen, linkSymbols, type Pointer} from "bun:ffi";

// The process that opens NSOpenPanel receives the user's grant. Keep the panel
// in Bun so the injector can use it directly, without a separate GUI helper.
export function chooseFolder(directory: string): string | undefined {
    const {symbols: objc} = dlopen("/System/Library/Frameworks/AppKit.framework/AppKit", {
        objc_getClass: {args: ["ptr"], returns: "u64"},
        sel_registerName: {args: ["ptr"], returns: "ptr"},
        objc_msgSend: {args: ["u64", "ptr"], returns: "u64"}
    });
    // Use exact Objective-C calling signatures, retaining all bits of tagged objects.
    const {ptr} = objc.objc_msgSend as typeof objc.objc_msgSend & {ptr: Pointer};
    const {symbols: send} = linkSymbols({
        fromString: {ptr, args: ["u64", "ptr", "ptr"], returns: "u64"},
        url: {ptr, args: ["u64", "ptr", "u64"], returns: "u64"},
        set: {ptr, args: ["u64", "ptr", "u64"], returns: "void"},
        flag: {ptr, args: ["u64", "ptr", "bool"], returns: "void"},
        activate: {ptr, args: ["u64", "ptr", "i64"], returns: "bool"},
        modal: {ptr, args: ["u64", "ptr"], returns: "i64"},
        string: {ptr, args: ["u64", "ptr"], returns: "cstring"},
        invoke: {ptr, args: ["u64", "ptr"], returns: "void"}
    });
    const cstr = (text: string) => Buffer.from(text + "\0");
    const cls = (name: string) => objc.objc_getClass(cstr(name));
    const sel = (name: string) => objc.sel_registerName(cstr(name));
    const get = (object: bigint, name: string) => objc.objc_msgSend(object, sel(name));
    const str = (text: string) => send.fromString(cls("NSString"), sel("stringWithUTF8String:"), cstr(text));

    const pool = get(cls("NSAutoreleasePool"), "new");
    try {
        const app = get(cls("NSApplication"), "sharedApplication");
        // Bun starts as a command-line process. Give AppKit an activatable
        // application before creating the panel so it can receive focus.
        if (!send.activate(app, sel("setActivationPolicy:"), 1n)) {
            throw new Error("macOS could not activate the folder picker.");
        }
        send.invoke(app, sel("finishLaunching"));
        send.flag(app, sel("activateIgnoringOtherApps:"), true);
        const panel = get(cls("NSOpenPanel"), "openPanel");
        send.flag(panel, sel("setCanChooseFiles:"), false);
        send.flag(panel, sel("setCanChooseDirectories:"), true);
        send.flag(panel, sel("setCanCreateDirectories:"), false);
        send.set(panel, sel("setDirectoryURL:"), send.url(cls("NSURL"), sel("fileURLWithPath:"), str(directory)));
        send.set(panel, sel("setMessage:"), str(`Select ${directory} to let BetterDiscord read the launcher settings and install its loader.`));
        send.set(panel, sel("setPrompt:"), str("Allow Access"));
        const response = send.modal(panel, sel("runModal"));
        if (response === 0n) return;
        if (response !== 1n) throw new Error(`macOS closed the folder picker unexpectedly (${response}).`);
        return send.string(get(get(panel, "URL"), "path"), sel("UTF8String")).toString();
    }
    finally {
        send.invoke(pool, sel("drain"));
    }
}
