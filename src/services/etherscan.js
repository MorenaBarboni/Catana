
const chalk = require('chalk');
const fs = require('fs');
const path = require('path');

//Catana modules
const config = require('../utils/config'); //Catana config

/**
 * @fileoverview - services/etherscan
 * Bridge between Catana and the Etherscan API.
 *
 * Responsibilities:
 * - Download verified Solidity sources for a deployed contract and save them locally.
 * - Download on-chain transactions for a deployed contract contract and and save them locally.
 *
 */

/* ──────────────────────────────────────────────────────────────────────────── *
 * SOURCE DOWNLOAD
 * ──────────────────────────────────────────────────────────────────────────── */
/**
 * Safely join two paths, ensuring no directory traversal (e.g., "../" escapes).
 *
 * @param {string} base - The base directory (e.g., the local contract directory).
 * @param {string} targetRel - The relative path to join (may contain forward slashes).
 * @returns {string} The normalized, safe absolute path.
 */
function safeJoin(base, targetRel) {
    // Normalize and prevent path traversal
    const normalized = path.posix.normalize(targetRel).replace(/^(\.\.\/)+/, "");
    return path.join(base, normalized);
}

/**
 * Compute the safe output path for a given Solidity source key returned by Etherscan.
 *
 * Handles various project layouts such as:
 * - Hardhat (`contracts/`)
 * - Foundry (`src/`)
 * 
 * Ensures library sources (e.g., `@openzeppelin/contracts/...`)
 * are placed under the main `contractDir` while preserving their folder structure.
 *
 * @param {string} sourceKey - The key of the source file from Etherscan (e.g. "@openzeppelin/contracts/token/ERC20/ERC20.sol").
 * @param {string} contractDir - The root directory for writing downloaded sources.
 * @returns {string} The fully resolved local path for saving this file.
 */
function computeSavePath(sourceKey, contractDir) {
    // Normalize separators and trim leading "./"
    let rel = sourceKey.replace(/\\/g, "/").replace(/^\.\/+/, "");

    // Strip common top-level prefixes used by toolchains
    rel = rel
        .replace(/^contracts\//, "")      // Hardhat layout
        .replace(/^src\//, "")            // Foundry layout

    // Everything is written under contractDir, preserving library subpaths
    return safeJoin(contractDir, rel);
}

/**
 * Fetch the verified source code of a deployed contract by its address from Etherscan
 * and save it locally. Supports both single-file and multi-file layouts, including
 * external libraries (e.g., `@openzeppelin/contracts/...`).
 *
 * The resulting directory mirrors the structure of the verified source tree.
 *
 * @async
 * @param {string} contractAddress - The deployed contract address to query.
 * @param {string} contractDir - Directory where source files will be written (e.g., "./contracts").
 * @returns {Promise<string>} The path to the local directory where sources were saved.
 * @throws {Error} If no verified source exists or the API/network call fails.
 *
 * @example
 * await downloadContractSources("0x1234abcd...", "./contracts");
 */
async function downloadContractSources(contractAddress, contractDir) {
    const meta = await queryContract(contractAddress);

    const fetchedSourceCode = meta.SourceCode || '';
    if (!fetchedSourceCode) {
        throw new Error(
            chalk.red(`Source code for contract deployed @${contractAddress} not available.`)
        );
    }

    // Etherscan quirks:
    // - Single-file: SourceCode is the raw Solidity source.
    // - Multi-file: SourceCode is a JSON string, sometimes wrapped in double braces ("{{...}}").
    const isWrappedJson = fetchedSourceCode.startsWith('{{') && fetchedSourceCode.endsWith('}}');
    const maybeJson = isWrappedJson
        ? fetchedSourceCode.substring(1, fetchedSourceCode.length - 1)
        : fetchedSourceCode;

    let parsed;
    try {
        parsed = JSON.parse(maybeJson);
    } catch {
        parsed = null;
    }

    if (parsed && parsed.sources) {
        // Multi-file layout
        const sources = parsed.sources;

        for (const sourceKey of Object.keys(sources)) {
            const entry = sources[sourceKey] || {};
            const sourceCode = entry.content || '';
            if (!sourceCode) continue;

            // Compute proper save path (handles OpenZeppelin and others)
            const savePath = computeSavePath(sourceKey, contractDir);

            // Ensure the target directory exists, then write
            fs.mkdirSync(path.dirname(savePath), { recursive: true });
            fs.writeFileSync(savePath, sourceCode, 'utf-8');
        }
    } else {
        // Single-source layout
        const fileName = meta.ContractName
            ? `${meta.ContractName}.sol`
            : 'Contract.sol';

        const sourceCodeFilePath = path.join(
            config.staticConf.testEnvDeployedDir || contractDir,
            fileName
        );

        fs.mkdirSync(path.dirname(sourceCodeFilePath), { recursive: true });
        fs.writeFileSync(sourceCodeFilePath, fetchedSourceCode, 'utf-8');
    }

    return contractDir;
}


/**
 * Query Etherscan for a contract's verification metadata.
 *
 * @param {string} contractAddress - The contract address to query.
 * @returns {Promise<{EtherscanContractMetadata}>} A normalized contract metadata object.
 * @throws {Error} If Etherscan returns no items, an error status, or network failure.
 */
async function queryContract(contractAddress) {
    const chainID = 1; // Ethereum Mainnet
    const APIKey = config.getEtherscanKey();
    const url = `https://api.etherscan.io/v2/api?chainid=${chainID}&module=contract&action=getsourcecode&address=${contractAddress}&apikey=${APIKey}`;

    let response;
    try {
        response = await fetch(url);
    } catch (err) {
        throw new Error(chalk.red(`Network error contacting Etherscan: ${err.message}`));
    }

    if (!response.ok) {
        throw new Error(
            chalk.red(`Etherscan HTTP ${response.status}: ${response.statusText || 'Unknown error'}`)
        );
    }

    /** @type {{status?: string, message?: string, result?: any}} */
    const body = await response.json();

    if (!body) {
        throw new Error(chalk.red('Etherscan returned an empty response.'));
    }
    if (body.status && body.status !== '1') {
        // Etherscan often uses status "0" with message e.g. "NOTOK" / reason text
        const reason = body.message || 'Unknown API response';
        throw new Error(chalk.red(`Etherscan error: ${reason}`));
    }

    const result = Array.isArray(body.result) ? body.result : [];
    if (result.length === 0) {
        throw new Error(chalk.red(`No verification record found for ${contractAddress}.`));
    }

    const item = result[0] || {};

    // Etherscan Metadata Fields.
    const fields = [
        'ContractName',
        'SourceCode',
        'CompilerVersion',
        'CompilerType',
        'OptimizationUsed',
        'Runs',
        'ConstructorArguments',
        'EVMVersion',
        'Library',
        'ContractFileName',
        'LicenseType',
        'Proxy',
        'Implementation',
        'SwarmSource',
        'SimilarMatch',
        'ABI',
    ];

    /** @type {EtherscanContractMetadata} */
    const meta = {};
    for (const key of fields) {
        if (Object.prototype.hasOwnProperty.call(item, key) && item[key] != null) {
            meta[key] = item[key];
        }
    }

    return meta;
}

/**
 * Write content to a file at the specified path, creating directories recursively if necessary.
 *
 * @param {string} filePath - The target file path (relative or absolute).
 * @param {string|Buffer} fileContent - The content to write.
 * @throws {Error} If unable to create directories or write the file.
 */
function writeContractSources(filePath, fileContent) {
    // Create directory recursively
    const directoryPath = path.dirname(filePath);
    fs.mkdirSync(directoryPath, { recursive: true });
    fs.writeFileSync(filePath, fileContent, 'utf-8');
}

/* ──────────────────────────────────────────────────────────────────────────── *
 * TRANSACTION CAPTURE
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Retrieve Proxy transactions from mainnet and store them for replay.
 * - Keeps only successful transactions (`isError === '0'`) up to `size`.
 * - Saves transactions into `config.staticConf.transactionsFile`.
 *
 * @param {number} size - Maximum number of successful transactions to keep. 
 *  Default is 10,000. Etherscan won’t give more than 10,000 txs per call.
 * @param {number} [startBlock=1] - Starting block for the search range.
 * @returns {Promise<void>}
 * @throws {Error} If the API/network fails.
 */
async function captureProxyTxs(size = 10000, startBlock = 1) {
    const proxyAddress = config.getDeployedProxyAddr();
    const txList = await queryTransactions(proxyAddress, size, startBlock);

    const ZERO_ADDR_RE = /^0x0{40}$/i;

    const isSuccess = (tx) =>
        tx && (tx.isError === '0' || tx.isError === 0);

    const isContractCreation = (tx) => {
        // Common encodings for creation: missing/empty `to`, "0x", zero address;
        // Etherscan often also sets `contractAddress` on creation.
        const to = tx && tx.to;
        const hasCreationTo =
            to == null ||
            to === "" ||
            to === '' ||
            to === '0x' ||
            ZERO_ADDR_RE.test(String(to));

        const hasContractAddress =
            tx && typeof tx.contractAddress === 'string' && tx.contractAddress.length > 0;

        return hasCreationTo || hasContractAddress;
    };

    const filteredTx = txList.filter((tx) => isSuccess(tx) && !isContractCreation(tx));

    if (filteredTx.length < size) {
        console.log(chalk.yellow("> The Proxy features " + filteredTx.length + " valid transactions"));
    }
    const outFile = config.staticConf.transactionsFile;
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(filteredTx, null, 2), 'utf-8');

    console.log(`> Transactions saved to: ${outFile}`);
}

/**
 * Query Etherscan for a list of transactions involving a given address.
 * Transactions are provided in descending order, latest block first (newest → oldest).
 * Handles empty results internally and always returns an array (possibly empty).
 *
 * @param {string} contractAddress - The address to query.
 * @param {number} size - Maximum number of successful transactions to keep. 
 *  Default is 10,000. Etherscan won’t give more than 10,000 txs per call.
 * @param {number} startBlock - The starting block for the search.
 * @returns {Promise<Array<object>>} A (possibly empty) array of transactions.
 * @throws {Error} If the API or network fails.
 */
async function queryTransactions(contractAddress, size, startBlock) {
    const chainID = 1; // Ethereum Mainnet
    const APIKey = config.getEtherscanKey();
    const url = `https://api.etherscan.io/v2/api?chainid=${chainID}&module=account&action=txlist&address=${contractAddress}&startblock=${startBlock}&endblock=99999999&page=1&offset=${size}&sort=desc&apikey=${APIKey}`;

    let response;
    try {
        response = await fetch(url);
    } catch (err) {
        throw new Error(chalk.red(`Network error contacting Etherscan: ${err.message}`));
    }

    if (!response.ok) {
        throw new Error(
            chalk.red(`Etherscan HTTP ${response.status}: ${response.statusText || 'Unknown error'}`)
        );
    }

    /** @type {{status?: string, message?: string, result?: any}} */
    const body = await response.json();

    /** No transactions */
    if (!body || body.status === '0') {
        return [];
    }

    if (body.status && body.status !== '1') {
        const reason = body.message || 'Unknown API response';
        throw new Error(chalk.red(`Etherscan error: ${reason}`));
    }

    const result = Array.isArray(body.result) ? body.result : [];
    return result;
}

module.exports = {
    downloadContractSources: downloadContractSources,
    captureProxyTxs: captureProxyTxs
};
