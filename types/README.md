# @betterdiscord/types

TypeScript type definitions for the [BetterDiscord](https://betterdiscord.app) plugin API (`BdApi`).

These types are generated from the BetterDiscord source and describe the global `BdApi` object,
the `window.BdApi` augmentation, and the `BetterDiscord` namespace available to plugins.

## Installation

```sh
npm install --save-dev @betterdiscord/types
```

The package declares related type packages (`@types/react`, `@types/react-dom`,
`@types/react-reconciler`) as dependencies, so they will be installed alongside it.

## Usage

Add the types to your `tsconfig.json` so they are picked up globally:

```jsonc
{
    "compilerOptions": {
        "types": ["@betterdiscord/types"]
    }
}
```

Or reference them directly from a source file:

```ts
/// <reference types="@betterdiscord/types" />
```

Once referenced, `BdApi` and the `BetterDiscord` namespace are available globally with full
type information:

```ts
const { Webpack, Patcher } = new BdApi("MyPlugin");
```

## Versioning

This package is versioned independently of BetterDiscord itself. Type changes follow semver
based on the shape of the API surface, not the BetterDiscord release version.

## License

[Apache-2.0](./LICENSE)

## ESM plugins

The package declares the BetterDiscord modules an ESM plugin can import (`@betterdiscord/patcher`, `@betterdiscord/webpack`, `@betterdiscord/components`, ...), so imports are typed without any extra setup:

```ts
import {after} from "@betterdiscord/patcher";
import {getByKeys} from "@betterdiscord/webpack";
```

These declarations are generated from `src/betterdiscord/api/esm.ts`.


An ESM plugin can use top-level `await`. If the file has no static import, export, or
`import.meta`, set `@type module` in the plugin header to select the ESM loader.
BetterDiscord evaluates the module once per loaded plugin. Disabling and re-enabling
keeps module state and the same `import.meta` object. Updating or replacing the plugin
creates a new instance. Each enable runs the `onStart` hooks before the exported
`start()` function.

The core declarations don't require Node or Electron types. To opt into the
polyfill declarations, reference `@betterdiscord/types/polyfills` separately.
