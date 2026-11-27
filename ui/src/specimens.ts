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
  {
    id: "legacyReadConfigCb",
    label: "legacyReadConfigCb",
    name: "legacyReadConfigCb",
    code: 'function parsePort(raw, cb) {\n  var text = String(raw).trim();\n  if (text.indexOf("port=") === 0) text = text.slice(5);\n  var port = parseInt(text, 10);\n  if (isNaN(port)) return cb(new TypeError("Port must be a number: " + JSON.stringify(raw)));\n  if (port < 1 || port > 65535) return cb(new RangeError("Port out of range: " + port));\n  cb(null, port);\n}\n\nfunction legacyReadConfigCb(text, cb) {\n  if (typeof text !== "string") return cb(new TypeError("Config must be a string"));\n  parsePort(text, function (err, port) {\n    if (err) return cb(err);\n    var config = { port: port, secure: port === 443 || port === 8443, source: "legacy-ini" };\n    setTimeout(function () {\n      cb(null, config);\n    }, 0);\n  });\n}\n\nmodule.exports = legacyReadConfigCb;',
    schema: { text: "string" },
    note: "Node.js error-first callback (cb(err, config)) becomes async/await; both the resolved and the rejected settlements are fuzzed. The mutation audit and the Naive AI trap apply to synchronous specimens only.",
  },
];
