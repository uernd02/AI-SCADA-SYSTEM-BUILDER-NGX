import assert from 'node:assert/strict';

import {
  MODULE_CATALOG,
  MODULE_BY_ID,
  MODULE_IDS,
  FEATURE_PRESETS,
  DESIGN_VIEW_MODES,
  normalizeDesignViewMode,
  designViewModeToSceneMode,
  resolveDesignViewCapabilities,
  normalizeFeatureConfig,
} from '../modules/_core/moduleContracts.mjs';
import {
  MERGE_TO_PG_MODULE_MAP,
  mapMergeModulesToPgModules,
} from '../modules/_core/pgRuntimeBridge.mjs';
import {
  applyPresetToConfig,
  mergeConfigDiff,
  parseLocalFeaturePrompt,
  filterEligibleTagsForFeature,
} from '../modules/feature-builder/domain.mjs';
import { createFeatureBuilderService } from '../modules/feature-builder/service.mjs';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test('MODULE_CATALOG contains design-studio with defaultOn: false and presets stay unchanged', () => {
  const entry = MODULE_CATALOG.find((m) => m.id === 'design-studio');
  assert.ok(entry, 'design-studio must exist in MODULE_CATALOG');
  assert.equal(entry.name, 'Design (2D / 3D Studio)');
  assert.equal(entry.order, 120);
  assert.equal(entry.defaultOn, false);
  assert.equal(entry.group, 'Engineering');
  assert.equal(MODULE_BY_ID['design-studio'], entry);
  assert.ok(MODULE_IDS.includes('design-studio'));

  assert.equal(FEATURE_PRESETS['full-scada'].modules.length, 8);
  for (const [presetId, preset] of Object.entries(FEATURE_PRESETS)) {
    assert.equal(
      preset.modules.includes('design-studio'),
      false,
      `Preset "${presetId}" must not enable design-studio by default`
    );
  }
});

await test('DESIGN_VIEW_MODES, normalizeDesignViewMode, designViewModeToSceneMode, resolveDesignViewCapabilities', () => {
  assert.deepEqual([...DESIGN_VIEW_MODES], ['2d', '3d', 'both']);

  assert.equal(normalizeDesignViewMode('2d'), '2d');
  assert.equal(normalizeDesignViewMode('  2D  '), '2d');
  assert.equal(normalizeDesignViewMode('3d'), '3d');
  assert.equal(normalizeDesignViewMode(' 3D '), '3d');
  assert.equal(normalizeDesignViewMode('both'), 'both');
  assert.equal(normalizeDesignViewMode('split'), 'both');
  assert.equal(normalizeDesignViewMode('2d+3d'), 'both');
  assert.equal(normalizeDesignViewMode('2d_3d'), 'both');
  assert.equal(normalizeDesignViewMode('SPLIT'), 'both');
  assert.equal(normalizeDesignViewMode('invalid-mode'), 'both');
  assert.equal(normalizeDesignViewMode('invalid-mode', '3d'), '3d');
  assert.equal(normalizeDesignViewMode(null), 'both');
  assert.equal(normalizeDesignViewMode(undefined, '2d'), '2d');

  assert.equal(designViewModeToSceneMode('2d'), '2d');
  assert.equal(designViewModeToSceneMode('3d'), '3d');
  assert.equal(designViewModeToSceneMode('both'), 'split');
  assert.equal(designViewModeToSceneMode('split'), 'split');
  assert.equal(designViewModeToSceneMode('bogus'), 'split');

  assert.deepEqual(resolveDesignViewCapabilities('2d'), {
    viewMode: '2d',
    enable2d: true,
    enable3d: false,
    enableSplit: false,
  });
  assert.deepEqual(resolveDesignViewCapabilities('3d'), {
    viewMode: '3d',
    enable2d: false,
    enable3d: true,
    enableSplit: false,
  });
  assert.deepEqual(resolveDesignViewCapabilities('both'), {
    viewMode: 'both',
    enable2d: true,
    enable3d: true,
    enableSplit: true,
  });
  assert.deepEqual(resolveDesignViewCapabilities('split'), {
    viewMode: 'both',
    enable2d: true,
    enable3d: true,
    enableSplit: true,
  });
  assert.deepEqual(resolveDesignViewCapabilities('not-a-mode'), {
    viewMode: 'both',
    enable2d: true,
    enable3d: true,
    enableSplit: true,
  });
});

await test('normalizeFeatureConfig full-scada keeps exactly 8 enabled modules and design-studio off', () => {
  const cfg = normalizeFeatureConfig({ preset: 'full-scada' });
  const enabledModules = Object.entries(cfg.modules)
    .filter(([, on]) => on === true)
    .map(([id]) => id);

  assert.equal(enabledModules.length, 8);
  assert.equal(cfg.modules['design-studio'], false);
  assert.deepEqual(cfg.designStudio, {
    enabled: false,
    viewMode: 'both',
  });
});

await test('normalizeFeatureConfig handles 2d, 3d, both, split alias, fallback design key, invalid mode, and single source of truth', () => {
  const cfg2d = normalizeFeatureConfig({
    modules: { 'design-studio': true },
    designStudio: { viewMode: '2d' },
  });
  assert.equal(cfg2d.modules['design-studio'], true);
  assert.deepEqual(cfg2d.designStudio, { enabled: true, viewMode: '2d' });
  assert.deepEqual(resolveDesignViewCapabilities(cfg2d.designStudio.viewMode), {
    viewMode: '2d',
    enable2d: true,
    enable3d: false,
    enableSplit: false,
  });

  const cfg3d = normalizeFeatureConfig({
    modules: { 'design-studio': true },
    designStudio: { viewMode: '3D' },
  });
  assert.deepEqual(cfg3d.designStudio, { enabled: true, viewMode: '3d' });

  const cfgSplit = normalizeFeatureConfig({
    modules: { 'design-studio': true },
    design: { viewMode: 'split' },
  });
  assert.deepEqual(cfgSplit.designStudio, { enabled: true, viewMode: 'both' });

  const cfgInvalid = normalizeFeatureConfig({
    modules: { 'design-studio': true },
    designStudio: { viewMode: 'vr-holodeck' },
  });
  assert.deepEqual(cfgInvalid.designStudio, { enabled: true, viewMode: 'both' });

  // Single source of truth: modules['design-studio'] overrides conflicting designStudio.enabled
  const cfgConflictOff = normalizeFeatureConfig({
    modules: { 'design-studio': false },
    designStudio: { enabled: true, viewMode: '3d' },
  });
  assert.equal(cfgConflictOff.modules['design-studio'], false);
  assert.deepEqual(cfgConflictOff.designStudio, { enabled: false, viewMode: '3d' });

  const cfgConflictOn = normalizeFeatureConfig({
    modules: { 'design-studio': true },
    designStudio: { enabled: false, viewMode: '2d' },
  });
  assert.equal(cfgConflictOn.modules['design-studio'], true);
  assert.deepEqual(cfgConflictOn.designStudio, { enabled: true, viewMode: '2d' });
});

await test('applyPresetToConfig and mergeConfigDiff preserve/merge designStudio and enforce single source of truth', () => {
  const initial = normalizeFeatureConfig({
    modules: { 'design-studio': true },
    designStudio: { viewMode: '3d' },
  });

  const afterPreset = applyPresetToConfig(initial, 'full-scada');
  assert.equal(afterPreset.modules['design-studio'], false);
  assert.deepEqual(afterPreset.designStudio, { enabled: false, viewMode: '3d' });

  const enabledAgain = mergeConfigDiff(afterPreset, {
    modules: { 'design-studio': true },
    designStudio: { viewMode: '2d' },
  });
  assert.equal(enabledAgain.modules['design-studio'], true);
  assert.deepEqual(enabledAgain.designStudio, { enabled: true, viewMode: '2d' });

  // Conflict in diff: designStudio.enabled: true must not override modules['design-studio']: false
  const disabledWithConflict = mergeConfigDiff(enabledAgain, {
    modules: { 'design-studio': false },
    designStudio: { enabled: true, viewMode: 'split' },
  });
  assert.equal(disabledWithConflict.modules['design-studio'], false);
  assert.deepEqual(disabledWithConflict.designStudio, { enabled: false, viewMode: 'both' });

  // Legacy diff.design alias + preserving existing viewMode when invalid/omitted
  const preservedMode = mergeConfigDiff(enabledAgain, {
    design: { viewMode: 'invalid' },
  });
  assert.equal(preservedMode.designStudio.enabled, true);
  assert.equal(preservedMode.designStudio.viewMode, '2d');
});

await test('parseLocalFeaturePrompt detects design-studio keywords and filterEligibleTagsForFeature returns []', () => {
  const diffEn = parseLocalFeaturePrompt('Enable Design Studio and 2D/3D Digital Twin HMI', { mappings: [] }, {});
  assert.equal(diffEn.modules['design-studio'], true);

  const diffBn = parseLocalFeaturePrompt('ডিজাইন বন্ধ করুন', { mappings: [] }, { modules: { 'design-studio': true } });
  assert.equal(diffBn.modules['design-studio'], false);

  const sampleMappings = [
    { tag: 'PLC1.Temp', type: 'float32', access: 'read' },
    { tag: 'PLC1.Setpoint', type: 'float32', access: 'read-write', writeEnabled: true },
  ];
  assert.deepEqual(filterEligibleTagsForFeature('design-studio', sampleMappings), []);
});

await test('MERGE_TO_PG_MODULE_MAP maps design-studio to mod_design', () => {
  assert.equal(MERGE_TO_PG_MODULE_MAP['design-studio'], 'mod_design');
  const pgModsEnabled = mapMergeModulesToPgModules({
    modules: { 'real-time-overview': true, 'design-studio': true },
  });
  assert.ok(pgModsEnabled.includes('mod_design'));

  const pgModsDisabled = mapMergeModulesToPgModules({
    modules: { 'real-time-overview': true, 'design-studio': false },
  });
  assert.equal(pgModsDisabled.includes('mod_design'), false);
});

await test('FeatureBuilderService preserves designStudio.viewMode in buildAndSaveFeatures and sanitizes AI diffs', async () => {
  let savedState = {
    config: normalizeFeatureConfig({
      modules: { 'design-studio': true },
      designStudio: { viewMode: '3d' },
    }),
    configRevision: 1,
  };

  const mockStore = {
    getProjectFeatureConfig: () => savedState,
    saveProjectFeatureConfig: (_pid, config) => {
      savedState = { config, configRevision: savedState.configRevision + 1 };
      return savedState;
    },
    listArchivedBuilds: async () => [],
  };

  const aiResponses = [
    {
      json: {
        modules: { 'design-studio': true },
        designStudio: { viewMode: '2d' },
        notes: ['Enable 2D Design Studio'],
      },
    },
    {
      json: {
        modules: { 'design-studio': true },
        designStudio: { viewMode: 'not-valid' },
      },
    },
  ];
  let aiIdx = 0;

  const service = createFeatureBuilderService({
    runtimeDb: null,
    featureProjectStore: mockStore,
    getProjectComm: () => ({ devices: [], mappings: [] }),
    getProjectMeta: (id) => ({ id, name: 'Test Project' }),
    providerManager: {
      getProvider: () => ({
        jsonChat: async () => aiResponses[aiIdx++],
      }),
    },
  });

  // Save without specifying designStudio.viewMode -> preserves existing '3d', honors modules['design-studio']: false
  const saveRes1 = await service.buildAndSaveFeatures({
    projectId: 'proj-1',
    config: {
      preset: 'full-scada',
      modules: { 'design-studio': false },
      designStudio: { enabled: true },
    },
  });
  assert.equal(saveRes1.ok, true);
  assert.deepEqual(savedState.config.designStudio, { enabled: false, viewMode: '3d' });

  // Save explicitly specifying viewMode: '2d' and enabling module
  const saveRes2 = await service.buildAndSaveFeatures({
    projectId: 'proj-1',
    config: {
      modules: { 'design-studio': true },
      designStudio: { viewMode: '2d' },
    },
  });
  assert.equal(saveRes2.ok, true);
  assert.deepEqual(savedState.config.designStudio, { enabled: true, viewMode: '2d' });

  // AI diff sanitization: valid viewMode
  const aiValid = await service.proposeDiff({
    projectId: 'proj-1',
    prompt: 'Switch design studio to 2D only',
    mode: 'ai',
  });
  assert.equal(aiValid.ok, true);
  assert.deepEqual(aiValid.diff.designStudio, { viewMode: '2d' });
  assert.equal(aiValid.previewConfig.designStudio.viewMode, '2d');

  // AI diff sanitization: invalid viewMode dropped with warning, existing '2d' preserved
  const aiInvalid = await service.proposeDiff({
    projectId: 'proj-1',
    prompt: 'Switch design studio to invalid mode',
    mode: 'ai',
  });
  assert.equal(aiInvalid.ok, true);
  assert.equal(aiInvalid.diff.designStudio, undefined);
  assert.ok(aiInvalid.diff.warnings.some((w) => w.includes('designStudio.viewMode')));
  assert.equal(aiInvalid.previewConfig.designStudio.viewMode, '2d');
});

console.log(`\nALL ${passed} PHASE 1 DESIGN FEATURE TESTS PASSED`);
