//External dependencies
const fs = require('fs');
const readline = require('readline');
const path = require("path");

//Catana internal modules
const config = require('../../utils/config');



/**
 * @fileoverview - core/uscAnalysis/uscCFG
 *
 * Analyzes the Surya CFG
 */


/* ============================
 * Test
 * ============================ */


/**
 * Test entry point for reaching traces
 * @param {string} targetFile - contract file (may contain multiple contracts)
 * @param {string | undefined | null} targetContract - specific contract where function is defined (optional)
 * @param {string} targetFunction - name of the target function
 */
async function testReachingTraces(targetFile, targetContract, targetFunction) {

    const traces = await getReachingTraces(targetFile, targetContract, targetFunction);
    console.log("Reaching Traces", traces);

    const summaryTraces = summarizeReachingTraces(traces);
    console.log("\n Summary of Traces:", summaryTraces);
}

/**
 * Test entry point for reachable traces
 * @param {string} targetFile - contract file (may contain multiple contracts)
 * @param {string | undefined | null} targetContract - specific contract where function is defined (optional)
 * @param {string} targetFunction - name of the target function
 */
async function testReachableTraces(targetFile, targetContract, targetFunction) {

    const traces = await getReachableTraces(targetFile, targetContract, targetFunction);
    console.log("Reachable Traces", traces);

    const summaryTraces = summarizeReachableTraces(traces);
    console.log("\n Summary of Traces:", summaryTraces);
}


/* ============================================================
 * CFG ANALYSIS ENTRY POINTS
 * ============================================================
 */

/**
 * Get the list of function nodes that are reachable from a target function (cross-contract).
 * @param {String} targetFile - solidity file containing the target contract
 * @param {String | undefined | null} targetContract - specific contract name (optional)
 * @param {String} targetFunction - function name
 * @returns {Promise<string[]>}
 */
async function getReachableFunctions(targetFile, targetContract, targetFunction) {
    const filePath = config.staticConf.cfgFile;
    let graph;

    try {
        graph = await parseDotFile(filePath);
    } catch (error) {
        console.error("Error parsing .dot file:", error);
        return [];
    }

    let startNode;
    try {
        // Uses file/contract/function only to pick the correct Surya node id.
        startNode = resolveTargetNode(graph, targetFile, targetContract, targetFunction);
    } catch (e) {
        console.error("Error resolving target function node:", e.message);
        return [];
    }

    const reachable = findReachableFunctionsFromNode(graph, startNode);

    console.log(
        "Function",
        `{file=${targetFile}, contract=${targetContract ?? "(inferred)"}, function=${targetFunction}}`,
        "-> resolved start node:",
        startNode,
        "\ncan reach (cross-contract):",
        reachable
    );

    return reachable;
}

/**
 * Get the list of function names that can reach a target function, including cross-contract calls.
 * @param {String} targetFile - the solidity file containing the target contract (may contain multiple contracts)
 * @param {String | undefined | null} targetContract - the specific contract where the function is defined (optional)
 * @param {String} targetFunction - the target function name
 * @returns {Promise<string[]>} - list of reaching functions (e.g.: [ 'PRTCLCollections721V1.burn' ])
 */
async function getReachingFunctions(targetFile, targetContract, targetFunction) {
    const filePath = config.staticConf.cfgFile;
    let graph;

    try {
        graph = await parseDotFile(filePath);
    } catch (error) {
        console.error("Error parsing .dot file:", error);
        return [];
    }

    // Resolve the *actual* node-id Surya used for the target function.
    // If targetContract is missing, resolver will infer it from targetFile basename (without .sol).
    let targetNode;
    try {
        targetNode = resolveTargetNode(graph, targetFile, targetContract, targetFunction);
    } catch (e) {
        console.error("Error resolving target function node:", e.message);
        return [];
    }

    // Find all functions that can reach the resolved target node
    const reachingFunctions = findReachingFunctions(graph, targetNode);

    // Only include reachable functions — no modifiers
    const reachingFunctionSet = new Set(reachingFunctions);

    // Log with explicit resolved node for transparency
    console.log(
        "Functions that can reach",
        `{file=${targetFile}, contract=${targetContract ?? "(inferred)"}, function=${targetFunction}}`,
        "-> resolved target node:",
        targetNode,
        "\nReachable (including cross-contract):",
        [...reachingFunctionSet]
    );

    return [...reachingFunctionSet];
}

/**
 * Get all traces starting at target to every reachable function (cross-contract).
 * @param {string} targetFile
 * @param {string | undefined | null} targetContract
 * @param {string} targetFunction
 * @returns {Promise<Map<string, string[][]>>}
 */
async function getReachableTraces(targetFile, targetContract, targetFunction) {
    // HARDCODED OPTS
    const maxDepth = 24;
    const maxTraces = 2000;

    const filePath = config.staticConf.cfgFile;
    const graph = await parseDotFile(filePath);

    let startNode;
    try {
        startNode = resolveTargetNode(graph, targetFile, targetContract, targetFunction);
    } catch (e) {
        console.error("Error resolving target function node:", e.message);
        return new Map();
    }

    const traces = findTraces(
        graph,
        startNode,
        (node) => node !== startNode, // collect any node other than the start
        {
            maxDepth,
            maxTraces,
            // IMPORTANT: no edgeFilter => cross-contract traversal is allowed
        }
    );

    traces.delete(startNode);
    return traces;
}

/**
 * Get all traces from any caller to the target (i.e., who can reach target),
 * returned in forward order (caller -> ... -> target).
 *
 * @param {string} targetFile - contract file (may contain multiple contracts)
 * @param {string | undefined | null} targetContract - specific contract where function is defined (optional)
 * @param {string} targetFunction - name of the target function
 * @returns {Promise<Map<string, string[][]>>}
 */
async function getReachingTraces(targetFile, targetContract, targetFunction) {
    const sameContractOnly = false;
    const maxDepth = 24;
    const maxTraces = 2000;

    const filePath = config.staticConf.cfgFile;
    const graph = await parseDotFile(filePath);
    const rgraph = reverseGraph(graph);

    // Resolve the *actual* node id Surya used for the target function.
    const targetNode = resolveTargetNode(graph, targetFile, targetContract, targetFunction);

    // In the reversed graph, start from target and collect paths to any node != target.
    // Then reverse each collected path back to caller->...->target for readability.
    const revTraces = findTraces(
        rgraph,
        targetNode,
        (node) => node !== targetNode,
        {
            maxDepth,
            maxTraces,
            edgeFilter: sameContractOnly ? sameContractOnlyEdge : undefined,
        }
    );

    // Reverse each path so it reads from caller to target.
    const forward = new Map();
    for (const [endNode, paths] of revTraces.entries()) {
        forward.set(endNode, paths.map((p) => p.slice().reverse()));
    }
    return forward;
}

/**
 * Parses the output of the Surya ftraces and outputs a list of
 * contract::functionName
 * @param {String} input the output of Surya's ftrace
 * @returns  a list of contract::functionName
 */
function parseSuryaFtrace(input) {
    input = input.toString()
    const lines = input.split('\n').map(line => line.trim());
    const uniquePairs = new Set();

    // Regex to remove ANSI escape codes
    const ansiEscapeCodes = /\x1B\[[0-9;]*m/g;

    lines.forEach(line => {
        const cleanedLine = line.replace(/.*[├└│]─\s*/, '').replace(/ \|.*$/, '').trim().replace(ansiEscapeCodes, '');

        if (cleanedLine) {
            const [contract, func] = cleanedLine.split('::');
            if (contract && func) {
                uniquePairs.add(`${contract}::${func}`);
            }
        }
    });

    return Array.from(uniquePairs);
}

/* ============================================================
 * FUNCTION REACHABILITY ANALYSIS
 * ------------------------------------------------------------
 * Extraction of simple function reachability from CFG (no traces)
 * ============================================================
 */

/**
 * Forward reachability from a resolved start node (cross-contract).
 * @param {Object<string, string[]>} graph - adjacency list CFG
 * @param {String} startNode - resolved node id present in graph
 * @returns {string[]} list of nodes reachable from startNode (including startNode)
 */
function findReachableFunctionsFromNode(graph, startNode) {
    const reachable = new Set();
    const visited = new Set();

    function dfs(node) {
        if (visited.has(node)) return;
        visited.add(node);
        reachable.add(node);

        const succs = graph[node] || [];
        for (const nxt of succs) dfs(nxt);
    }

    dfs(startNode);
    return [...reachable];
}

/**
 * Find all functions that can reach the target function by performing DFS on the reversed graph,
 * including cross-contract functions.
 * @param {Object} graph - the reversed graph
 * @param {String} targetFunction - the target function in contract.function format
 * @returns {Array} - an array of functions that can reach the target function
 */
function findReachingFunctions(graph, targetFile, targetContract, targetFunction) {
    const targetNode = resolveTargetNode(graph, targetFile, targetContract, targetFunction);
    const reversedGraph = reverseGraph(graph);
    const reachableFromTarget = new Set();

    function dfs(node) {
        if (reachableFromTarget.has(node)) return;
        reachableFromTarget.add(node);

        const preds = reversedGraph[node] || [];
        for (const neighbor of preds) dfs(neighbor);
    }

    dfs(targetNode);
    return [...reachableFromTarget];
}



/* ============================================================
 * TRACE ANALYSIS
 * ------------------------------------------------------------
 * Extraction of traces from CFG
 * ============================================================
 */


/**
 * Enumerate all simple paths from start to any node that satisfies isGoal.
 * Options let you bound search to avoid explosion.
 * @param {Object} graph adjacency list: { "C.f": ["D.g", ...], ... }
 * @param {string} start node id "Contract.function"
 * @param {(node:string)=>boolean} isGoal predicate for terminal collection
 * @param {Object} [opts]
 * @param {number} [opts.maxDepth=32] maximum path length (nodes)
 * @param {number} [opts.maxTraces=2000] hard cap on number of traces to collect
 * @param {(from:string,to:string)=>boolean} [opts.edgeFilter] return false to skip an edge
 * @returns {Map<string, string[][]>} target -> list of paths (arrays of node ids)
 */
function findTraces(graph, start, isGoal, opts = {}) {
    const maxDepth = opts.maxDepth ?? 32;
    const maxTraces = opts.maxTraces ?? 2000;
    const edgeFilter = opts.edgeFilter ?? (() => true);

    const out = new Map();
    let traceCount = 0;

    const stack = [[start, new Set([start]), [start]]];

    while (stack.length) {
        const [node, visited, path] = stack.pop();

        // collect if matches goal (but continue to discover more/longer paths)
        if (isGoal(node)) {
            const key = node;
            if (!out.has(key)) out.set(key, []);
            out.get(key).push(path.slice());
            traceCount++;
            if (traceCount >= maxTraces) break;
        }

        if (path.length >= maxDepth) continue;

        const nbrs = graph[node] || [];
        for (const nb of nbrs) {
            if (!edgeFilter(node, nb)) continue;
            if (visited.has(nb)) continue;            // avoid cycles: simple paths only
            const nextVisited = new Set(visited);
            nextVisited.add(nb);
            stack.push([nb, nextVisited, [...path, nb]]);
        }
    }

    return out;
}


/* ============================================================
 * PARSING
 * ------------------------------------------------------------
 * Parsing Traces into LLM-Friendly format
 * ============================================================
 */


/**
 * Converts a Map or plain object of reaching traces into
 * a flattened, LLM-friendly format.
 *
 * Output (default 'text' mode):
 *  [
 *    "Trace 1: NFTArtGenUpgradeable.referralMintTo → NFTArtGenUpgradeable._safeMint"
 *  ]
 *
 * Output (mode='json'):
 *  [
 *    { "id": 1,
 *      "target": "NFTArtGenUpgradeable._safeMint",
 *      "path": ["NFTArtGenUpgradeable.referralMintTo", "NFTArtGenUpgradeable._safeMint"],
 *      "pathStr": "NFTArtGenUpgradeable.referralMintTo → NFTArtGenUpgradeable._safeMint" }
 *  ]
 *
 * Fallback when no paths exist (ABI-level function):
 *  text: "Trace 1: <target> — no internal call paths found (likely ABI-level)"
 *  json: { id, target, path: [], pathStr: "(none)", note: "No internal call paths found (likely ABI-level)" }
 *
 * @param {Map<string, string[][]> | Record<string, string[][]> | undefined | null} traces
 * @param {'text'|'json'} [mode='text']
 * @returns {string[]|Object[]} An array of formatted traces suitable for LLM prompts.
 */
function summarizeReachingTraces(traces, mode = 'text') {
    const entries = traces
        ? (traces instanceof Map ? Array.from(traces.entries()) : Object.entries(traces))
        : [];

    const NO_PATH_NOTE = 'No internal call paths found (upgraded code is likely an ABI-level function, state variable or modifier).';
    const results = [];
    let id = 1;

    if (entries.length === 0) {
        // No targets at all: emit a single generic message
        if (mode === 'json') {
            return [{
                id: id++,
                target: null,
                path: [],
                pathStr: '(none)',
                note: NO_PATH_NOTE
            }];
        }
        return [`Trace ${id++}: ${NO_PATH_NOTE}`];
    }

    for (const [target, paths] of entries) {
        const hasPaths = Array.isArray(paths) && paths.length > 0;

        if (!hasPaths) {
            if (mode === 'json') {
                results.push({
                    id: id++,
                    target,
                    path: [],
                    pathStr: '(none)',
                    note: NO_PATH_NOTE
                });
            } else {
                results.push(`Trace ${id++}: ${target} — ${NO_PATH_NOTE}`);
            }
            continue;
        }

        for (const p of paths) {
            const isValidPath = Array.isArray(p) && p.length > 0;
            if (!isValidPath) {
                if (mode === 'json') {
                    results.push({
                        id: id++,
                        target,
                        path: [],
                        pathStr: '(none)',
                        note: NO_PATH_NOTE
                    });
                } else {
                    results.push(`Trace ${id++}: ${target} — ${NO_PATH_NOTE}`);
                }
                continue;
            }

            const pathStr = p.join(' → ');
            if (mode === 'json') {
                results.push({
                    id: id++,
                    target,
                    path: p,
                    pathStr
                });
            } else {
                results.push(`Trace ${id++}: ${pathStr}`);
            }
        }
    }

    return results;
}

/**
 * Converts reachable traces (target → ... → callee) into
 * a flattened, LLM-friendly format.
 *
 * Input shape (from getReachableTraces):
 *   Map<callee, string[][]>
 *
 * Output (default 'text'):
 *  [
 *    "Trace 1: NFTArtGenUpgradeable._safeMint → ERC721Upgradeable._mint"
 *  ]
 *
 * Output (mode='json'):
 *  [
 *    {
 *      id: 1,
 *      source: "NFTArtGenUpgradeable._safeMint",
 *      target: "ERC721Upgradeable._mint",
 *      path: ["NFTArtGenUpgradeable._safeMint", "ERC721Upgradeable._mint"],
 *      pathStr: "NFTArtGenUpgradeable._safeMint → ERC721Upgradeable._mint"
 *    }
 *  ]
 *
 * Fallback when no outgoing paths exist:
 *  text: "Trace 1: <source> — no outgoing call paths found (likely leaf/internal primitive)"
 *  json: { id, source, target: null, path: [], pathStr: "(none)", note: "..."}
 *
 * @param {Map<string, string[][]> | Record<string, string[][]> | undefined | null} traces
 * @param {'text'|'json'} [mode='text']
 * @returns {string[]|Object[]}
 */
function summarizeReachableTraces(traces, mode = 'text') {
    const entries = traces
        ? (traces instanceof Map ? Array.from(traces.entries()) : Object.entries(traces))
        : [];

    const NO_PATH_NOTE =
        'No outgoing call paths found (function is likely a leaf, external primitive, or has no further internal calls).';

    const results = [];
    let id = 1;

    if (entries.length === 0) {
        if (mode === 'json') {
            return [{
                id: id++,
                source: null,
                target: null,
                path: [],
                pathStr: '(none)',
                note: NO_PATH_NOTE
            }];
        }
        return [`Trace ${id++}: ${NO_PATH_NOTE}`];
    }

    for (const [callee, paths] of entries) {
        const hasPaths = Array.isArray(paths) && paths.length > 0;

        if (!hasPaths) {
            if (mode === 'json') {
                results.push({
                    id: id++,
                    source: null,
                    target: callee,
                    path: [],
                    pathStr: '(none)',
                    note: NO_PATH_NOTE
                });
            } else {
                results.push(`Trace ${id++}: ${callee} — ${NO_PATH_NOTE}`);
            }
            continue;
        }

        for (const p of paths) {
            const isValidPath = Array.isArray(p) && p.length > 0;

            if (!isValidPath) {
                if (mode === 'json') {
                    results.push({
                        id: id++,
                        source: null,
                        target: callee,
                        path: [],
                        pathStr: '(none)',
                        note: NO_PATH_NOTE
                    });
                } else {
                    results.push(`Trace ${id++}: ${callee} — ${NO_PATH_NOTE}`);
                }
                continue;
            }

            const source = p[0];               // start of forward trace
            const target = p[p.length - 1];    // final reachable node
            const pathStr = p.join(' → ');

            if (mode === 'json') {
                results.push({
                    id: id++,
                    source,
                    target,
                    path: p,
                    pathStr
                });
            } else {
                results.push(`Trace ${id++}: ${pathStr}`);
            }
        }
    }

    return results;
}



/* ============================================================
 * HELPERS
 * ------------------------------------------------------------
 * Helpers for CFG analysis
 * ============================================================
 */

/**
 * Parses the dot file generated by Surya
 * @param {String} filePath the path to the dot file
 * @returns {Promise<Object<string, string[]>>} adjacency list graph
 */
async function parseDotFile(filePath) {
    const graph = {};
    const fileStream = fs.createReadStream(filePath);

    const rl = readline.createInterface({
        input: fileStream,
        crlfDelay: Infinity,
    });

    for await (const line of rl) {
        // Match edges first
        const edgeMatch = line.match(/"([^"]+)"\s*->\s*"([^"]+)"/);
        if (edgeMatch) {
            const caller = edgeMatch[1];
            const callee = edgeMatch[2];

            if (!graph[caller]) graph[caller] = [];
            if (!graph[callee]) graph[callee] = []; // keep callee as a node too
            graph[caller].push(callee);
            continue;
        }

        // Match node definitions (any quoted id on the line)
        const nodeMatch = line.match(/"([^"]+)"/);
        if (nodeMatch) {
            const nodeId = nodeMatch[1];
            if (!graph[nodeId]) graph[nodeId] = [];
        }
    }

    return graph;
}


/**
 * Reverses the graph so that we can traverse it in reverse to find functions that can reach a target.
 * @param {Object} graph - the original graph with edges
 * @returns {Object} - the reversed graph
 */
function reverseGraph(graph) {
    const reversedGraph = {};

    // Ensure all nodes exist in reversedGraph
    for (const node of Object.keys(graph)) {
        if (!reversedGraph[node]) reversedGraph[node] = [];
    }

    // Reverse edges
    for (const from in graph) {
        for (const to of graph[from]) {
            if (!reversedGraph[to]) reversedGraph[to] = [];
            reversedGraph[to].push(from);
        }
    }

    return reversedGraph;
}
/**
 * Determines whether two functions belong to the same smart contract.
 *
 * This utility compares the contract portion of two fully qualified
 * function identifiers formatted as `"ContractName.functionName"`.
 * It is typically used as an edge filter in CFG traversal to restrict
 * the search to intra-contract calls only.
 *
 * @param {string} from - The source function identifier (e.g., `"Token.transfer"`).
 * @param {string} to - The destination function identifier (e.g., `"Token._transfer"`).
 * @returns {boolean} `true` if both functions belong to the same contract, otherwise `false`.
 */
function sameContractOnlyEdge(from, to) {
    const [c1] = from.split('.');
    const [c2] = to.split('.');
    return c1 === c2;
}

/**
 * Attempt to resolve the node id in the CFG that corresponds to the target function.
 *
 * Surya node ids vary depending on configuration and versions.
 * Common cases:
 *   - "MyContract.myFunc"
 *   - may include file/path context, etc.
 *
 * @param {Object<string, string[]>} graph adjacency list
 * @param {string} targetFile solidity file name/path (may contain multiple contracts)
 * @param {string|undefined|null} targetContract specific contract name (may be missing)
 * @param {string} targetFunction function name
 * @returns {string} resolved node id present in graph
 */
function resolveTargetNode(graph, targetFile, targetContract, targetFunction) {
    const nodes = Object.keys(graph);

    const fileHints = normalizeFileHints(targetFile);

    // If contract is missing: assume "targetFile and targetContract have the same name"
    // Interpreting that as contract == basename(targetFile) without ".sol".
    const inferredContract =
        targetContract && String(targetContract).trim().length > 0
            ? String(targetContract).trim()
            : (fileHints[2] /* baseNoExt */ || fileHints[1] /* base */ || targetFile || "").toString();

    const contract = inferredContract;
    const fn = targetFunction;

    // 1) Exact match "Contract.Function"
    const exact = `${contract}.${fn}`;
    if (graph[exact]) return exact;

    // 2) Collect candidates that "look like" the target function
    //    - end with ".<fn>" (covers "Something.<fn>")
    //    - and also contain the contract name somewhere (covers richer ids)
    let candidates = nodes.filter((n) => n.endsWith(`.${fn}`) && n.includes(contract));

    // 3) If file hints exist, prefer those containing file/path hints too
    if (fileHints.length > 0 && candidates.length > 1) {
        const fileFiltered = candidates.filter((n) => fileHints.some((h) => n.includes(h)));
        if (fileFiltered.length > 0) candidates = fileFiltered;
    }

    // 4) If still none found, relax to just endsWith(".fn") and (optionally) file hints
    if (candidates.length === 0) {
        candidates = nodes.filter((n) => n.endsWith(`.${fn}`));
        if (fileHints.length > 0 && candidates.length > 1) {
            const fileFiltered = candidates.filter((n) => fileHints.some((h) => n.includes(h)));
            if (fileFiltered.length > 0) candidates = fileFiltered;
        }
    }

    // 5) Decide / fail
    if (candidates.length === 1) return candidates[0];

    if (candidates.length === 0) {
        throw new Error(
            `Could not resolve target node for contract="${contract}", function="${fn}", file="${targetFile}". ` +
            `No matching nodes found in CFG.`
        );
    }

    // Ambiguous: show options so caller can adjust inputs or improve resolver rules.
    throw new Error(
        `Ambiguous target node for contract="${contract}", function="${fn}", file="${targetFile}". ` +
        `Candidates:\n- ${candidates.join("\n- ")}`
    );
}


function stripSolExtension(filename) {
    return filename.replace(/\.sol$/i, "");
}

function normalizeFileHints(targetFile) {
    if (!targetFile) return [];
    const base = path.basename(targetFile);
    const baseNoExt = stripSolExtension(base);
    // include several possible substrings that might appear in node ids
    return Array.from(new Set([targetFile, base, baseNoExt].filter(Boolean)));
}


module.exports = {
    getReachableFunctions: getReachableFunctions,
    getReachingFunctions: getReachingFunctions,
    getReachableTraces: getReachableTraces,
    getReachingTraces: getReachingTraces,
    parseSuryaFtrace: parseSuryaFtrace,
    summarizeReachingTraces: summarizeReachingTraces,
    testReachingTraces: testReachingTraces,
    testReachableTraces: testReachableTraces
};