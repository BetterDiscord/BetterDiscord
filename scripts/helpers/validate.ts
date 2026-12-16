import fs from "fs";
import path from "path";


export default function (dist: string, _allRequired: boolean) {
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

    // if (allRequired) {
    //     files.push(...[
    //         path.join(dist, "types", "esm-types.d.ts"),
    //         path.join(dist, "types", "index.d.ts"),
    //         path.join(dist, "types", "modules.d.ts")
    //     ]);
    // }

    for (const file of files) {
        const exists = fs.existsSync(file);
        if (!exists) throw new Error(`    ❌ File missing: ${file}`);
        console.log(`    ✅ Found ${file}`);
    }
};