//External modules
const chalk = require('chalk');
//Catana modules
const config = require('../utils/config');

/**
 * @fileoverview - core/validator
 * 
 * Module to compare execution outcomes and storage layouts between LogicV1 and LogicV2
 * during Catana replay testing. Responsibilities:
 *  - Build a normalized "outcome" object for transaction results.
 *  - Compute storage diffs (adds, deletes, slot changes, value changes).
 *  - Decide pass/fail of a replay test based on outcome (and, later, storage).
 */

/**
 * Build a normalized outcome object by comparing results on LogicV1 vs LogicV2.
 * @param {any} txOutcomeOnLogicV1 - Outcome returned on LogicV1 (receipt/value/etc).
 * @param {any} txOutcomeOnLogicV2 - Outcome returned on LogicV2 (receipt/value/etc).
 * @returns {{valueBefore:string, valueAfter:string, isEqual:boolean}}
 *          Object representing the comparison of V1 vs V2 outcomes.
 */
function computeOutcome(txOutcomeOnLogicV1, txOutcomeOnLogicV2) {
  let outcome = {}
  outcome.valueBefore = (txOutcomeOnLogicV1 ?? '').toString();
  outcome.valueAfter = (txOutcomeOnLogicV2 ?? '').toString();
  outcome.isEqual = txOutcomeOnLogicV1.toString() === txOutcomeOnLogicV2.toString() ? true : false;
  return outcome;
}

/**
 * Analyzes the storage layout after the execution of a transaction on LogicV1 and LogiV2. 
 * @param {Object} storageLayoutV1WithValues storage layout after the transaction execution on LogicV1
 * @param {Object} storageLayoutV2WithValues storage layout after the transaction execution on LogicV2
 * 
 * @returns storageDiff - list of variables whose values changed on LogicV2
 */
function computeStorageChanges(storageLayoutV1WithValues, storageLayoutV2WithValues) {

  //Build storageDiff array: list of variables whose values differ when replaying the same tx on LogicV1 and LogicV2
  let storageDiff = [];

  storageLayoutV1WithValues.forEach(sVar1 => {

    //For each sVar1 in storageLayoutV1, find the corresponding sVar2 in storageLayoutV2 
    let sVar2 = findMatchingVariable(sVar1, storageLayoutV2WithValues);
    const valueChanged = !hasSameValue(sVar1, sVar2);
    const slotChanged = !hasSameSlot(sVar1, sVar2);


    //Variable CHANGE - The variable has at least one different element or a different starting slot: add it to storage diff
    if (sVar2 !== undefined && (valueChanged || slotChanged)) {

      let changeDescription = []

      if (slotChanged) { changeDescription.push("slot-changed"); }
      if (valueChanged) {
        changeDescription.push("value-changed");

        //Retrieve only changed mapping elements
        if (sVar1.type === "t_custom_mapping_elements") {
          let updatedMappingVars = getOnlyChangedMappingElements(sVar1, sVar2);
          sVar1 = updatedMappingVars[0];
          sVar2 = updatedMappingVars[1];
        }
      }

      storageDiff = pushChangedVarToStorageDiff(storageDiff, sVar1, sVar2, changeDescription.join(', '));
    }
    //Variable DELETION - The variable was deleted and no longer exists in V2: add it to storage diff
    else if (sVar2 === undefined) {
      storageDiff = pushDeletedVarToStorageDiff(storageDiff, sVar1);
    }
  });

  //Variable ADDITION - The variable is new in V2 - add it to storage diff
  const notInStorageLayoutV1 = (obj2) => !storageLayoutV1WithValues.some(obj1 => obj1.name === obj2.name);
  const varsNotInStorageLayoutV1 = storageLayoutV2WithValues.filter(notInStorageLayoutV1);
  varsNotInStorageLayoutV1.forEach(obj2 => {
    storageDiff = pushAddedVarToStorageDiff(storageDiff, obj2);
  });

  //Handle scenario where we have multiple vars packed in the same slot
  if (storageDiff.length > 1) {
    storageDiff.forEach(obj => {
      if (!obj.type.startsWith("t_array")) {
        let varsSameSlot = storageDiff.filter(v => parseInt(v.slotAfter) === parseInt(obj.slotAfter));
        if (varsSameSlot.length > 1) {
          let changedVars = getOnlyChangedVarsSameSlot(varsSameSlot, varsSameSlot[0].valueBefore, varsSameSlot[0].valueAfter);
          if (!changedVars.includes(obj)) {
            storageDiff = storageDiff.filter(o => o !== obj);
          }
        }
      }
    });
  }

  return storageDiff;
}

/**
 * Determine whether two state variables have the same storage slot.
 * @param {Object} sVar1 - First state variable.
 * @param {Object} sVar2 - Second state variable.
 * @returns {boolean} True if slots are equal; false otherwise.
 */
function hasSameSlot(sVar1, sVar2) {
  if (sVar1.slot === sVar2.slot)
    return true;
  return false;
}


/**
 * Determine whether two state variables have the same value.
 * Handles both flat values and "object" shapes (e.g., per-slot mapping elements).
 * @param {Object} sVar1 - First state variable.
 * @param {Object} sVar2 - Second state variable.
 * @returns {boolean} True if values are equal; false otherwise.
 */
function hasSameValue(sVar1, sVar2) {
  if (!sVar1 || !sVar2) return false;

  const v1 = sVar1.value;
  const v2 = sVar2.value;

  // Object-shaped (e.g., mapping elements keyed by slot)
  if (v2 && typeof v2 === 'object' && v1 && typeof v1 === 'object') {
    const sVar1Slots = Object.keys(v1);
    const sVar2Slots = Object.keys(v2);

    if (sVar1Slots.length !== sVar2Slots.length) return false;

    for (const slot of sVar1Slots) {
      const a = (v1[slot] ?? '').toString().trim();
      const b = (v2[slot] ?? '').toString().trim();
      if (a !== b) return false;
    }
    return true;
  }

  // Primitive comparison
  return (v2 ?? '').toString() === (v1 ?? '').toString();
}



/**
 * For two `t_custom_mapping_elements` variables with differing values,
 * keep only the entries that actually changed (by slot).
 * @param {Object} sVar1 - Mapping elements before.
 * @param {Object} sVar2 - Mapping elements after.
 * @returns {[Object, Object]|undefined} Array with only changed mapping elements.
 */
function getOnlyChangedMappingElements(sVar1, sVar2) {
  if (sVar1.type === 't_custom_mapping_elements') {
    const sVar1Slots = Object.keys(sVar1.value || {});
    const changedSvar1Value = {};
    const changedSvar2Value = {};

    for (const slot of sVar1Slots) {
      const a = (sVar1.value[slot] ?? '').toString().trim();
      const b = (sVar2.value?.[slot] ?? '').toString().trim();
      if (a !== b) {
        changedSvar1Value[slot] = sVar1.value[slot];
        changedSvar2Value[slot] = sVar2.value?.[slot];
      }
    }
    sVar1.value = changedSvar1Value;
    sVar2.value = changedSvar2Value;
    sVar1.numberOfElements = Object.keys(sVar1.value).length;
    sVar2.numberOfElements = Object.keys(sVar2.value).length;
    return [sVar1, sVar2];
  }
}



/**
 * Given a variable from V1 layout, find the matching variable in V2.
 * Matching is by name and contract; for `t_custom_mapping_elements`, only name is checked.
 * For non-mapping types, parent source is also checked (resolved via utils).
 * @param {Object} sVar1 - A state variable from the deployed (V1) contract.
 * @param {Array<Object>} storageLayoutV2WithValues - Storage layout of the upgraded (V2) contract.
 * @returns {Object|undefined} Matching variable or undefined if deleted.
 * @throws {Error} If multiple matches are found.
 */
function findMatchingVariable(sVar1, storageLayoutV2WithValues = []) {
  const matchingVarV2 = storageLayoutV2WithValues.filter((varV2) =>
    varV2.name === sVar1.name &&
    varV2.contract === sVar1.contract &&
    (sVar1.type === 't_custom_mapping_elements'
      ? true
      : config.resolveUpgradedPathInTestEnv(sVar1.parentSource) === varV2.parentSource)
  );
  
  if (matchingVarV2.length === 0) return undefined; //Variable was deleted in V2
  if (matchingVarV2.length === 1) return matchingVarV2[0]; //Variable was found in V2
  if (matchingVarV2.length > 1) throw new Error('There should be only one matching state variable.');
}

/**
 * Push a diff where a variable changed after the upgrade.
 * @param {Array<Object>} storageDiff - Current list of diffs.
 * @param {Object} obj1 - State variable data before the upgrade.
 * @param {Object} obj2 - State variable data after the upgrade.
 * @param {String} changeDescription - Human-friendly description of the change.
 * @returns {Array<Object>} Updated storageDiff.
 */
function pushChangedVarToStorageDiff(storageDiff, obj1, obj2, changeDescription) {
  const { value, slot, decodedValue, ...obj1WithoutValueAndSlot } = obj1;

  storageDiff.push({
    ...obj1WithoutValueAndSlot,
    change: changeDescription,
    slotBefore: obj1.slot,
    slotAfter: obj2.slot,
    valueBefore: obj1.value,
    valueAfter: obj2.value,
    decodedValueBefore: obj1.decodedValue,
    decodedValueAfter: obj2.decodedValue
  });

  if (obj1.type === 't_custom_mapping_elements') { // FIX: was '=' (assignment)
    console.log(chalk.red(`    Warning: ${changeDescription} for ${obj1.name} : @initial_slot:`));
    for (const key in obj1.value) {
      console.log('        ', chalk.red(key));
    }
  } else {
    console.log(chalk.red(`    Warning: ${changeDescription} for ${obj1.name} : @initial_slot: ${obj1.slot}`));
  }

  return storageDiff;
}

/**
 * Push a diff where a variable was deleted after the upgrade.
 * @param {Array<Object>} storageDiff - Current list of diffs.
 * @param {Object} obj1 - State variable data before the upgrade.
 * @returns {Array<Object>} Updated storageDiff.
 */
function pushDeletedVarToStorageDiff(storageDiff, obj1) {
  const { value, slot, decodedValue, ...obj1WithoutValueAndSlot } = obj1;
  storageDiff.push({
    ...obj1WithoutValueAndSlot,
    change: "variable-deleted",
    slotBefore: obj1.slot,
    slotAfter: "deleted",
    valueBefore: obj1.value,
    valueAfter: "deleted",
    decodedValueBefore: obj1.decodedValue,
    decodedValueAfter: "deleted"
  });
  console.log(chalk.red("    Warning: variable-deleted for " + obj1.name + " : @initial_slot: " + obj1.slot));
  return storageDiff;
}


/**
 * Push a diff where a variable was added after the upgrade.
 * @param {Array<Object>} storageDiff - Current list of diffs.
 * @param {Object} obj2 - State variable data after the upgrade.
 * @returns {Array<Object>} Updated storageDiff.
 */
function pushAddedVarToStorageDiff(storageDiff, obj2) {
  const { value, slot, decodedValue, ...obj2WithoutValueAndSlot } = obj2;
  storageDiff.push({
    ...obj2WithoutValueAndSlot,
    change: 'variable-added',
    slotBefore: 'none',
    slotAfter: obj2.slot,
    valueBefore: 'none',
    valueAfter: obj2.value,
    decodedValueBefore: 'none',
    decodedValueAfter: obj2.decodedValue
  });
  console.log(chalk.red(`    Warning: variable-added for ${obj2.name} : @initial_slot: ${obj2.slot}`));
  return storageDiff;
}

/**
 * When multiple variables are packed into the same slot, return only the ones whose
 * sub-slices changed between valueBefore and valueAfter.
 * @param {Array<Object>} varsSameSlot - Variables stored in the same slot.
 * @param {string} valueBefore - Full slot value before the upgrade (hex string).
 * @param {string} valueAfter - Full slot value after the upgrade (hex string).
 * @returns {Array<Object>} The subset of variables that changed.
 */
function getOnlyChangedVarsSameSlot(varsSameSlot, valueBefore, valueAfter) {
  const changedVars = [];

  varsSameSlot.forEach((sVar) => {
    const end = valueBefore.length - (sVar.offset * 2);
    const start = end - (sVar.numberOfBytes * 2);
    const sVarValueBefore = valueBefore.slice(start, end);
    const sVarValueAfter = valueAfter.slice(start, end);

    if (sVarValueBefore.toString() !== sVarValueAfter.toString()) {
      changedVars.push(sVar);
    }
  });
  return changedVars;
}


/**
 * Determine whether a replay testing run passed or failed. Currently based on output equality.
 * @param {Object} outcome - Outcome object from computeOutcome().
 * @returns {boolean} True if the replay session passed; false otherwise.
 */
function getReplayTestingResult(outcome) {
  if (outcome.isEqual) {
    return true;
  }
  return false;
}

module.exports = {
  computeOutcome: computeOutcome,
  computeStorageChanges: computeStorageChanges,
  getReplayTestingResult: getReplayTestingResult
};