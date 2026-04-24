//External dependencies
const fs = require("fs/promises");
const { diffLines } = require("diff");
const parser = require("@solidity-parser/parser");
const Keccak = require("keccak");

//Catana internal modules
const config = require('../../utils/config');


/**
 * @fileoverview - core/uscAnalysis/uscDiff
 *
 * Builds the diff between the deployed and upgraded contract using the standard diffLines
 */


/* ============================
 * Test
 * ============================ */


async function uscDiffWithCode() {
  const astDiff = await computeAstDiff();
  console.log("Contract AST Diff:", astDiff);

  const summaryDiff = summarizeAstDiff(astDiff, {});
  console.log("\nContract Summary Diff:", summaryDiff);
}


/* ============================
 * Public entry points
 * ============================ */

/**
 * Diff function-level definitions AND state variables between two Solidity contracts.
 */
async function computeAstDiff() {
  const deployedLogicPath = config.getDeployedCoreLogicPathInTestEnv();
  const upgradedLogicPath = config.getUpgradedCoreLogicPathInTestEnv();

  const [srcA, srcB] = await Promise.all([
    fs.readFile(deployedLogicPath, "utf8"),
    fs.readFile(upgradedLogicPath, "utf8"),
  ]);

  const astA = parseSolidity(srcA, deployedLogicPath);
  const astB = parseSolidity(srcB, upgradedLogicPath);

  // ===== Functions =====
  const funcMapA = extractFunctionMap(astA, srcA);
  const funcMapB = extractFunctionMap(astB, srcB);

  const funcKeysA = new Set(Object.keys(funcMapA));
  const funcKeysB = new Set(Object.keys(funcMapB));

  const funcOnlyInA = [...funcKeysA].filter((k) => !funcKeysB.has(k)).sort();
  const funcOnlyInB = [...funcKeysB].filter((k) => !funcKeysA.has(k)).sort();
  const funcInBoth = [...funcKeysA].filter((k) => funcKeysB.has(k)).sort();

  const funcChanged = [];
  for (const sig of funcInBoth) {
    const left = funcMapA[sig];
    const right = funcMapB[sig];

    const headerChanged = left.headerHash !== right.headerHash;
    const bodyChanged = left.bodyAstHash !== right.bodyAstHash;

    if (headerChanged || bodyChanged) {
      const bodyDiff = bodyChanged
        ? makeUnifiedDiff(left.bodyText || "", right.bodyText || "")
        : ""; // header-only change (e.g., visibility), no body diff

      funcChanged.push({
        contractName: left.contractName || right.contractName,
        functionName: left.functionName || right.functionName,
        signature: sig,
        left: {
          prettySignature: left.prettySignature,
          selector: left.selector,
          headerHash: left.headerHash,
          bodyHash: left.bodyAstHash,
        },
        right: {
          prettySignature: right.prettySignature,
          selector: right.selector,
          headerHash: right.headerHash,
          bodyHash: right.bodyAstHash,
        },
        bodyDiff,
      });
    }
  }

  // ===== Modifiers (definitions) =====
  const modMapA = extractModifierMap(astA, srcA);
  const modMapB = extractModifierMap(astB, srcB);

  const modKeysA = new Set(Object.keys(modMapA));
  const modKeysB = new Set(Object.keys(modMapB));

  const modOnlyInA = [...modKeysA].filter((k) => !modKeysB.has(k)).sort();
  const modOnlyInB = [...modKeysB].filter((k) => !modKeysA.has(k)).sort();
  const modInBoth = [...modKeysA].filter((k) => modKeysB.has(k)).sort();

  const modChanged = [];
  for (const sig of modInBoth) {
    const left = modMapA[sig];
    const right = modMapB[sig];

    const headerChanged = left.headerHash !== right.headerHash; // signature/params
    const bodyChanged = left.bodyAstHash !== right.bodyAstHash; // body statements

    if (headerChanged || bodyChanged) {
      const bodyDiff = bodyChanged
        ? makeUnifiedDiff(left.bodyText || "", right.bodyText || "")
        : "";

      modChanged.push({
        modifierName: left.modifierName || right.modifierName,
        functionName: left.functionName || right.functionName,
        signature: sig,
        left: {
          prettySignature: left.prettySignature,
          headerHash: left.headerHash,
          bodyHash: left.bodyAstHash,
        },
        right: {
          prettySignature: right.prettySignature,
          headerHash: right.headerHash,
          bodyHash: right.bodyAstHash,
        },
        bodyDiff,
      });
    }
  }

  // ===== State Variables =====
  const varMapA = extractStateVarMap(astA, srcA);
  const varMapB = extractStateVarMap(astB, srcB);

  const varKeysA = new Set(Object.keys(varMapA));
  const varKeysB = new Set(Object.keys(varMapB));

  const varOnlyInA = [...varKeysA].filter((k) => !varKeysB.has(k)).sort();
  const varOnlyInB = [...varKeysB].filter((k) => !varKeysA.has(k)).sort();
  const varInBoth = [...varKeysA].filter((k) => varKeysB.has(k)).sort();

  const varChanged = [];
  for (const key of varInBoth) {
    const left = varMapA[key];
    const right = varMapB[key];

    const headerChanged = left.headerHash !== right.headerHash;   // name/type/visibility/flags
    const initChanged = left.initAstHash !== right.initAstHash; // initializer expression

    if (headerChanged || initChanged) {
      const initDiff = initChanged
        ? makeUnifiedDiff(left.initializerText || "", right.initializerText || "")
        : "";

      varChanged.push({
        varKey: key, // canonical "name:type"
        left: {
          name: left.name,
          type: left.type,
          headerHash: left.headerHash,
          initHash: left.initAstHash,
        },
        right: {
          name: right.name,
          type: right.type,
          headerHash: right.headerHash,
          initHash: right.initAstHash,
        },
        initDiff,
      });
    }
  }

  return {
    functions: { onlyInA: funcOnlyInA, onlyInB: funcOnlyInB, changed: funcChanged },
    modifiers: { onlyInA: modOnlyInA, onlyInB: modOnlyInB, changed: modChanged },
    stateVars: { onlyInA: varOnlyInA, onlyInB: varOnlyInB, changed: varChanged }
  };
}


/**
 * Turn the AST diff into a compact natural-language summary.
 * Supports both functions and state variables.
 *
 * @param {{
 *   functions?: { onlyInA:string[], onlyInB:string[], changed:Array<{signature:string, bodyDiff:string}> },
 *   stateVars?: { onlyInA:string[], onlyInB:string[], changed:Array<{varKey:string, initDiff:string}> }
 * }} diff
 * @param {{ includeCodeDiffs?: boolean, maxFunctions?: number, maxStateVars?: number }} [opts]
 */
function summarizeAstDiff(diff, opts = {}) {
  const {
    includeCodeDiffs = true,
    maxFunctions = Infinity,
    maxStateVars = Infinity,
  } = opts;

  let out = "";

  // ===== Functions =====
  if (diff.functions) {
    const fRemoved = diff.functions.onlyInA || [];
    const fAdded = diff.functions.onlyInB || [];
    const fChanged = (diff.functions.changed || []).map((c) => c.signature);

    out += `Functions: ${fRemoved.length} removed, ${fAdded.length} added (${fAdded.join(", ") || "—"}), ${fChanged.length} changed (${fChanged.join(", ") || "—"}).\n`;

    if (fAdded.length) {
      out += `## Added Functions\n`;
      for (const sig of fAdded.slice(0, maxFunctions)) {
        out += `Added ${sig}:\n`;
        if (includeCodeDiffs) {
          out += fencedDiff(makeUnifiedDiff("", `// ${sig} — new function`));
        } else {
          out += `\n`;
        }
      }
    }

    if (fRemoved.length) {
      out += `## Removed Functions\n`;
      for (const sig of fRemoved.slice(0, maxFunctions)) {
        out += `Removed ${sig}:\n`;
        if (includeCodeDiffs) {
          out += fencedDiff(makeUnifiedDiff(`// ${sig} — old function`, ""));
        } else {
          out += `\n`;
        }
      }
    }

    if ((diff.functions.changed || []).length) {
      out += `## Changed Functions\n`;
      for (const c of diff.functions.changed.slice(0, maxFunctions)) {
        out += `Changed ${c.signature}:\n`;
        if (includeCodeDiffs && c.bodyDiff && c.bodyDiff.trim()) {
          out += fencedDiff(c.bodyDiff);
        } else {
          out += `\n`;
        }
      }
    }
  }

  // Spacer between sections
  if (diff.functions && diff.stateVars) out += `\n`;

  // ===== Modifiers (definitions) =====
  if (diff.modifiers) {
    const mRemoved = diff.modifiers.onlyInA || [];
    const mAdded = diff.modifiers.onlyInB || [];
    const mChanged = (diff.modifiers.changed || []).map((c) => c.signature);

    out += `Modifiers: ${mRemoved.length} removed, ${mAdded.length} added (${mAdded.join(", ") || "—"}), ${mChanged.length} changed (${mChanged.join(", ") || "—"}).\n`;

    if (mAdded.length) {
      out += `## Added Modifiers\n`;
      for (const sig of mAdded) {
        out += `Added ${sig}:\n`;
        out += includeCodeDiffs ? fencedDiff(makeUnifiedDiff("", `// ${sig} — new modifier`)) : `\n`;
      }
    }
    if (mRemoved.length) {
      out += `## Removed Modifiers\n`;
      for (const sig of mRemoved) {
        out += `Removed ${sig}:\n`;
        out += includeCodeDiffs ? fencedDiff(makeUnifiedDiff(`// ${sig} — old modifier`, "")) : `\n`;
      }
    }
    if ((diff.modifiers.changed || []).length) {
      out += `## Changed Modifiers\n`;
      for (const c of diff.modifiers.changed) {
        out += `Changed ${c.signature}:\n`;
        if (includeCodeDiffs && c.bodyDiff && c.bodyDiff.trim()) {
          out += fencedDiff(c.bodyDiff);
        } else {
          out += `\n`;
        }
      }
    }
    if (diff.stateVars) out += `\n`;
  }

  // ===== State Variables =====
  if (diff.stateVars) {
    const vRemoved = diff.stateVars.onlyInA || [];
    const vAdded = diff.stateVars.onlyInB || [];
    const vChanged = (diff.stateVars.changed || []).map((c) => c.varKey);

    out += `State Variables: ${vRemoved.length} removed, ${vAdded.length} added (${vAdded.join(", ") || "—"}), ${vChanged.length} changed (${vChanged.join(", ") || "—"}).\n`;

    if (vAdded.length) {
      out += `## Added State Variables\n`;
      for (const key of vAdded.slice(0, maxStateVars)) {
        out += `Added ${key}:\n`;
        if (includeCodeDiffs) out += fencedDiff(makeUnifiedDiff("", `// ${key} — new state var`));
        else out += `\n`;
      }
    }

    if (vRemoved.length) {
      out += `## Removed State Variables\n`;
      for (const key of vRemoved.slice(0, maxStateVars)) {
        out += `Removed ${key}:\n`;
        if (includeCodeDiffs) out += fencedDiff(makeUnifiedDiff(`// ${key} — old state var`, ""));
        else out += `\n`;
      }
    }

    if ((diff.stateVars.changed || []).length) {
      out += `## Changed State Variables\n`;
      for (const c of diff.stateVars.changed.slice(0, maxStateVars)) {
        out += `Changed ${c.varKey}:\n`;
        if (includeCodeDiffs && c.initDiff && c.initDiff.trim()) {
          // Only the initializer changed (or also header). We show initializer diff as code.
          out += fencedDiff(c.initDiff);
        } else {
          out += `\n`;
        }
      }
    }
  }

  return out.trim();
}

/**
 * Given an AST Diff, returns a structured list of all changed functions for further analyses.
 * @param {Object} astDiff 
 * @returns a list of changed functions with their details
 */
function getChangedFunctions(astDiff) {
  const results = [];

  // Functions
  for (const f of astDiff.functions?.changed || []) {
    results.push({
      type: "function",
      contractName: f.contractName,
      name: f.functionName,
      signature: f.signature,
    });
  }

  return results;
}

/* ============================
 * AST Parsing and Analysis Helpers
 * ============================ */

/**
 * Parse a Solidity source file into an Abstract Syntax Tree (AST).
 * Wraps the Solidity parser with tolerant mode and location/range tracking enabled.
 *
 * @param {string} source - The full Solidity source code as a UTF-8 string.
 * @param {string} filePath - Absolute or relative path of the Solidity file (used for error reporting).
 * @returns {import("@solidity-parser/parser").ASTNode} The parsed Solidity AST.
 * @throws {Error} If the parser fails to parse the Solidity source.
 */
function parseSolidity(source, filePath) {
  try {
    return parser.parse(source, { tolerant: true, loc: true, range: true });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    throw new Error(`Failed to parse ${filePath}: ${msg}`);
  }
}

/**
 * Build a mapping of function definitions from a Solidity AST.
 * Each function is keyed by its canonical signature, e.g. `transfer(address,uint256)`.
 * Extracts detailed information such as pretty signature, selector, header hash,
 * body hash (normalized AST-based), and raw body source.
 *
 * @param {import("@solidity-parser/parser").ASTNode} ast - Parsed Solidity AST.
 * @param {string} source - Original Solidity source code (used to extract body slices).
 * @returns {Record<string, {
 *   prettySignature: string,
 *   selector: string|null,
 *   headerHash: string,
 *   bodyAstHash: string|null,
 *   bodyText: string|null
 * }>} A map of function signatures to their extracted metadata.
 */
function extractFunctionMap(ast, source) {
  const map = {};
  let currentContract = null;

  parser.visit(ast, {
    ContractDefinition: (node) => {
      currentContract = node.name;
    },

    'ContractDefinition:exit': () => {
      currentContract = null;
    },

    FunctionDefinition: (node) => {
      const signature = buildSignature(node);
      if (!signature) return;

      const info = getFunctionInfo(node, source);
      info.contractName = currentContract; // ✅ attach contract

      map[signature] = info;
    },
  });

  return map;
}

/**
 * Build a mapping of state variables from a Solidity AST.
 * Key: canonical "name:type" to disambiguate same-name different-type edits.
 */
function extractStateVarMap(ast, source) {
  const map = {};
  let currentContract = null;

  parser.visit(ast, {
    ContractDefinition: (node) => {
      currentContract = node.name;
    },

    'ContractDefinition:exit': () => {
      currentContract = null;
    },

    StateVariableDeclaration: (node) => {
      const decls = node.variables || [];

      for (const v of decls) {
        const info = getStateVarInfo(v, node, source);
        if (!info || !info.name) continue;

        info.contractName = currentContract; // ✅ add contract context

        const key = `${info.name}:${info.type}`;
        map[key] = info;
      }
    },
  });

  return map;
}
/**
 * Construct a canonical Solidity function signature string in the form `name(type1,type2,...)`.
 * Includes synthetic identifiers (`constructor`, `fallback`, `receive`) for special functions
 * to ensure uniqueness and avoid signature collisions.
 *
 * @param {import("@solidity-parser/parser").FunctionDefinition} node - A FunctionDefinition AST node.
 * @returns {string|null} The canonical function signature, or `null` if invalid or anonymous.
 */
function buildSignature(node) {
  const kind = node.kind || "function";
  let name = node.name || "";
  if (kind === "constructor") name = "constructor";
  if (kind === "fallback") name = "fallback";
  if (kind === "receive") name = "receive";
  if (name === "" && kind === "function") return null;

  const types = (node.parameters?.parameters || []).map((p) => canonicalType(p.typeName));
  return `${name}(${types.join(",")})`;
}

/**
 * Construct the node name in the form `name`.
 * Includes synthetic identifiers (`constructor`, `fallback`, `receive`) for special functions
 * to ensure uniqueness and avoid signature collisions.
 *
 * @param {import("@solidity-parser/parser").FunctionDefinition} node - A FunctionDefinition AST node.
 * @returns {string|null} The canonical function signature, or `null` if invalid or anonymous.
 */
function buildNodeName(node) {
  const kind = node.kind || "function";
  let name = node.name || "";
  if (kind === "constructor") name = "constructor";
  if (kind === "fallback") name = "fallback";
  if (kind === "receive") name = "receive";
  if (name === "" && kind === "function") return null;
  return name;
}

/**
 * Extract all relevant metadata for a Solidity function, including:
 *  - Human-readable signature (with modifiers and returns)
 *  - 4-byte selector (where applicable)
 *  - Canonical header hash (stable and whitespace-insensitive)
 *  - Normalized AST hash for the function body (whitespace/comment-insensitive)
 *  - Raw function body source text (for human-readable diffs)
 *
 * @param {import("@solidity-parser/parser").FunctionDefinition} node - The function AST node to analyze.
 * @param {string} source - Full Solidity source code for body extraction.
 * @returns {{
 *   prettySignature: string,
 *   selector: string|null,
 *   headerHash: string,
 *   bodyAstHash: string|null,
 *   bodyText: string|null
 * }} Object containing computed metadata for the function.
 */
function getFunctionInfo(node, source) {
  const signature = buildSignature(node);
  const functionName = buildNodeName(node);

  // Pretty signature (for display)
  const visibility = canonicalVisibility(node.visibility);
  const mutability = canonicalMutability(node.stateMutability);
  const modifiers = (node.modifiers || [])
    .map((m) => (m?.modifierName?.name ? m.modifierName.name : ""))
    .filter(Boolean);
  const returnsArr = node.returnParameters?.parameters || [];
  const returnsStr = returnsArr.length
    ? ` returns (${returnsArr.map((p) => canonicalType(p.typeName)).join(", ")})`
    : "";

  const prettySignature = [signature, visibility, mutability, ...modifiers]
    .filter(Boolean)
    .join(" ") + returnsStr;

  const selector = selectorFromCanonicalSig(signature, node.kind);

  // Canonical header string strictly for hashing (stable spaces/order)
  const headerCanonical = [
    signature,
    visibility,
    mutability,
    modifiers.join("::"), // modifiers order preserved but spacing normalized
    returnsArr.length ? `returns(${returnsArr.map((p) => canonicalType(p.typeName)).join(",")})` : "",
  ]
    .filter(Boolean)
    .join("|");

  const headerHash = shortKeccak(headerCanonical);

  // Body: hash pruned AST to ignore whitespace/comments/locations
  const bodyText = extractBodyText(node, source);
  const bodyAstHash = node.body ? shortKeccak(stableStringify(pruneAst(node.body))) : null;

  return {
    functionName,
    prettySignature,
    selector,
    headerHash,
    bodyAstHash,
    bodyText,
  };
}



/**
 * Extract state variable metadata, including a stable hash of the initializer (if present).
 *
 * @param {import("@solidity-parser/parser").VariableDeclaration} varNode
 * @param {import("@solidity-parser/parser").StateVariableDeclaration} parentDecl
 * @param {string} source
 */
function getStateVarInfo(varNode, parentDecl, source) {
  // Name + canonical type
  const name = varNode.name || "";
  const type = canonicalType(varNode.typeName);

  // Flags & visibility (constant, immutable, public/private/etc.)
  const visibility = canonicalVisibility(varNode.visibility || parentDecl?.visibility || "");
  const isConst = !!varNode.isDeclaredConst || !!parentDecl?.isDeclaredConst;
  const isImmutable = !!varNode.isImmutable || !!parentDecl?.isImmutable;

  // Some versions attach the initializer as varNode.initialValue, others on parentDecl.initialValue.
  // Prefer the variable’s own initializer; fall back to the parent (single-var decls).
  const initNode = (typeof varNode.value !== "undefined") ? varNode.value
    : (typeof varNode.initialValue !== "undefined") ? varNode.initialValue
      : parentDecl?.initialValue;

  const initializerText = extractInitializerText(varNode, parentDecl, source);
  const initAstHash = initNode
    ? shortKeccak(stableStringify(pruneAst(initNode)))
    : null;

  // Header hash captures declaration metadata (not the initializer).
  const headerCanonical = [
    `${name}:${type}`,
    visibility,
    isConst ? "const" : "",
    isImmutable ? "immutable" : "",
  ].filter(Boolean).join("|");

  const headerHash = shortKeccak(headerCanonical);

  return {
    name,
    type,
    visibility,
    isConst,
    isImmutable,
    headerHash,
    initAstHash,
    initializerText,
  };
}


/**
 * Return the canonical Solidity type string for a given type AST node.
 * Normalizes aliases (e.g. `uint` → `uint256`) and recursively resolves arrays/mappings.
 * 
 * @param {import("@solidity-parser/parser").TypeName} typeNode - Solidity type AST node.
 * @returns {string} Canonical type representation.
 */
function canonicalType(typeNode) {
  if (!typeNode) return "";
  switch (typeNode.type) {
    case "ElementaryTypeName": {
      // Normalize common aliases (Solidity canonical form uses uint256, int256, etc.)
      if (typeNode.name === "uint") return "uint256";
      if (typeNode.name === "int") return "int256";
      return typeNode.name;
    }
    case "UserDefinedTypeName":
      return typeNode.namePath;
    case "ArrayTypeName": {
      const base = canonicalType(typeNode.baseTypeName);
      const len = typeNode.length ? (typeNode.length.number || typeNode.length.value || "") : "";
      return `${base}[${len}]`;
    }
    case "Mapping": {
      const k = canonicalType(typeNode.keyType);
      const v = canonicalType(typeNode.valueType);
      return `mapping(${k}=>${v})`;
    }
    case "FunctionTypeName": {
      const params = (typeNode.parameterTypes?.parameters || [])
        .map((p) => canonicalType(p.typeName))
        .join(",");
      const rets = (typeNode.returnTypes?.parameters || [])
        .map((p) => canonicalType(p.typeName))
        .join(",");
      return `function(${params})${rets ? ` returns (${rets})` : ""}`;
    }
    default:
      return typeNode.name || typeNode.type || "";
  }
}

/**
 * Normalize a visibility specifier (e.g., "public", "private").
 * Keeps empty string when not explicitly set.
 * 
 * @param {string} v - Visibility specifier from AST.
 * @returns {string} Normalized visibility.
 */
function canonicalVisibility(v) {
  return v || ""; // keep empty if unspecified
}

/**
 * Normalize a state mutability specifier (e.g., "view", "payable").
 * Treats "nonpayable" and empty values as equivalent.
 * 
 * @param {string} m - Mutability specifier from AST.
 * @returns {string} Normalized mutability.
 */
function canonicalMutability(m) {
  if (!m || m === "nonpayable") return "";
  return m;
}

/* ============================
 * Hashing and Diff Helpers
* ============================ */

/**
 * Compute a short (8-character) Keccak-256 hash for a given string.
 * Used to compare normalized headers and function bodies efficiently.
 *
 * @param {string} str - Input string to hash.
 * @returns {string} The first 8 hex characters of the Keccak-256 digest (no "0x" prefix).
 */
function shortKeccak(str) {
  return Keccak("keccak256").update(Buffer.from(String(str))).digest("hex").slice(0, 8);
}

/**
 * Compute the 4-byte Solidity function selector for a canonical signature.
 * Returns `null` for constructors, fallback, or receive functions.
 *
 * @param {string} sig - Canonical function signature (e.g. "transfer(address,uint256)").
 * @param {string} kind - Function kind ("function", "constructor", "fallback", "receive").
 * @returns {string|null} Hex string of the selector (e.g. "0xa9059cbb"), or `null` if not applicable.
 */
function selectorFromCanonicalSig(sig, kind) {
  if (kind === "constructor" || kind === "fallback" || kind === "receive") return null;
  return "0x" + Keccak("keccak256").update(Buffer.from(sig)).digest("hex").slice(0, 8);
}

/**
 * Extract the raw Solidity source text corresponding to a function body.
 * Uses the `range` property of the AST node to slice directly from the original source.
 *
 * @param {import("@solidity-parser/parser").FunctionDefinition} node - Function AST node containing a body.
 * @param {string} source - Original Solidity source code.
 * @returns {string|null} The function body text (including braces), or `null` if no body is defined.
 */
function extractBodyText(node, source) {
  if (!node.body || !node.body.range) return null;
  const [start, end] = node.body.range;
  return source.slice(start, end);
}

/**
 * Extract a readable initializer text for a state variable, if we can.
 * Strategy:
 *  - If the VariableDeclaration node has a `range`, slice just that.
 *  - Else if the parent StateVariableDeclaration has a `range`, slice that and heuristically trim to the initializer.
 *  - Else, fall back to empty string.
 */
function extractInitializerText(varNode, parentDecl, source) {
  // Try to slice the individual variable declaration
  if (varNode.range) {
    const [s, e] = varNode.range;
    const declText = source.slice(s, e);
    const parts = declText.split("=");
    if (parts.length > 1) return parts.slice(1).join("=").trim();
    return ""; // declared without initializer
  }

  // Fallback: slice the entire state var declaration statement
  if (parentDecl && parentDecl.range) {
    const [s, e] = parentDecl.range;
    const stmt = source.slice(s, e);
    // Heuristically find the initializer for this var name
    // Example: "uint256 a = 1, b = 2;" — we try to locate "name =" segment
    const name = varNode.name || "";
    const regex = new RegExp(`\\b${escapeRegExp(name)}\\b\\s*=\\s*([^,;]+)`, "m");
    const m = stmt.match(regex);
    if (m) return m[1].trim();
  }

  return "";
}


/**
 * Generate a simple unified diff between two strings using line-based comparison.
 * Adds "+" / "-" / " " prefixes to indicate added, removed, or unchanged lines.
 *
 * @param {string} oldStr - Original text.
 * @param {string} newStr - Updated text.
 * @returns {string} Unified diff output as plain text.
 */
function makeUnifiedDiff(oldStr, newStr) {
  const parts = diffLines(oldStr, newStr);
  const lines = [];
  for (const part of parts) {
    const prefix = part.added ? "+" : part.removed ? "-" : " ";
    const chunk = part.value.replace(/\r/g, "");
    const split = chunk.split("\n");
    // Preserve trailing newline behavior without adding an extra blank line
    const limit = chunk.endsWith("\n") ? split.length - 1 : split.length;
    for (let i = 0; i < limit; i++) lines.push(prefix + split[i]);
  }
  return lines.join("\n");
}

/**
 * Wrap a diff string in Markdown fenced code block syntax for readability.
 *
 * @param {string} txt - Diff text to wrap.
 * @returns {string} Markdown-formatted fenced diff block.
 */
function fencedDiff(txt) {
  return "```diff\n" + txt + "\n```\n";
}

/* ---------------- AST pruning for stable body hashing ---------------- */

/**
 * Deep-clone and sanitize a Solidity AST node by removing
 * non-semantic metadata fields (e.g., `loc`, `range`, `documentation`).
 * Produces a stable representation suitable for consistent hashing.
 *
 * @param {import("@solidity-parser/parser").ASTNode} node - AST subtree (e.g., a function body).
 * @returns {Object} A cloned AST with non-semantic properties removed.
 */
function pruneAst(node) {
  // Deep clone + remove non-semantic fields
  return stripMeta(deepClone(node));
}

/**
 * Recursively deep-clone a plain JavaScript object or array.
 *
 * @param {any} obj - Object or value to clone.
 * @returns {any} A deep copy of the input value.
 */
function deepClone(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(deepClone);
  const out = {};
  for (const k of Object.keys(obj)) out[k] = deepClone(obj[k]);
  return out;
}

/**
 * Remove Solidity parser metadata fields from an AST node.
 * This strips properties like `loc`, `range`, `src`, and comments
 * to ensure hash stability across formatting and comments.
 *
 * @param {any} obj - AST object or array to sanitize.
 * @returns {any} A new object with non-semantic fields removed.
 */
function stripMeta(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  const drop = new Set([
    "loc",
    "range",
    "start",
    "end",
    "src",
    "absolutePath",
    "id",
    "documentation", // comments/docs shouldn’t change semantics
    "nameLocation",
  ]);
  if (Array.isArray(obj)) return obj.map(stripMeta);
  const out = {};
  for (const k of Object.keys(obj)) {
    if (drop.has(k)) continue;
    out[k] = stripMeta(obj[k]);
  }
  return out;
}

// Stable stringify (sorted keys) so the same AST produces consistent strings
function stableStringify(obj) {
  return (function stringify(x) {
    if (x === null || typeof x !== "object") return JSON.stringify(x);
    if (Array.isArray(x)) {
      // preserve order for arrays
      const items = x.map(item => stringify(item)).join(",");
      return `[${items}]`;
    }
    // object: sort keys
    const keys = Object.keys(x).sort();
    const props = keys.map(k => `${JSON.stringify(k)}:${stringify(x[k])}`).join(",");
    return `{${props}}`;
  })(obj);
}

function extractModifierMap(ast, source) {
  const map = {};
  let currentContract = null;

  parser.visit(ast, {
    ContractDefinition: (node) => {
      currentContract = node.name;
    },

    'ContractDefinition:exit': () => {
      currentContract = null;
    },

    ModifierDefinition: (node) => {
      const signature = buildModifierSignature(node);
      if (!signature) return;

      const info = getModifierInfo(node, source);
      info.contractName = currentContract; // attach contract

      map[signature] = info;
    },
  });

  return map;
}

function getModifierInfo(node, source) {
  const signature = buildModifierSignature(node);
  const modifierName = buildNodeName(node);

  const prettySignature = signature;

  // Just the canonical signature is enough for a stable "header" hash
  const headerHash = shortKeccak(signature);

  const bodyText = extractModifierBodyText(node, source);
  const bodyAstHash = node.body ? shortKeccak(stableStringify(pruneAst(node.body))) : null;

  return {
    modifierName,
    prettySignature,
    headerHash,
    bodyAstHash,
    bodyText,
  };
}

function buildModifierSignature(node) {
  const name = node.name || "";
  if (!name) return null;
  const types = (node.parameters?.parameters || []).map((p) => canonicalType(p.typeName));
  return `${name}(${types.join(",")})`;
}


function extractModifierBodyText(node, source) {
  if (!node.body || !node.body.range) return null;
  const [start, end] = node.body.range;
  return source.slice(start, end);
}

module.exports = {
  uscDiffWithCode,
  computeAstDiff,
  getChangedFunctions,
  summarizeAstDiff
};
