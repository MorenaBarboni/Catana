//Catana modules
const scraper = require('../../services/scraper');
const decoder = require('./storageDecoder');

/**
 * @fileoverview - core/storage/storageSlots
 * 
 * This module expands the storage layout into the full set of concrete slots that
 * Catana needs to inspect real on-chain values.
 * 
 * Hardhat’s storage layout only tells you the *starting slot* of each variable.
 * For many types (arrays, structs, mappings, bytes/string), that information alone
 * is not enough: the data spans multiple slots, or the slot address must be derived.
 *
 * This module computes the exact slots where those variables actually live:
 * - All slots used by arrays (fixed-size, dynamic, bytes/string)
 * - Struct fields spread across multiple slots
 * - Mapping element slots impacted by specific transactions (via Etherscan scraping) *
 */


/* ===========================
   Computing Slots
   =========================== */

/**
 * Finds and extracts the slots where the elements of a bytes array are stored.
 * @param {Object} bytesArrayVar - the bytes array variable data
 * @returns {Array} elementSlots - the list of slots where each element is stored
 */
function computeBytesArrayElementSlots(bytesArrayVar) {
    const elementSlots = [];

    // The initial slot stores the length of the byte array, (and its data, if short)
    elementSlots.push(bytesArrayVar.slot);

    // Determine if the array is short or long based on the lowest byte of its value
    const lowestByteDecimal = parseInt(bytesArrayVar.value.slice(-2), 16);
    const arrayLength = (lowestByteDecimal - 1) / 2;
    const nDataSlots = Math.ceil(arrayLength / 32);

    //If this is a long array
    if (arrayLength >= 32) {

        // Compute the first data slot of the array
        const dataSlotKeccak = computeSlotKeccak256(bytesArrayVar.slot);

        for (let i = 0; i < nDataSlots; i++) {
            // Compute slot of ith element
            const elementSlot = '0x' + (BigInt(dataSlotKeccak) + BigInt(i)).toString(16);
            elementSlots.push(elementSlot);
        }
    }

    return elementSlots;
}

/**
 * Finds and extracts the slots where the elements of a fixed array are stored.
 * Array elements always start a new slot even if the element occupies less than 32 bytes.
 * In fixed-size arrays, the array slot contains the value of the first element.
 * @param {Object} fixedArrayVar - the fixed array variable data
* @returns {Array} arrayElementSlots - the list of slots where each element is stored
 */
function computeFixedArrayElementSlots(fixedArrayVar) {
    let arrayElementSlots = [];
    const size = decoder.getFixedArrayLength(fixedArrayVar.type);
    const type = decoder.getArrayType(fixedArrayVar.type)
    let nSlots = size;

    //Boolean values are packed together in the same slot
    if (type.startsWith("t_bool")) {
        nSlots = Math.ceil(size / 32)
    }

    //The first slot of a fixed array stores its first element
    for (let i = 0; i < nSlots; i++) {

        let elementSlot;

        if (fixedArrayVar.slot.startsWith('0x')) {
            //Sum the initial slot value to the slot index
            const bigIntElementSlot = BigInt(fixedArrayVar.slot) + BigInt(i);
            // Convert the BigInt back to a hexadecimal string of length 32
            elementSlot = ethers.toBeHex('0x' + bigIntElementSlot.toString(16), 32);
        } else {
            elementSlot = parseInt(fixedArrayVar.slot) + i;
        }
        arrayElementSlots.push(elementSlot)
    }
    return arrayElementSlots;
}


/**
 * Finds and extracts the slots where the elements of a dynamic array are stored.
 * The first slot contains the length of the array.
 * Array elements always start a new slot even if the element occupies less than 32 bytes.
 * @param {Object} fixedArrayVar - the fixed array variable data
 * @returns {Array} arrayElementSlots - the list of slots where each element is stored
 */
function computeDynamicArrayElementSlots(dynamicArrayVar) {

    let arrayElementSlots = [];

    const size = decoder.getDynamicArrayLength(dynamicArrayVar.value);
    const type = decoder.getArrayType(dynamicArrayVar.type);
    const startingSlotKeccak = computeSlotKeccak256(dynamicArrayVar.slot);

    /**
    * If the dynamic array contains static arrays, the start index of each static array must be computed differently
    * For example, if we have a dyn_array containing two fixed_array of lenght 2,
    * the fixed arrays starts at keccak256(dyn_array_slot+0), and keccak256(dyn_array_slot+2)
    * as keccak256(dyn_array_slot+1) contains the second element of the first fixed array
    */
    if (type.startsWith("t_array") && decoder.getArrayMutability(type) === "fixed") {
        const fixedArrayType = decoder.getArrayType(type)
        const fixedArraySize = decoder.getFixedArrayLength(type); // Number of elements in the array

        //Bool values are packed together in a single slot
        let nSlots = fixedArrayType.startsWith("t_bool") ? size * Math.ceil(fixedArraySize / 32) : size * fixedArraySize;
        let step = fixedArrayType.startsWith("t_bool") ? Math.ceil(fixedArraySize / 32) : fixedArraySize;

        for (let i = 0; i < nSlots; i += step) {
            const startingSlotKeccakBigInt = BigInt(startingSlotKeccak);
            const bigIntElementSlot = startingSlotKeccakBigInt + BigInt(i);
            const elementSlot = ethers.toBeHex(bigIntElementSlot, 32);
            arrayElementSlots.push(elementSlot);
        }
    }

    else {
        //Bool values are packed together in a single slot
        let nSlots = type.startsWith("t_bool") ? Math.ceil(size / 32) : size;

        for (let i = 0; i < nSlots; i++) {
            const startingSlotKeccakBigInt = BigInt(startingSlotKeccak);
            const bigIntElementSlot = startingSlotKeccakBigInt + BigInt(i);
            const elementSlot = ethers.toBeHex(bigIntElementSlot, 32);
            arrayElementSlots.push(elementSlot);
        }
    }

    return arrayElementSlots;
}


/**
 * Finds and extracts the slots where the elements of a mapping are stored.
 * @param {Object} mappingVar - the mapping variable data
 * @returns the list of slots where each element is stored
 */
function computeMappingSlots(mappingVar) {
    //@todo this is just a placeholder for the actual mapping keys
    throw new Error("Mapping slots extraction currently not supported - no keys available")
    /*let mappingKeys = [25];
    const abiCoder = new ethers.AbiCoder();
    const elementSlots = []
    mappingKeys.forEach(key => {
        const slotHash = ethers.keccak256(abiCoder.encode(['uint256', 'uint256'], [key, mappingVar.slot]));
        elementSlots.push(slotHash);
    });
    return elementSlots;*/
}

/**
* Finds and extracts the slots where the attributes of a struct are stored.
* @param {Object} structVar - the struct variable data
* @returns the list of slots where each attribute is stored
*/
function computeStructAttributeSlots(structVar) {
    const numberOfSlots = structVar.numberOfBytes / 32;
    let elementSlots = [];
    for (let i = 0; i < numberOfSlots; i++) {
        let elementSlot = parseInt(structVar.slot) + i;
        elementSlots.push(elementSlot)
    }
    return elementSlots;
}

/* ===========================
   Scraping Mapping Slots
   =========================== */

/**
 * It scrapes Etherscan's accountstatediff page to identify the slots of the mapping elements that
 * are impacted by a given transaction.
 * The slots are saved into a single, generic state variable of type "t_custom_mapping_elements"
 *  
 * @param {Object} storageLayoutWithValues - the storage layout of the Proxy with the state variable values
 * @param {string} txHash - the hash of the transaction
 * @param {string} proxyAddress - the address of the Proxy contract
 * @returns a state variable of type t_custom_mapping_elements (or null)
 */
async function getImpactedMappingSlots(storageLayoutWithValues, txHash, proxyAddress) {
    const scrapingResults = await scraper.scrapePage(txHash);

    let impactedSlots;
    let mappingSVar = {
        name: "mapping_elements",
        type: "t_custom_mapping_elements",
        //numberOfElements: 0,
        //parentSource: "unknown",
        //slot: "custom_mapping_elements",
        value: {}
    }

    //If some slots underwent changes
    if (scrapingResults && scrapingResults !== null && scrapingResults.length > 0) {

        //Extract Account State Diff for the Proxy contract only
        const proxyScrapingResults = scrapingResults.find(item => proxyAddress.startsWith(item.Address.split("...")[0]));

        if (proxyScrapingResults !== undefined && proxyScrapingResults !== null) {
            const allChangedSlots = proxyScrapingResults.ChangedSlots;

            //Only keep storage slots that start with 0x - might be a mapping slot
            impactedSlots = allChangedSlots.filter(item => item.startsWith('0x'));

            //If the slot is not already included in the extracted storage layout, it should be a mapping
            const stringifiedStorageLayout = JSON.stringify(storageLayoutWithValues);
            impactedSlots.forEach(changedSlot => {
                //Set slot as a key in the value field, and init to null
                if (!stringifiedStorageLayout.includes(changedSlot)) {
                    mappingSVar.value[changedSlot] = null;
                    mappingSVar.numberOfElements++;
                }
            });

            if (Object.keys(mappingSVar.value).length > 0)
                return mappingSVar;
        }
    }
    return null
}


/* ===========================
   Slot Utilities
   =========================== */


/**
 * Computes keccak256(slot)
 * @param {Number} slot - The storage slot in numeric format
 * @returns {string} The keccak256 hash of the slot
 */
function computeSlotKeccak256(slot) {
    const abiCoder = new ethers.AbiCoder();
    return ethers.keccak256(abiCoder.encode(['uint256'], [parseSlot(slot)]));
}

/**
 * Converts a storage slot into a 32-bytes long hex string that can be processed by hardhat
 * @param {string} slot - The storage slot
 * @returns {string} The storage slot as a 32-bytes long hex string
 */
function parseSlot(slot) {
    if (slot.toString().startsWith("0x")) {
        return slot.toString();
    } else {
        const bigIntSlot = BigInt(slot);
        return ethers.toBeHex('0x' + bigIntSlot.toString(16), 32).toString();
    }
}

module.exports = {
    computeBytesArrayElementSlots: computeBytesArrayElementSlots,
    computeDynamicArrayElementSlots: computeDynamicArrayElementSlots,
    computeFixedArrayElementSlots: computeFixedArrayElementSlots,
    computeStructAttributeSlots: computeStructAttributeSlots,
    computeMappingSlots: computeMappingSlots,
    getImpactedMappingSlots: getImpactedMappingSlots,
    parseSlot: parseSlot
};
