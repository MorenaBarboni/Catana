//Responsibility: compute rootDir, staticConf, load catana-config, and expose validated getters (compiler versions, API keys, paths, addresses).

// External modules
const appRoot = require('app-root-path');
require('dotenv').config();
const chalk = require('chalk')
const fs = require("fs");
const path = require("path");

// Catana configuration
const rootDir = appRoot.toString().replaceAll("\\", "/");
const catanaConfig = require(rootDir + "/catana-config");

// Static paths used in Catana
const staticConf = {
    catanaDir: path.join(rootDir, "catana"),
    transactionsDir: path.join(rootDir, "catana", "transactions"),
    transactionsFile: path.join(rootDir, "catana", "transactions", "transactions.json"),
    llmDir: path.join(rootDir, "catana", "llm"),
    llmPromptDir: path.join(rootDir, "catana", "llm", "prompt"),
    llmResponseDir: path.join(rootDir, "catana", "llm", "response"),
    cfgFile: path.join(rootDir, "cfg.dot"),
    resultsDir: path.join(rootDir, "catana", "results"),
    resultsCsvFile: path.join(rootDir, "catana", "results", "results.csv"),
    resultsJsonFile: path.join(rootDir, "catana", "results", "results.json"),
    catanaInstallPath: path.join(rootDir, "node_modules", "@morenabarboni", "catana"),
    testEnvPath: path.join(rootDir, "node_modules", "@morenabarboni", "catana", "testEnv"),
    testEnvContractsDir: path.join(rootDir, "node_modules", "@morenabarboni", "catana", "testEnv", "contracts"),
    testEnvOpenZeppelinDir: path.join(rootDir, "node_modules", "@morenabarboni", "catana", "testEnv", "@openzeppelin"),
    testEnvContractsDirRelative: path.join("contracts"),
    testEnvDeployedDir: path.join(rootDir, "node_modules", "@morenabarboni", "catana", "testEnv", "contracts", "deployed"),
    testEnvDeployedDirRelative: path.join("contracts", "deployed"),
    testEnvArtifactsDir: path.join(rootDir, "node_modules", "@morenabarboni", "catana", "testEnv", "artifacts"),
    testEnvCacheDir: path.join(rootDir, "node_modules", "@morenabarboni", "catana", "testEnv", "cache"),
    testEnvNetworkCacheDir: path.join(rootDir, "node_modules", "@morenabarboni", "catana", "testEnv", ".cache"),
    testEnvHHConfig: path.join(rootDir, "node_modules", "@morenabarboni", "catana", "testEnv", "hardhat.config.js"),
    contractsGlob: '/**/*.sol',
    packageManagerGlob: ['/package-lock.json', '/yarn.lock'],
}

/* ──────────────────────────────────────────────────────────────────────────── *
 * GETTERS FOR THE CATANA-CONFIG.JS
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Get the address of deployed proxy contract from the catana-config.js
 * @returns {string} the address of the deployed proxy contract
 * @throws {Error} if the DeployedProxyAddr field is missing
 */
function getDeployedProxyAddr() {
    return requireConfig("DeployedProxyAddr");
}

/**
 * Get the address of deployed logic contract from the catana-config.js
 * @returns {string} the address of the deployed logic contract
 * @throws {Error} if the DeployedLogicAddr field is missing
 */
function getDeployedLogicAddr() {
    return requireConfig("DeployedLogicAddr");
}

/**
 * Get the relative path to the user's proxy contract from the catana-config.js
 * @returns {string} the path to the proxy contract (e.g., Proxy.sol, ./subDir/Proxy.sol)
 * @throws {Error} if the ProxyPath field is missing
 */
function getProxyPath() {
    let proxyPath = requireConfig("ProxyPath");
    let normalizedProxyPath = path.normalize(proxyPath);

    if (!fs.existsSync(path.join(rootDir, getContractsDir(), normalizedProxyPath))) {
        throw Error(chalk.red("Your specified 'ProxyPath'", proxyPath, "does not exist"));
    }

    return normalizedProxyPath;
}

/**
 * Get the relative path to the user's logic contract from the catana-config.js
 * @returns {string} the path to the proxy contract (e.g., Logic.sol, ./subDir/Logic.sol)
 * @throws {Error} if the LogicPath field is missing
 */
function getLogicPath() {
    let logicPath = requireConfig("LogicPath");
    let normalizedLogicPath = path.normalize(logicPath);

    if (!fs.existsSync(path.join(rootDir, getContractsDir(), normalizedLogicPath))) {
        throw Error(chalk.red("Your specified 'LogicPath'", logicPath, "does not exist"));
    }

    return normalizedLogicPath;
}

/**
 * Get the relative path to the user's core logic contract from the catana-config.js
 * @returns {string} the path to the proxy contract (e.g., CoreLogic.sol, ./subDir/CoreLogic.sol)
 * @throws {Error} if the CoreLogicPath field is missing
 */
function getCoreLogicPath() {

    let coreLogicPath = requireConfig("CoreLogicPath");
    let normalizedCoreLogicPath = path.normalize(coreLogicPath);

    if (!fs.existsSync(path.join(rootDir, getContractsDir(), normalizedCoreLogicPath))) {
        throw Error(chalk.red("Your specified 'CoreLogicPath'", coreLogicPath, "does not exist"));
    }

    return normalizedCoreLogicPath;
}

/**
 * Get the list of Solidity compiler versions from the catana-config.js
 * @returns {string[]} the array of Solidity compiler versions
 * @throws {Error} if the compilerVersion field is missing
 */
function getCompilerVersion() {
    return requireConfig("compilerVersion", Array.isArray);
}

/**
 * Get the JsonRpcURL url for forking purposes
 * @returns {string} the JsonRpcURL (infura by default)
 * @throws {Error} if the JsonRpcURL field is missing from the catana-config.js.
 */
function getJsonRpcURL() {
    return requireConfig("jsonRpcUrl");
}

/**
 * Get the user's preferred LLM 
 * @returns {string} the LLM
 * @throws {Error} if the LLM is not present
 */
function getModel() {
    return requireConfig("model");
}

/**
 * Get the list of state variable names to skip during upgrade analysis from the catana-config.js
 * @returns {string[]} the array of state variable names to skip
 * @throws {Error} if the stateVarsBlacklist field is missing
 */
function getStateVarsBlacklist() {
    return requireConfig("stateVarsBlacklist", Array.isArray);
}

/**
 * Get the relative path to the directory where the user stores contract sources from the catana-config.js
 * @returns {string} the path to the contract directory with the contract sources (e.g., './contracts')
 * @throws {Error} if the ContractsDir field is missing in the catana-config.js
 */
function getContractsDir() {
    const contractsDir = requireConfig("ContractsDir");

    const fullPath = path.join(rootDir, contractsDir);
    if (!fs.existsSync(fullPath)) {
        throw Error(chalk.red("Your specified 'ContractsDir' folder", contractsDir, "does not exist"));
    }

    return path.normalize(contractsDir);
}

/**
 * Retrieve and validate a required field from the catana configuration.
 *
 * This helper centralizes validation logic for `catana-config.js`, ensuring that
 * required fields exist and optionally satisfy a custom validator function.
 *
 * @template T
 * @param {string} field - The name of the configuration field (e.g., "model", "compilerVersion").
 * @param {(value: any) => boolean} [validator] - Optional validation function. Defaults to truthy check.
 * @returns {T} The validated configuration value.
 * @throws {Error} If the field is missing or fails validation.
 */
function requireConfig(field, validator = (v) => !!v) {
    const value = catanaConfig[field];
    if (!validator(value)) {
        throw Error(chalk.red(`Invalid or missing '${field}' in catana-config.js`));
    }
    return value;
}

/* ──────────────────────────────────────────────────────────────────────────── *
 * GETTERS FOR THE .ENV FILE
 * ──────────────────────────────────────────────────────────────────────────── */


/**
 * Get the user's Infura project key from the catana-config.js
 * @returns {string} the Infura project key
 * @throws {Error} if the INFURA_KEY field is missing from the catana-config.js.
 */
function getInfuraKey() {
    return requireEnv("INFURA_KEY");
}

/**
 * Get the user's Etherscan API key from the catana-config.js
 * @returns {string} the Etherscan API key
 * @throws {Error} if the ETHERSCAN_KEY field is missing from the catana-config.js.
 */
function getEtherscanKey() {
    return requireEnv("ETHERSCAN_KEY");
}

/**
 * Get the user's OpenAI Api Key from the catana-config.js
 * @returns {string} the OpenAI API key
 * @throws {Error} if the OPENAI_KEY field is missing from the catana-config.js.
 */
function getOpenAIKey() {
    return requireEnv("OPENAI_API_KEY");
}

/**
 * Retrieve and validate a required environment variable.
 *
 * This helper ensures that a given environment variable is defined and non-empty.
 * It throws a descriptive error if the variable is missing, making configuration
 * issues fail fast during initialization.
 *
 * @param {string} name - The name of the environment variable (e.g., "INFURA_KEY").
 * @returns {string} The value of the environment variable.
 * @throws {Error} If the environment variable is undefined, null, or an empty string.
 */
function requireEnv(name) {
    const value = process.env[name];
    if (!value) {
        throw Error(chalk.red(`Missing env var '${name}'`));
    }
    return value;
}


/* ──────────────────────────────────────────────────────────────────────────── *
 * LOCAL USER TEST ENV PATHS 
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Get the path to the proxy contract in the user's local testing environment.
 * @returns {string} the relative path to the proxy contract in the
 *  user's local testing environment (e.g., contracts/Proxy.sol)
 */
function getProxyPathInUserEnv() {
    const contractsDir = getContractsDir();
    const proxyPath = getProxyPath();
    return path.join(contractsDir, proxyPath);
}
/**
 * Get the path to the logic contract in the user's local testing environment.
 * @returns {string} the relative path to the logic contract in the
 *  user's local testing environment (e.g., contracts/Logic.sol)
 */
function getLogicPathInUserEnv() {
    const contractsDir = getContractsDir();
    const logicPath = getLogicPath();
    return path.join(contractsDir, logicPath);
}

/* ──────────────────────────────────────────────────────────────────────────── *
 * CATANA TEST ENV PATHS 
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Get the path to the user's proxy contract in the Catana testEnv.
 * @returns {string} the absolute path to the proxy contract in the Catana testEnv 
 * (e.g., rootDir/node_modules/.../contracts/Proxy.sol)
 */
function getProxyPathInTestEnv() {
    const proxyPath = getProxyPath();
    return path.join(staticConf.testEnvContractsDir, proxyPath);
}

/**
 * Get the path to the user's upgraded logic contract in the Catana testEnv.
 * @returns {string} the absolute path to the logic contract in the Catana testEnv
 *  (e.g., rootDir/node_modules/.../contracts/Logic.sol)
 */
function getUpgradedLogicPathInTestEnv() {
    const logicPath = getLogicPath();
    return path.join(staticConf.testEnvContractsDir, logicPath);
}

/**
 * Get the path to the user's upgraded logic contract in the Catana testEnv.
 * @returns {string} the absolute path to the logic contract in the Catana testEnv
 *  (e.g., rootDir/node_modules/.../contracts/Logic.sol)
 */
function getUpgradedCoreLogicPathInTestEnv() {
    const coreLogicPath = getCoreLogicPath();
    return path.join(staticConf.testEnvContractsDir, coreLogicPath);
}

/**
 * Get the relative path to the user's upgraded logic contract in the Catana testEnv.
 * This is equal to getLogicPathInUserEnv, but it is kept for consistency.
 * @returns {string} the absolute path to the logic contract in the Catana testEnv
 *  (e.g., ./contracts/Logic.sol)
 */
function getUpgradedLogicPathInTestEnvRelative() {
    const logicPath = getLogicPath();
    return path.join(staticConf.testEnvContractsDirRelative, logicPath);
}

/**
 * Get the path to the deployed proxy contract in the Catana testEnv.
 * @returns {string} the absolute path to the deployed proxy contract in the Catana testEnv
 * (e.g., rootDir/node_modules/.../contracts/deployed/Proxy.sol)
 */
function getDeployedProxyPathInTestEnv() {
    const testEnvDeployedDir = staticConf.testEnvDeployedDir;
    const proxyPath = getProxyPath();
    return path.join(testEnvDeployedDir, proxyPath);
}

/**
 * Get the path to the deployed logic contract in the Catana testEnv.
 * @returns {string} the absolute path to the deployed logic contract in the Catana testEnv
 *  (e.g., rootDir/node_modules/.../contracts/deployed/Logic.sol)
 */
function getDeployedLogicPathInTestEnv() {
    const testEnvDeployedDir = staticConf.testEnvDeployedDir;
    const logicPath = getLogicPath();
    return path.join(testEnvDeployedDir, logicPath);
}

/**
 * Get the path to the core deployed logic contract in the Catana testEnv.
 * @returns {string} the absolute path to the deployed logic contract in the Catana testEnv
 *  (e.g., rootDir/node_modules/.../contracts/deployed/Logic.sol)
 */
function getDeployedCoreLogicPathInTestEnv() {
    const testEnvDeployedDir = staticConf.testEnvDeployedDir;
    const coreLogicPath = getCoreLogicPath();
    return path.join(testEnvDeployedDir, coreLogicPath);
}


/**
 * Get the relative path to the deployed logic contract in the Catana testEnv.
 * @returns {string} the relative path to the deployed logic contract in the Catana testEnv
 *  (e.g., ./contracts/deployed/Logic.sol )
 * @todo - rendere consistente la normenclatura di staticConf.testEnvDeployedDir -> riferire testEnv
 */
function getDeployedLogicPathInTestEnvRelative() {
    const testEnvDeployedDirRelative = staticConf.testEnvDeployedDirRelative;
    const logicPath = getLogicPath();
    return path.join(testEnvDeployedDirRelative, logicPath);
}


/**
 * Gets the path of an upgraded contract in the Catana TestEnv.
 * Example:
 *   Input:  "contracts/deployed/Paladin.sol"
 *   Output: "contracts/Paladin.sol"
 *
 * For OpenZeppelin contracts (e.g. "contracts/deployed/@openzeppelin/..."),
 * the function strips the "contracts/deployed/" prefix entirely, returning:
 *   Input:  "contracts/deployed/@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol"
 *   Output: "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol"
 *
 * @param {string} deployedPathInTestEnv - The path to a deployed contract source.
 * @returns {string} The path to the corresponding upgraded version.
 */
function resolveUpgradedPathInTestEnv(deployedPathInTestEnv) {
    if (!deployedPathInTestEnv || typeof deployedPathInTestEnv !== "string") {
        return deployedPathInTestEnv;
    }

    // Handle OpenZeppelin paths specially
    if (deployedPathInTestEnv.includes("@openzeppelin")) {
        // Remove everything before "@openzeppelin"
        const openzeppelinIndex = deployedPathInTestEnv.indexOf("@openzeppelin");
        return deployedPathInTestEnv.slice(openzeppelinIndex);
    }

    // Default behavior: just remove the "/deployed/" segment
    return deployedPathInTestEnv.replace(/\/deployed(\/|$)/, '/');
}


/** Other path utilities */

/**
* Get the name of the Proxy Contract (e.g.: "Proxy")
* It is based on the ProxyPath provided by the user in the catana-config.js
* @returns {string} the name of the Proxy contract 
*/
function getProxyFileName() {
    return getContractFileName(getProxyPath());
}

/**
* Get the name of the Logic Contract (e.g.: "Logic")
* It is based on the LogicPath provided by the user in the catana-config.js
* @returns {string} the name of the Logic contract 
*/
function getLogicFileName() {
    return getContractFileName(getLogicPath());
}

/**
 * Get the top-level directory name from a given path.
 *
 * Example:
 * - "/absolute/path/to/Proxy.sol" → "absolute"
 *
 * @param {string} sourcePath - The file or directory path.
 * @returns {string|null} The name of the top-level directory, or null if none exists.
 */
function getRootDir(sourcePath) {
    const normalizedPath = path.normalize(sourcePath);
    const segments = normalizedPath.split(path.sep).filter(Boolean);

    // Return the first segment if it exists, otherwise null
    return segments.length > 0 ? segments[0] : null;
}

/**
* Extracts a contract file name from its source path
* @param {string} sourcePath - the  source path of the contract (e.g.: ./contracts/Proxy.sol)
* @returns the name of the contract (e.g.: Proxy)
*/
function getContractFileName(sourcePath) {
    let contractName = path.basename(sourcePath);
    contractName = contractName.replace(/\.sol$/, '');
    return contractName;
}

module.exports = {
    staticConf,
    getCoreLogicPath,
    getCompilerVersion,
    getDeployedProxyAddr,
    getDeployedLogicAddr,
    getInfuraKey,
    getEtherscanKey,
    getOpenAIKey,
    getJsonRpcURL,
    getModel,
    getProxyFileName,
    getProxyPath,
    getProxyPathInTestEnv,
    getDeployedProxyPathInTestEnv,
    getDeployedCoreLogicPathInTestEnv,
    getProxyPathInUserEnv,
    getLogicFileName,
    getUpgradedLogicPathInTestEnv,
    getUpgradedCoreLogicPathInTestEnv,
    getUpgradedLogicPathInTestEnvRelative,
    getLogicPathInUserEnv,
    getStateVarsBlacklist,
    getLogicPath,
    getContractsDir,
    getDeployedLogicPathInTestEnv,
    getDeployedLogicPathInTestEnvRelative,
    resolveUpgradedPathInTestEnv,
    rootDir
};
