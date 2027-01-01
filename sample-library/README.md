# NGX-3 Sector Sample Library (19 Sectors + 1 Mixed Multi-Site Project)

Generated: `2026-12-06T15:47:02Z` | Total Samples: **20**

## Sample Catalog

| # | Slug | Template / Variant | Multi-Site | Replay Slice | Data Class | Expected Valid/Total | Target Tags |
| :---: | :--- | :--- | :---: | :--- | :--- | :---: | :---: |
| 1 | `01-water-treatment` | `ind-water` | NO | `water-treatment` | **PUBLIC FIELD REPLAY** | 96/96 | 420 |
| 2 | `02-oil-tank-farm` | `ind-oil-gas / ind-oil-tank` | NO | `oil-tank-farm` | **SIMULATED** | 192/192 | 510 |
| 3 | `03-gas-metering-station` | `ind-oil-gas / ind-gas-metering` | NO | `gas-metering-station` | **SIMULATED** | 192/192 | 340 |
| 4 | `04-power-distribution` | `ind-power` | NO | `power-distribution` | **SIMULATED** | 192/192 | 640 |
| 5 | `05-solar-generation` | `ind-solar` | NO | `solar-generation` | **PUBLIC FIELD REPLAY** | 288/288 | 1000 |
| 6 | `06-steel-production` | `ind-steel` | NO | `steel-production` | **PUBLIC FIELD REPLAY** | 192/192 | 720 |
| 7 | `07-agro-irrigation-storage` | `ind-agro` | NO | `agro-irrigation-storage` | **PUBLIC FIELD REPLAY** | 30/30 | 280 |
| 8 | `08-pharma-facilities` | `ind-pharma` | NO | `pharma-facilities` | **SIMULATED** | 192/192 | 580 |
| 9 | `09-garment-factory` | `ind-garment` | NO | `garment-factory` | **PUBLIC FIELD REPLAY** | 150/150 | 460 |
| 10 | `10-textile-processing` | `ind-textile` | NO | `textile-processing` | **SIMULATED** | 192/192 | 540 |
| 11 | `11-data-center` | `ind-datacenter` | NO | `data-center` | **SIMULATED** | 192/192 | 920 |
| 12 | `12-hvac-plant` | `ind-hvac` | NO | `hvac-plant` | **SIMULATED** | 168/168 | 520 |
| 13 | `13-energy-management` | `ind-energy` | NO | `energy-management` | **AGGREGATE DATA** | 199/199 | 480 |
| 14 | `14-cement-plant` | `ind-cement` | NO | `cement-plant` | **PUBLIC FIELD REPLAY** | 192/192 | 860 |
| 15 | `15-shopping-mall` | `com-mall` | NO | `shopping-mall` | **SIMULATED** | 168/168 | 780 |
| 16 | `16-airport-facilities` | `com-airport` | NO | `airport-facilities` | **SIMULATED** | 168/168 | 940 |
| 17 | `17-hotel` | `com-hotel` | NO | `hotel` | **PUBLIC FIELD REPLAY** | 96/96 | 560 |
| 18 | `18-commercial-building` | `com-building` | NO | `commercial-building` | **PUBLIC FIELD REPLAY** | 96/96 | 490 |
| 19 | `19-residential` | `res-complex` | NO | `residential` | **PUBLIC FIELD REPLAY** | 288/288 | 360 |
| 20 | `20-mixed-multisite` | `ind-solar / mixed-solar-power-hvac` | YES (3 sites) | `solar-generation` | **PUBLIC FIELD REPLAY** | 288/288 | 1200 |

## Special Verification Highlights
- **`05-solar-generation`**: Exact sizing enforced (`meters: 50`, `inverters: 20`, `sensors: 10`, `targetTags: 1000`), backed by real DOE/OpenEDI PVDAQ `system_id=4` replay.
- **`20-mixed-multisite`**: 3 sub-sites (`site-dhaka-solar`, `site-gazipur-power`, `site-gulshan-hvac`) reusing `displayName: "Main Incomer Meter 01"` and `model: "Schneider PM5560"` across all 3 sites with strictly unique `id`, `uid`, and `siteId`.
- **Build/Refresh Command:** `node "E:\SCADA Platform\NGX-3\sample-library\build-samples.mjs"`
