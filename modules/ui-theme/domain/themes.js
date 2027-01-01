/**
 * UI Theme Domain Layer
 *
 * Pure ES module containing theme descriptors, lookup structures, and
 * validation/normalization functions.
 *
 * Architecture invariant:
 *   - ZERO DOM, browser-global, or persistence API references
 *   - ZERO external imports
 *   - Runs identically in modern browsers and Node.js
 */

/**
 * Recursively freezes an object graph to enforce domain immutability.
 *
 * @template T
 * @param {T} value
 * @returns {Readonly<T>}
 */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    deepFreeze(value[keys[i]]);
  }
  return value;
}

/**
 * Default UI theme identifier.
 * @type {'default'}
 */
export const DEFAULT_THEME_ID = 'default';

/**
 * Deeply frozen ordered catalog of all supported industrial UI themes.
 *
 * @typedef {'auto' | 'light' | 'dark'} ThemeBasePolarity
 *
 * @typedef {Readonly<{
 *   id: string,
 *   code: string,
 *   label: string,
 *   shortLabel: string,
 *   vendor: string,
 *   description: string,
 *   basePolarity: ThemeBasePolarity,
 *   swatches: readonly [string, string, string],
 *   cssAttrValue: string
 * }>} UiThemeDescriptor
 *
 * @type {readonly UiThemeDescriptor[]}
 */
export const UI_THEMES = deepFreeze([
  {
    id: 'default',
    code: 'DEFAULT',
    label: 'Existing UI (Default)',
    shortLabel: 'Default',
    vendor: 'MERGE SCADA',
    description: 'Original MERGE AI SCADA workstation interface preserving native polarity and styling.',
    basePolarity: 'auto',
    swatches: ['#0A0C0F', '#22C3E6', '#C81E2B'],
    cssAttrValue: 'default',
  },
  {
    id: 'tia-portal',
    code: 'UI 01',
    label: 'UI 01 · Siemens TIA Portal',
    shortLabel: 'TIA V19',
    vendor: 'Siemens TIA Portal',
    description: 'High-clarity light industrial engineering workbench inspired by Siemens TIA Portal V19.',
    basePolarity: 'light',
    swatches: ['#232B35', '#D8E0E8', '#009999'],
    cssAttrValue: 'tia-portal',
  },
  {
    id: 'wincc-unified',
    code: 'UI 02',
    label: 'UI 02 · WinCC Unified Dark',
    shortLabel: 'WinCC',
    vendor: 'Siemens WinCC',
    description: 'Control-room dark HMI skin modeled after Siemens WinCC Unified with cyan process accents.',
    basePolarity: 'dark',
    swatches: ['#14171C', '#262C35', '#22C3E6'],
    cssAttrValue: 'wincc-unified',
  },
  {
    id: 'ignition-designer',
    code: 'UI 03',
    label: 'UI 03 · Ignition Designer',
    shortLabel: 'Ignition',
    vendor: 'Inductive Automation',
    description: 'Modern dark SCADA designer interface styled after Inductive Automation Ignition with orange highlights.',
    basePolarity: 'dark',
    swatches: ['#1C2025', '#2B3139', '#F97316'],
    cssAttrValue: 'ignition-designer',
  },
  {
    id: 'aveva-intouch',
    code: 'UI 04',
    label: 'UI 04 · AVEVA / Wonderware',
    shortLabel: 'AVEVA',
    vendor: 'AVEVA InTouch',
    description: 'Classic light supervisory operator workspace inspired by AVEVA InTouch and Wonderware.',
    basePolarity: 'light',
    swatches: ['#1E3A5F', '#EDF2F7', '#1D4ED8'],
    cssAttrValue: 'aveva-intouch',
  },
]);

/**
 * Frozen null-prototype dictionary mapping theme ID to its frozen descriptor.
 *
 * @type {Readonly<Record<string, UiThemeDescriptor>>}
 */
export const UI_THEME_MAP = Object.freeze(
  UI_THEMES.reduce((acc, theme) => {
    acc[theme.id] = theme;
    return acc;
  }, Object.create(null))
);

/**
 * Checks whether a value is an exact supported UI theme ID.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isValidThemeId(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(UI_THEME_MAP, id);
}

/**
 * Normalizes an arbitrary theme ID to a valid supported theme ID,
 * falling back to `DEFAULT_THEME_ID` when invalid or unrecognized.
 *
 * @param {unknown} id
 * @returns {string}
 */
export function normalizeThemeId(id) {
  if (typeof id !== 'string') {
    return DEFAULT_THEME_ID;
  }
  const candidate = id.trim().toLowerCase();
  return isValidThemeId(candidate) ? candidate : DEFAULT_THEME_ID;
}

/**
 * Retrieves the frozen theme descriptor for the given ID,
 * falling back to the default theme descriptor if unrecognized.
 *
 * @param {unknown} id
 * @returns {UiThemeDescriptor}
 */
export function getThemeById(id) {
  return UI_THEME_MAP[normalizeThemeId(id)];
}

/**
 * Returns a shallow copy of the ordered list of all supported UI themes.
 *
 * @returns {UiThemeDescriptor[]}
 */
export function listThemes() {
  return [...UI_THEMES];
}
