import type Monaco from "monaco-editor";

export function configureJavaScript(monaco: typeof Monaco, libraries: Record<string, string>) {
    const ts = monaco.languages.typescript;
    const defaults = ts.javascriptDefaults;
    for (const [file, types] of Object.entries(libraries)) {
        defaults.addExtraLib(types, `file:///node_modules/${file}`);
    }
    defaults.setDiagnosticsOptions({
        noSemanticValidation: true,
        noSyntaxValidation: false
    });
    defaults.setCompilerOptions({
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.NodeJs,
        // Monaco creates untitled models under inmemory://, outside the file:// tree.
        baseUrl: "file:///node_modules",
        paths: {"*": ["*", "@types/*"]},
        jsx: ts.JsxEmit.ReactJSX,
        allowNonTsExtensions: true,
        allowSyntheticDefaultImports: true,
        allowJs: true,
        strict: true,
        noEmit: true
    });
}
