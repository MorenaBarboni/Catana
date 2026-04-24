const config = require('../utils/config');

/**
 * @fileoverview - services/llmClient
 * 
 * This module contains the logic to interact with the LLM to perform
 * transaction selection and parse the related response
 */


//External modules
const OpenAI = require('openai');

/* ============================================================
 * OpenAI Client
 * ============================================================
 */

function getOpenAIClient() {
  const apiKey = config.getOpenAIKey();

  return new OpenAI({
    apiKey: apiKey || '',
  });
}

/* ============================================================
 * LLM ENTRY POINT
 * ============================================================
 */

/**
 * Select transactions with an LLM.
 * Returns the raw LLM response, or null in case of any failure.
 *
 * @param {string} system - system prompt.
 * @param {string} user - user prompt.
 * @param {object} jsonSchema - jsonSchema to be enforced.
 * @returns {Object|null} - raw LLM response when successful, null when any failure happens.
 */
async function selectTransactions(system, user, jsonSchema) {

  const model = config.getModel();

  try {
    const client = getOpenAIClient();

    const response = await client.responses.create({
      model,
      temperature: 0.4,
      input: [
        { role: "system", content: system },
        { role: "user", content: user }
      ],
      text: {
        format: {
          type: "json_schema",
          strict: true,
          name: "Transactions",
          schema: jsonSchema
        }
      }
    });

    // If the SDK returns something unexpected, return null
    if (!response || (typeof response === "object" && Object.keys(response).length === 0)) {
      return null;
    }
    return response;
  } catch (_err) {
    // Never throw, return an empty signal instead
    return null;
  }
}

/* ============================================================
 * RESPONSE PARSER
 * ============================================================
 */

/**
 * Build a response object when the LLM response meets basic format expectations
 * (non-empty, JSON ok, schema compliant).
 *
 * @param {string|null} response - Raw response from the LLM (potentially malformed)
 * @param {Array<{hash: string, txId: number|string}>} candidates - Candidate transactions (each must have `.hash` and `.txId`)
 * @param {number} k - Expected number of selected transactions.
 * @param {string} timestamp - Timestamp of the corresponding prompt.
 * @returns {{
 *   responseKey: string,
 *   request: {
 *     kExpected: number,
 *     nCandidates: number
 *   },
 *   modelResponse: {
 *     raw: string|null,
 *     rawText: string|null,
 *     parsedJSON: Object|null,
 *     selectedHashes: string[]
 *   },
 *   analysis: {
 *     valid: {
 *       count: number,
 *       instances: Array<{ index: number, item: string }>
 *     },
 *     grounded: {
 *       count: number,
 *       instances: Array<{ index: number, item: string }>
 *     },
 *     uniques: {
 *       count: number,
 *       instances: Array<{ index: number, item: string }>
 *     },
 *     hallucinations: {
 *       count: number,
 *       instances: Array<{ index: number, item: string, reason: string }>
 *     },
 *     errors: {
 *       redundancy: { count: number, instances: Array<{ index: number, item: string }> },
 *       cardinality: { type: string, expected: number, actual: number },
 *       format: { isError: number }
 *     },
 *   },
 *   quality: {
 *     status: string,
 *     tags: string[],
 *     metrics: {
 *       selected: number,
 *       FE: number,
 *       HR: number,
 *       GR: number,
 *       UR: number,
 *       OR: number,
 *       RR: number
 *     }
 *   }
 * }}
 */
function parseResponse(response, candidates, k, timestamp) {
  // Response key
  const responseKey = buildResponseKey(timestamp);

  // Model Response (raw + parsed)
  const parsedResponse = parseRawResponse(response);
  const raw = response;
  const rawText = parsedResponse.rawText;
  const parsedJSON = parsedResponse.parsedJSON;

  // Build Input Universe (txId-based)
  const candidateTxIdSet = buildCandidateTxIdSet(candidates);
  //Build txId -> hash mapping
  const txIdToHash = buildTxIdToHashIndex(candidates);

  // Hashes selected by the model
  let selectedTxIds = [];
  let selectedHashes = [];
  let selected = 0;

  // Hash analysis results
  let hallucinations = { count: 0, instances: [] };
  let grounded = { count: 0, instances: [] };
  let uniques = { count: 0, instances: [] };
  let valid = { count: 0, instances: [] };

  // Error analysis results
  let errors = { redundancy: null, cardinality: null, format: null };

  // Computed metrics and tags
  let metrics = {};
  let responseTags = [];
  let responseStatus = "unknown";

  // If the response can be parsed, analyze it to extract metrics
  if (parsedResponse.ok) {
    // Extract txIds from model response according to schema
    const parsedFromSchema = extractFromSchema(parsedResponse.parsedJSON);

    //Get txIds selected by the LLM
    selectedTxIds = parsedFromSchema.txIds;
    // Map txIds back to hashes using the candidates
    selectedHashes = mapTxIdsToHashes(selectedTxIds, txIdToHash);

    //the number of resolved hashes (as before)
    selected = Array.isArray(selectedHashes) ? selectedHashes.length : 0;

    // Hallucinations
    hallucinations = getHallucinations(selectedTxIds, candidateTxIdSet);

    // Valid 
    grounded = getGrounded(selectedTxIds, selectedHashes, candidateTxIdSet);
    uniques = getUniques(selectedTxIds, selectedHashes);
    valid = getValid(grounded, uniques);

    // Errors
    errors.cardinality = getCardinalityError(k, selected);
    errors.redundancy = getRedundant(selectedTxIds, selectedHashes);
    errors.format = { isError: 0 };

    // Response Tags and Metrics
    responseTags = computeResponseTags(
      hallucinations,
      errors.format,
      errors.redundancy,
      errors.cardinality
    );
    responseStatus = computeResponseStatus(responseTags);
    metrics = computeQualityMetrics(k, selectedTxIds, hallucinations, grounded, uniques, responseTags);
  }
  // If the response cannot be parsed, treat it as a parsing error
  else {
    // Errors
    errors.cardinality = { type: "cardinality_NA", expected: k, actual: selected };
    errors.redundancy = { count: 0, instances: [] };
    errors.format = { isError: 1 };

    // Response Tags and Metrics
    responseTags = computeResponseTags(hallucinations, errors.format, errors.redundancy, errors.cardinality);
    responseStatus = computeResponseStatus(responseTags);
    metrics = { selected: 0, FE: 1, HR: 0, GR: 0, UR: 0, OR: 0, RR: 0, KR: 0 };
  }

  // Build structured response object
  return {
    responseKey,
    request: {
      kExpected: k,
      nCandidates: candidates.length,
    },
    modelResponse: {
      raw,
      rawText,
      parsedJSON,
      selectedTxIds,
      selectedHashes
    },
    analysis: {
      valid,
      grounded,
      uniques,
      hallucinations,
      errors
    },
    quality: {
      status: responseStatus,
      tags: responseTags,
      metrics
    }
  };
}


/**
 * Parse and validate a raw LLM response, checking for Format Errors (FE):
 *  1. Structural sanity (non-null, non-empty response)
 *  2. Raw text sanity (non-empty)
 *  3. JSON validity and schema compliance ({ selected: [{ txId }] })
 *
 * Expected schema (strict):
 *
 * {
 *   "selected": [
 *     { "txId": 1 },
 *     { "txId": 2 },
 *     ...
 *   ]
 * }
 *
 * @param {any} response - Raw LLM response object.
 * @returns {{
 *   ok: boolean
 *   raw?: any,
 *   rawText?: string,
 *   parsedJSON?: any
 * }}
 * - Example:
 *   - { ok: true, raw, rawText, parsedJSON }  → valid and schema-compliant
 *   - { ok: false, raw, rawText, parsedJSON } → empty/unreadable response, parsing or schema issue
 */
function parseRawResponse(response) {
  // Helper for minimal structure sanity
  const hasValue = (v) =>
    v !== null &&
    v !== undefined &&
    (typeof v !== "string" || v.trim().length > 0) &&
    (typeof v !== "object" || Object.keys(v).length > 0);

  // 1) Check if response is empty
  if (!hasValue(response)) {
    return { ok: false, raw: response ?? null, rawText: "", parsedJSON: null };
  }

  // 2) Try to extract raw text
  let rawText = "";
  try {
    rawText = extractRawText(response) ?? "";
  } catch {
    return { ok: false, raw: response, rawText: "", parsedJSON: null };
  }

  // 3) Empty text
  if (!rawText || rawText.trim().length === 0) {
    return { ok: false, raw: response, rawText, parsedJSON: null };
  }

  // 4) Try strict JSON parsing
  let parsedJSON = null;
  try {
    parsedJSON = parseJsonStrict(rawText);
  } catch {
    return { ok: false, raw: response, rawText, parsedJSON: null };
  }

  // 5) Validate expected schema: { selected: [{ txId }, ...] }
  const schemaOK =
    parsedJSON &&
    typeof parsedJSON === "object" &&
    Array.isArray(parsedJSON.selected) &&
    parsedJSON.selected.every(
      (it) =>
        it &&
        typeof it === "object" &&
        (
          typeof it.txId === "number" ||
          (typeof it.txId === "string" && it.txId.trim().length > 0)
        )
    );

  if (!schemaOK) {
    return { ok: false, raw: response, rawText, parsedJSON };
  }

  // Everything ok
  return { ok: true, raw: response, rawText, parsedJSON };
}



/* ============================================================
 * ANALYZE LLM RESPONSE
 * ============================================================
 */

/**
 * Detect redundant (duplicate) txIds in a list, beyond their first occurrence.
 *
 * A "redundant" entry is any txId that appears more than once.
 *
 * @param {Array<string|number>} txIds  array of txIds returned by the model
 * @param {string[]} hashes  array of hashes corresponding to txIds
 * @returns {{
 *   count: number,
 *   instances: Array<{ txId: number, item: string }>
 * }}
 */
function getRedundant(txIds, hashes) {
  const seen = new Set();
  const instances = [];

  for (let i = 0; i < txIds.length; i++) {
    const rawId = txIds[i];
    const key = String(rawId);
    if (seen.has(key)) {
      const txIdNum = normalizeTxIdNumber(rawId);
      const txId = Number.isNaN(txIdNum) ? 0 : txIdNum;
      instances.push({ txId, item: hashes[i] });
    } else {
      seen.add(key);
    }
  }

  return { count: instances.length, instances };
}


/**
 * Identify the first occurrence of each unique txId.
 *
 * A "unique" txId is the *first appearance* of a given txId in the list.
 * Subsequent occurrences are treated as redundant (handled by getRedundant).
 *
 * @param {Array<string|number>} txIds  array of txIds returned by the model
 * @param {string[]} hashes  array of hashes corresponding to txIds
 * @returns {{
 *   count: number,
 *   instances: Array<{ txId: number, item: string}>
 * }}
 *   - `count`: number of unique first occurrences.
 *   - `instances`: each unique instance with:
 *       - `txId` — the first txId where the hash appears
 *       - `item` — the corresponding tx hash.
 */
function getUniques(txIds, hashes) {
  const seen = new Set();
  const instances = [];

  for (let i = 0; i < txIds.length; i++) {
    const rawId = txIds[i];
    const key = String(rawId);
    if (!seen.has(key)) {
      const txIdNum = normalizeTxIdNumber(rawId);
      const txId = Number.isNaN(txIdNum) ? 0 : txIdNum;
      instances.push({ txId, item: hashes[i] });
      seen.add(key);
    }
  }

  return { count: instances.length, instances };
}


/**
 * Identify hallucinated txIds in the model output.
 * A txID is considered a hallucination if:
 *  1. It is **malformed** (NaN, "abc", null, <= 0, non-integer), or
 *  2. It is **well-formed but not present** in the candidate txId universe.
 * 
 * @param {Array<string|number>} txIds  array of txIds returned by the model
 * @param {Set<string>} candidateTxIdSet  set of valid txIds from candidates.
 *
 * @returns {{
 *   count: number,
 *   instances: Array<{txId: number, item: string, reason: 'hallucination_malformed' | 'hallucination_notInC'}>
 * }}
 *   An object describing hallucinations:
 *     - `count`: total number of hallucinated txIds.
 *     - `instances`: detailed list of hallucination occurrences, each including:
 *         - `txId`: the hallucinated txId
 *         - `item`: a default, non-existing hash
 *         - `reason`: the hallucination category
 */
function getHallucinations(txIds, candidateTxIdSet) {

  const NON_EXISTING_HASH = "none";

  const instances = [];

  for (let i = 0; i < txIds.length; i++) {
    const rawId = txIds[i];
    const n = normalizeTxIdNumber(rawId);

    // Case 1: malformed txId
    if (Number.isNaN(n)) {
      instances.push({
        txId: rawId,
        item: NON_EXISTING_HASH,
        reason: "hallucination_malformedTxId"
      });
      continue;
    }

    // Case 2: well-formed but not found in candidate universe
    const key = String(n);
    if (!candidateTxIdSet.has(key)) {
      instances.push({
        txId: rawId,
        item: NON_EXISTING_HASH,
        reason: "hallucination_notInC"
      });
    }
  }

  return {
    count: instances.length,
    instances
  };
}


/**
 * Identify grounded txIds (valid, non-hallucinated).
 *
 * A selection is grounded if:
 *  - txId is well-formed, AND
 *  - txId exists in the candidate txId set.
 *
 * @param {Array<string|number>} txIds  array of txIds returned by the model
 * @param {string[]} hashes  array of hashes corresponding to txIds
 * @param {Set<string>} candidateTxIdSet  Set of valid candidate txIds.
 *
 * @returns {{
 *   count: number,
 *   instances: Array<{ txId: number, item: string }>
 * }}
 *   - `count`: number of grounded txIds.
 *   - `instances`: list of grounded occurrences, each containing:
 *       - `txId` — the txId
 *       - `item` — the hash
 */
function getGrounded(txIds, hashes, candidateTxIdSet) {
  const instances = [];

  for (let i = 0; i < txIds.length; i++) {
    const rawId = txIds[i];
    const n = normalizeTxIdNumber(rawId);
    if (Number.isNaN(n)) continue;

    const key = String(n);
    if (candidateTxIdSet.has(key)) {
      instances.push({ txId: n, item: hashes[i] });
    }
  }

  return { count: instances.length, instances };
}


/**
 * Detect whether there's a cardinality error.
 *
 * @param {number} k - Expected number of selected transactions.
 * @param {number} selected - Actual number of selected transactions.
 * @returns {{ type: string, expected: number, actual: number }}
 *   Cardinality status object.
 */
function getCardinalityError(k, selected) {
  // Cardinality error
  let cardinality = { type: "ok", expected: k, actual: selected }
  if (selected > k) {
    cardinality = { type: "overfill", expected: k, actual: selected }
  } else if (selected < k) {
    cardinality = { type: "underfill", expected: k, actual: selected }
  }
  return cardinality
}

/**
 * Identify valid txIds.
 *
 * A hash is considered *valid* if:
 *   - It appears in the `grounded` list (well-formed and in candidate set)
 *   - It appears in the `uniques` list (first occurrence only)
 *
 * @param {{ count: number, instances: Array<{ txId: number, item: string }> }} grounded 
 *   Output of `getGrounded`, representing grounded hashes.
 *
 * @param {{ count: number, instances: Array<{ txId: number, item: string }>}} uniques
 *   Output of `getUniques`, representing first occurrences only.
 *
 * @returns {{
 *   count: number,
 *   instances: Array<{ txId: number, item: string }>
 * }}
 *   - `count`: number of valid txIDs.
 *   - `instances`: each valid occurrence:
 *       - `txId` — txId of the valid selection
 *       - `item` — hash of the valid selection
 */
function getValid(grounded, uniques) {
  const uniqueTxIdSet = new Set(uniques.instances.map(u => u.txId));
  const instances = grounded.instances.filter(g => uniqueTxIdSet.has(g.txId));

  return { count: instances.length, instances };
}

/**
 * Helper to build a response key from the following fields
 * @param {string} timestamp - the timestamp of the corresponding prompt
 * @returns the response key
 */
function buildResponseKey(timestamp) {
  return ["response-", timestamp]
    .map(v => encodeURIComponent(String(v ?? "")))
    .join("");
}


/* ============================================================
 * COMPUTE STATISTICS and RESPONSE TAGS
 * ============================================================
 */

/**
 * Compute quality metrics for a given LLM response.
 *
 * Definitions:
 * - selected  = number of txIds emitted by the model (selectedTxIds.length)
 *
 * - FE (Format Error)
 * - HR (Hallucination Rate)
 * - GR (Grounded Rate)
 * - UR (Underfill)
 * - OR (Overfill)
 * - RR (Redundancy Rate)
 *
 * @param {number} k -  Expected number of selected transactions.
 * @param {Array<string|number>} selectedTxIds - Raw list of txIds emitted by the model. Used only to compute selected.
 * @param {{count: number, instances: Array<{txId: string|number, item: string, reason: string}> }} hallucinations -  hallucinated selections (malformed txId or txId not in candidate set).
 * @param {{count: number, instances: Array<{txId: string|number, item: string}> }} grounded - selections whose txId is well-formed and present in the candidate txId set.
 * @param {{count: number, instances: Array<{txId: string|number, item: string}>}} uniques - First-occurrence selections by txId.
 * @param {string[]} responseTags - response-level error tags 
 * @returns {{
 *   selected: number,
 *   FE: number,
 *   HR: number,
 *   GR: number,
 *   UR: number,
 *   OR: number,
 *   RR: number,
 * }}
 *   Object containing all computed metrics.
 */
function computeQualityMetrics(k, selectedTxIds, hallucinations, grounded, uniques, responseTags) {
  const selected = Array.isArray(selectedTxIds) ? selectedTxIds.length : 0;

  // Hallucinations: includes malformed txId + txId_notInCandidates
  const Hcount = hallucinations.count;
  const Gcount = grounded.count;

  const HR = selected > 0 ? Hcount / selected : 0; // Hallucination Rate
  const GR = selected > 0 ? Gcount / selected : 0; // Grounded Selection Rate

  // Errors - Cardinality
  const Underfill = Math.max(0, k - selected);
  const Overfill = Math.max(0, selected - k);
  const UR = k > 0 ? Underfill / k : 0; // Underfill Rate
  const OR = k > 0 ? Overfill / k : 0;  // Overfill Rate

  // Errors - Redundancy
  const Ucount = uniques.count;
  const RR = selected === 0 ? 0 : 1 - (Ucount / selected); // Redundancy Rate

  // Errors - Format
  const FE = responseTags.includes("error_format") ? 1 : 0;

  return { selected, FE, HR, GR, UR, OR, RR };
}


/**
 * Compute response tags.
 *
 * Possible tags:
 *  - "hallucinations"
 *  - "error_duplicates"
 *  - "error_cardinality_underfill"
 *  - "error_cardinality_overfill"
 *  - "error_format"
 *
 * @param {{ count: number, instances: Array<{ index: number, item: string, reason?: string }> }} hallucinations - hallucination analysis result
 * @param {{ isError: 0 | 1 }} format - format check result
 * @param {{ count: number, instances: Array<{ index: number, item: string }> }} redundant - redundancy check result
 * @param {{ type: string, expected: number, actual: number }} cardinality - cardinality check result
 * 
 * @returns {string[]} A list of response tags.
 */
function computeResponseTags(hallucinations, format, redundant, cardinality) {
  const tags = [];

  // Hallucinations
  if (hallucinations && hallucinations.count > 0) { tags.push("hallucinations"); }

  // Format Error
  if (format && format.isError === 1) { tags.push("error_format"); }

  // Redundant
  if (redundant && redundant.count > 0) { tags.push("error_duplicates"); }

  // Cardinality errors
  if (cardinality) {
    const { type, expected, actual } = cardinality;
    const normType = (type || "").toLowerCase();

    if (normType === "underfill") {
      tags.push("error_cardinality_underfill");
    } else if (normType === "overfill") {
      tags.push("error_cardinality_overfill");
    }
  }

  return tags;
}

/**
 * Compute response status based on its tags.
 *
 * Rules:
 * - If any problem is present in the response tags, status = "errors"
 * - Otherwise status = "ok"
 * @param {Array<String>} tags - response tags
 * @returns {'ok' | 'errors'}
 */
function computeResponseStatus(tags) {
  return tags.length > 0 ? "errors" : "ok";
}


/* ============================================================
 * PARSE RESPONSE HELPERS
 * ============================================================
 */

/**
 * Extract raw text from the LLM response (Responses API compatible).
 * @param {Object|string} response
 * @returns {string}
 */
function extractRawText(response) {
  if (typeof response === "string") return response;
  if (response?.output_text) return response.output_text;
  return JSON.stringify(response);
}

/**
 * Parse JSON strictly.
 * @param {string} rawText
 * @returns {Object|null} - the parsed JSON, or null
 */
function parseJsonStrict(rawText) {
  try {
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

/**
 * Schema-specific extraction.
 *
 * Expected format:
 *   { selected: [{ txId }, ...] }
 *
 * Anything without a valid txId is ignored.
 *
 * @param {any} parsedJSON
 * @returns {{ txIds: Array<string|number>, items: Array<{txId:string|number}> }}
 */
function extractFromSchema(parsedJSON) {
  const selected = Array.isArray(parsedJSON?.selected)
    ? parsedJSON.selected
    : [];

  // keep only objects with a valid txId
  const items = selected.filter(
    (x) =>
      x &&
      typeof x === "object" &&
      (typeof x.txId === "number" || typeof x.txId === "string")
  );

  const txIds = items.map((x) => x.txId);

  return { txIds, items };
}


/**
 * Build a set of valid candidate txIds (as strings).
 * @param {Array<{txId: number|string}>} candidates
 * @returns {Set<string>}
 */
function buildCandidateTxIdSet(candidates) {
  const set = new Set();
  if (!Array.isArray(candidates)) return set;

  for (const c of candidates) {
    if (!c) continue;
    const { txId } = c;
    if (txId === undefined || txId === null) continue;
    const n = normalizeTxIdNumber(txId);
    if (Number.isNaN(n)) continue;
    set.add(String(n));
  }

  return set;
}

/**
 * Build an index from txId -> hash using the candidate transactions.
 * @param {Array<{txId: number|string, hash: string}>} candidates
 * @returns {Map<string,string>} txId as string -> hash
 */
function buildTxIdToHashIndex(candidates) {
  const map = new Map();
  if (!Array.isArray(candidates)) return map;

  for (const c of candidates) {
    if (!c) continue;
    const { txId, hash } = c;
    if (txId === undefined || txId === null || !hash) continue;
    map.set(String(txId), hash);
  }

  return map;
}

/**
 * Map an array of txIds (from the model) back to transaction hashes.
 * Unknown txIds get the sentinel NON_EXISTING_HASH.
 * @param {Array<string|number>} ids
 * @param {Map<string,string>} txIdToHash
 * @returns {string[]} hashes
 */
function mapTxIdsToHashes(ids, txIdToHash) {
  const NON_EXISTING_HASH = "none";

  if (!Array.isArray(ids)) return [];

  const hashes = [];

  for (const rawId of ids) {
    const key = String(rawId);
    const hash = txIdToHash.get(key);

    if (hash) {
      hashes.push(hash);
    } else {
      // Unknown txId → mark as hallucinated explicitly
      hashes.push(NON_EXISTING_HASH);
    }
  }

  return hashes;
}

/**
 * Normalize a txId returned by the model
 * @param {string|number} raw - the raw txId
 * @returns txID converted to Number format or NaN
 */
function normalizeTxIdNumber(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return NaN;
  if (!Number.isInteger(n)) return NaN;
  if (n <= 0) return NaN;
  return n;
}




module.exports = {
  selectTransactions,
  parseResponse
};