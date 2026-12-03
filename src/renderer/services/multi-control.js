const STORAGE_KEY = 'multiControlState';

function normalizeState(value) {
  return {
    enabled: value?.enabled === true,
    serials: Array.isArray(value?.serials)
      ? [...new Set(value.serials.filter((serial) => typeof serial === 'string' && serial))]
      : [],
  };
}

export function readMultiControlState() {
  try { return normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')); }
  catch { return normalizeState(); }
}

export function saveMultiControlState(state) {
  const normalized = normalizeState(state);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

export function controlTargets(primarySerial) {
  const state = readMultiControlState();
  if (!state.enabled || !state.serials.length || !state.serials.includes(primarySerial)) return [primarySerial];
  return state.serials;
}

export { STORAGE_KEY as MULTI_CONTROL_STORAGE_KEY };
