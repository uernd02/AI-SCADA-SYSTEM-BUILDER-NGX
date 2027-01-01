// Pure Domain Layer — Design Studio & Operator Runtime Legend Data Model.
// Zero DOM, zero browser/Node globals, zero external dependencies.
// Single source of truth for status colors, dashed/dotted quality borders, and pipe medium lines
// shared identically across 2D Canvas, 3D Viewport, All Zones, Client Preview, and Standalone .exe.

const INDUSTRIAL_MEDIUM_COLORS = Object.freeze({
  fluid: '#06B6D4',
  power: '#F59E0B',
  steam: '#EF4444',
  air: '#38BDF8',
  gas: '#EAB308',
  signal: '#A855F7',
});

const ISA101_MEDIUM_COLORS = Object.freeze({
  fluid: '#64889E',
  power: '#A08956',
  steam: '#A36A6A',
  air: '#7E8A98',
  gas: '#9D935C',
  signal: '#7B85A8',
});

/**
 * Build the immutable legend sections matching the active ISA-101 or Industrial Color profile.
 *
 * @param {{ isaProfile?: string, isLight?: boolean }} [options]
 */
export function getDesignLegendModel({ isaProfile = 'isa101_high_perf', isLight = false } = {}) {
  const isIndustrial = isaProfile === 'industrial_color';
  const med = isIndustrial ? INDUSTRIAL_MEDIUM_COLORS : ISA101_MEDIUM_COLORS;

  return Object.freeze({
    title: 'Status & Line Legend',
    profileLabel: isIndustrial ? 'Industrial' : 'ISA-101',
    sections: Object.freeze([
      Object.freeze({
        id: 'status',
        title: 'Equipment Status',
        items: Object.freeze([
          Object.freeze({ id: 'running', kind: 'dot', color: '#22C55E', label: 'Running / Active' }),
          Object.freeze({ id: 'stopped', kind: 'dot', color: '#64748B', label: 'Stopped / Idle' }),
          Object.freeze({ id: 'alarm', kind: 'dot-pulse', color: '#EF4444', label: 'Alarm / Fault' }),
        ]),
      }),
      Object.freeze({
        id: 'quality',
        title: 'Tag Quality & Border',
        items: Object.freeze([
          Object.freeze({
            id: 'good',
            kind: 'border-solid',
            color: '#22C55E',
            label: 'Good / Live Data',
          }),
          Object.freeze({
            id: 'bad',
            kind: 'border-dashed',
            color: isLight ? '#9333EA' : '#A855F7',
            dash: '5 3',
            label: 'Bad / Offline (Dashed)',
          }),
          Object.freeze({
            id: 'stale',
            kind: 'border-dotted',
            color: isLight ? '#D97706' : '#F59E0B',
            dash: '2 2',
            label: 'Stale / Delay (Dotted)',
          }),
        ]),
      }),
      Object.freeze({
        id: 'lines',
        title: 'Process & Signal Lines',
        items: Object.freeze([
          Object.freeze({ id: 'fluid', kind: 'line', color: med.fluid, label: 'Fluid / Water' }),
          Object.freeze({ id: 'steam', kind: 'line', color: med.steam, label: 'Steam / Heat' }),
          Object.freeze({ id: 'power', kind: 'line', color: med.power, label: 'Electrical Power' }),
          Object.freeze({ id: 'air', kind: 'line', color: med.air, label: 'Air / HVAC' }),
          Object.freeze({ id: 'gas', kind: 'line', color: med.gas, label: 'Gas / Fuel' }),
          Object.freeze({ id: 'signal', kind: 'line-dashed', color: med.signal, dash: '4 3', label: 'Signal / Control' }),
        ]),
      }),
    ]),
  });
}
