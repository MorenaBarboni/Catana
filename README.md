<div align="center">
  <img src="resources/logo.png" width="150" />
</div>

# Feature: LLM Test Selection
This branch integrates LLM-based test (i.e., transaction) selection into Catana. 
# Catana User Guide

* [What is Catana?](https://github.com/MorenaBarboni/Catana-NPM?tab=readme-ov-file#what-is-catana)
* [Getting Started](https://github.com/MorenaBarboni/Catana-NPM?tab=readme-ov-file#getting-started)
* [Configuration](https://github.com/MorenaBarboni/Catana-NPM?tab=readme-ov-file#configuration)
* [CLI Usage](https://github.com/MorenaBarboni/Catana-NPM?tab=readme-ov-file#cli-usage)
* [Replay Testing Strategies](https://github.com/MorenaBarboni/Catana-NPM?tab=readme-ov-file#replay-testing-strategies)
* [Outputs and Artifacts](https://github.com/Catana-NPM?tab=readme-ov-file#outputs-and-artifacts)
* [Publications](https://github.com/MorenaBarboni/Catana-NPM?tab=readme-ov-file#publications)

## What is Catana?
Catana is a Capture-Replay testing tool for Proxy-based smart contract upgrades.
It replays real historical transactions on:
* Logic V1 (deployed contract)
* Logic V2 (upgraded contract)

And compares:
* Execution outcome (success, return values).
* Storage layout & values (detects slot moves, additions, deletions, or corrupted values).

The result: a report highlighting any potentially unsafe differences between versions.

## Getting Started
1. Pack Catana with ```npm pack```
2. Install the module in the package.json of your project, such as:
```
"dependencies": {
    "@morenabarboni/catana": "file:morenabarboni-catana-x.y.z.tgz"
  }
```
3. Add your project configuration in ```catana-config.js``` and setup your API keys in your ```.env``` file

## Configuration

### catana-config.js

The Catana configuration is specified in a [catana-config.js](https://github.com/MorenaBarboni/Catana/blob/main/src/catana-config.js) file.
Here's a simple example of ```catana-config.js```.

```
module.exports = {
    ContractsDir: "./contracts",
    ProxyPath: "CErc20Delegator.sol",
    LogicPath: "/core/CErc20Delegate.sol",
    DeployedProxyAddr: "0x5d3a536e4d6dbd6114cc1ead35777bab948e3643",
    DeployedLogicAddr: "0xa035b9e130F2B1AedC733eEFb1C67Ba4c503491F",
    stateVarsBlacklist: ["__gap", "_gap", "myVar"],
    jsonRpcUrl:"https://mainnet.infura.io/v3/",
    model: "gpt-4o-mini"
}
```

The  fields of the ```catana-config.js``` can be configured as follows:

| Field | Description | Example | Default Value |
| ------ | ------ | ------ |  :----: |
| ```ContractsDir```| path to the folder where the sources of the upgraded contracts (SUT) are stored |```./contracts``` | ```./contracts``` |
| ```ProxyPath```| Local path to the source code of the Proxy contract (relative to the UpgradedContractsDir) | ```myProxy.sol``` | - |
 | ```LogicPath```| Local path to the source code of the upgraded Logic contract under test (relative to the UpgradedContractsDir) | ```subFolder/myLogic.sol``` | - | 
 | ```DeployedProxyAddr```| Address of the Proxy contract deployed on the Mainnet |  ```0x4B19C70Da4c6fA4bAa0660825e889d2F7eaBc279``` | - |  
 | ```DeployedLogicAddr```| Address of the Logic contract (V1) deployed on the Mainnet |  ```0x60a1B168CE980Ef69250362a66e40f8A7050Ce2F``` |- |
 | ```stateVarsBlacklist```| Blacklist for state variables to be ignored during Capture-Replay testing |  ```["myVar"]``` |  ```["__gap", "_gap"]```| 
  | ```compilerVersion```| Soldiity compiler versions to be used by Catana|  ```["0.6.12", "0.7.6"]``` |  ```["^0.8.0"]```| 
| ```jsonRpcUrl```| The JsonRpcURL where to fork Mainnet from | ```https://mainnet.infura.io/v3/``` | ```https://mainnet.infura.io/v3/``` |
| ```model```| The OpenAI model to use for LLM-based transaction selection | ```gpt-4o-mini``` | ```gpt-4o-mini``` |

### .env

Depending on the features you want to use, you will need to set up your API Keys in your ```.env``` file:
```
    INFURA_KEY=yourApiKey
    ETHERSCAN_KEY=yourApiKey
    OPENAI_API_KEY=yourApiKey
```
Note that:
- INFURA_KEY: an Infura key is required to run capture-replay testing
- ETHERSCAN_KEY: an Etherscan key is required to run capture-replay testing
- OPENAI_API_KEY: an OpenAI key is only required to run LLM-based transaction selection

## CLI Usage

Catana provides two main workflows:

* Capture → extract real mainnet transactions interacting with the proxy
* Replay → re-execute selected transactions on the upgraded contract (USC)

| Command       | Purpose                        | 
|---------------|------------------------------------|
|`capture`    | Capture historical transactions from Ethereum mainnet |
|`replay`    | Replay one or more captured transactions using a selection strategy |
|`reset`    | Clean the local Catana testing environment |

### Capture
Capture up to ```nTx``` transactions involving the proxy contract

```
npx catana capture <nTx> [startBlock]
```

| Arguments     | Required       | Description               |
|---------------|----------------|---------------------------|
|`nTx`          | Yes  |	Maximum number of transactions to capture |
|`startBlock`   | No   |	Ethereum block number from which the capture starts. If not specified, it is set to 1. |

Captured transactions will be stored locally in `catana/transactions/transactions.json` 

Example:
```
# Capture up to 10,000 transactions starting from block 3000
npx catana capture 10000 3000

# Capture up to 500 transactions using the default start block
npx catana capture 500
```

### Replay

Replay captured transactions against the upgraded contract.

```
npx catana replay <strategy> [nTx] [poolSize]
```

| Arguments     | Required       | Description               |
|---------------|----------------|---------------------------|
|`strategy` | Yes  | Replay strategy to use. Can be a transaction hash or one of: all, last, frequency, unique, random, llm. |
|`nTx`   | No | Number of captured transactions to replay. If not specified, it is set to 1. |
| `poolSize` | No | Only used with `strategy=llm`. Defines the size of the random candidate transaction pool passed to the LLM. The LLM then selects `nTx` transactions from this pool. |

Example:
```
# Replay a specific captured transaction
npx catana replay 0x078abc

# Replay the last 5 captured transactions
npx catana replay last 5

# Ask the LLM to select 10 transactions from a pool of 100 captured candidates
npx catana replay llm 10 100
```

## Replay Testing Strategies

Catana supports two categories of replay testing strategies: Static and LLM-Based.

### Static Strategies (Deterministic / Heuristic-Based): 
These strategies rely on simple heuristics or direct selection applied to the transactions previously captured and stored in `catana/transactions/transactions.json`.

| Strategy      | Description                        | Example                             |
|---------------|------------------------------------| ------------------------------------|
|`<txHash>`    | Replay a single specific transaction | `$ npx catana replay 0x078abc...` |
| `all` | Replay all captured transactions | `$ npx catana replay all` |
| `last` | Replay the most recent n transactions | `$ npx catana replay last 5` |
| `frequency` | Replay n transactions targeting the most frequently used functions | `$ npx catana replay frequency 5` |
| `unique` | Replay n transaction per unique function selector |  `$ npx catana replay unique 5` |
| `random` | Replay a random subset of n transactions |`$ npx catana replay rnadom  5` |

### LLM-Based Strategy (Upgrade-Aware)
This strategy selects transactions from the captured transaction history stored in `transactions.json` using an LLM. Unlike static strategies, it first builds a random candidate pool of configurable size and presents that pool to the LLM, which then selects the transactions most likely to exercise logic affected by the upgrade. This allows you to customize the context size passed to the LLM.


| Strategy      | Description                        | Example                             |
|---------------|------------------------------------| ------------------------------------|
| `llm` | Replay n transactions selected by the LLM from a pool of size poolSize | `$ npx catana replay LLM 5 100` |

Instead of naive selection, Catana:

1. Computes AST-level diffs between old and new contracts
2. Computes CFG reachability traces to understand which functions are impacted
3. Provides this context to the LLM
4. The LLM selects the most relevant transactions from a candidate pool

⚠️ Prerequisites:
* Surya CFG: To extract reachability information, Catana requires a `cfg.dot` file in the root directory of your project. This File can be produced with Surya.
* OpenAI key: To run test selection you must add your API key to the `.env` file.

## Outputs and Artifacts

When you run Catana, it creates and manages a working directory called `catana/` in the root of your project.
The structure looks like this:

```
catana/
├─ transactions/
│   └─ transactions.json   # Captured Proxy transactions (from Etherscan)
├─ results/
│   ├─ results.csv         # Compact summary of replay results
│   └─ results.json        # Detailed structured replay results
├─ llm/
│   ├─ prompt/         # LLM prompts are saved here
│   └─ response/       # LLM responses are saved here
```

## Publications

To cite Catana, please use the following:

```
@article{barboni2025wielding,
  title={Wielding Blockchain Transactions for Capture-Replay Testing of Upgradeable Smart Contracts},
  author={Barboni, Morena and De Angelis, Guglielmo and Morichetta, Andrea and Polini, Andrea},
  journal={ACM Transactions on Internet Technology},
  year={2025},
  publisher={ACM New York, NY}
}
```