const fs = require('fs');
const config = require('../utils/config');
const path = require("path");

/**
 * @fileoverview - logging/logger
* Logging helpers for Catana replay sessions.
 *
 * Responsibilities:
 * - Setup result reports
 * - Append per-transaction results to a CSV report.
 * - Persist rich per-transaction data to a JSON report.
 */


/**
 * Initialize Catana reporting files.
 *
 * Creates/overwrites:
 * - `resultsCsvFile` with a header row describing replay result fields.
 * - `resultsJsonFile` with an empty JSON object.
 *
 * @sideeffect Writes files under `config.staticConf.*`.
 * @throws If file write fails.
 */
function setupCatanaReports() {

    let headers = ['transaction', 'function', 'input', 'value', 'hasOutcomeChanged', 'outcomeBefore', 'outcomeAfter',
        'hasStorageChanged', 'storageChanges', 'replayOutcome', 'replayResult', 'replayStatusCode', 'duration\n'];

    fs.writeFileSync(config.staticConf.resultsCsvFile, headers.join("$"), function (err) {
        if (err) return console.log(err);
    })
    fs.writeFileSync(config.staticConf.resultsJsonFile, "{}", function (err) {
        if (err) return console.log(err);
    });
}

/* ──────────────────────────────────────────────────────────────────────────── *
 * CSV REPORT
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Append a single replay result row to the CSV report.
 *
 * @param {Object} transaction - Original tx (must include `hash`).
 * @param {Object} txData - Decoded tx metadata ({ functionName, input[], value }).
 * @param {Object|null} outcomeChanges - Diff of call/return values (nullable).
 * @param {Array|null} storageChanges - List of storage diffs (nullable).
 * @param {number} statusCode - Low-level status code from the replay run.
 * @param {string|number} duration - Duration to log (already formatted).
 * @sideeffect Appends a line to `config.staticConf.resultsCsvFile`.
 */
function logCsvResult(transaction, txData, outcomeChanges, storageChanges, statusCode, duration) {
    const reportPath = config.staticConf.resultsCsvFile;

    const hasStorageChanged = storageChanges && storageChanges.length > 0;
    const hasOutcomeChanged = outcomeChanges && Object.keys(outcomeChanges).length > 0 && !outcomeChanges.isEqual;
    if (outcomeChanges) {
        if (outcomeChanges.valueBefore = "") outcomeChanges.valueBefore = "\"\""
        if (outcomeChanges.valueAfter = "") outcomeChanges.valueAfter = "\"\""
    }

    const replayStatusCode = mapStatusCodeToLabel(statusCode);
    const replayOutcome = mapChangesToLabel(hasOutcomeChanged, hasStorageChanged, replayStatusCode)

    const row = [transaction.hash, txData.functionName, JSON.stringify(txData.input), txData.value,
        hasOutcomeChanged, outcomeChanges ? outcomeChanges.valueBefore : null, outcomeChanges ? outcomeChanges.valueAfter : null,
        hasStorageChanged, JSON.stringify(storageChanges), replayOutcome, replayStatusCode, statusCode, duration + '\n'].join("$");

    appendToFile(reportPath, row);
}

/* ──────────────────────────────────────────────────────────────────────────── *
 * JSON REPORT
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Upsert the result object for the given transaction into the JSON report.
 *
 * @param {Object} transaction - Original tx (must include `hash`, `functionName`, `value`).
 * @param {Object} decodedTransaction - Ethers.js parsed tx (fragment/args).
 * @param {Object|null} outcomeChanges - Diff of call/return values (nullable).
 * @param {Array|null} storageChanges - List of storage diffs (nullable).
 * @param {boolean} result - High-level outcome (e.g., passed/failed).
 * @param {number} statusCode - Low-level status code from the replay run.
 * @param {number} duration - Duration in ms.
 * @sideeffect Writes to `config.staticConf.resultsJsonFile`.
 */
function logJsonResult(transaction, decodedTransaction, outcomeChanges, storageChanges, result, statusCode, duration) {
    const resultsJsonFile = config.staticConf.resultsJsonFile;
    const resultsJsonContent = readJSONFile(resultsJsonFile);

    let txResult = buildJsonResult(transaction, decodedTransaction, outcomeChanges, storageChanges, result, statusCode, duration);

    resultsJsonContent[transaction.hash] = txResult;

    try {
        fs.writeFileSync(resultsJsonFile, JSON.stringify(resultsJsonContent, null, 2), 'utf8');
    } catch (err) {
        console.error(err);
    }

    //console.log(`> Result logged for transaction ${transaction.hash}`);
}

/* ──────────────────────────────────────────────────────────────────────────── *
 * RESULT OBJECT BUILDERS & READERS
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Build the JSON object representing a single replay result.
 *
 * @param {Object} transaction - Original tx ({ hash, functionName, value }).
 * @param {Object} decodedTransaction - Ethers.js decoded tx ({ fragment, args }).
 * @param {Object|null} outcomeChanges - Diff of outputs/state view (nullable).
 * @param {Array|null} storageChanges - List of storage diffs (nullable).
 * @param {boolean} result - High-level outcome.
 * @param {number} statusCode - Low-level status code.
 * @param {number} duration - Duration in ms.
 * @returns {Object} Result payload ready to persist.
 */
function buildJsonResult(transaction, decodedTransaction, outcomeChanges, storageChanges, result, statusCode, duration) {
    //Transaction data 
    let txData = {
        "hash": transaction.hash,
        "functionName": transaction.functionName,
        "input": [],
        "value": transaction.value
    }
    //Transaction arguments
    for (let i = 0; i < decodedTransaction.fragment.inputs.length; i++) {
        let paramData = {}
        const paramName = decodedTransaction.fragment.inputs[i].name;
        const paramDecodedValue = decodedTransaction.args[i];
        paramData[paramName] = String(paramDecodedValue);
        txData.input.push(paramData);
    }

    let jsonResult = {
        "replayOutcome": result,
        "statusCode": statusCode,
        "tx": txData,
        "outcomeChanges": outcomeChanges,
        "storageChanges": storageChanges,
        "testDuration": getTimestamp(duration)
    }

    return jsonResult
}


/**
 * Read back a specific field for a transaction from the JSON report.
 *
 * @param {string} txHash - Transaction hash.
 * @param {string} field - Field name to read (e.g., "tx", "outcomeChanges").
 * @returns {*} Field value or null if not found.
 */
function readJsonResultField(txHash, field) {
    const jsonData = readJSONFile(config.staticConf.resultsJsonFile);
    const txData = jsonData[txHash];

    if (txData && txData !== undefined) {
        return txData[field];
    }

    return null;
}


/* ──────────────────────────────────────────────────────────────────────────── *
 * LOGGING FOR LLM-BASED TRANSACTION SELECTION
 * ──────────────────────────────────────────────────────────────────────────── */


/**
 * Save the generated LLM prompt to a file.
 * @param {string} prompt - The prompt to save.
 * @param {string} prompt - The timestamp.
 */
function saveLLMPrompt(prompt, timestamp) {
    const { llmPromptDir } = config.staticConf;
    let fileNameParts = [`prompt`, timestamp];
    const fileName = fileNameParts.join('-') + '.json';
    const filePath = path.join(llmPromptDir, fileName);

    try {
        fs.writeFileSync(filePath, JSON.stringify(prompt, null, 2));
        console.log(`Prompt saved to: ${filePath}`);
    } catch (err) {
        console.error(`Failed to save prompt: ${err.message}`);
        throw err;
    }
}

/* ============================================================
 * SAVE SINGLE RESPONSE to JSON
 * ============================================================
 */

/**
 * Save the generated response to a file.
 * @param {Object} response - The parsed response to save.
 * @param {string} timestamp - The timestamp acting as an id.
 */
function saveLLMResponse(response, timestamp) {
    const { llmResponseDir } = config.staticConf;
    let fileNameParts = [`response`, timestamp];

    const fileName = fileNameParts.join('-') + '.json';
    const filePath = path.join(llmResponseDir, fileName);

    try {
        fs.writeFileSync(filePath, JSON.stringify(response, null, 2));
        console.log(`Response saved to: ${filePath}`);
    } catch (err) {
        console.error(`Failed to save response: ${err.message}`);
        throw err;
    }
}


/* ──────────────────────────────────────────────────────────────────────────── *
 * UTILITIES
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Convert duration in ms to a compact "hh.mm.ss" timestamp.
 *
 * @param {number} duration - Duration in milliseconds.
 * @returns {string} Timestamp string in "hh.mm.ss" format.
 */
function getTimestamp(duration) {
    let hours = Math.floor(duration / (1000 * 60 * 60));
    let minutes = Math.floor((duration % (1000 * 60 * 60)) / (1000 * 60));
    let seconds = Math.floor((duration % (1000 * 60)) / 1000);

    return hours + "." + minutes + "." + seconds;
}

/**
 * Map a low-level status code to a canonical label.
 *
 * @param {number|null} statusCode - Replay status code.
 * @returns {string} Canonical label for the status code.
 */
function mapStatusCodeToLabel(statusCode) {
    switch (statusCode) {
        case 0: return "success-passed"; //succesfful replay session without changes
        case 1: return "success-failed"; //succesfful replay session with changes
        case 2: return "error-timeout-on-deployed"; //timeout on original contract
        case 3: return "error-timeout-on-upgraded"; //timeout on upgraded contract
        case 4: return "error-missing-outcome"; //error in the transaction outcome
        case 10: return "not-executed"; //uncompilable contract
        case null: return "not-executed"; // replay session not executed
        default: return "error-unknown";  // unknown error
    }
}

/**
 * Summarize replay outcome based on diffs and status.
 *
 * @param {boolean} hasOutcomeChanged - Whether call/return values changed.
 * @param {boolean} hasStorageChanged - Whether storage changed.
 * @param {number|string} replayStatusCode - Canonical status label or code.
 * @returns {string} One of: unknown | outcome-storage-changed | outcome-changed | storage-changed | none-changed
 */
function mapChangesToLabel(hasOutcomeChanged, hasStorageChanged, replayStatusCode) {
    let replayOutcome;

    if (replayStatusCode !== 0 && replayStatusCode !== 1) {
        replayOutcome = "unknown";
    } else if (hasOutcomeChanged && hasStorageChanged) {
        replayOutcome = "outcome-storage-changed";
    } else if (hasOutcomeChanged) {
        replayOutcome = "outcome-changed";
    } else if (hasStorageChanged) {
        replayOutcome = "storage-changed";
    } else {
        replayOutcome = "none-changed";
    }
    return replayOutcome;
}

/**
 * Read and parse a JSON file (sync).
 *
 * @param {string} filePath - Path to the JSON file.
 * @returns {Object|{}} Parsed object, or an empty JSON on error.
 */
function readJSONFile(filePath) {
    let jsonData = {};
    try {
        const data = fs.readFileSync(filePath, 'utf8');
        jsonData = JSON.parse(data);
    } catch (err) {
        console.error('Error reading or parsing the file:', err);
    }
    return jsonData;
}

/**
 * Append a row to a text/CSV file.
 *
 * @param {string} filePath - Destination file path.
 * @param {string} row - Already-formatted row (include trailing newline if needed).
 * @throws If the file does not exist.
 * @sideeffect Appends to the file on disk.
 */
function appendToFile(filePath, row) {
    try {
        fs.appendFileSync(filePath, row);
    } catch (err) {
        console.error(err);
    }
}


module.exports = {
    getTimestamp: getTimestamp,
    logCsvResult: logCsvResult,
    logJsonResult: logJsonResult,
    saveLLMResponse: saveLLMResponse,
    saveLLMPrompt: saveLLMPrompt,
    readJsonResultField: readJsonResultField,
    setupCatanaReports: setupCatanaReports
};