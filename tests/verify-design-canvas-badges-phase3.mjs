// Automated verification suite for Design Studio Phase 3:
// - Pure behaviorEngine.js badge prioritization (pinToCanvas first, MAX_CANVAS_BADGES = 3)
// - Multi-device badge metadata (pinToCanvas, deviceId)
// - Overflow & hidden tag counts across value_badge + non-badge bindings + logicRules
// - ISA-101 3-valued quality propagation (BAD > STALE > GOOD) on prioritized badges

import assert from 'node:assert/strict';

import {
  MAX_CANVAS_BADGES,
  evaluateNodeState,
  validateLogicRule,
} from '../modules/design-studio/domain/behaviorEngine.js';

function run() {
  const nowMs = 1_750_000_000_000;

  console.log('1. Testing MAX_CANVAS_BADGES export and 20-tag multi-device prioritization (5 pinned, 15 unpinned)...');
  {
    assert.equal(MAX_CANVAS_BADGES, 3, 'MAX_CANVAS_BADGES must equal 3');

    const deviceIds = ['dev-plc-1', 'dev-vfd-2', 'dev-meter-3'];
    const pinnedIndices = new Set([2, 6, 11, 14, 18]); // Scattered across bindings to verify stable bucket ordering
    const bindings = [];
    const liveMap = new Map();

    for (let i = 0; i < 20; i++) {
      const tagKey = `SKID_TAG_${String(i + 1).padStart(2, '0')}`;
      const deviceId = deviceIds[i % deviceIds.length];
      const isPinned = pinnedIndices.has(i);
      bindings.push({
        bindingId: `b-${i + 1}`,
        roleKey: `metric_${i + 1}`,
        tagKey,
        partKey: 'body',
        behaviorType: 'value_badge',
        config: {
          label: `M${i + 1}`,
          unit: i % 2 === 0 ? 'bar' : '°C',
          decimals: 1,
          pinToCanvas: isPinned,
          deviceId,
        },
      });
      liveMap.set(tagKey, {
        tagKey,
        value: 10 + i * 1.5,
        quality: 'GOOD',
        unit: i % 2 === 0 ? 'bar' : '°C',
        timestampMs: nowMs - 500,
      });
    }

    const res = evaluateNodeState({
      node: { nodeId: 'node-skid-1', deviceIds },
      bindings,
      logicRules: [],
      liveMap,
      nowMs,
    });

    assert.equal(res.canvasBadges.length, 3, 'canvasBadges must be capped at 3');
    assert.equal(res.badges.length, 3, 'legacy badges alias must be capped at 3');
    assert.equal(res.allBadges.length, 20, 'allBadges must preserve all 20 badges for Inspector / Faceplate');
    assert.equal(res.overflowBadgeCount, 17, 'overflowBadgeCount must be 20 - 3 = 17');
    assert.equal(res.hiddenTagCount, 17, 'hiddenTagCount must be 17');
    assert.equal(res.totalBoundTagCount, 20, 'totalBoundTagCount must be 20');
    assert.equal(res.qualityState, 'GOOD');

    // Verify all 3 canvasBadges are pinned and keep their exact relative order (indices 2, 6, 11 -> tags 03, 07, 12)
    for (const badge of res.canvasBadges) {
      assert.equal(badge.pinToCanvas, true, `Expected pinned badge on canvas, got ${badge.tagKey}`);
      assert.ok(deviceIds.includes(badge.deviceId), `Expected preserved deviceId, got ${badge.deviceId}`);
    }
    assert.deepEqual(
      res.canvasBadges.map((b) => b.tagKey),
      ['SKID_TAG_03', 'SKID_TAG_07', 'SKID_TAG_12'],
      'Pinned badges must be ordered first while preserving relative order'
    );
    assert.deepEqual(
      res.badges.map((b) => b.tagKey),
      res.canvasBadges.map((b) => b.tagKey),
      'badges must match canvasBadges for backward compatibility'
    );

    // Verify all 5 pinned badges appear first in allBadges, followed by the 15 unpinned badges
    assert.deepEqual(
      res.allBadges.slice(0, 5).map((b) => b.tagKey),
      ['SKID_TAG_03', 'SKID_TAG_07', 'SKID_TAG_12', 'SKID_TAG_15', 'SKID_TAG_19']
    );
    assert.equal(res.allBadges.slice(5).every((b) => b.pinToCanvas === false), true);
    assert.equal(res.allBadges[0].deviceId, 'dev-meter-3');
    assert.equal(res.allBadges[1].deviceId, 'dev-plc-1');
  }
  console.log('   PASS: 20-tag multi-device prioritization verified.');

  console.log('2. Testing 1 pinned value_badge + 10 non-badge bindings (hiddenTagCount > overflowBadgeCount)...');
  {
    const nonBadgeTypes = [
      'color_state',
      'rotate_rpm',
      'liquid_fill',
      'alarm_blink',
      'rotate_angle',
      'translate',
      'scale',
      'flow_animate',
      'visibility_toggle',
      'write_command',
    ];
    const bindings = [
      {
        bindingId: 'b-pin-1',
        roleKey: 'discharge_pressure',
        tagKey: 'PMP_PRESS',
        partKey: 'body',
        behaviorType: 'value_badge',
        config: {
          label: 'Press',
          unit: 'bar',
          decimals: 2,
          pinToCanvas: true,
          deviceId: 'dev-pump-1',
        },
      },
    ];
    const liveMap = new Map([
      ['PMP_PRESS', { value: 4.25, quality: 'GOOD', timestampMs: nowMs - 200 }],
    ]);

    nonBadgeTypes.forEach((behaviorType, idx) => {
      const tagKey = `PMP_AUX_${idx + 1}`;
      bindings.push({
        bindingId: `b-aux-${idx + 1}`,
        roleKey: `aux_${idx + 1}`,
        tagKey,
        partKey: `part_${idx + 1}`,
        behaviorType,
        config: behaviorType === 'liquid_fill' ? { min: 0, max: 100 } : {},
      });
      liveMap.set(tagKey, {
        value: behaviorType === 'alarm_blink' ? false : (idx + 1) * 5,
        quality: 'GOOD',
        timestampMs: nowMs - 200,
      });
    });

    const res = evaluateNodeState({
      node: { nodeId: 'node-pump-1', deviceIds: ['dev-pump-1', 'dev-vfd-1'] },
      bindings,
      logicRules: [],
      liveMap,
      nowMs,
    });

    assert.equal(res.canvasBadges.length, 1);
    assert.equal(res.badges.length, 1);
    assert.equal(res.allBadges.length, 1);
    assert.equal(res.overflowBadgeCount, 0);
    assert.equal(res.totalBoundTagCount, 11);
    assert.equal(res.hiddenTagCount, 10);
    assert.equal(res.canvasBadges[0].pinToCanvas, true);
    assert.equal(res.canvasBadges[0].deviceId, 'dev-pump-1');
    assert.equal(res.canvasBadges[0].formatted, '4.25 bar');
    assert.ok(res.partPatches.part_2?.rotateRpm, 'Non-badge motion patches must remain intact');
    assert.ok(res.partPatches.part_3?.liquidFill, 'Non-badge liquid_fill patches must remain intact');
    assert.equal(res.operatorControls.length, 1, 'write_command operatorControls must remain intact');
  }
  console.log('   PASS: 1 pinned badge + 10 non-badge bindings verified.');

  console.log('3. Testing ISA-101 quality propagation (BAD > STALE > GOOD) on prioritized badges...');
  {
    const bindings = [
      {
        bindingId: 'b-unpinned-good',
        roleKey: 'unpinned_1',
        tagKey: 'TAG_UNPINNED_GOOD',
        behaviorType: 'value_badge',
        config: { label: 'Unpinned', pinToCanvas: false, deviceId: 'dev-1' },
      },
      {
        bindingId: 'b-pin-bad',
        roleKey: 'pinned_bad',
        tagKey: 'TAG_PIN_BAD',
        behaviorType: 'value_badge',
        config: { label: 'Temp', unit: '°C', pinToCanvas: true, deviceId: 'dev-1' },
      },
      {
        bindingId: 'b-pin-stale',
        roleKey: 'pinned_stale',
        tagKey: 'TAG_PIN_STALE',
        behaviorType: 'value_badge',
        config: { label: 'Flow', unit: 'm3/h', pinToCanvas: true, deviceId: 'dev-2' },
      },
      {
        bindingId: 'b-pin-good',
        roleKey: 'pinned_good',
        tagKey: 'TAG_PIN_GOOD',
        behaviorType: 'value_badge',
        config: { label: 'Speed', unit: 'RPM', decimals: 0, pinToCanvas: true, deviceId: 'dev-2' },
      },
    ];

    const liveMap = new Map([
      ['TAG_UNPINNED_GOOD', { value: 99, quality: 'GOOD', timestampMs: nowMs - 100 }],
      ['TAG_PIN_BAD', { value: null, quality: 'BAD', timestampMs: nowMs - 100 }],
      ['TAG_PIN_STALE', { value: 42.3, quality: 'GOOD', timestampMs: nowMs - 60_000 }], // Exceeds 15s default staleness
      ['TAG_PIN_GOOD', { value: 1480, quality: 'GOOD', timestampMs: nowMs - 100 }],
    ]);

    const resBad = evaluateNodeState({
      node: { nodeId: 'node-qual-1', deviceIds: ['dev-1', 'dev-2'] },
      bindings,
      liveMap,
      nowMs,
      staleAfterMs: 15_000,
    });

    assert.equal(resBad.qualityState, 'BAD', 'BAD must dominate STALE and GOOD');
    assert.deepEqual(resBad.qualityDetails.badTags, ['TAG_PIN_BAD']);
    assert.deepEqual(resBad.qualityDetails.staleTags, ['TAG_PIN_STALE']);
    assert.equal(resBad.canvasBadges.length, 3);
    assert.equal(resBad.overflowBadgeCount, 1);
    assert.equal(resBad.hiddenTagCount, 1);
    assert.deepEqual(
      resBad.canvasBadges.map((b) => ({ tagKey: b.tagKey, quality: b.quality, formatted: b.formatted, pin: b.pinToCanvas, dev: b.deviceId })),
      [
        { tagKey: 'TAG_PIN_BAD', quality: 'BAD', formatted: 'BAD', pin: true, dev: 'dev-1' },
        { tagKey: 'TAG_PIN_STALE', quality: 'STALE', formatted: 'STALE', pin: true, dev: 'dev-2' },
        { tagKey: 'TAG_PIN_GOOD', quality: 'GOOD', formatted: '1480 RPM', pin: true, dev: 'dev-2' },
      ]
    );

    // Now heal TAG_PIN_BAD to GOOD -> node qualityState must become STALE
    liveMap.set('TAG_PIN_BAD', { value: 55.2, quality: 'GOOD', timestampMs: nowMs - 100 });
    const resStale = evaluateNodeState({
      node: { nodeId: 'node-qual-1', deviceIds: ['dev-1', 'dev-2'] },
      bindings,
      liveMap,
      nowMs,
      staleAfterMs: 15_000,
    });
    assert.equal(resStale.qualityState, 'STALE', 'STALE must dominate GOOD when no BAD tags exist');
    assert.equal(resStale.canvasBadges[0].quality, 'GOOD');
    assert.equal(resStale.canvasBadges[1].quality, 'STALE');
    assert.equal(resStale.canvasBadges[2].quality, 'GOOD');
  }
  console.log('   PASS: Quality propagation on prioritized badges verified.');

  console.log('4. Testing rule-generated value_badge with pinToCanvas and extractRuleTagKeys accounting...');
  {
    const validated = validateLogicRule({
      ruleId: 'r-pin',
      name: 'Pinned Rule Badge',
      category: 'looks',
      triggerEvent: 'on_tag_change',
      actions: [
        {
          type: 'value_badge',
          badgeId: 'rule-badge-1',
          tagKey: 'RULE_TAG_1',
          label: 'RuleVal',
          unit: 'kW',
          decimals: 1,
          pinToCanvas: true,
          deviceId: 'dev-meter-1',
        },
      ],
    });
    assert.equal(validated.ok, true);
    assert.equal(validated.rule.actions[0].pinToCanvas, true);
    assert.equal(validated.rule.actions[0].deviceId, 'dev-meter-1');

    const bindings = [
      { bindingId: 'b1', tagKey: 'B_TAG_1', behaviorType: 'value_badge', config: { label: 'B1' } },
      { bindingId: 'b2', tagKey: 'B_TAG_2', behaviorType: 'value_badge', config: { label: 'B2' } },
      { bindingId: 'b3', tagKey: 'B_TAG_3', behaviorType: 'value_badge', config: { label: 'B3' } },
    ];
    const liveMap = new Map([
      ['B_TAG_1', { value: 1, quality: 'GOOD', timestampMs: nowMs - 100 }],
      ['B_TAG_2', { value: 2, quality: 'GOOD', timestampMs: nowMs - 100 }],
      ['B_TAG_3', { value: 3, quality: 'GOOD', timestampMs: nowMs - 100 }],
      ['RULE_TAG_1', { value: 45.6, quality: 'GOOD', timestampMs: nowMs - 100 }],
    ]);

    const res = evaluateNodeState({
      node: { nodeId: 'node-rule-1', deviceIds: ['dev-meter-1'] },
      bindings,
      logicRules: [validated.rule],
      liveMap,
      nowMs,
    });

    assert.equal(res.totalBoundTagCount, 4);
    assert.equal(res.allBadges.length, 4);
    assert.equal(res.canvasBadges.length, 3);
    assert.equal(res.canvasBadges[0].tagKey, 'RULE_TAG_1', 'Pinned rule badge must be promoted to index 0');
    assert.equal(res.canvasBadges[0].pinToCanvas, true);
    assert.equal(res.canvasBadges[0].deviceId, 'dev-meter-1');
    assert.equal(res.overflowBadgeCount, 1);
    assert.equal(res.hiddenTagCount, 1);
  }
  console.log('   PASS: Rule-generated pinned badge and rule tag accounting verified.');

  console.log('\nALL PHASE 3 CANVAS BADGE & DOMAIN CHECKS PASSED!');
}

run();
