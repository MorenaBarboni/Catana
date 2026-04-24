
//External modules
const fs = require('fs');
const path = require('path');
//Catana modules
const config = require('../utils/config');

/**
 * catanaTestEnv
 * --------------
 * This module provides helpers to interact with the internal Hardhat testing
 *  environment created by Catana. Its responsibilities include:
 * - Reading and parsing Hardhat `build-info` files produced during compilation.
 * - Extracting Source ASTs from build-info.
 * - Retrieving ABI and deployed bytecode for specific contracts from Hardhat artifacts.
 *
 * The module expects Catana configuration values from `config.staticConf`:
 * - `catanaHHArtifactsDir`: base directory that contains Hardhat's `artifacts/`.
 * - `testEnvContractsDir`: root directory for Catana contracts.
 * - `DeployedSourcesDir`: destination folder for copied/snapshotted deployed sources.
 */

/*** */


// -----------------------------
// HardHat Build-Info readers
// -----------------------------

/**
 * Read and parse all JSON files in the Hardhat `build-info` folder.
 * @returns {Object.<string, Object>} Mapping from build.info filename → build-info JSON content
 *           This is in the format: {'buildInfoFile1.json': {...},  'buildInfoFile2.json': {...}}
 * @throws {Error} If the folder cannot be read or JSON cannot be parsed.
 */
function getBuildInfoFiles() {
    const buildInfoDir = path.join(config.staticConf.testEnvArtifactsDir, 'build-info');
    const files = fs.readdirSync(buildInfoDir);

    const buildInfoFiles = files.filter((f) => f.endsWith('.json'));
    const buildInfoMap = {};

    for (const file of buildInfoFiles) {
        const filePath = path.join(buildInfoDir, file);
        const fileData = fs.readFileSync(filePath, 'utf8');
        buildInfoMap[file] = JSON.parse(fileData);
    }

    return buildInfoMap;
}

/**
 * Extract the list of contract source file paths from a single build-info JSON.
 * @param {Object} buildInfoMap A JSON mapping: {'buildInfoFile1.json': {...}, ...}
 * build-info filename → build-info content
 * @returns {string[]} Source file paths present in this build-info.
 */
function getSourcesList(buildInfoMap) {
    const sources = buildInfoMap?.input?.sources ?? {};
    return Object.keys(sources);
}

/**
 * Collect ASTs for all sources across all provided build-info JSONs.
 * @param {Object.<string, Object>} buildInfoMap A JSON mapping: {'buildInfoFile1.json': {...}, ...}
 * @returns {object[]} Array of AST objects.
 */
function getAllASTs(buildInfoMap) {
    const asts = [];
    for (const entry in buildInfoMap) {
        const buildInfoFile = buildInfoMap[entry];
        const sources = getSourcesList(buildInfoFile);
        for (const source of sources) {
            const ast = getAST(source, buildInfoFile);
            if (ast) asts.push(ast);
        }
    }
    return asts;
}

/**
 * Get the AST for a specific source within a specific build-info json file 
 * @param {string} source Source path  for which to extract the AST (e.g., 'contracts/FiatTokenV2_1.sol').
 * @param {object} buildInfoFile A parsed build-info file JSON object (e.g.,  'buildInfoFile1.json': {...})
 * @returns {object|null} The source AST if present; otherwise null.
 */
function getAST(source, buildInfoFile) {

    let sourceAST = null;
    if (buildInfoFile.output?.sources[source].ast) {
        sourceAST = buildInfoFile.output.sources[source].ast;
    }
    return sourceAST;
}

/**
 * Filters a list of ASTs by scope.
 * @param {Object[]} astList - A list of ASTs
 * @param {"deployed"|"upgraded"} scope - whether to keep only deployed or upgraded sources
 */
function filterAstsByScope(astList, scope) {

    const isDeployed = (p = "") => {
        // Normalize path and split into segments using OS-specific separator
        const parts = path.normalize(p).split(path.sep).filter(Boolean);

        // Check for "contracts/deployed" sequence
        for (let i = 0; i < parts.length - 1; i++) {
            if (parts[i] === 'contracts' && parts[i + 1] === 'deployed') {
                return true;
            }
        }
        return false;
    };

    return astList.filter((ast) => {
        const deployed = isDeployed(ast.absolutePath);
        return scope === "deployed" ? deployed : !deployed;
    });
}

/**
 * It returns the name and source of the contract where a given state variable was declared,
 * searching only within the provided AST list.
 *
 * @param {Object} sVar - the stateVariable to be analyzed
 * @param {Object[]} astList - a list of ASTs of contract sources
 * @returns {{Object} | null} An object containing the name and the source of the contract where the variable is declared
 */
function getParentSource(sVar, astList) {
    let parentContractData = { contract: null, source: null };

    // Helper: check if this AST belongs to a special library (like OpenZeppelin)
    function isSpecialLibrary(ast) {
        const path = ast?.absolutePath || "";
        return path.includes("@openzeppelin") || path.includes("node_modules/@openzeppelin/");
    }

    for (const ast of astList) {
        // Only process ASTs that have nodes
        if (ast.nodes) {
            for (const node of ast.nodes) {
                // We only care about contract definitions
                if (node.nodeType === 'ContractDefinition') {
                    parentContractData.contract = node.name;

                    // Check if this contract has its own nodes (state vars, funcs, etc.)
                    if (node.nodes) {
                        for (const contractNode of node.nodes) {
                            // Make sure this is a state variable
                            if (contractNode.nodeType === 'VariableDeclaration' && contractNode.stateVariable) {
                                // Check if the variable name matches
                                if (contractNode.name === sVar.name) {

                                    // Only enforce astId match if NOT from a special library
                                    const shouldCheckAstId = !isSpecialLibrary(ast);

                                    if (!shouldCheckAstId || contractNode.id === sVar.astId) {
                                        // Found the parent contract and source
                                        parentContractData.source = ast.absolutePath;

                                        return parentContractData;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Not found
    return null;
}



// -----------------------------
// HardHat artifacts accessors
// -----------------------------
/**
 * Retrieve the ABI for a given contract from Hardhat artifacts.
 * @param {string} contractSourcePath Source path to the smart contract file.
 * @param {string} contractName Contract name as compiled by Hardhat.
 * @returns {Promise<any[]>} The contract ABI.
 */
async function getABI(contractSourcePath, contractName) {
    const { artifacts } = require('hardhat');
    const artifactId = computeArtifactId(contractSourcePath);
    const artifact = await artifacts.readArtifact(`${artifactId}:${contractName}`);
    return artifact.abi;
}

/**
 * Retrieve the deployed bytecode for a given contract from Hardhat artifacts.
 * @param {string} contractSourcePath Source path to the smart contract file.
 * @param {string} contractName Contract name as compiled by Hardhat.
 * @returns {Promise<string>} The deployed bytecode (0x-prefixed hex string).
 */
async function getBytecode(contractSourcePath, contractName) {
    const { artifacts } = require('hardhat');
    const artifactId = computeArtifactId(contractSourcePath);
    const artifact = await artifacts.readArtifact(`${artifactId}:${contractName}`);
    return artifact.deployedBytecode;
}


// -----------------------------
// Internal helpers
// -----------------------------

/**
 * Compute the Hardhat artifact identifier for a contract source path.
 * Example: ".../src/contracts/Bridge.sol" -> "contracts/Bridge.sol"
 * @param {string} contractSourcePath
 * @returns {string} artifactId (POSIX-style path, e.g., "contracts/Bridge.sol")
 */
function computeArtifactId(contractSourcePath) {
    const parts = contractSourcePath.split(path.sep);
    const testEnvContractsDir = config.staticConf.testEnvContractsDir;
    const anchor = path.basename(testEnvContractsDir); // last segment of the configured dir
    const idx = parts.indexOf(anchor);
    // Join from the anchor (inclusive) using POSIX so Hardhat resolves consistently
    return path.posix.join(...parts.slice(idx));
}

module.exports = {
    filterAstsByScope: filterAstsByScope,
    getABI: getABI,
    getAllASTs: getAllASTs,
    getBuildInfoFiles: getBuildInfoFiles,
    getBytecode: getBytecode,
    getParentSource: getParentSource,
    getSourcesList: getSourcesList
};
