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

  {
    id: "legacySubclassMeter",
    label: "legacySubclassMeter",
    name: "legacySubclassMeter",
    code: "// ES5 inheritance meter: Object.create + Parent.call + scope-safe constructor, arguments and apply\nfunction Meter(unit) {\n  if (!(this instanceof Meter)) return new Meter(unit);\n  this.unit = unit;\n  this.readings = [];\n}\nMeter.prototype.record = function () {\n  var values = Array.prototype.slice.call(arguments);\n  for (var i = 0; i \u003c values.length; i++) {\n    this.readings.push(values[i]);\n  }\n  return this;\n};\nMeter.prototype.total = function () {\n  var sum = 0;\n  for (var i = 0; i \u003c this.readings.length; i++) {\n    sum += this.readings[i];\n  }\n  return sum;\n};\nfunction ScaledMeter(unit, factor) {\n  if (!(this instanceof ScaledMeter)) return new ScaledMeter(unit, factor);\n  Meter.call(this, unit);\n  this.factor = factor;\n}\nScaledMeter.prototype = Object.create(Meter.prototype);\nScaledMeter.prototype.constructor = ScaledMeter;\nScaledMeter.prototype.scaled = function () {\n  return this.total() * this.factor;\n};\nfunction peak() {\n  return Math.max.apply(null, Array.prototype.slice.call(arguments));\n}\nvar meter = new ScaledMeter(\"kWh\", factor);\nmeter.record(a, b, a + b);\npeak(meter.scaled(), meter.total(), a);",
    schema: { factor: "integer", a: "integer", b: "integer" },
    note: "ES5 prototype inheritance (Object.create, Parent.call) and arguments.apply: the idiom lifter rewrites them to a class, rest parameters and spread, and the fuzzer proves exact Object.is parity.",
  },
  {
    id: "legacyPromiseChain",
    label: "legacyPromiseChain",
    name: "legacyPromiseChain",
    code: "// Legacy Promise chain (ES2015 era): load a level, format it, and recover from a range error with .catch\nfunction loadLevel(raw) {\n  return new Promise(function (resolve, reject) {\n    var level = parseInt(raw, 10);\n    if (isNaN(level)) reject(new TypeError(\"Level must be a number: \" + raw));\n    else if (level \u003c 0 || level \u003e 100) reject(new RangeError(\"Level out of range: \" + level));\n    else setTimeout(function () { resolve(level); }, 0);\n  });\n}\n\nfunction legacyPromiseChain(text) {\n  if (typeof text !== \"string\") return Promise.reject(new TypeError(\"Level must be a string\"));\n  return loadLevel(text)\n    .then(function (level) {\n      return { level: level, band: level \u003e= 50 ? \"high\" : \"low\" };\n    })\n    .catch(function (err) {\n      if (err instanceof RangeError) return { level: 100, band: \"clamped\" };\n      throw err;\n    });\n}\n\nmodule.exports = legacyPromiseChain;",
    schema: { text: "string" },
    note: "A .then().catch() Promise chain becomes async/await with try/catch; both the resolved and the rejected settlements are fuzzed. The mutation audit, the Naive AI trap and Performance Parity apply to synchronous specimens only.",
  },

  {
    id: "legacyLeakyMutator",
    label: "legacyLeakyMutator",
    name: "legacyLeakyMutator",
    code: "// ES5 reducer: leaks its accumulator onto the global object and mutates the array it was given\nfunction legacyLeakyMutator(list, factor) {\n  total = 0;\n  if (!Array.isArray(list)) return total;\n  for (var i = 0; i < list.length; i++) {\n    list[i] = list[i] * factor;\n    total = total + list[i];\n  }\n  return total;\n}\n\nmodule.exports = legacyLeakyMutator;",
    schema: { list: "json", factor: "integer" },
    note: "ES5 purity trap: total = 0 leaks onto the global object (a ReferenceError in strict ES2022) and the loop mutates the array it was given. Lazarus declares the variable with let (global-leak-fix) and proves Object.is parity, zero global leaks, untouched prototypes and identical input state. The Naive AI strict-mode rewrite throws.",
  },
  {
    id: "legacyUnsafeMerge",
    label: "legacyUnsafeMerge",
    name: "legacyUnsafeMerge",
    code: "// ES5 deep merge: copies every key of source onto target and recurses into nested objects\nfunction legacyUnsafeMerge(target, source) {\n  if (Array.isArray(target) || Array.isArray(source)) {\n    return source;\n  }\n  for (var key in source) {\n    if (typeof source[key] === \"object\" && source[key] !== null) {\n      if (typeof target[key] !== \"object\" || target[key] === null) {\n        target[key] = {};\n      }\n      legacyUnsafeMerge(target[key], source[key]);\n    } else {\n      target[key] = source[key];\n    }\n  }\n  return target;\n}\n\nmodule.exports = legacyUnsafeMerge;",
    schema: { target: "json", source: "json" },
    note: "ES5 prototype-pollution trap (LAZ009): the key-copy loop writes __proto__ and constructor onto its target, so a JSON.parse payload reaches Object.prototype. Lazarus adds the proto-pollution-guard (skip inherited keys and those three names) and proves Object.is parity.",
  },
  {
    id: "legacyFrankensteinEngine",
    label: "legacyFrankensteinEngine",
    name: "legacyFrankensteinEngine",
    code: "// ES5 pricing ledger: hoisted vars, 32-bit truncation, a leaked accumulator, an unguarded metadata copy\n/**\n * Prices one ledger line and folds a metadata record into the receipt.\n * @param {number} qty units sold (negative for a refund)\n * @param {number} rate unit price in cents\n * @param {string|number} tag customer tag or discount code\n * @param {Object} meta extra metadata copied onto the receipt\n * @returns {number} the receipt total in cents, truncated to 32 bits\n */\nfunction legacyFrankensteinEngine(qty, rate, tag, meta) {\n  ledgerTotal = 0;\n  var bonus = 0;\n  if (typeof tag === \"string\") {\n    try {\n      bonus = JSON.parse(tag) | 0;\n    } catch (e) {\n      bonus = tag.length;\n    }\n  } else if (typeof tag === \"number\") {\n    bonus = tag > 0 ? 3 : 4;\n  } else {\n    bonus = 5;\n  }\n  var copy = {};\n  var keys = 0;\n  if (typeof meta === \"object\" && meta !== null) {\n    for (var key in meta) {\n      copy[key] = meta[key];\n      keys = keys + 1;\n    }\n  }\n  var step = 0;\n  for (var i = 0; i < 3; i++) {\n    step = (qty * rate + bonus * (i + keys)) | 0;\n    ledgerTotal = (ledgerTotal + step) | 0;\n  }\n  var tier;\n  switch (step % 3) {\n    case 0:\n      tier = 1;\n      break;\n    case 1:\n      tier = 2;\n      break;\n    default:\n      tier = 3;\n  }\n  var total = (ledgerTotal * tier + keys + i) | 0;\n  return qty < 0 ? 0 - total : total;\n}\n\nmodule.exports = legacyFrankensteinEngine;",
    schema: { qty: "integer", rate: "integer", tag: "json", meta: "json" },
    note: "V21 Frankenstein Boss Fight: one pricing ledger with every single-file pillar at once. The | 0 truncation rule is rolled back (the 32-bit wrap-around is real), the leaked accumulator (LAZ008) gets a let declaration, the unguarded for..in metadata copy (LAZ009) gets the proto-pollution-guard, and the JSDoc tags and typeof guards feed the Type Alchemist V2. Expect Branches Proven and Types Inferred badges.",
  },
  {
    id: "legacyBufferPacket",
    label: "legacyBufferPacket",
    name: "legacyBufferPacket",
    code: "// ES5 binary packet encoder (Node.js 0.10 era): [type][length hi][length lo][payload...][checksum]\n/**\n * Encodes one message as a hex packet followed by its 32-bit checksum.\n * @param {number} type message type (only the low byte is sent)\n * @param {string} text payload, sent as UTF-8\n * @param {number} seed checksum seed\n * @returns {string} the packet as hex, a colon and the unsigned 32-bit checksum\n */\nfunction legacyBufferPacket(type, text, seed) {\n  var payload = new Buffer(text, \"utf8\");\n  var packet = new Buffer(payload.length + 4);\n  var sum = seed | 0;\n  packet[0] = type & 0xff;\n  packet[1] = (payload.length >> 8) & 0xff;\n  packet[2] = payload.length & 0xff;\n  for (var i = 0; i < payload.length; i++) {\n    packet[3 + i] = payload[i];\n    sum = ((sum << 5) - sum + payload[i]) | 0;\n  }\n  packet[packet.length - 1] = (sum + text.length) & 0xff;\n  return packet.toString(\"hex\") + \":\" + (sum >>> 0);\n}\n\nmodule.exports = legacyBufferPacket;",
    schema: { type: "integer", text: "string", seed: "integer" },
    note: "V22 Buffer CVE Exorcist (LAZ011): new Buffer(size) hands out uninitialized memory and new Buffer(text) guesses its argument type (DEP0005). Lazarus rewrites them to Buffer.alloc and Buffer.from and proves Object.is parity of the hex packet and its 32-bit checksum. Crew Memory blocks the legacy code at the PreToolUse hook.",
  },
  {
    id: "legacyRedosValidator",
    label: "legacyRedosValidator",
    name: "legacyRedosValidator",
    code: "// ES5 token and tag validator (CMS plugin era): slug tokens and comma-separated tags, checked with the house regex\n/**\n * Checks a token and a comma-separated tag list against the house slug format.\n * @param {string} token slug such as \"release2024\" (letters and digits, at most 32 characters)\n * @param {string} tags comma-separated tags such as \"alpha, beta\"\n * @returns {string} \"valid\" or \"invalid\" for the token, the number of valid tags, and those tags lower-cased and joined by a pipe\n */\nfunction legacyRedosValidator(token, tags) {\n  var TOKEN_RE = /^([a-z0-9]+)+$/i;\n  var label = \"invalid\";\n  var kept = [];\n  var parts = String(tags).split(\",\");\n  for (var i = 0; i < parts.length; i++) {\n    var tag = parts[i].trim();\n    if (tag.length > 0 && tag.length <= 32 && TOKEN_RE.test(tag)) {\n      kept.push(tag.toLowerCase());\n    }\n  }\n  if (token.length <= 32 && TOKEN_RE.test(token)) {\n    label = \"valid\";\n  }\n  return label + \":\" + kept.length + \":\" + kept.join(\"|\");\n}\n\nmodule.exports = legacyRedosValidator;",
    schema: { token: "string", tags: "string" },
    note: "V24 ReDoS CVE Exorcist (LAZ013, RegexDenialOfService, CWE-1333): the house regex /^([a-z0-9]+)+$/i nests one quantifier inside another, so a failing 30-character token needs billions of backtracking steps. The PreToolUse hook blocks the legacy code with exit 2. Lazarus rewrites it to the linear /^([a-z0-9]+)$/i, proves Object.is parity and shows the fixed regex answering in under 5 ms; the hook then exits 0.",
  },
];
