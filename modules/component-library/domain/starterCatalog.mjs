// Pure industrial starter catalog definitions (165 equipment variants: 33 families x 5 size envelopes).
// STRICTLY PURE: zero I/O, zero DB, zero DOM, zero simulator logic, zero external dependencies.

import { V2_COMPONENT_SPECS } from './v2Dataset.mjs';
import { makeSymbol } from './v2Symbols.mjs';

export const STARTER_CATALOG_SEED_KEY = 'v2-starter-catalog-165-v1';
export const STARTER_CATALOG_GLB_SEED_KEY = 'starter-catalog-glb-v2';
export const STARTER_CATALOG_VERSION = '2.0.0';

// Legacy V1 starter IDs to retire cleanly when migrating to the 165-asset catalog (never touches custom user components).
export const LEGACY_STARTER_COMPONENT_IDS = Object.freeze([
  'cmp-centrifugal-pump',
  'cmp-storage-tank',
  'cmp-control-valve',
  'cmp-vfd-motor',
  'cmp-switchgear-breaker',
  'cmp-transformer-unit',
  'cmp-solar-inverter',
  'cmp-hvac-chiller',
  'cmp-process-sensor',
  'cmp-meter-panel',
]);

export const STARTER_CATEGORIES = Object.freeze([
  Object.freeze({
    id: 'cat-rotating-equipment',
    slug: 'rotating-equipment',
    name: 'Rotating Equipment',
    description: 'Pumps, compressors, fans, blowers, mills, conveyors, cranes, robots, and variable-frequency drives.',
    sortOrder: 10,
  }),
  Object.freeze({
    id: 'cat-vessels-tanks',
    slug: 'vessels-tanks',
    name: 'Vessels & Tanks',
    description: 'Storage vessels, agitator mixers, process separators, and inline strainers.',
    sortOrder: 20,
  }),
  Object.freeze({
    id: 'cat-valves-actuators',
    slug: 'valves-actuators',
    name: 'Valves & Actuators',
    description: 'Motorized control valves, isolation valves, and pneumatic/electric actuators.',
    sortOrder: 30,
  }),
  Object.freeze({
    id: 'cat-electrical-power',
    slug: 'electrical-power',
    name: 'Electrical & Power',
    description: 'Feeder switchgear, power transformers, generators, busbars, and protection equipment.',
    sortOrder: 40,
  }),
  Object.freeze({
    id: 'cat-renewables-energy',
    slug: 'renewables-energy',
    name: 'Renewables & Energy',
    description: 'Solar PV arrays, PV inverters, battery storage racks, and microgrid equipment.',
    sortOrder: 50,
  }),
  Object.freeze({
    id: 'cat-hvac-thermal',
    slug: 'hvac-thermal',
    name: 'HVAC & Thermal',
    description: 'Water chillers, AHUs, steam boilers, heat exchangers, rotary dryers, and building zones.',
    sortOrder: 60,
  }),
  Object.freeze({
    id: 'cat-instrumentation',
    slug: 'instrumentation',
    name: 'Instrumentation & Sensors',
    description: 'Inline flow meters, pressure transmitters, instrument enclosures, and vision inspection heads.',
    sortOrder: 70,
  }),
]);

export const STARTER_COMPONENTS = Object.freeze(
  V2_COMPONENT_SPECS.map((spec) => {
    const variant = Number(spec?.metadata?.v6?.variant) || 1;
    const svg = makeSymbol(spec.isaRole, spec.id, variant, spec.defaultWidth, spec.defaultHeight);
    return Object.freeze({
      id: spec.id,
      slug: spec.slug,
      name: spec.name,
      categorySlug: spec.categorySlug,
      isaRole: spec.isaRole,
      manufacturer: spec.manufacturer,
      modelNumber: spec.modelNumber,
      description: spec.description,
      keywords: spec.keywords,
      metadata: spec.metadata,
      defaultWidth: spec.defaultWidth,
      defaultHeight: spec.defaultHeight,
      defaultDepth: spec.defaultDepth,
      ports: spec.ports,
      parts: spec.parts,
      tagContracts: spec.tagContracts,
      svg,
    });
  })
);
