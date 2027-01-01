# Runnable Project (.ZIP) + ২-PC Redundancy + 2D/3D Design সেটআপ ম্যানুয়াল

> **রেফারেন্স প্রজেক্ট:** `December Twenty one test` (৬৫টি ডিভাইস · ১,৩১১টি ট্যাগ · ১২টি ফিচার · ৮টি জোন · 2D/3D ডিজাইন)  
> **ব্যবহারকারী:** Mother System অ্যাডমিন ও টিমমেট / ক্লায়েন্ট অপারেটর (শর্ট অ্যারো `->` স্টেপ গাইড)

---

## শুরুর আগে প্রস্তুতি (টিমমেটের PC-1 ও PC-2 তে)

- **Node.js 22.13+ বা 24 LTS ইনস্টল করুন** (PC-1 এবং PC-2 দুটোতেই) -> CMD-তে চেক: `node -v`
- **একই LAN বা Wi-Fi নেটওয়ার্কে** রাখুন (PC-1, PC-2 এবং ঐচ্ছিক PC-3 Witness / Mother PC)
- **প্রতিটি PC-এর IP নোট করুন** -> CMD ওপেন -> `ipconfig` -> IPv4 লিখুন:
  - **PC-1 (Primary):** যেমন `192.168.1.10`
  - **PC-2 (Standby):** যেমন `192.168.1.11`
  - **PC-3 (ঐচ্ছিক Witness / Mother PC):** যেমন `192.168.1.12`
- **Windows Firewall পোর্ট ওপেন করুন (PowerShell Run as Administrator):**
  - **PC-1 ও PC-2 তে:** `New-NetFirewallRule -DisplayName "SCADA-4800" -Direction Inbound -Protocol TCP -LocalPort 4800 -Action Allow`
  - **PC-3 (শুধু Witness PC-তে):** `New-NetFirewallRule -DisplayName "SCADA-Witness-4899" -Direction Inbound -Protocol TCP -LocalPort 4899 -Action Allow`

---

## ধাপ ১: Mother System (মেইন PC) থেকে সেটআপ ও ZIP ডাউনলোড

### ১.১ প্রজেক্ট ওপেন করুন
`START-MERGE-SCADA.cmd ডাবল-ক্লিক` -> `ব্রাউজারে http://127.0.0.1:4720` -> `Admin লগইন` -> `Projects` -> **`December Twenty one test`** ওপেন করুন

### ১.২ 2D + 3D Design Studio ও Zone অন করুন
1. `বাম মেনু` -> `Feature Builder` -> `Design (2D / 3D Studio)`
2. **`Enable Feature`** টিক দিন (`ON`)
3. **`2D + 3D`** কার্ডে ক্লিক করুন (`Both 2D & 3D + Split view enabled`)
4. **`Save Feature Configuration`** ক্লিক করুন
5. *(ঐচ্ছিক — পজিশন ফিক্সড করতে)* `Design Studio` -> কম্পোনেন্ট ক্লিক -> `Inspector` -> **`Lock Position`** টিক -> `Save Scene`

### ১.৩ ২-PC Redundancy সেটআপ করুন (ZIP ডাউনলোডের আগে অবশ্যই করবেন!)
1. `Feature Builder` -> `Redundancy (HA)` -> **`Open N-Node Topology & HA Workbench →`** ক্লিক করুন
2. উপরের ট্যাব **`Cluster Topology & Configuration`** ক্লিক করুন
3. **`Load 2-VM + Witness Lab Preset`** বাটনে ক্লিক করুন *(১ ক্লিকে সব ফিল্ড রেডি হয়ে যাবে!)*
4. এই ৩টি ফিল্ড চেক করুন:
   - `Cluster Status` -> **`High Availability ENABLED`** (টিক থাকবে)
   - `Redundancy Architecture Mode` -> **`Hot Standby (Active / Warm-Synced Standby)`**
   - `Cluster ID` -> `dec21-ha-cluster`
5. **Nodes টেবিলে** আপনার PC-1 ও PC-2 এর IP বসান *(জরুরি: **কম নম্বর = বেশি Priority!**)*:

| Node ID | Display Name | Priority | Plant LAN Base URL | Dedicated Sync URL | Group |
|---|---|---:|---|---|---|
| `node-a` | Primary SCADA | `10` | `http://192.168.1.10:4800` | *(১টি LAN হলে ফাঁকা রাখুন)* | `zone-a` |
| `node-b` | Standby SCADA | `20` | `http://192.168.1.11:4800` | *(১টি LAN হলে ফাঁকা রাখুন)* | `zone-b` |

6. **Heartbeat & Storage Policy** (ডিফল্ট রাখুন):
   - `Heartbeat Interval (ms)` = `1000`
   - `Failover Timeout (ms)` = `4000` *(অবশ্যই Heartbeat-এর ৩ গুণ বা বেশি হতে হবে)*
   - `Failback Policy` = **`Manual Operator Failback (Recommended)`**
   - `PLC Polling Policy` = **`Active Owner Only (Single PLC Connection)`**
   - `Database Topology` = **`Local SQLite WAL + Peer Replication`**
7. **Split-Brain Witness সেট করুন:**
   - **সবচেয়ে ভালো (২টি PC + ৩য় PC বা Mother PC-কে Witness হিসেবে):**
     - `Witness Mode` -> **`HTTP Witness Server (Recommended for 2-Node HA)`**
     - `Witness Server URL` -> `http://192.168.1.12:4899` *(আপনার Witness/Mother PC-এর IP দিন)*
   - **দ্রুত ল্যাব টেস্ট (যদি ৩য় PC না থাকে):**
     - `Witness Mode` -> **`None`** *(PC-1 বন্ধ করলে বা Manual Switchover কাজ করবে; তবে ক্যাবল খুলে Split-Brain টেস্ট করতে Witness লাগবে)*
8. **Secret তৈরি ও `.env` কপি করুন (খুব জরুরি!):**
   - নিচে **`IEC 62443 Security & Per-Node .env Deployment Helper`** সেকশনে যান
   - **`Generate Cluster & Witness Secrets`** বাটনে ক্লিক করুন
   - `node-a`, `node-b`, এবং `WITNESS HOST` — প্রতিটি কার্ডের **`Copy .env`** ক্লিক করে Notepad-এ সেভ করে রাখুন *(নিরাপত্তার জন্য Secret কখনো `project.json`-এ সেভ হয় না!)*
9. নিচে **`Save Configuration`** ক্লিক করুন -> সবুজ মেসেজ `Redundancy configuration saved` দেখাবে।

### ১.৪ সব ফিচার চেক ও Runnable ZIP ডাউনলোড
1. উপরে ডানদিকে **`Feature Matrix`** ক্লিক করুন
2. ১২টি ফিচারই টিক (`ENABLED`) আছে কিনা দেখুন:
   - `Real-Time Overview`, `Tag List`, `Alarms`, `Historian`, `Trends`, `Reports`, `Event Log`, `Scheduler`, `Recipes`, `Ask AI`, `Redundancy (HA)` (`2 Nodes`), `Design (2D / 3D Studio)` (`2D + 3D`)
3. *(ঐচ্ছিক)* `Startup View` -> **`Design Studio`** সিলেক্ট করুন (লগইন করলেই সরাসরি 2D/3D জোন ভিউ খুলবে)
4. **`Save & Build Features`** ক্লিক করুন
5. একদম নিচে:
   - **`Offline Plant Bundle ZIP`** সিলেক্ট করুন *(তাহলে টিমমেটের PC-তে ইন্টারনেট ছাড়াই সব PLC/Modbus/OPC UA/MQTT ড্রাইভার চলবে!)*
   - **`Include Device Catalog`** টিক রাখুন
   - **`Download Runnable Project (.ZIP)`** ক্লিক করে ডাউনলোড করুন

---

## ধাপ ২: টিমমেটের PC-তে সেটআপ (PC-1, PC-2 ও ঐচ্ছিক PC-3)

### ২.১ একই ZIP সব PC-তে Extract করুন
- ডাউনলোড করা **একই `.zip`** ফাইলটি PC-1 ও PC-2 (এবং Witness থাকলে PC-3)-তে কপি করুন
- ছোট ফোল্ডার পাথে Extract করুন: `C:\SCADA\Dec21`

### ২.২ প্রতিটি PC-তে `.env` ফাইল তৈরি করুন
`C:\SCADA\Dec21` ফোল্ডারের ভেতরে **`.env`** নামে ফাইল তৈরি করুন (খেয়াল রাখুন `.env.txt` যেন না হয়!) এবং ধাপ ১.৩ থেকে কপি করা কোড পেস্ট করুন:

**PC-1 (Primary — `192.168.1.10`) -> `C:\SCADA\Dec21\.env`:**
```env
HOST=0.0.0.0
PORT=4800
REDUNDANCY_NODE_ID=node-a
REDUNDANCY_CLUSTER_SECRET=<দুই_PC_তে_হুবহু_একই_CLUSTER_SECRET_দিন>
REDUNDANCY_WITNESS_SECRET=<হুবহু_একই_WITNESS_SECRET_দিন>
```

**PC-2 (Standby — `192.168.1.11`) -> `C:\SCADA\Dec21\.env`:**
```env
HOST=0.0.0.0
PORT=4800
REDUNDANCY_NODE_ID=node-b
REDUNDANCY_CLUSTER_SECRET=<দুই_PC_তে_হুবহু_একই_CLUSTER_SECRET_দিন>
REDUNDANCY_WITNESS_SECRET=<হুবহু_একই_WITNESS_SECRET_দিন>
```

**PC-3 (Witness / Mother PC — `192.168.1.12`, যদি HTTP Witness অন থাকে) -> `C:\SCADA\Dec21\.env`:**
```env
WITNESS_HOST=0.0.0.0
REDUNDANCY_WITNESS_PORT=4899
REDUNDANCY_WITNESS_SECRET=<হুবহু_একই_WITNESS_SECRET_দিন>
WITNESS_ALLOWED_NODES=node-a,node-b
```

> **নিয়ম:** `REDUNDANCY_CLUSTER_SECRET` দুই PC-তেই হুবহু এক হতে হবে। আর `REDUNDANCY_NODE_ID` আলাদা হবে (`node-a` ও `node-b`)।

### ২.৩ চালু করার ক্রম (ডাবল-ক্লিক করুন)
1. **PC-3 (Witness থাকলে আগে):** `C:\SCADA\Dec21` -> **`START_WITNESS.cmd`** ডাবল-ক্লিক
2. **PC-1 (Primary):** `C:\SCADA\Dec21` -> **`START_RUNTIME.cmd`** ডাবল-ক্লিক -> খুলবে `http://127.0.0.1:4800`
3. **PC-2 (Standby):** `C:\SCADA\Dec21` -> **`START_RUNTIME.cmd`** ডাবল-ক্লিক -> খুলবে `http://127.0.0.1:4800`
4. দুটি PC-তেই প্রজেক্ট ইউজার (`admin`) দিয়ে লগইন করুন।

> **যদি মাত্র ১টি PC-তে দ্রুত টেস্ট করেন (Redundancy ছাড়া):** শুধু ZIP Extract -> **`START_RUNTIME.cmd`** ডাবল-ক্লিক (কোনো `.env` লাগবে না)।

---

## ধাপ ৩: Redundancy, 2D/3D Design ও সব ফিচার টেস্ট করুন

### ৩.১ ২-PC Redundancy ও Failover টেস্ট
1. PC-1 ও PC-2 দুটোতেই: `বাম মেনু` -> `Redundancy` -> **`Live Cluster & Diagnostics`**
2. স্বাভাবিক অবস্থা:
   - ব্যানার = **`REDUNDANT HEALTHY`**
   - **PC-1 (`node-a`)** = **`ACTIVE LEADER`** (PLC পোলিং ও ডেটা রাইট করছে)
   - **PC-2 (`node-b`)** = **`STANDBY READY`** (সিঙ্ক করা আছে, ডুপ্লিকেট পোলিং করছে না)
   - `Quorum Votes` = `3 / 2 req` (Witness সহ) বা `2 / 2 req` (Witness ছাড়া)
3. **Auto-Failover টেস্ট:**
   - **PC-1**-এর `START_RUNTIME.cmd` কালো উইন্ডো বন্ধ করুন
   - **৪–৫ সেকেন্ড** অপেক্ষা করুন -> **PC-2** অটোমেটিক **`ACTIVE LEADER`** হয়ে PLC পোলিং, Alarm, Historian ও 2D/3D লাইভ ভ্যালু চালিয়ে নেবে!
4. **PC-1 ফিরে আসা ও Manual Failback:**
   - **PC-1**-এ আবার `START_RUNTIME.cmd` চালু করুন -> `SYNCING` -> `STANDBY READY` হবে
   - আবার PC-1-কে Leader করতে: `Redundancy` -> `Live Cluster` -> `node-a` সিলেক্ট -> **`Switchover`** (বা **`Failback`**) -> কনফার্ম করুন।

### ৩.২ 2D / 3D Design ও Zone চালানো (Non-Engineer কন্ট্রোল)
- **ভিউ বদলানো:** `Design Studio` -> **`2D`** / **`3D`** / **`Split`** ক্লিক করুন
- **Zone দেখা (`Z01`–`Z07A`):** যেকোনো Zone Card-এ ক্লিক করুন -> ওই জোনের ডিভাইস ও লাইভ ট্যাগ দেখাবে -> **`Main View`**-এ ফিরে আসুন
- **Zoom In / Out:** নিচের ফ্লোটিং বারে **`+`** / **`-`** ক্লিক করুন অথবা মাউসের চাকা ঘোরান
- **উপর-নিচে-ডানে-বামে যাওয়া (Pan):** কিবোর্ডের Arrow বাটন **`↑` `↓` `←` `→`** চাপুন (**`Shift` + Arrow** চাপলে দ্রুত সরবে)
- **আগের মেইন ভিউতে ফেরা:** ফ্লোটিং বারের **`Fit`** আইকনে ক্লিক করুন -> সাথে সাথে শুরুর ভিউতে চলে আসবে
- **লাইভ ডিভাইস কন্ট্রোল:** যেকোনো ডিভাইসে (যেমন `P-101`) ক্লিক -> Live Popup খুলবে -> KPI দেখা বা `RUN` / `STOP` / `RESET` / `SETPOINT` চালানো যাবে

### ৩.৩ অন্যান্য ফিচার ও অন-সাইট COM/IP এডিট
- **COM পোর্ট বা PLC IP বদলানো (Re-Export লাগবে না!):** `Communication & Tags` -> ডিভাইস সিলেক্ট -> COM/IP/Slave ID এডিট -> `Save` -> `Ping / Test Read`
- **বাকি ফিচার চেক:** `Real-Time Overview` · `Alarms` · `Trends` · `Historian` · `Reports` · `Recipes` · `Scheduler` · `Tag List` · `Event Log` · `Ask AI`

---

## ধাপ ৪: সাধারণ সমস্যা ও ১-লাইন সমাধান (Troubleshooting)

| সমস্যা / এরর | দ্রুত সমাধান |
|---|---|
| **`Node Identity Error (FENCED)`** | `.env`-এ `REDUNDANCY_NODE_ID` চেক করুন (`node-a` / `node-b` হুবহু মিলতে হবে) |
| **`Cluster Config Hash Mismatch`** | দুই PC-তে ভিন্ন কনফিগ — **হুবহু একই `.zip`** দুই PC-তে Extract করুন |
| **অন্য PC `OFFLINE` দেখাচ্ছে** | অন্য PC-এর IP পিং করুন -> Windows Firewall-এ TCP পোর্ট `4800` (ও `4899`) Allow করুন |
| **PC-1 এর বদলে PC-2 Leader হচ্ছে** | কম নম্বর = বেশি Priority! PC-1 `priority = 10`, PC-2 `priority = 20` দিন |
| **`Unsupported Node.js version`** | `https://nodejs.org/` থেকে **Node.js 22.13+ বা 24 LTS** ইনস্টল করুন |
| **`.env` লোড হচ্ছে না** | ফাইলের নাম `.env` আছে কিনা দেখুন, `.env.txt` থাকলে রিনেম করুন |
