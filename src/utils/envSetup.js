// Internal modules
const config = require("./config");
const etherscan = require("../services/etherscan");

// External modules
const fs = require("fs");
const fsExtra = require("fs-extra");
const path = require("path");


/**
 * @fileoverview - utils/envSetup
 * Catana environment setup utilities.
 *
 * Responsibilities:
 * - Create/clean the results area used by Catana runs.
 * - Prepare/clean/reset the Hardhat-based Catana test environment.
 */


/* ──────────────────────────────────────────────────────────────────────────── *
 * CATANA RESULTS DIRECTORY
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Ensure the Catana results directory tree exists and is initialized.
 *
 * Creates (if missing):
 * - `catanaDir`
 * - `transactionsDir`
 * - `transactionsDir/transactions.json`
 * - `llmDir`
 * - `llmPromptDir`
 * - `llmResponseDir`  
 * - `resultsDir`
 */
function setupCatanaDir() {
  let resultDirs = [
    config.staticConf.catanaDir,
    config.staticConf.transactionsDir,
    config.staticConf.llmDir,
    config.staticConf.llmPromptDir,
    config.staticConf.llmResponseDir,
    config.staticConf.resultsDir
  ];

  // Create directories if missing 
  resultDirs.forEach((dir) => fsExtra.ensureDirSync(dir));

  // Initialize transactions file if it doesn't exist
  if (!fs.existsSync(config.staticConf.transactionsFile)) {
    fsExtra.ensureFileSync(config.staticConf.transactionsFile);
    fs.writeFileSync(config.staticConf.transactionsFile, JSON.stringify({}, null, 2), "utf-8");
  }
}

/**
 * Empty the Catana results directory.
 * Leaves the directory itself in place but removes its contents.
 */
function cleanCatanaDir() {
  const dir = config.staticConf.resultsDir;
  if (fs.existsSync(dir)) {
    console.log(`- Cleaning results directory: ${dir}`);
    fsExtra.emptyDirSync(dir);
  }
}

/* ──────────────────────────────────────────────────────────────────────────── *
 * CATANA TEST ENV (HARDHAT)
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Prepare the Catana Hardhat test environment.
 *
 * Creates (recursively if needed):
 * - `testEnvContractsDir`
 * - `testEnvDeployedDir`
 *
 * Then:
 * 1) Copies the user's contracts into `testEnvContractsDir`.
 * 2) Generates a Hardhat config matching the required compiler versions.
 *
 * @async
 * @returns {Promise<void>}
 * @sideeffect Creates directories/files and copies project sources.
 * @throws If directory creation/copying/generation fails.
 */
async function setupCatanaTestEnv() {

  console.log("- Preparing Catana TestEnv: ",
    path.basename(config.staticConf.testEnvContractsDir) + ",",
    path.basename(config.staticConf.testEnvDeployedDir) + ","
  );

  // List of directories to set up
  let dirsToSetup = [
    config.staticConf.testEnvContractsDir,
    config.staticConf.testEnvDeployedDir
  ];

  // Ensure required directories exist and create them
  dirsToSetup.forEach((dir) => fsExtra.ensureDirSync(dir));

  // Copy smart contracts from the user's test environment to Catana's test environment
  console.log("--- Copying ", path.join(config.rootDir, config.getContractsDir(), " into testEnv"));
  fsExtra.copySync(config.getContractsDir(), config.staticConf.testEnvContractsDir, { overwrite: true, errorOnExist: false });

  // --- Handle @openzeppelin --------------------------------------------------
  const openZeppelinDir = path.join(config.rootDir, "@openzeppelin");

  if (fsExtra.existsSync(openZeppelinDir)) {
    const destDir = path.join(config.staticConf.testEnvPath, "@openzeppelin");
    console.log("--- Copying @openzeppelin contracts into testEnv");
    fsExtra.copySync(openZeppelinDir, destDir, { overwrite: true, errorOnExist: false });
  }

  //Create HardHat-config file with the right compiler version
  console.log("--- Generating HardHat config for Solidity version(s)", config.getCompilerVersion())
  generateHardhatConfig();
}

/**
 * Clean volatile parts of the Catana test environment.
 *
 * Cleans:
 * - `testEnvContractsDir`
 * - `testEnvDeployedDir`
 * - `testEnvArtifactsDir` 
 * - `testEnvCacheDir`
 * - `testEnvOpenZeppelinDir` (if needed)  
 *
 * Does NOT clean:
 * - `testEnvNetworkCacheDir` (kept to speed up tx replays)
 * - any fork/network caches beyond the above
 */
function cleanCatanaTestEnv() {
  console.log("- Cleaning Catana TestEnv: ",
    path.basename(config.staticConf.testEnvContractsDir) + ",",
    path.basename(config.staticConf.testEnvDeployedDir) + ",",
    path.basename(config.staticConf.testEnvArtifactsDir) + ",",
    path.basename(config.staticConf.testEnvCacheDir)
  );
  // List of directories to set up or clean
  let dirsToClean = [
    config.staticConf.testEnvContractsDir,
    config.staticConf.testEnvDeployedDir,
    config.staticConf.testEnvArtifactsDir,
    config.staticConf.testEnvCacheDir,
    config.staticConf.testEnvOpenZeppelinDir
  ];

  dirsToClean.forEach((dir) => {
    if (fs.existsSync(dir)) {
      fsExtra.emptyDirSync(dir);
    }
  });
}


/**
 * Fully reset the Catana test environment.
 *
 * Cleans all test environment directories so that subsequent runs start fresh.
 * Affected directories:
 * - `testEnvDeployedDir`
 * - `testEnvContractsDir`
 * - `testEnvArtifactsDir`
 * - `testEnvCacheDir`
 * - `testEnvNetworkCacheDir`
 * - `testEnvOpenZeppelinDir` (if needed)  
 */
function resetCatanaTestEnv() {

  console.log("- Resetting Catana TestEnv: ",
    path.basename(config.staticConf.testEnvContractsDir) + ",",
    path.basename(config.staticConf.testEnvDeployedDir) + ",",
    path.basename(config.staticConf.testEnvArtifactsDir) + ",",
    path.basename(config.staticConf.testEnvCacheDir) + ",",
    path.basename(config.staticConf.testEnvNetworkCacheDir)+ ",", 
    path.basename(config.staticConf.testEnvOpenZeppelinDir)
  );

  // List of directories to set up or clean
  let dirsToClean = [
    config.staticConf.testEnvDeployedDir,
    config.staticConf.testEnvContractsDir,
    config.staticConf.testEnvArtifactsDir,
    config.staticConf.testEnvCacheDir,
    config.staticConf.testEnvNetworkCacheDir,
    config.staticConf.testEnvOpenZeppelinDir
  ];

  dirsToClean.forEach(dir => {
    if (fs.existsSync(dir)) {
      fsExtra.emptyDirSync(dir);
    }
  });
}

/**
 * Download verified sources for deployed contracts into the Catana test environment.
 *
 * If sources already exist at the expected paths, no download occurs.
 * Uses `etherscan.downloadDeployedContractSources(address, outDir)`.
 *
 * @async
 * @returns {Promise<void>}
 * @sideeffect Writes contract sources to `testEnvDeployedDir`.
 * @throws If Etherscan download fails.
 */
async function downloadDeployedContractSources() {

  //Contract File Names
  const proxyName = config.getProxyFileName();
  const logicName = config.getLogicFileName();

  //Deployed Contract Addresses
  const DeployedProxyAddr = config.getDeployedProxyAddr();
  const DeployedLogicAddr = config.getDeployedLogicAddr();

  //Catana Test Env where to save sources
  const testEnvDeployedDir = config.staticConf.testEnvDeployedDir;

  const DeployedProxyPathInTestEnv = config.getDeployedProxyPathInTestEnv();
  const DeployedLogicPathInTestEnv = config.getDeployedLogicPathInTestEnv();

  //Download sources of deployed Proxy contract
  if (!fs.existsSync(DeployedProxyPathInTestEnv)) {
    await etherscan.downloadContractSources(DeployedProxyAddr, testEnvDeployedDir);
    console.log("--- Downloading sources for Deployed Proxy Contract: " + proxyName + " @ " + DeployedProxyAddr)
  } else {
    console.log("--- Sources for Deployed Proxy Contract: " + proxyName + " @ " + DeployedProxyAddr, "already available");
  }
  //Download sources of deployed Logic contract
  if (!fs.existsSync(DeployedLogicPathInTestEnv)) {
    await etherscan.downloadContractSources(DeployedLogicAddr, testEnvDeployedDir);
    console.log("--- Downloading sources for Deployed Logic Contract: " + logicName + " @ " + DeployedLogicAddr)
  } else {
    console.log("--- Sources for Deployed Logic Contract: " + logicName + " @ " + DeployedLogicAddr, "already available");
  }
}

/**
 * Generate a Hardhat config file tailored to the required compilers.
 *
 * Reads compiler versions (array) from `getCompilerVersion()` and writes
 * `config.staticConf.testEnvHHConfig`.
 *
 * @returns {void}
 * @throws If no compiler versions are available or file write fails.
 */
function generateHardhatConfig() {
  const versions = config.getCompilerVersion()
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Error("You must provide a non-empty array of compiler versions.");
  }

  const compilersArray = versions.map(
    (version) => `{
      version: "${version}",
      settings: {
        optimizer: { enabled: true, runs: 200 },
        outputSelection: { "*": { "*": ["storageLayout"] } }
      }
    }`
  ).join(",\n");

  const configContent = `
require('@nomicfoundation/hardhat-toolbox');
require('hardhat-ignore-warnings');

module.exports = {
  networks: {
    // hardhat: {
    //   allowUnlimitedContractSize: true
    // }
  },
  solidity: {
    compilers: [
      ${compilersArray}
    ]
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: ".cache",
    artifacts: "./artifacts"
  },
  mocha: {
    timeout: 100000000
  },
  warnings: 'off'
};
`;

  fs.writeFileSync(config.staticConf.testEnvHHConfig, configContent);
}

module.exports = {
  cleanCatanaTestEnv: cleanCatanaTestEnv,
  cleanCatanaDir: cleanCatanaDir,
  downloadDeployedContractSources: downloadDeployedContractSources,
  resetCatanaTestEnv: resetCatanaTestEnv,
  setupCatanaDir: setupCatanaDir,
  setupCatanaTestEnv: setupCatanaTestEnv
};
