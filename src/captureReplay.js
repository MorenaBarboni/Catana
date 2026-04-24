//External modules
const chalk = require('chalk')
const path = require('path');

//Catana modules
const envSetup = require('./utils/envSetup'); //Catana environment setup
const etherscan = require('./services/etherscan');
const logger = require('./logging/logger');
const txSelector = require('./core/transactions/txSelector');
const testingInterface = require('./core/testingInterface');

/**
 * Initialize the Catana environment before replay testing.
 *
 * 1. Clean & re-create the catana results directory.
 * 2. Clean & set up the catana testing environment.
 *
 * @async
 * @param {Function} callback - Function executed after setup is complete.
 * @todo Consider moving report setup into envSetup for consistency.
 */
async function setup(callback) {
    console.log(chalk.yellow.bold("\n> Setting up the testing environment ..."))

    //Clean and Set-up Catana results directory and reports
    envSetup.cleanCatanaDir();
    envSetup.setupCatanaDir();
    logger.setupCatanaReports();

    //Clean and Set-up Catana testing environment
    envSetup.cleanCatanaTestEnv();
    envSetup.setupCatanaTestEnv();

    //Donwload deployed contract sources in the Catana testing environment (if necessary)
    await envSetup.downloadDeployedContractSources();

    console.log();
    callback();
}

/**
 * Capture all Proxy transactions from Mainnet and save them locally.
 *
 * Transactions are stored in `config.staticConf.transactionsFile`.
 *
 * @async
 * @param {number} size - Max number of transactions to fetch.
 * @param {number} [startBlock=1] - Block number to start extraction from.
 */
async function capture(size, startBlock = 1) {
    setup(() => {
        etherscan.captureProxyTxs(size, startBlock)
    })
}


/**
 * Replay transactions on the deployed/upgraded SUT.
 *
 * Strategies:
 * - Pass a specific txHash (starting with "0x") to replay only that transaction.
 * - Pass "all" to replay the entire transaction set.
 * - Pass a strategy name and `k` to replay a filtered subset.
 *
 * @async
 * @param {string} strategy - Replay mode ("0x...", "all", or strategy name).
 * @param {number} [k=1] - Number of transactions to replay (ignored if txHash or "all").
 * @param {number} [poolSize=20] - The size of transaction pool from which the LLM can choose (only if strategy is "llm"). * 
 */
async function replay(strategy, k = 1, poolSize = 20) {
    setup(async () => {
        switch (true) {
            case strategy.startsWith("0x"):
                console.log(chalk.bold.yellow(`> Replaying transaction: ${strategy}`));
                break;

            case strategy === "all":
                console.log(chalk.bold.yellow(`> Replaying all transactions`));
                break;

            case strategy === "llm":
                console.log(chalk.bold.yellow(`> Selecting and Replaying Transactions via LLM:  (n = ${k}, poolSize = ${poolSize})`));
                break;

            default:
                console.log(chalk.bold.yellow(`> Replaying transactions with strategy "${strategy}" (n = ${k})`));
                break;
        }
        const transactions = await txSelector.getTransactionsByStrategy(strategy, k, poolSize, null);
        await runTest(transactions);
    })
}

/**
 * Execute replay tests for a given set of transactions.
 *
 * For each transaction:
 * - Log basic info (hash, function invoked).
 * - Compile contracts (fails fast if compilation errors).
 * - Run replay test via `testingInterface`.
 * - Collect and log execution data (outcome, storage changes, duration).
 * - Write results to CSV reports.
 *
 * @async
 * @param {Array<Object>} transactions - List of transaction objects to replay.
 * @throws If contracts fail to compile.
 */
async function runTest(transactions) {
    for (let i = 0; i < transactions.length; i++) {
        const tx = transactions[i];

        console.log(chalk.yellow(`\n▶ Replaying transaction ${i + 1}/${transactions.length}`));
        console.log(chalk.yellow(`> Hash: ${tx.hash}`));
        console.log(chalk.yellow(`> Invoked function: ${tx.functionName || 'unknown'}`));

        //console.log(chalk.yellow(`Compiling contracts\n`));
        const compileStatus = testingInterface.spawnCompile();
        if (compileStatus != 0) {
            throw Error(chalk.red("Error: Smart Contracts do not compile'"));
        }

        const status = testingInterface.spawnTest(tx, null);

        const txData = logger.readJsonResultField(tx.hash, "tx");
        const outcomeChanges = logger.readJsonResultField(tx.hash, "outcomeChanges");
        const storageChanges = logger.readJsonResultField(tx.hash, "storageChanges");
        const duration = logger.readJsonResultField(tx.hash, "testDuration");

        logger.logCsvResult(tx, txData, outcomeChanges, storageChanges, status, duration);

        if (status === 0) {
            console.info(chalk.green("Replay testing session for " + tx.hash + " passed"));
        } else if (status === 1) {
            console.error(chalk.red("Replay testing session for " + tx.hash + " failed"));
        }
    }
    console.log(chalk.bold.yellow('> Done 👋'));
}


/**
 * Reset the Catana testing environment.
 *
 * Removes and re-creates all test environment directories,
 * ensuring a clean slate for future runs.
 *
 * @async
 * @returns {void}
 */
async function resetTestEnv() {
    envSetup.resetCatanaTestEnv();
}

module.exports = {
    capture: capture,
    replay: replay,
    resetTestEnv: resetTestEnv
};