# Runnable Project (.ZIP) + 2-PC Redundancy + 2D/3D Design Setup Manual

> **Reference Project:** `December Twenty one test` (65 Devices · 1,311 Tags · 12 Features · 8 Zones · 2D/3D Design)  
> **For:** Mother System Admin & Teammate / Client Operator (Short Arrow-Step Guide)

---

## Before You Start (Target PCs: PC-1 & PC-2)

- **Install Node.js 22.13+ or 24 LTS** on both PC-1 and PC-2 -> verify in CMD: `node -v`
- **Same LAN / Wi-Fi Network** for PC-1, PC-2 (and optional PC-3 Witness / Mother PC)
- **Find each PC's IP** -> open CMD -> type `ipconfig` -> note IPv4:
  - **PC-1 (Primary):** e.g. `192.168.1.10`
  - **PC-2 (Standby):** e.g. `192.168.1.11`
  - **PC-3 (Optional Witness / Mother PC):** e.g. `192.168.1.12`
- **Open Windows Firewall (Run PowerShell as Administrator):**
  - On **PC-1 & PC-2**: `New-NetFirewallRule -DisplayName "SCADA-4800" -Direction Inbound -Protocol TCP -LocalPort 4800 -Action Allow`
  - On **PC-3 (Witness only)**: `New-NetFirewallRule -DisplayName "SCADA-Witness-4899" -Direction Inbound -Protocol TCP -LocalPort 4899 -Action Allow`

---

## Part 1: Setup & Export from Mother System (Main PC)

### 1.1 Open Project
`Double-click START-MERGE-SCADA.cmd` -> `Open http://127.0.0.1:4720` -> `Login (Admin)` -> `Projects` -> `Open "December Twenty one test"`

### 1.2 Enable 2D + 3D Design Studio (with Zones)
1. `Left Menu` -> `Feature Builder` -> `Design (2D / 3D Studio)`
2. Check **`Enable Feature`** (`ON`)
3. Click **`2D + 3D`** (`Both 2D & 3D + Split view enabled`)
4. Click **`Save Feature Configuration`**
5. *(Optional — Fixed Position Check)* `Design Studio` -> select component -> `Inspector` -> check **`Lock Position`** -> `Save Scene`

### 1.3 Configure 2-PC Redundancy (MUST DO BEFORE ZIP EXPORT!)
1. `Feature Builder` -> `Redundancy (HA)` -> click **`Open N-Node Topology & HA Workbench →`**
2. Click tab **`Cluster Topology & Configuration`**
3. Click **`Load 2-VM + Witness Lab Preset`** *(fastest 1-click setup!)*
4. Check / edit these fields:
   - `Cluster Status` -> **`High Availability ENABLED`** (checked)
   - `Redundancy Architecture Mode` -> **`Hot Standby (Active / Warm-Synced Standby)`**
   - `Cluster ID` -> `dec21-ha-cluster`
5. Edit the **Nodes Table** *(IMPORTANT: **Lower Priority Number = Higher Priority!**)*:

| Node ID | Display Name | Priority | Plant LAN Base URL | Dedicated Sync URL | Group |
|---|---|---:|---|---|---|
| `node-a` | Primary SCADA | `10` | `http://192.168.1.10:4800` | *(leave empty if 1 LAN)* | `zone-a` |
| `node-b` | Standby SCADA | `20` | `http://192.168.1.11:4800` | *(leave empty if 1 LAN)* | `zone-b` |

6. Check **Heartbeat & Storage Policy** (keep defaults):
   - `Heartbeat Interval (ms)` = `1000`
   - `Failover Timeout (ms)` = `4000` *(must be >= 3x Heartbeat)*
   - `Failback Policy` = **`Manual Operator Failback (Recommended)`**
   - `PLC Polling Policy` = **`Active Owner Only (Single PLC Connection)`**
   - `Database Topology` = **`Local SQLite WAL + Peer Replication`**
7. Set **Split-Brain Witness (Quorum Arbiter)**:
   - **Recommended (Best — 2 PCs + Mother/PC-3 as Witness):**
     - `Witness Mode` -> **`HTTP Witness Server (Recommended for 2-Node HA)`**
     - `Witness Server URL` -> `http://192.168.1.12:4899` *(use your Witness/Mother PC IP)*
   - **Quick Lab Only (No 3rd PC):**
     - `Witness Mode` -> **`None`** *(clean stop & manual switchover work; cable-unplug split-brain protection needs Witness)*
8. **Generate Secrets & Copy `.env` Snippets (CRITICAL!):**
   - Scroll to **`IEC 62443 Security & Per-Node .env Deployment Helper`**
   - Click **`Generate Cluster & Witness Secrets`**
   - Click **`Copy .env`** on `node-a`, `node-b`, and `WITNESS HOST` -> paste into Notepad (secrets are NEVER saved in `project.json`!)
9. Click **`Save Configuration`** -> confirm green banner `Redundancy configuration saved`.

### 1.4 Verify All Features & Download Runnable ZIP
1. Click **`Feature Matrix`** (top-right button)
2. Verify all 12 modules are checked (`ENABLED`):
   - `Real-Time Overview`, `Tag List`, `Alarms`, `Historian`, `Trends`, `Reports`, `Event Log`, `Scheduler`, `Recipes`, `Ask AI`, `Redundancy (HA)` (`2 Nodes`), `Design (2D / 3D Studio)` (`2D + 3D`)
3. *(Optional)* `Startup View` -> select **`Design Studio`** (opens 2D/3D Zone view immediately on login)
4. Click **`Save & Build Features`**
5. At bottom footer:
   - Select **`Offline Plant Bundle ZIP`** *(bundles `node_modules` — zero internet needed on teammate PC!)*
   - Check **`Include Device Catalog`**
   - Click **`Download Runnable Project (.ZIP)`**

---

## Part 2: Teammate PC Setup (PC-1, PC-2 & Optional PC-3)

### 2.1 Extract the Same ZIP on Every PC
- Copy the **exact same `.zip`** to PC-1 and PC-2 (and PC-3 if Witness)
- Extract to a short path: `C:\SCADA\Dec21`

### 2.2 Create `.env` File on Each PC
Inside `C:\SCADA\Dec21`, create a new file named **`.env`** (NOT `.env.txt`!) and paste the snippet copied in Step 1.3:

**PC-1 (Primary — `192.168.1.10`) -> `C:\SCADA\Dec21\.env`:**
```env
HOST=0.0.0.0
PORT=4800
REDUNDANCY_NODE_ID=node-a
REDUNDANCY_CLUSTER_SECRET=<PASTE_SAME_CLUSTER_SECRET_HERE>
REDUNDANCY_WITNESS_SECRET=<PASTE_SAME_WITNESS_SECRET_HERE>
```

**PC-2 (Standby — `192.168.1.11`) -> `C:\SCADA\Dec21\.env`:**
```env
HOST=0.0.0.0
PORT=4800
REDUNDANCY_NODE_ID=node-b
REDUNDANCY_CLUSTER_SECRET=<PASTE_SAME_CLUSTER_SECRET_HERE>
REDUNDANCY_WITNESS_SECRET=<PASTE_SAME_WITNESS_SECRET_HERE>
```

**PC-3 (Witness / Mother PC — `192.168.1.12`, if HTTP Witness enabled) -> `C:\SCADA\Dec21\.env`:**
```env
WITNESS_HOST=0.0.0.0
REDUNDANCY_WITNESS_PORT=4899
REDUNDANCY_WITNESS_SECRET=<PASTE_SAME_WITNESS_SECRET_HERE>
WITNESS_ALLOWED_NODES=node-a,node-b
```

> **Rule:** `REDUNDANCY_CLUSTER_SECRET` MUST be identical on PC-1 and PC-2. `REDUNDANCY_NODE_ID` MUST be different (`node-a` on PC-1, `node-b` on PC-2).

### 2.3 Start Order (Double-Click Launchers)
1. **PC-3 (Witness, if enabled):** `C:\SCADA\Dec21` -> double-click **`START_WITNESS.cmd`**
2. **PC-1 (Primary):** `C:\SCADA\Dec21` -> double-click **`START_RUNTIME.cmd`** -> opens `http://127.0.0.1:4800`
3. **PC-2 (Standby):** `C:\SCADA\Dec21` -> double-click **`START_RUNTIME.cmd`** -> opens `http://127.0.0.1:4800`
4. Login with your project user (`admin`) on both PCs.

> **Single-PC Quick Test (No Redundancy):** Just extract ZIP -> double-click **`START_RUNTIME.cmd`** (no `.env` needed).

---

## Part 3: Test Redundancy, 2D/3D Design & All Features

### 3.1 Verify 2-PC Redundancy & Failover
1. On both PC-1 & PC-2: `Left Menu` -> `Redundancy` -> **`Live Cluster & Diagnostics`**
2. Normal Healthy State:
   - Banner = **`REDUNDANT HEALTHY`**
   - **PC-1 (`node-a`)** = **`ACTIVE LEADER`** (polls PLCs & writes data)
   - **PC-2 (`node-b`)** = **`STANDBY READY`** (synced, zero duplicate PLC polling)
   - `Quorum Votes` = `3 / 2 req` (with Witness) or `2 / 2 req` (without Witness)
3. **Auto-Failover Test:**
   - Close `START_RUNTIME.cmd` window on **PC-1**
   - Wait **4–5 seconds** -> **PC-2** automatically changes to **`ACTIVE LEADER`** and takes over PLC polling, Alarms, Historian & 2D/3D live values!
4. **Recovery & Manual Failback:**
   - Start `START_RUNTIME.cmd` again on **PC-1** -> joins as `SYNCING` -> `STANDBY READY`
   - To switch leadership back: `Redundancy` -> `Live Cluster` -> select `node-a` -> click **`Switchover`** (or **`Failback`**) -> confirm.

### 3.2 Operate 2D / 3D Design & Zones (Non-Engineer Controls)
- **Switch View:** `Design Studio` -> click **`2D`** / **`3D`** / **`Split`**
- **Zones (`Z01`–`Z07A`):** Click any Zone Card -> opens that zone's devices & live tags -> click **`Main View`** to return
- **Zoom In / Out:** Click **`+`** / **`-`** (bottom floating toolbar) OR scroll Mouse Wheel
- **Move Canvas (Pan):** Press keyboard Arrow keys **`↑` `↓` `←` `→`** (hold **`Shift` + Arrow** for fast pan)
- **Reset to Main View:** Click **`Fit`** icon on floating toolbar -> returns immediately to initial full view
- **Live Device Control:** Click any device (e.g. `P-101`) -> Live Popup opens -> view KPIs or click `RUN` / `STOP` / `RESET` / `SETPOINT`

### 3.3 Quick Check — Other Features & On-Site Comm Edit
- **Change COM Port / PLC IP on Teammate PC (No Re-Export!):** `Communication & Tags` -> select device -> edit COM port / IP / Slave ID -> `Save` -> `Ping / Test Read`
- **Verify Modules:** `Real-Time Overview` · `Alarms` · `Trends` · `Historian` · `Reports` · `Recipes` · `Scheduler` · `Tag List` · `Event Log` · `Ask AI`

---

## Part 4: Quick Troubleshooting

| Problem / Banner | Quick Fix |
|---|---|
| **`Node Identity Error (FENCED)`** | Check `REDUNDANCY_NODE_ID` in `.env` — must match `node-a` / `node-b` exactly |
| **`Cluster Config Hash Mismatch`** | You edited config on one PC; extract the **exact same `.zip`** on both PCs |
| **Peer shows `OFFLINE`** | Ping other PC IP -> open TCP port `4800` (and `4899`) in Windows Firewall |
| **PC-2 became Leader instead of PC-1** | Lower number wins! Set PC-1 `priority = 10`, PC-2 `priority = 20` |
| **`Unsupported Node.js version`** | Install **Node.js 22.13+ or 24 LTS** from `https://nodejs.org/` |
| **`.env` not loading on Windows** | Check file name is `.env`, not `.env.txt` (enable File Name Extensions in Explorer) |
