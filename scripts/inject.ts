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

function requireToml<T extends object>(fp: string) {
    return Bun.TOML.parse(fs.readFileSync(fp, "utf-8")) as T;
}

async function resolveResources() {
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

    if (process.platform !== "darwin") return findResources(basedir);

    try {
        return findResources(basedir);
    }
    catch (error) {
        const {code, path: denied} = error as NodeJS.ErrnoException;
        if (code !== "EPERM" && code !== "EACCES") throw error;
        if (!denied || (denied !== basedir && !denied.startsWith(basedir + path.sep))) throw error;

        console.log(`macOS denied access. Select ${basedir} in the folder picker to continue.`);
        const {chooseFolder} = await import("./helpers/macaccess");
        const selected = chooseFolder(basedir);
        if (!selected) throw new Error("Folder selection cancelled. Injection stopped.");
        if (path.resolve(selected) !== basedir) throw new Error(`Expected ${basedir}. Injection stopped.`);
        return findResources(basedir);
    }
}

function findResources(basedir: string) {
    // Only the launcher metadata is read here. The app resources can be writable
    // even when Discord's configuration directory is read-only.
    if (!fs.statSync(basedir, {throwIfNoEntry: false})) throw new Error(`No ${release} install at ${basedir}`);

    const {distribution} = requireToml<{distribution: "app" | "phoenix";}>(path.join(basedir, "launcher_settings.toml"));

    if (distribution !== "app") {
        console.log(`Discord is in ${distribution} mode, switch it back to the electron app`);
        process.exit(1);
    }

    const {next} = requireToml<{next: string;}>(path.join(basedir, "install-state", "app.toml"));

    if (process.platform === "darwin") {
        const fp = path.join(basedir, `app-${next}`, `${release}.app`, "Contents", "Resources");
        if (fs.statSync(fp, {throwIfNoEntry: false})) {
            // Request access before renaming anything. Re-injection only writes inside app.
            const app = path.join(fp, "app");
            const installed = fs.existsSync(path.join(fp, "betterdiscord.app.asar")) || fs.existsSync(path.join(fp, "betterdiscord.app"));
            fs.accessSync(installed && fs.existsSync(app) ? app : fp, fs.constants.W_OK);
            return fp;
        }
        // Older macOS installs keep the Electron app directly in /Applications.
        const legacy = path.join("/Applications", `${release}.app`, "Contents", "Resources");
        if (["app.asar", "betterdiscord.app.asar", "betterdiscord.app", "app"].some(name => fs.existsSync(path.join(legacy, name)))) return legacy;
        throw new Error(`No ${release} Electron app at ${fp}`);
    }
    return path.join(basedir, `app-${next}`, "resources");
}

function inject(resources: string) {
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

    // Replace the generated loader atomically, even if a previous build left it read-only.
    const loader = `require(${JSON.stringify(requirePath)});\nmodule.exports = require("../betterdiscord.${appName}");\n`;
    const temporary = path.join(asarDir, `index-${crypto.randomUUID()}.tmp`);
    try {
        fs.writeFileSync(temporary, loader, {flag: "wx"});
        fs.renameSync(temporary, indexJs);
    }
    finally {
        fs.rmSync(temporary, {force: true});
    }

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
}

try {
    inject(await resolveResources());
}
catch (error) {
    const {code, message} = error as NodeJS.ErrnoException;
    console.error(message);
    if (code === "EROFS") {
        console.error("The target is on a read-only filesystem. Use a writable Discord installation.");
    }
    else if (code === "EPERM" && process.platform === "darwin") {
        console.error("macOS still denies access. Check the permissions for the path above and retry from Terminal.");
    }
    else if (code === "EACCES" || code === "EPERM") {
        console.error("Check permissions on the path above. Bun needs to read the launcher settings and write to Discord’s app resources.");
    }
    process.exitCode = 1;
}
