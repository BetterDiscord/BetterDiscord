import fs from "fs";
import path from "path";


export const editorDeclarations = ["esm-types.d.ts", "index.d.ts", "modules.d.ts", "polyfills.d.ts", "polyfill-types.d.ts", "editor-libs.json"];

export default function (dist: string, allRequired: boolean) {
    console.log("");
    console.log("Ensuring build validity");
    const files = [
        path.join(dist, "main.js"),
        path.join(dist, "preload.js"),
        path.join(dist, "betterdiscord.js"),
        path.join(dist, "editor", "preload.js"),
        path.join(dist, "editor", "script.js"),
        path.join(dist, "editor", "index.html")
    ];

    if (allRequired) {
        files.push(...editorDeclarations.map(file => path.join(dist, "types", file)));
    }

    for (const file of files) {
        const exists = fs.existsSync(file);
        if (!exists) throw new Error(`    ❌ File missing: ${file}`);
        console.log(`    ✅ Found ${file}`);
    }
};