import tsconfig from "../tsconfig.json";
import {$} from "bun";
import {rollup} from "rollup";
import {dts} from "rollup-plugin-dts";
import {readFile, writeFile, mkdir, copyFile, rm} from "node:fs/promises";
import {ModuleResolutionKind} from "typescript";
import {generateModuleDeclarations} from "./helpers/esmtypes";

// Intermediate per-file declarations emitted by tsc (see declaration.tsconfig.json).
const declarationsDir = "./dist/declarations";
// Final publishable package directory (@betterdiscord/types).
const outDir = "./dist/types";
// Committed sources copied verbatim into the published package.
const packageDir = "./types";

await buildTypes();

async function buildTypes() {
    console.log("Generating declaration files...");
    // Declaration emit still writes every file when it reports errors. Some files outside the public API can't be declared (private members of anonymous classes), they are ignored
    const tsc = await $`tsc -p ./declaration.tsconfig.json`.nothrow().quiet();
    const errors = tsc.stdout.toString().split("\n").filter(line => line.includes("error TS"));
    const apiErrors = errors.filter(line => line.startsWith("src/betterdiscord/api/"));
    if (apiErrors.length) throw new Error(`Declaration errors in the API:\n${apiErrors.join("\n")}`);
    if (errors.length) console.warn(`Ignored ${errors.length} declaration errors outside of the API`);

    console.log("Bundling into index.d.ts...");
    const bundle = await rollup({
        input: `${declarationsDir}/src/betterdiscord/api/index.d.ts`,
        plugins: [dts({
            compilerOptions: {
                baseUrl: declarationsDir,
                moduleResolution: ModuleResolutionKind.Bundler,
                paths: tsconfig.compilerOptions.paths
            },
            includeExternal: ["clsx"]
        })]
    });

    await rm(outDir, {recursive: true, force: true});
    await mkdir(outDir, {recursive: true});
    await bundle.write({
        file: `${outDir}/index.d.ts`,
        format: "es"
    });

    await bundle.close();

    console.log("Finalizing index.d.ts...");
    let content = await readFile(`${outDir}/index.d.ts`, "utf-8");

    // Remove declarations and put everything in a namespace
    content = content.replaceAll("\r\n", "\n")
        .replace("\ndeclare const React$1: typeof react;", "")
        .replaceAll("React$1", "react")
        .replaceAll("\ndeclare ", "\n")
        .replace(/\nexport .+\n/, "");

    const insertAt = content.indexOf("\n", content.lastIndexOf("import")) + 1;
    const namespaces = "declare global {\nnamespace BetterDiscord {\n";
    const declaration = "\n\nconst BdApi: typeof BetterDiscord.BdApi;\ninterface Window {\n    BdApi: typeof BetterDiscord.BdApi;\n}";
    // Pulls in the declare module blocks for `import ... from "@betterdiscord/..."`
    const header = "/// <reference path=\"./modules.d.ts\" />\n\nexport {};\n\n";

    content = header + content.slice(0, insertAt) + namespaces + content.slice(insertAt + 1) + "\n}" + declaration + "\n}";

    await writeFile(`${outDir}/index.d.ts`, content, "utf-8");

    console.log("Generating ESM module declarations...");
    // Separate entry points let Rollup drop Node and Electron from the core declarations.
    for (const [file, type] of [["esm-types", "CoreModules"], ["polyfill-types", "PolyfillModules"]]) {
        const input = `${declarationsDir}/${file}.d.ts`;
        await writeFile(input, `export type {${type} as ESMModules} from "./src/betterdiscord/api/esm";`);
        const esmBundle = await rollup({
            input,
            plugins: [dts({
                compilerOptions: {
                    baseUrl: declarationsDir,
                    moduleResolution: ModuleResolutionKind.Bundler,
                    paths: tsconfig.compilerOptions.paths
                },
                includeExternal: ["clsx"]
            })]
        });
        await esmBundle.write({file: `${outDir}/${file}.d.ts`, format: "es"});
        await esmBundle.close();
    }

    const {modules, polyfills} = generateModuleDeclarations("./src/betterdiscord/api/esm.ts");
    await writeFile(`${outDir}/modules.d.ts`, modules, "utf-8");
    // Opt in, with `/// <reference types="@betterdiscord/types/polyfills" />`. Clashes with @types/node and electron
    await writeFile(`${outDir}/polyfills.d.ts`, polyfills, "utf-8");

    // Monaco resolves declarations by virtual node_modules path. Ship only the entry
    // points used by the editor and their transitive dependencies.
    const libraries: Record<string, string> = {};
    for (const [pkg, files] of Object.entries({
        "@types/react": ["index", "global", "jsx-runtime", "jsx-dev-runtime"],
        "@types/react-dom": ["index", "client"],
        "@types/react-reconciler": ["index"],
        "csstype": ["index"],
        "clsx": ["clsx"]
    })) {
        const base = `node_modules/${pkg}`;
        const license = await readFile(`${base}/${pkg === "clsx" ? "license" : "LICENSE"}`, "utf-8");
        for (const file of files) {
            const text = await readFile(`${base}/${file}.d.ts`, "utf-8");
            libraries[`${pkg}/${file === "clsx" ? "index" : file}.d.ts`] = `/* ${license} */\n${text}`;
        }
    }
    await writeFile(`${outDir}/editor-libs.json`, JSON.stringify(libraries));

    console.log("Assembling package...");
    await copyFile(`${packageDir}/package.json`, `${outDir}/package.json`);
    await copyFile(`${packageDir}/README.md`, `${outDir}/README.md`);
    await copyFile("./LICENSE", `${outDir}/LICENSE`);

    // The intermediate per-file declarations are no longer needed.
    await rm(declarationsDir, {recursive: true, force: true});

    console.log(`Done! Package ready in ${outDir}`);
}
