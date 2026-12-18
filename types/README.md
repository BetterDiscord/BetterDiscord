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
BetterDiscord compiles the plugin once per file version and evaluates it on
every enable. Module variables, exports, `import.meta`, and its signal belong to
that instance. Top-level `await` runs again before the exported `start()`.

Register cleanup with `import.meta.onStop(callback)` or import `onStop` from
`@betterdiscord/self`. Each callback runs once when the instance stops. The
signal aborts before the exported `stop()` runs. BetterDiscord waits for
`stop()` and the cleanup callbacks before allowing another enable.

The ESM imports `fetch` from `@betterdiscord/net` and `waitForModule` from
`@betterdiscord/webpack` automatically cancel pending work when the plugin stops.
You can still supply a signal to cancel an individual operation earlier.

Browser APIs such as `addEventListener` can use the same signal explicitly.

```js
import {signal} from "@betterdiscord/self";

export function start() {
    document.addEventListener("keydown", handleKeyDown, {signal});
}
```

The core declarations don't require Node or Electron types. To opt into the
polyfill declarations, reference `@betterdiscord/types/polyfills` separately.
