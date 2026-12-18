import {expect, test} from "bun:test";
import fs from "fs";
import path from "path";
import {tmpdir} from "os";

test.skipIf(process.platform === "win32" || Boolean(process.env.WSL_DISTRO_NAME))("inject works with read-only launcher data and a read-only previous loader", () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), "bd-inject-"));
    const mac = process.platform === "darwin";
    const base = path.join(root, mac ? "Library/Application Support" : ".config", "discord");
    const resources = path.join(base, "app-test", mac ? "Discord.app/Contents/Resources" : "resources");
    const loader = path.join(resources, "app", "index.js");
    const run = (...options: string[]) => Bun.spawnSync([process.execPath, ...options, "scripts/inject.ts"], {
        cwd: root,
        env: {...process.env, HOME: root, XDG_CONFIG_HOME: path.join(root, ".config")}
    });

    try {
        fs.cpSync(path.resolve(import.meta.dir, "../../scripts"), path.join(root, "scripts"), {recursive: true});
        fs.mkdirSync(path.join(root, "dist/editor"), {recursive: true});
        for (const file of ["main.js", "preload.js", "earlyRenderer.js", "betterdiscord.js", "editor/preload.js", "editor/script.js", "editor/index.html"]) {
            fs.writeFileSync(path.join(root, "dist", file), "");
        }
        fs.mkdirSync(resources, {recursive: true});
        fs.mkdirSync(path.join(base, "install-state"));
        fs.writeFileSync(path.join(base, "launcher_settings.toml"), "distribution = \"app\"");
        fs.writeFileSync(path.join(base, "install-state/app.toml"), "next = \"test\"");
        fs.writeFileSync(path.join(resources, "app.asar"), "original");
        fs.chmodSync(base, 0o555);
        if (mac) {
            // Simulate macOS app-data denial without opening a GUI during tests.
            fs.writeFileSync(path.join(root, "deny.ts"), `
                import fs from "fs";
                const read = fs.readFileSync;
                fs.readFileSync = function(file, ...args) {
                    if (String(file).endsWith("launcher_settings.toml") && !globalThis.allowed) {
                        throw Object.assign(new Error("Access denied"), {code: "EPERM", path: file});
                    }
                    return read.call(fs, file, ...args);
                };
            `);
            const picker = path.join(root, "scripts/helpers/macaccess.ts");
            const prompt = () => run("--preload", "./deny.ts");
            fs.writeFileSync(picker, "export function chooseFolder() {}");
            expect(prompt().stderr.toString()).toContain("selection cancelled");
            fs.writeFileSync(picker, "export function chooseFolder() { return '/'; }");
            expect(prompt().stderr.toString()).toContain("Expected " + base);
            expect(fs.existsSync(loader)).toBe(false);
            fs.writeFileSync(picker, "export function chooseFolder(dir) { globalThis.allowed = true; return dir; }");
            expect(prompt().exitCode).toBe(0);
        }
        else {expect(run().exitCode).toBe(0);}

        fs.writeFileSync(loader, "previous loader");
        fs.chmodSync(loader, 0o444);
        expect(run().exitCode).toBe(0);
        expect(fs.readFileSync(loader, "utf8")).toContain("betterdiscord.app.asar");
        expect(fs.readFileSync(path.join(resources, "betterdiscord.app.asar"), "utf8")).toBe("original");
    }
    finally {
        if (fs.existsSync(base)) fs.chmodSync(base, 0o755);
        fs.rmSync(root, {recursive: true, force: true});
    }
});
