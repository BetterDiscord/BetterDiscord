type TreeFilter = (o: any) => boolean | any;

interface FindInTreeOptions {
    /** An array of strings to use as keys that are allowed to be walked on. Null value indicates all keys are walkable. */
    walkable?: string[] | null;
    /** Array of strings to use as keys to exclude from the search, most helpful when `walkable = null`. */
    ignore?: string[];
}

/**
* Finds a value, subobject, or array from a tree that matches a specific filter.
* @param tree Tree that should be walked
* @param searchFilter Filter to check against each object and subobject
* @param options Additional options to customize the search
*/
export default function findInTree(tree: any, searchFilter: TreeFilter | string, {walkable = null, ignore = []}: FindInTreeOptions = {}): any | undefined {
    const ignoreSet = ignore.length > 0 ? new Set(ignore) : null;

    const walkChildren = (node: any): any | undefined => {
        if (typeof node !== "object" || node == null) return undefined;

        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i++) {
                const tempReturn = walk(node[i]);
                if (typeof tempReturn !== "undefined") return tempReturn;
            }
            return undefined;
        }

        if (walkable !== null) {
            for (let i = 0; i < walkable.length; i++) {
                const key = walkable[i];
                if (typeof node[key] === "undefined" || (ignoreSet !== null && ignoreSet.has(key))) continue;
                const tempReturn = walk(node[key]);
                if (typeof tempReturn !== "undefined") return tempReturn;
            }
            return undefined;
        }

        for (const key in node) {
            if (!Object.hasOwn(node, key)) continue;
            if (typeof node[key] === "undefined" || (ignoreSet !== null && ignoreSet.has(key))) continue;
            const tempReturn = walk(node[key]);
            if (typeof tempReturn !== "undefined") return tempReturn;
        }

        return undefined;
    };

    const walk = typeof searchFilter === "string"
        ? (node: any): any | undefined => {
            if (node != null && Object.hasOwn(node, searchFilter)) return node[searchFilter];
            return walkChildren(node);
        }
        : (node: any): any | undefined => {
            if (searchFilter(node)) return node;
            return walkChildren(node);
        };

    return walk(tree);
}