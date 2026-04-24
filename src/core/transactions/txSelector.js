//External modules
const chalk = require('chalk');
const fs = require('fs');
const path = require('path');

//Catana modules
const config = require('../../utils/config');
const logger = require('../../logging/logger');
const uscDiff = require('../uscAnalysis/uscDiff');
const uscCfg = require('../uscAnalysis/uscCFG');

//LLM-related modules
const promptBuilder = require('../../services/llmPromptBuilder');
const llmClient = require('../../services/llmClient');

/**
 * @fileoverview - core/transactions/txSelector
 *
 *
 * This module loads transactions from a JSON file and provides several selection
 * strategies to return a subset (or a single item) for downstream replay.
*/

/**
 * Dispatcher for transaction selection strategies (no business logic here).
 *
 * Supported strategies:
 *  - 'last'       → last N valid transactions
 *  - 'random'     → N uniformly random valid transactions
 *  - 'unique'     → up to N transactions with unique `functionName` (one per function)
 *  - 'frequency'  → N transactions sampled proportionally to each function's frequency
 *  - 'llm'  → N transactions selected by the LLM from a fixed-size candidates sample 
 *  - 'all'        → all valid (non-errored) transactions
 *  - '0x...'      → If `strategy` starts with "0x", it's treated as a tx hash and returns `[getTransaction(...)]`.
 *
 * @param {string} strategy  Selection strategy or a "0x…" transaction hash
 * @param {number} [nTx=0]   Number of transactions to select (ignored by 'all', and by hash mode)
 * @param {number} [poolSize]   Size of the transaction sample from which the LLM can choose (only used by 'llm') 
 * @param {string|null} [txPath=null]  Path to JSON (defaults to config.staticConf.transactionsFile)
 * @returns {Array<Object>|Object} Selected transactions array, or `[tx]` if hash was provided.
 * @throws {Error} If an unknown strategy is provided or file access/JSON parsing fails.
 */
async function getTransactionsByStrategy(strategy, nTx, poolSize, txPath = null) {
    switch (strategy) {
        case 'last':
            return getLastNTx(nTx, txPath);
        case 'random':
            return getRandomNTx(nTx, txPath);
        case 'unique':
            return getUniqueNTx(nTx, txPath);
        case 'frequency':
            return getFrequencyNTx(nTx, txPath);
        case 'llm':
            return await getLLMTx(nTx, poolSize, txPath);
        case 'all':
            return getAllTransactions(txPath);
        default:
            // If the strategy starts with "0x", treat it as a transaction hash
            if (typeof strategy === 'string' && strategy.startsWith('0x')) {
                return [getTransaction(strategy, txPath)];
            }
            throw new Error(`Unknown transaction selection strategy: '${strategy}'`);
    }
}

/* -------------------------------------------------------------------------- */
/*                          Transaction Selection Functions                   */
/* -------------------------------------------------------------------------- */

/**
 * Strategy: Return the last N valid transactions.
 * Preserves original order within the selected slice.
 *
 * @param {number} nTx - Number of transactions to return
 * @param {string|null} [txPath=null] - Path to transactions JSON file
 * @returns {Array<Object>} Selected transactions
 */
function getLastNTx(nTx, txPath = null) {
    const validTxs = getValidTxs(nTx, txPath);
    if (nTx <= 0) return [];
    if (nTx >= validTxs.length) return validTxs;
    return validTxs.slice(validTxs.length - nTx);
}

/**
 * Strategy: Randomly select N valid transactions (uniform distribution via shuffle).
 *
 * @param {number} nTx - Number of transactions to select
 * @param {string|null} [txPath=null] - Path to transactions JSON file
 * @returns {Array<Object>} Selected transactions
 */
function getRandomNTx(nTx, txPath = null) {
    const validTxs = getValidTxs(nTx, txPath);
    const shuffledTxs = shuffle(validTxs);
    return shuffledTxs.slice(0, Math.max(0, nTx));
}

/**
 * Strategy: Select up to N transactions per unique function name.
 * Transactions are shuffled before selection to ensure randomness.
 *
 * @param {number} [nTx=1] - Maximum number of transactions per function name
 * @param {string|null} [txPath=null] - Path to transactions JSON file
 * @returns {Array<Object>} Selected transactions grouped by function name
 */
function getUniqueNTx(nTx = 1, txPath = null) {
    const validTxs = getValidTxs(null, txPath); // fetch all valid txs
    const shuffledTxs = shuffle(validTxs);

    const seen = {};
    const uniqueTxs = [];

    shuffledTxs.forEach(tx => {
        const fn = tx.functionName;
        if (!seen[fn]) seen[fn] = 0;
        if (seen[fn] < nTx) {
            uniqueTxs.push(tx);
            seen[fn]++;
        }
    });

    return uniqueTxs;
}

/**
 * Strategy: Select N transactions proportionally based on function frequency.
 * Guarantees the result length is `min(nTx, available)`.
 *
 * @param {number} nTx - Number of transactions to select
 * @param {string|null} [txPath=null] - Path to transactions JSON file
 * @returns {Array<Object>} Selected transactions
 */
function getFrequencyNTx(nTx, txPath = null) {
    const validTxs = getValidTxs(nTx, txPath);
    const shuffledTxs = shuffle(validTxs);

    const freqDistribution = {};
    shuffledTxs.forEach(tx => {
        freqDistribution[tx.functionName] = (freqDistribution[tx.functionName] || 0) + 1;
    });

    const numTxPerMethod = {};
    let totalAssigned = 0;
    Object.entries(freqDistribution).forEach(([method, count]) => {
        const share = Math.round((count / shuffledTxs.length) * nTx);
        numTxPerMethod[method] = share;
        totalAssigned += share;
    });

    while (totalAssigned < nTx) {
        const maxMethod = Object.keys(freqDistribution).reduce((a, b) =>
            freqDistribution[a] > freqDistribution[b] ? a : b
        );
        numTxPerMethod[maxMethod]++;
        totalAssigned++;
    }

    const result = [];
    for (const [method, count] of Object.entries(numTxPerMethod)) {
        const methodTxs = shuffledTxs.filter(tx => tx.functionName === method);
        result.push(...methodTxs.slice(0, count));
    }

    return result;
}

/**
 * Read the JSON file and return all valid transactions (`isError === "0"`).
 *
 * @param {string|null} [txPath=null] - Path to transactions JSON file
 * @returns {Array<Object>} Valid transactions
 */
function getAllTransactions(txPath = null) {
    const transactionsPath = resolveTransactionsPath(txPath);
    const jsonTx = readTransactions(transactionsPath);
    return jsonTx.filter(tx => tx && tx.isError === '0');
}

/**
 * Retrieve a transaction by hash. The transaction must be non-errored.
 *
 * @param {string} txHash - Transaction hash
 * @param {string|null} [txPath=null] - Path to transactions JSON file
 * @returns {Object} Transaction object
 * @throws {Error} If the hash is missing, not found, or corresponds to an errored transaction
 */
function getTransaction(txHash, txPath = null) {
    const transactionsPath = resolveTransactionsPath(txPath);
    const jsonTx = readTransactions(transactionsPath);

    const tx = jsonTx.find(transaction => transaction && transaction.hash === txHash);
    if (!tx) {
        throw new Error(chalk.red(`> Hash "${txHash}" does not exist in the data.`));
    }
    if (tx.isError === '1') {
        throw new Error(chalk.red(`> Hash "${txHash}" corresponds to a reverting/errored transaction.`));
    }
    return tx;
}

/**
 * Strategy: Return the last N valid transactions.
 * Preserves original order within the selected slice.
 *
 * @param {number} nTx - Number of transactions to return
 * @param {string|null} [txPath=null] - Path to transactions JSON file
 * @returns {Array<Object>} Selected transactions
 */
function getLastNTx(nTx, txPath = null) {
    const validTxs = getValidTxs(nTx, txPath);
    if (nTx <= 0) return [];
    if (nTx >= validTxs.length) return validTxs;
    return validTxs.slice(validTxs.length - nTx);
}

/**
 * Strategy: Let an LLM select N transactions from a candidate pool.
 * A subset of transactions (poolSize) is first sampled to limit input size.
 * 
 * @todo call to llm selection strategy
 *
 * @param {number} nTx - Number of transactions to select
 * @param {number} [poolSize=100] - Size of the transaction sample from which the LLM can choose
 * @param {string|null} [txPath=null] - Path to transactions JSON file
 * @returns {Array<Object>} Selected transactions
 */
async function getLLMTx(nTx, poolSize, txPath = null) {
    const validTxs = getValidTxs(nTx, txPath);
    const shuffledTxs = shuffle(validTxs);

    //Get transaction candidates
    const candidates = shuffledTxs
        .slice(0, Math.max(0, poolSize))
        .map((tx, index) => ({
            ...tx,
            txId: index + 1 // 1-based incremental ID
        }));
    //Build minimal representation of candidates for the LLM
    const minimalCandidates = buildMinimalTransactions(candidates);

    // Get USC Diff
    const upgradeASTdiff = await uscDiff.computeAstDiff();
    const upgradeSummary = uscDiff.summarizeAstDiff(upgradeASTdiff, {});
    const changedEntries = uscDiff.getChangedFunctions(upgradeASTdiff);
    console.log(`- USC diff: ${upgradeSummary}`);

    // Get CFG Traces for each changed entry (function or modifier)
    const cfgTracesSummaries = [];

    if (changedEntries.length > 0) {
        const changedFileName = path.basename(config.getCoreLogicPath());

        for (const entry of changedEntries) {
            const cfgTraces = await uscCfg.getReachingTraces(
                changedFileName,
                entry.contractName, // defining contract from AST
                entry.name          // functionName / modifierName
            );

            const summary = uscCfg.summarizeReachingTraces(cfgTraces);
            cfgTracesSummaries.push(summary);
        }
    }
    console.log(`- USC Reaching Traces: ${cfgTracesSummaries}`);

    const timestamp = getTimestamp();

    // Build the prompt for the chosen preset
    const { system, user, jsonSchema } = promptBuilder.buildPrompt(minimalCandidates, nTx, upgradeSummary, cfgTracesSummaries, timestamp);
    logger.saveLLMPrompt({ system, user, jsonSchema }, timestamp)

    // Get response from LLM
    const response = await llmClient.selectTransactions(system, user, jsonSchema);
    const parsedResponse = llmClient.parseResponse(response, candidates, nTx, timestamp);

    // Save LLM Response
    logger.saveLLMResponse(parsedResponse, timestamp);


    // Only get valid hashes selected by the LLM
    const validHashes = getValidHashes(parsedResponse)
    const selectedTxs = mapHashesToTransactions(validHashes, candidates);

    return selectedTxs;
}


/* -------------------------------------------------------------------------- */
/*                            Core read/filter helpers                         */
/* -------------------------------------------------------------------------- */

/**
 * Read and parse the transactions JSON file, ensuring it's an array.
 *
 * @param {string} transactionsPath Absolute or relative path to the JSON file.
 * @returns {Array<Object>} Parsed transactions (may be empty).
 * @throws {Error} On missing file, read error, or invalid JSON.
 */
function readTransactions(transactionsPath) {
    const abs = path.resolve(transactionsPath);
    if (!fs.existsSync(abs)) {
        throw new Error(chalk.red(`> Transactions file does not exist: ${abs}`));
    }

    let raw;
    try {
        raw = fs.readFileSync(abs, { encoding: 'utf8' });
    } catch (e) {
        throw new Error(chalk.red(`> Failed reading transactions file: ${abs}\n${e.message}`));
    }

    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (e) {
        throw new Error(chalk.red(`> Invalid JSON in transactions file: ${abs}\n${e.message}`));
    }

    if (!Array.isArray(parsed)) {
        throw new Error(chalk.red('> Transaction data must be an array.'));
    }
    if (parsed.length === 0) {
        console.log(chalk.yellow('> Warning: transactions array is empty.'));
    }

    return parsed;
}

/**
 * Resolve the transactions JSON path from provided value or static config.
 *
 * @param {string|null} txPath
 * @returns {string} Resolved path.
 * @throws {Error} If neither parameter nor config provides a path.
 */
function resolveTransactionsPath(txPath = null) {
    const p = txPath ?? config.staticConf.transactionsFile;
    if (!p) {
        throw new Error(chalk.red('> No transactions path provided.'));
    }
    return p;
}

/**
 * Filters successful, non-creation transactions from the JSON file.
 * Excludes errored txs and contract-creation txs (no meaningful `to`).
 *
 * @param {number} nTx  Requested count (used only for warning)
 * @param {string|null} txPath  Optional path override
 * @returns {Array<Object>} Successful, non-creation transactions
 */
function getValidTxs(nTx, txPath = null) {
    const transactionsPath = resolveTransactionsPath(txPath);
    const jsonTx = readTransactions(transactionsPath);

    const ZERO_ADDR_RE = /^0x0{40}$/i;

    const isSuccess = (tx) =>
        tx && (tx.isError === '0' || tx.isError === 0);

    const isContractCreation = (tx) => {
        // Common encodings for creation: missing/empty `to`, "0x", zero address;
        // Etherscan often also sets `contractAddress` on creation.
        const to = tx && tx.to;
        const hasCreationTo =
            to == null ||
            to === '' ||
            to === '0x' ||
            ZERO_ADDR_RE.test(String(to));

        const hasContractAddress =
            tx && typeof tx.contractAddress === 'string' && tx.contractAddress.length > 0;

        return hasCreationTo || hasContractAddress;
    };

    const validTxs = jsonTx.filter((tx) => isSuccess(tx) && !isContractCreation(tx));

    if (nTx > validTxs.length) {
        console.log(
            chalk.yellow(
                `Warning: Requested ${nTx} transactions, but only ${validTxs.length} successful non-creation txs are available.`
            )
        );
    }

    return validTxs;
}

/**
 * Build minimal transaction representations.
 * This prepares a pool transaction candidates in a minimal format for LLM analysis.
 *
 * @param {Array<Object>} txs - Selected transactions
 * @returns {Array<string>} Minimal formatted transactions
 */
function buildMinimalTransactions(txs) {
    if (!Array.isArray(txs)) return [];

    return txs.map(tx => wrap(formatMinimal(tx)));
}

/**
 * Format a single transaction into minimal representation.
 *
 * Included fields:
 * - txId
 * - functionName
 * - methodId
 * - input
 *
 * @param {Object} tx - Transaction object
 * @returns {string} a string representing the transaction
 */
function formatMinimal(tx) {
    return [
        `txId=${tx?.txId ?? "-"}`,
        `fn=${tx?.functionName ?? "-"}`,
        `methodId=${tx?.methodId ?? "-"}`,
        `input=${String(tx?.input ?? "-")}`
    ].join("  ");
}

/**
 * Return only valid hashes from a parsed LLM response.
 *
 * @param {Object} responseJson - Parsed response object
 * @returns {string[]} Valid transaction hashes
 */
function getValidHashes(responseJson) {
    const instances = responseJson?.analysis?.valid?.instances;

    if (!Array.isArray(instances)) {
        return [];
    }

    return instances
        .map(entry => entry?.item)
        .filter(hash => typeof hash === 'string' && hash.length > 0);
}

/**
 * Maps transaction hashes back to the full transaction objects
 * @param {Array} hashes - a list of transaction hashes
 * @param {Object} transactions  - transactions json
 * @returns An array of transaction objects for the specified hashes
 */
function mapHashesToTransactions(hashes, transactions) {
    const map = new Map(transactions.map(tx => [tx.hash, tx]));
    return hashes
        .map(h => map.get(h))
        .filter(Boolean); // remove unmatched
}

/* -------------------------------------------------------------------------- */
/*                          Utils                                             */
/* -------------------------------------------------------------------------- */

function getTimestamp() {
    const d = new Date();
    return [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, '0'),
        String(d.getDate()).padStart(2, '0'),
        '-',
        String(d.getHours()).padStart(2, '0'),
        String(d.getMinutes()).padStart(2, '0'),
        String(d.getSeconds()).padStart(2, '0')
    ].join('');
}

/**
 * Unbiased in-place Fisher–Yates shuffle (returns a copy).
 */
function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/**
 * Wrap formatted string in braces for LLM readability.
 *
 * @param {string} str
 * @returns {string}
 */
function wrap(str) {
    return `{  ${str}  }`;
}



module.exports = {
    getTransactionsByStrategy: getTransactionsByStrategy
};