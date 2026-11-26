import type { Specimen } from "./lazarus-client.js";

/** Built-in specimens, identical to the Lazarus Studio presets of the same name. */
export const SPECIMENS: ReadonlyArray<Specimen & { readonly id: string; readonly label: string; readonly note: string }> = [
  {
    id: "stringHash32",
    label: "stringHash32",
    name: "stringHash32",
    code: "var h = 0; for (var i = 0; i < text.length; i++) { h = (h * 31 + text.charCodeAt(i)) | 0; } h;",
    note: "32-bit string hash: the | 0 truncation rule must be rolled back because the loop depends on int32 wrap-around.",
  },
  {
    id: "legacy-int-halve",
    label: "legacy-int-halve",
    name: "legacy-int-halve",
    code: "var half = (n / 2) | 0; half;",
    note: "ES5 integer halving: (n / 2) | 0 truncates toward zero and maps -0 to 0.",
  },
];
