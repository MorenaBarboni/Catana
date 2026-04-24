//External modules
const { ethers } = require("ethers");
//Catana modules
const catanaTestEnv = require('../catanaTestEnv');


/**
 * @fileoverview - core/storage/storageDecoder
 * 
 * This module analyzes raw EVM storage data and decodes state variables into human-readable values.
 * Responsibilities:
 *  - Decode primitive and composite Solidity types (address, bool, bytes, string, uint, enum, struct, array, mapping*).
 *  - Compute element/storage slots for arrays, structs, and (placeholder) mappings.
 *  - Fetch and traverse AST data to resolve struct/enum metadata for accurate decoding.
 *
 * Notes:
 *  - Mapping value decoding is not implemented due to missing keys (placeholder kept).
 */

/* ===========================
   Decoding Entrypoints
   =========================== */
/**
 * Add a `decodedValue` property to each variable in a storage layout.
 * @param {Array<Object>} storageLayoutWithValues - Array of state variables (with raw `value`, `type`, etc.).
 * @returns {Array<Object>} The same array with `decodedValue` set for non-mapping-elements entries.
 */
function decodeStorageValues(storageLayoutWithValues = []) {
    storageLayoutWithValues.forEach((sVar) => {
        const decodedValue = decodeVariableValue(
            sVar.value,
            sVar.type,
            sVar.numberOfElements,
            sVar.parentSource,
            null
        );
        if (sVar.type !== 't_custom_mapping_elements') {
            sVar.decodedValue = decodedValue;
        }
    });
    return storageLayoutWithValues;
}

/**
 * Decode a variable value according to its Solidity type identifier.
 * @param {string|Object} value - Raw value (string or slot→value object).
 * @param {string} type - Solidity type identifier (e.g., 't_uint256', 't_struct(Foo)1234_storage').
 * @param {number} numberOfElements - Elements packed in slot (used for bool arrays).
 * @param {string} parentSource - Source file path where the type is defined (e.g., contracts/Gala.sol).
 * @param {number|null} astId - AST node id of the state variable (e.g., 5833).
 * @returns {*} Decoded value (or the original encoded value when decoding is not available).
 */
function decodeVariableValue(value, type, numberOfElements, parentSource, astId) {
    if (type.startsWith('t_address') || type.startsWith('t_contract')) {
        return decodeAddress(value);
    } else if (type.startsWith('t_bool')) {
        return numberOfElements ? decodeBoolArray(value, numberOfElements) : decodeBool(value);
    } else if (type.startsWith('t_bytes')) {
        return typeof value === 'object' ? decodeLongBytes(value) : decodeShortBytes(value);
    } else if (type.startsWith('t_string')) {
        return typeof value === 'object' ? decodeLongString(value) : decodeShortString(value);
    } else if (type.startsWith('t_uint')) {
        return decodeUint(value);
    } else if (type.startsWith('t_enum')) {
        return decodeEnum(value, type, parentSource);
    } else if (type.startsWith('t_struct')) {
        return decodeStruct(value, type, numberOfElements, parentSource, astId);
    } else if (type.startsWith('t_mapping')) {
        return decodeMapping(value, type, numberOfElements, parentSource, astId);
    } else if (type.startsWith('t_array')) {
        return decodeArray(value, type, numberOfElements, parentSource, astId);
    } else if (type.startsWith('t_custom_mapping_elements')) {
        return value; // pass-through, these are handled elsewhere
    }
    return 'Decoded value N.A.';
}



/* ===========================
 Primitive Decoders
=========================== */

/**
 * Decode an unsigned integer (Solidity `t_uint*`) from hex/decimal into a base-10 string.
 *
 * @param {string} value - Unsigned integer value (e.g., "0x2a").
 * @returns {string} Base-10 string representation (e.g., "42").
 *
 * @example
 * decodeUint("0x2a")    // "42"
 */
function decodeUint(value) {
    return BigInt(value).toString();
}

/**
 * Decode a short `bytes` value (fits in a single slot, already hex).
 *
 * This is a pass-through that preserves the raw hex form of short bytes.
 * Long/segmented `bytes` are handled by {@link decodeLongBytes}.
 *
 * @param {string} value - Hex string (0x-prefixed) representing the bytes.
 * @returns {string} The same hex string.
 *
 * @example
 * decodeShortBytes("0xdeadbeef") // "0xdeadbeef"
 */
function decodeShortBytes(value) {
    return value;
}

/**
 * Decode a long (segmented) `bytes` value stored across multiple slots.
 *
 * The input is an object mapping slot identifiers to hex strings.
 * This function normalizes/decodes each segment with {@link decodeShortBytes}
 * and returns the same shape (slot → decoded segment).
 *
 * @param {Object.<string,string>} value - Slot→hex segment map for the `bytes`.
 * @returns {Object.<string,string>} Slot→decoded segment map.
 *
 * @example
 * decodeLongBytes({"0x...a0": "0x1122", "0x...a1": "0x3344" })
 *   => { "0x...a0": "0x1122", "0x...a1": "0x3344" }
 */
function decodeLongBytes(value = {}) {
    const slots = Object.keys(value);

    for (let i = 0; i < slots.length; i++) {
        value[slots[i]] = decodeShortBytes(value[slots[i]])
    }
    return value;
}

/**
 * Decode a short `string` (packed into a single 32-byte slot).
 *
 * Attempts UTF-8 decoding from the given hex value and strips trailing NULLs.
 * If decoding fails, returns the original hex string as a fallback.
 *
 * @param {string} value - Hex string (0x-prefixed) representing the UTF-8 data.
 * @returns {string} Decoded UTF-8 string (or the original hex on failure).
 *
 * @example
 * decodeShortString("0x48656c6c6f") // "Hello"
 */
function decodeShortString(value) {
    let decodedString = value;
    try {
        decodedString = ethers.toUtf8String(hexValue).toString().replace(/\u0000/g, '');
    } catch (error) { }

    return decodedString;
}

/**
 * Decode a long (segmented) `string` stored across multiple slots.
 *
 * The input is an object mapping slot identifiers to hex strings.
 * Each segment is decoded with {@link decodeShortString}; the original
 * object shape (slot → decoded segment) is preserved.
 *
 * @param {Object.<string,string>} value - Slot→hex segment map for the string.
 * @returns {Object.<string,string>} Slot→decoded (UTF-8) segment map.
 *
 * @example
 * decodeLongString({
 *   "0x...a0": "0x48656c6c",
 *   "0x...a1": "0x6f20576f726c64"
 * })
 * // => { "0x...a0": "Hell", "0x...a1": "o World" }
 */
function decodeLongString(value = {}) {
    const slots = Object.keys(value);

    for (let i = 0; i < slots.length; i++) {
        value[slots[i]] = decodeShortString(value[slots[i]])
    }
    return value;
}

/**
 * Decode an `address`/`contract` (Solidity `t_address` / `t_contract`) from a 32-byte slot.
 *
 * Extracts the last 20 bytes and returns a EIP-55 checksummed address.
 * Preserves and normalizes the all-zero address.
 *
 * @param {string} value - 32-byte hex string (0x-prefixed) containing an address.
 * @returns {string} Checksummed 20-byte address (e.g., "0xabc..."), or zero address.
 *
 * @example
 * decodeAddress("0x000...0000000000000000000000000000000000000000000000000000000000002a")
 * // "0x000000000000000000000000000000000000002a"
 */
function decodeAddress(value) {
    const zero32 =
        '0x0000000000000000000000000000000000000000000000000000000000000000';
    if (value === zero32) return '0x0000000000000000000000000000000000000000';

    const clean = (value || '0x').replace(/^0x/, '').padStart(64, '0');
    const last20 = '0x' + clean.slice(-40);
    try {
        return ethers.getAddress(last20);
    } catch {
        // Fallback without checksum if malformed
        return last20;
    }
}

/**
 * Decode a `bool` from hex to a human-readable string ("true"/"false").
 *
 * By convention, the value is considered true if the last hex nibble ends with "1".
 * Works for single-byte fragments ("01") and full 32-byte slots ending in "...01".
 *
 * @param {string} value - Hex string representing the boolean (e.g., "0x...01" or "01").
 * @returns {string} "true" or "false".
 *
 * @example
 * decodeBool("0x...01") // "true"
 * decodeBool("00")      // "false"
 */
function decodeBool(value) {
    if (value.endsWith("1"))
        return "true"
    return "false"
}


/**
 * Decode a packed array of `bool` values stored in a single 32-byte slot.
 *
 * Takes the last `nElements * 2` hex characters (two per bool), decodes each
 * with {@link decodeBool}, and returns them in array order (index 0 first).
 *
 * @param {string} value - Full slot hex string (0x-prefixed or plain hex).
 * @param {number} nElements - Number of packed bools in the slot.
 * @returns {string[]} Array of "true"/"false" strings in logical order.
 *
 * @example
 * decodeBoolArray("0x..0001", 2) // ["false", "true"]
 */
function decodeBoolArray(value, nElements) {
    const dataLength = nElements * 2; // 2 hex chars per bool
    const data = value.slice(value.length - dataLength);
    const decoded = [];
    for (let i = 0; i < dataLength; i += 2) {
        decoded.push(decodeBool(data.substring(i, i + 2)));
    }
    return decoded.reverse();
}

/* ===========================
   Composite Decoders
   =========================== */


/**
 * Decode an enum (Solidity `t_enum(...)`) using AST metadata; falls back to numeric index.
 *
 * Looks up the enum member names from build-info/AST and returns the name
 * at the decoded index. If metadata is missing, returns the numeric index (as a string).
 *
 * @param {string} value - Hex or decimal string representing the enum index (e.g., "0x02").
 * @param {string} type - Type identifier, e.g. "t_enum(ActionChoices)5787".
 * @param {string} parentSource - Source path where the enum is defined (e.g., "contracts/Foo.sol").
 * @returns {string} Enum member name if found, otherwise the numeric index as a string.
 *
 * @example
 * // enum ActionChoices { GoLeft, GoRight, GoStraight, Sit }
 * decodeEnum("0x02", "t_enum(ActionChoices)5787", "contracts/Foo.sol")
 * // => "GoStraight"
 */
function decodeEnum(value, type, parentSource) {
    const enumDefinitionAstId = extractEnumDefinitionAstId(type);
    const enumValues = getEnumValues(parentSource, parseInt(enumDefinitionAstId));
    if (enumValues && enumValues.length > 0) {
        return enumValues[Number(decodeUint(value))];
    }
    return decodeUint(value);
}

/**
 * Decode a struct (Solidity `t_struct(...)..._storage`) using AST-derived attribute types.
 *
 * Storage for structs is flattened in slots; this function:
 *  1) Resolves the struct member types via build-info/AST.
 *  2) Decodes each field using the right decoder for the corresponding member type.
 *
 * @param {Object.<string,string|Object>} value - An object mapping slot keys to raw hex values
 * (e.g., { "slot0": "0x...", "slot1": "0x..." }) in the order they appear in storage.
 * @param {string} type - Type identifier, e.g. "t_struct(Person)5791_storage".
 * @param {number} numberOfElements - Packed elements per slot (used for bool arrays nested inside).
 * @param {string} parentSource - Source path where the struct is defined (e.g., "contracts/Person.sol").
 * @param {number|null} astId - Optional StructDefinition node id (not required here; kept for API symmetry).
 * 
 * @returns {Object.<string,*>|Object} A map of slot→decoded values
 *
 * @example
 * // struct Person { uint256 age; address wallet; }
 * decodeStruct( { "0": "0x2a", "1": "0x0000...000000000000000000000000000000000000c0ffee" }, ...);
 *            => { "0": "42", "1": "0x000000000000000000000000000000000000c0FfEe" }
 */
function decodeStruct(value, type, numberOfElements, parentSource, astId) {
    const structDefinitionAstId = extractStructDefinitionAstId(type);
    const structAttributeTypes = getStructAttributeTypes(parentSource, parseInt(structDefinitionAstId));

    if (Array.isArray(structAttributeTypes) && structAttributeTypes.length > 0) {
        const flattenedTypes = [];
        structAttributeTypes.forEach((attributeType) => {
            const extracted = extractStructNestedAttributeTypes(attributeType, parentSource);
            if (Array.isArray(extracted)) flattenedTypes.push(...extracted);
        });

        const decodedValue = {};
        let i = 0;
        for (const key in value) {
            decodedValue[key] = decodeVariableValue(
                value[key],
                flattenedTypes[i],
                numberOfElements,
                parentSource,
                astId
            );
            i++;
        }
        return decodedValue;
    }
    return value;
}


/**
 * Decode a mapping (Solidity `t_mapping(...)`).
 *
 * **Not supported** without the mapping keys. Storage for mappings is keyed by `keccak256(key, slot)`,
 * and decoding requires the set of keys to iterate over. This function returns the original value
 * as a placeholder until keys are provided upstream.
 *
 * @param {*} value - Raw mapping storage representation.
 * @param {string} type - Mapping type identifier (e.g., "t_mapping(t_uint256,t_address)")
 * @param {number} numberOfElements - the number of elements in the same slot
 * @param {string} parentSource - the mapping variable's parentSource 
 * @param {number} astId - the mapping definition's astId 
 * @returns {*} The original `value` (pass-through).
 */
function decodeMapping(value, type, numberOfElements, parentSource, astId) {
    return value;
}


/**
 * Decode an array (Solidity `t_array(...)`) — supports nested arrays.
 *
 * If the element type itself is an array, this function decodes **array of arrays** by:
 *  - resolving the inner array element type,
 *  - decoding each nested array element recursively via {@link decodeVariableValue}.
 *
 * Otherwise, it decodes each element of the single-level array with the resolved element type.
 *
 * @param {Object<string, any>} value - Object representing array elements (index/slot → raw value).
 * @param {string} type - Array type identifier, e.g. "t_array(t_uint256)3_storage" or "t_array(t_array(t_bool)2_storage)dyn_storage".
 * @param {number} numberOfElements - Packed elements in a slot for certain element types (e.g., bools).
 * @param {string} parentSource - Source path for nested composite types (structs/enums), if any.
 * @param {number} astId - Optional AST id for nested composites.
 * @returns {Object<string, any>|string} Object of decoded elements; or "Decoded value N.A." if element type cannot be determined.
 *
 * @example
 * // Single-level fixed array: uint256[3]
 * decodeArray(
 *   { "0": "0x01", "1": "0x02", "2": "0x03" },
 *   "t_array(t_uint256)3_storage",
 *   0,
 *   "contracts/Foo.sol",
 *   null
 * )
 * // => { "0": "1", "1": "2", "2": "3" }
 */
function decodeArray(value, type, numberOfElements, parentSource, astId) {
    const elementType = getArrayType(type);
    if (!elementType) return 'Decoded value N.A.';

    // Array of arrays
    if (elementType.startsWith('t_array')) {
        const internalArrayType = getArrayType(elementType);
        const decoded = {};
        for (const arrayKey in value) {
            const decodedElement = {};
            const arrayElements = value[arrayKey].value;
            for (const elementKey in arrayElements) {
                decodedElement[elementKey] = decodeVariableValue(
                    arrayElements[elementKey],
                    internalArrayType,
                    value[arrayKey].numberOfElements,
                    parentSource,
                    astId
                );
            }
            decoded[arrayKey] = decodedElement;
        }
        return decoded;
    }

    // Single-level array
    const decoded = {};
    for (const key in value) {
        decoded[key] = decodeVariableValue(
            value[key],
            elementType,
            numberOfElements,
            parentSource,
            astId
        );
    }
    return decoded;
}

/* ===========================
   Utilities (types & slots)
   =========================== */


/**
 * Determine array mutability.
 * @param {string} typeDescription -  the type description (e.g., "t_array(t_uint256)3_storage")
 * @returns {"fixed"|"dynamic"|null} the array mutability (e.g., "fixed")
 */
function getArrayMutability(typeDescription) {
    if (typeDescription.startsWith('t_array') && !typeDescription.endsWith('dyn_storage')) return 'fixed';
    if (typeDescription.startsWith('t_array') && typeDescription.endsWith('dyn_storage')) return 'dynamic';
    return null;
}

/**
 * Extract the element type of an array.
 * @param {string} typeDescription -  the type description (e.g., "t_array(t_uint256)3_storage")
 * @returns {string|null} the array element's type (e.g., "t_uint256")
 */
function getArrayType(typeDescription) {
    const startIndex = typeDescription.indexOf('(');
    const endIndex = typeDescription.lastIndexOf(')');
    if (startIndex !== -1 && endIndex !== -1) {
        return typeDescription.substring(startIndex + 1, endIndex);
    }
    return null;
}

/**
 * Extract the fixed-array length from the type description string.
 * @param {string} typeDescription - the type description  (e.g.: t_array(t_uint256)3_storage)
 * @returns {number|null} - the number found after the closing parenthesis  (e.g.: 3)
 */
function getFixedArrayLength(typeDescription) {
    const match = typeDescription.match(/\)\s*(\d+)/);
    if (match && match.length > 1) {
        return parseInt(match[1]);
    }
    return null;
}

/**
 * Returns the length of a dynamic array from its starting slot value.
 * The value in the starting slot of a dynamic array indicates its number of elements
 * 
 * @param {String} startingSlotvalue - the starting slot value
 * @returns {string} The number of elements in the dynamic array.
 */
function getDynamicArrayLength(startingSlotvalue) {
    return decodeUint(startingSlotvalue);
}

/**
 * Determines the astId of an EnumDefinition
 * @param {String} typeDescription - The struct type description string (e.g.: t_enum(ActionChoices)5787)
 * @returns the astId of the variable's EnumDefinition node (e.g.: 5787)
 */
function extractEnumDefinitionAstId(typeDescription) {
    const match = typeDescription.match(/\d+$/); // Match one or more digits at the end of the string
    const value = match ? match[0] : null; // Extract the matched value
    return value;
}

/**
 * Determines the astId of a StructDefinition from its type description.
 * @param {String} typeDescription - The struct type description (e.g.: t_struct(Person)5791_storage)
 * @returns the astId of the variable's StructDefinition node (e.g.: 5791)
 */
function extractStructDefinitionAstId(typeDescription) {
    const regex = /(?:\w+)\((?:\w+)\)(\d+)_storage|(?:\w+)\$\w+\$(\d+)_storage/;
    const match = regex.exec(typeDescription);
    if (match) {
        return match[1] || match[2];
    } else {
        return null;
    }
}

/**
 * Recursively extracts the attribute types from a struct, including nested structs.
 *
 * @param {string} attributeType - The type of the attribute to be extracted. If it represents a struct 
 * (indicated by "t_struct" at the beginning), the function will recursively extract attribute types from 
 * the nested struct(s).
 *  @param {string} parentSource - the struct's parent source contract where it is defined.
 * @returns {string[]} An array containing all extracted attribute types. If the attribute is a struct, 
 * it will include types of its struct attributes.
 */
function extractStructNestedAttributeTypes(attributeType, parentSource) {
    let extractedAttributeTypes = [];

    if (attributeType.startsWith("t_struct")) {
        const subStructDefinitionAstId = extractStructDefinitionAstId(attributeType);
        const subStructAttributeTypes = getStructAttributeTypes(parentSource, parseInt(subStructDefinitionAstId));

        // Recursively extract types for each attribute in the sub-struct
        subStructAttributeTypes.forEach(subAttributeType => {
            extractedAttributeTypes = extractedAttributeTypes.concat(extractStructNestedAttributeTypes(subAttributeType));
        });

    } else {
        extractedAttributeTypes.push(attributeType);
    }

    return extractedAttributeTypes;
}

/**
 * Determines the type of a struct's attributes from its AST
 * @param {String} structVarSource - The struct variable parent source
 * @param {Number} structVarAstId - The struct variable node id 
 * @returns the list of types for each struct attribute (or null)
 */
function getStructAttributeTypes(structVarSource, structVarAstId) {
    let structAst = null;
    let structNode = null;
    let structAttributeTypes = [];

    //Get AST where the struct variable is defined
    const buildInfoMap = catanaTestEnv.getBuildInfoFiles();

    for (const entry in buildInfoMap) {
        const buildInfoFile = buildInfoMap[entry];
        const sources = catanaTestEnv.getSourcesList(buildInfoFile)

        sources.forEach(source => {
            if (source === structVarSource) {
                structAst = getSourceAST(structVarSource, buildInfoFile);
            }
        });
        //Get StructDefinition node from AST
        if (structAst !== null) {
            structNode = findASTNodeById(structAst, structVarAstId)
            break;
        };
    }

    if (structNode && structNode.nodeType === "StructDefinition" && structNode.members) {
        structNode.members.forEach(member => {
            structAttributeTypes.push(member.typeName.typeDescriptions.typeIdentifier);
        });
    }
    return structAttributeTypes;
}

/**
 * Determines the values of an enum definition from its AST
 * @param {String} enumVarSource - The enum variable parent source
 * @param {Number} enumVarAstId - The enum variable node id 
 * @returns the list of values in the enum (or null)
 */
function getEnumValues(enumVarSource, enumVarAstId) {
    let enumAst = null;
    let enumNode = null;
    let enumValues = [];

    //Get AST where the struct variable is defined
    const buildInfoMap = catanaTestEnv.getBuildInfoFiles();

    for (const buildInfoFile in buildInfoMap) {
        const buildInfoFileData = buildInfoMap[buildInfoFile];
        const sources = extractSourcesFromBuildInfoFile(buildInfoFileData);

        sources.forEach(source => {
            if (source === enumVarSource) {
                enumAst = getSourceAST(enumVarSource, buildInfoFileData);
            }
        });
        //Get StructDefinition node from AST
        if (enumAst !== null) {
            enumNode = findASTNodeById(enumAst, enumVarAstId)
            break;
        };
    }

    if (enumNode && enumNode.nodeType === "EnumDefinition") {
        enumNode.members.forEach(member => {
            enumValues.push(member.name);
        });
    }
    return enumValues;
}


/**
 * Gets a node from an AST by its astID
 * @param {Object} ast the AST to examine
 * @param {Object} nodeId the node ID to search
 * @returns the AST node matching nodeId
 */
function findASTNodeById(ast, nodeId) {

    if (ast.id === nodeId) {
        return ast; // Found the node with the specified ID
    }

    for (const key in ast) {
        if (ast[key] && typeof ast[key] === 'object') {
            const result = findASTNodeById(ast[key], nodeId);
            if (result) {
                return result; // Return the node if found in this branch
            }
        }
    }

    return null; // Node with specified ID not found in this subtree
}

module.exports = {
    decodeStorageValues: decodeStorageValues,
    getArrayMutability: getArrayMutability,
    getArrayType: getArrayType,
    getDynamicArrayLength: getDynamicArrayLength,
    getFixedArrayLength: getFixedArrayLength
};
