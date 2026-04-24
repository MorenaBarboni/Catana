/**
 * @fileoverview - services/prompts
 * 
 * This module contains the logic to build prompts for the LLM
 */

/**
 * Top-level factory that assembles the prompt from blocks.
 * @param {Object[]} candidates - the set of candidate transactions
 * @param {number} k - number of transactions to select from the candidates
 * @param {string} upgradeSummary - humanized summary of the upgrade diff
 * @param {string|null} cfgReachability - summary of CFG reachability
*
* @returns {{ system: string, user: string, jsonSchema: Object }}
 */
function buildPrompt(candidates, k, upgradeSummary, cfgReachability) {
    let system, user;

    const task = buildTaskHeader(k, upgradeSummary, cfgReachability);
    const instructions = buildInstructionBlock(k);
    system = [task, instructions].join('\n');

    const contextBlock = buildContextBlock(upgradeSummary, cfgReachability);
    const txBlock = buildTransactionsBlock(candidates);
    user = [contextBlock, txBlock].join('\n');

    const jsonSchema = buildJsonSchema(k);
    return { system, user, jsonSchema };
}



/**
 * Build the task header used.
 * @param {number} k - the number of transactions the LLM must select.
 * @param {string} upgradeSummary - Humanized summary of the upgrade diff.
 * @param {string} cfgReachability - Summary of CFG reachability.
 * @returns {string} - the prompt header.
 *  
 */
function buildTaskHeader(k, upgradeSummary, cfgReachability) {
    const header = `You are evaluating an upgrade to an Ethereum smart contract.
You will be given:\n
`.trim();
    const diff = `- A code DIFF between the OLD and NEW versions of the contract, showing exactly what logic changed.\n`;
    const traces = `- Call traces describing which ABI-level methods may reach the changed function.\n`;
    const transactions = `-  A set of historical mainnet transactions C, representing real user interactions previously executed against the OLD contract.\n`;
    const task = `Your task is to select ${k} transactions from C that best exercise behavior affected by the upgrade, and thus represent the most effective replay test cases for the NEW version of the USC.
.\n`;

    if (upgradeSummary !== null && cfgReachability !== null) {
        return [header, diff, traces, transactions, task].join('\n\n');
    } else if (upgradeSummary !== null && cfgReachability == null) {
        return [header, diff, transactions, task].join('\n\n');
    } else if (upgradeSummary == null && cfgReachability == null) {
        return [header, transactions, task].join('\n\n');
    }
}


/**
 * Build the instruction blocks (system message) according to C-variant.
 * @param {number} k - the number of transactions the LLM must select.
 * @returns {string} - the prompt instruction block.
 *  
 */
function buildInstructionBlock(k) {

    const cotBlock = `
Before selecting any transactions, you MUST internally determine:\n
1. The semantic meaning of the code changes shown in the DIFF.\n
2. Which transactions can plausibly reach or interact with the modified logic (directly or indirectly).\n
3. Which calldata patterns, argument structures, or transaction data are most sensitive to the changed logic.\n
Based on this reasoning, prefer transactions that could behave differently on the NEW contract version compared to the OLD one.
These are transactions that may disclose outcome changes, output changes, or smart contract storage changes (i.e., changes in its state variables).\n
Do NOT follow a fixed scoring system and do not skip this reasoning. Use these internal conclusions to guide your selection decision.
`.trim();

    const outputRulesBlock = `
Output Rules:
- Return a JSON object that strictly matches the provided schema.
- Every txId in the output must exactly match a txId from a transaction in C.
- Output EXACTLY ${k} txId.
- Each txId in the output must be UNIQUE (no duplicates).
- Do NOT invent new txId, change existing ones, or omit required ones.
`.trim();


    return [cotBlock, outputRulesBlock].join('\n\n');

}

/**
 * Build the UPGRADE CONTEXT section according to contextVariant.
 * @param {string} upgradeSummary - Humanized summary of the upgrade diff.
 * @param {string} cfgReachability - Summary of CFG reachability.
 * @return {string} - Rendered context block.
 */
function buildContextBlock(upgradeSummary, cfgReachability) {

    const description = "Context of the Upgrade:\n";
    const diff = `DIFF between the OLD and the NEW version of the contract: ${upgradeSummary}\n`;
    const traces = `CALL TRACES from ABI-level functions to Upgraded code: ${cfgReachability}`;

    if (upgradeSummary == null && cfgReachability == null) {
        return "";
    }
    else if (upgradeSummary !== null && cfgReachability == null) {
        return description + diff;
    }
    else if (upgradeSummary !== null && cfgReachability !== null) {
        return description + diff + traces;
    }
}

/**
 * Renderer for the transactions block.
 * @param {string[]} candidates - The set of candidate transactions.
 * @return {string} - Rendered transactions block.
 */
function buildTransactionsBlock(transactions) {
    const description = `Transactions C:`;
    return [description, transactions].join('\n');
}

/**
 * Build the JSON schema (length-locked, hash regex guard).
 * @returns {Object} - the JSON schema.
 */
function buildJsonSchema() {

    const jsonSchema = {
        "name": "Transactions",
        "type": "object",
        "additionalProperties": false,
        "properties": {
            "selected": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "txId": { "type": "number" }
                    },
                    "required": ["txId"]
                }
            }
        },
        "required": ["selected"]
    };

    return jsonSchema;
}

module.exports = {
    buildPrompt: buildPrompt
};



