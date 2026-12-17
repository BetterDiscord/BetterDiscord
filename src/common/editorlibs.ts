import fs from "fs";
import path from "path";

export function readEditorLibraries(directory: string): Record<string, string> {
    const libraries: Record<string, string> = {};
    if (!fs.existsSync(directory)) return libraries;

    for (const file of fs.readdirSync(directory)) {
        if (file === "editor-libs.json") {
            Object.assign(libraries, JSON.parse(fs.readFileSync(path.join(directory, file), "utf-8")));
        }
        else if (file.endsWith(".d.ts")) {
            libraries[`@betterdiscord/types/${file}`] = fs.readFileSync(path.join(directory, file), "utf-8");
        }
    }
    return libraries;
}
