# KeyLines Bundle Analysis Report

**File:** `Keylines/js/keylines.js`
**Size:** 742,202 bytes (~725 KB)
**Lines:** 25 (minified UMD bundle)
**Format:** UMD module (`module.exports` / AMD `define` / global `KeyLines`)
**Mode:** `"use strict"`

> Note: This is a production-minified bundle. All identifiers are mangled (single/double letters).
> Counts below are token-based approximations from regex scans, not a full AST parse.

## Declarations

| Construct | Count |
|-----------|-------|
| `const`   | 3,187 |
| `let`     | 1,577 |
| `var`     | 137   |
| **Total variable declarations** | **4,901** |

## Functions

| Construct | Count |
|-----------|-------|
| `function` keyword | 2,915 |
| Arrow functions (`=>`) | 1,340 |
| **Total function-like** | **~4,255** |
| `class` declarations | 42 |

## Control Flow & Statements

| Construct | Count |
|-----------|-------|
| `if`      | 2,326 |
| `for`     | 651   |
| `switch`  | 37    |
| `return`  | 2,587 |
| `throw`   | 126   |
| `new` (instantiations) | 412 |
| `await`   | 0     |

## Summary

- The bundle is a large, minified, single-module UMD build with roughly **4,900 variable
  declarations**, **~4,255 function-like definitions**, and **42 classes**.
- No `await` usage (async likely handled via Promises/callbacks or the code is transpiled).
- Heavy use of `const` over `let`, and minimal legacy `var` (mostly from transpiled helpers).
