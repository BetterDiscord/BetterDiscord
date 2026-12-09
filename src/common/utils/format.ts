/**
 * Format strings with placeholders (`{{placeholder}}`) into full strings.
 * Quick example: `PluginUtilities.formatString("Hello, {{user}}", {user: "Zerebos"})`
 * would return "Hello, Zerebos".
 * @param string String to format
 * @param values Object literal of placeholders to replacements
 * @returns The formatted string
 */
export default function formatString(string: string, values: Record<string, string | object | number | (() => string) | undefined | null>) {
    for (const val in values) {
        let replacement = values[val];
        if (typeof replacement === "function") replacement = replacement();
        if (replacement === undefined) continue;
        if (replacement === null) replacement = "null";
        if (Array.isArray(replacement)) replacement = JSON.stringify(replacement);
        if (typeof (replacement) === "object" && replacement !== null) replacement = replacement.toString();
        const text = replacement?.toString() ?? "null";
        // Escape the key for the regex, and use a replacer function so `$&`, `$1`, `$$` etc. in the value stay literal
        string = string.replace(new RegExp(`{{${val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}}}`, "g"), () => text);
    }
    return string;
}