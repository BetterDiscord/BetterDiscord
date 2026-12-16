const args = process.argv;

import fs from "fs";
import path from "path";
import bun from "bun";

import doSanityChecks from "./helpers/validate";
import buildPackage from "./helpers/package";
import copyFiles from "./helpers/copy";
import {homedir} from "os";

const useBdRelease = args[2] && args[2].toLowerCase() === "release";
const releaseInput = useBdRelease ? args[3] && args[3].toLowerCase() : args[2] && args[2].toLowerCase();
const release = releaseInput === "canary" ? "Discord Canary" : releaseInput === "ptb" ? "Discord PTB" : "Discord";
const bdPath = useBdRelease ? path.resolve(__dirname, "..", "dist", "betterdiscord.asar") : path.resolve(__dirname, "..", "dist");

function checkPath(fp: string) {
    try {
        fs.accessSync(fp, fs.constants.R_OK | fs.constants.W_OK);
        return "writable";
    }
    catch (err) {
        const error = err as NodeJS.ErrnoException;

        if (error.code === "ENOENT") return "missing";
        if (error.code === "EACCES" || error.code === "EPERM") return "readonly";
        throw error;
    }
}

function requireToml<T extends object>(fp: string) {
    return Bun.TOML.parse(fs.readFileSync(fp, "utf-8")) as T;
}

const resources = await (async function () {
    let basedir = "";
    if (process.platform === "win32") {
        basedir = path.join(process.env.LOCALAPPDATA!, release.replace(/ /g, ""));
    }
    else if (process.env.WSL_DISTRO_NAME) {
        const appdata = (await bun.$`wslpath "$(cmd.exe /c "echo %LOCALAPPDATA%" 2>/dev/null | tr -d '\r')"`.text()).trim();
        basedir = path.join(appdata, release.replace(/ /g, ""));
    }
    else if (process.platform === "darwin") {
        basedir = path.join(homedir(), "Library", "Application Support", release.toLowerCase().replaceAll(" ", ""));
    }
    else {
        basedir = path.join(process.env.XDG_CONFIG_HOME ? process.env.XDG_CONFIG_HOME : path.join(process.env.HOME!, ".config"), release.toLowerCase().replace(" ", ""));
    }

    if (!fs.existsSync(basedir)) throw new Error(`No ${release} install at ${basedir}`);

    switch (checkPath(basedir)) {
        case "missing":
            console.log(`No ${release} install at ${basedir}`);
            process.exit(1);
            break;
        case "readonly":
            console.log(`Cannot access ${basedir}`);
            console.log("Run the command in sudo");
            process.exit(1);
            break;
    }

    const {distribution} = requireToml<{distribution: "app" | "phoenix";}>(path.join(basedir, "launcher_settings.toml"));

    if (distribution !== "app") {
        console.log(`Discord is in ${distribution} mode, switch it back to the electron app`);
        process.exit(1);
    }

    const {next} = requireToml<{next: string;}>(path.join(basedir, "install-state", "app.toml"));

    // I think this works for when the app in /Applications is not yet a wrapper
    if (process.platform === "darwin") {
        const fp = path.join(basedir, `app-${next}`, `${release}.app`, "Contents", "Resources");
        if (fs.existsSync(fp)) return fp;
        return path.join("/Applications", `${release}.app`, "Contents", "Resources");
    }
    return path.join(basedir, `app-${next}`, "resources");
})();

doSanityChecks(bdPath, false);
buildPackage(bdPath);
console.log("");

console.log(`Injecting into ${release}`);
console.log(`    ✅ Found ${release} in ${resources}`);

const asarDir = path.join(resources, "app");

let appName = "app.asar";

const renamedAppAsarExists = fs.existsSync(path.join(resources, "betterdiscord.app.asar"));
if (renamedAppAsarExists || fs.existsSync(path.join(resources, "betterdiscord.app"))) {
    // lazy fix for if app.asar does not exist but app folder does (Why? Better safe than sorry)
    if (!renamedAppAsarExists) {
        appName = "app";
    }

    console.log(`    ✅ ${appName} was previously renamed`);
}
else {
    if (!fs.existsSync(path.join(resources, "app.asar"))) appName = "app";

    console.log(`    ✅ Renaming ${appName} to betterdiscord.${appName}`);

    fs.renameSync(path.join(resources, appName), path.join(resources, `betterdiscord.${appName}`));
}

fs.mkdirSync(asarDir, {recursive: true});

const indexJs = path.join(asarDir, "index.js");

let requirePath: string;
if (process.env.WSL_DISTRO_NAME) {
    copyFiles(bdPath, path.join(asarDir, "..", "..", "betterdiscord"));
    requirePath = "../../betterdiscord";
}
else {
    requirePath = bdPath;
}


// __betterdiscord_inject_meta__ is used so the updater module can use the correct path
fs.writeFileSync(indexJs, `
require(${JSON.stringify(requirePath)});
module.exports = require("../betterdiscord.app.asar");`);

console.log("    ✅ Wrote index.js");

if (!fs.existsSync(path.join(asarDir, "package.json"))) {
    fs.writeFileSync(path.join(asarDir, "package.json"), JSON.stringify({
        main: "./index.js",
        name: "discord"
    }));

    console.log("    ✅ Wrote package.json");
}

console.log("");

console.log(`Injection successful, please restart ${release}.`);
