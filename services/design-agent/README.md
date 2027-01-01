# MERGE Design Builder AI — Standalone Agentic Platform

A standalone, multi-agent, clean-architecture Agentic AI platform for **2D/3D SCADA Design, Digital Twins, Industrial Robotics CAD (`.glb`), ISA-101 SVG Symbols, PNG Previews, Device Tag Binding, and Live Faceplate Automation**.

Built on proven open-source agentic foundations (**LangGraph**, **LiteLLM**, **FastAPI**, **MCP**, **A2A**, **Qdrant**, **SQLite**, **Pydantic v2**) behind strict Hexagonal Ports so **models, skills, rules, routes, tools, protocols, memory stores, and channels** can evolve without rebuilding core code.

---

## Architecture Map (Human & AI-Agent Readable)

| Folder | Layer / Responsibility |
| :--- | :--- |
| `config/` | Declarative hot-reloadable YAML configs (`models.yaml`, `routes.yaml`, `policies.yaml`) |
| `rules/` | Explicit Markdown engineering rules (`00-scada-safety.md`, `10-isa101-design.md`, `20-faceplate-standards.md`, `30-output-quality.md`) loaded dynamically like Claude/Antigravity rules |
| `skills/` | Hot-pluggable skill bundles (`skills/<name>/manifest.json` + `SKILL.md`) with progressive disclosure |
| `src/design_agent/domain/` | **PURE Domain Core** — Pydantic contracts, safety policies, deterministic quality scoring (zero HTTP/DB/LLM imports) |
| `src/design_agent/ports/` | **PURE Hexagonal Interfaces** — `ModelRouterPort`, `ToolPort`, `MemoryStorePort`, `ProtocolPort`, `ChannelPort`, `AssetGeneratorPort` |
| `src/design_agent/harness/` | **Harness Engineering** — Token/step/time budgets, loop-break guards, execution trace recorder, monotonic Hill-Climbing controller, IEC 62443 policy gate |
| `src/design_agent/router/` | **Dynamic Routing** — Intent classification, workflow route loader, capability-based LLM model router |
| `src/design_agent/orchestrator/` | **Orchestrator** — Non-blocking multi-chat thread manager (concurrent async tasks like ChatGPT/Claude/Antigravity), plan decomposer, and Preview -> Save Library/Template -> Download staging |
| `src/design_agent/graph/` | **Graph Engineering (LangGraph)** — Typed state, SQLite/Postgres persistent checkpointer, DAG + cyclic Verify/Review/Bug-Fix/Hill-Climb loop + HITL pause/resume |
| `src/design_agent/loop/` | **Loop Engineering** — ReAct/Tool-Calling execution loop + JSON/tool-call repair for local models (Qwen) |
| `src/design_agent/swarm/` | **Multi-Agent Swarm** — Specialist agents (`lead_architect`, `device_faceplate_agent`, `svg_artisan`, `cad_robotics_agent`, `visual_critic`, `reviewer_fixer`) |
| `src/design_agent/skills_loader/` | Progressive-disclosure `SKILL.md` loader & matcher |
| `src/design_agent/rules_engine/` | Priority-ordered `rules/*.md` loader & scope injector |
| `src/design_agent/tools/` | Unified Tool Registry (SCADA Catalog/Comm/Faceplate/Studio/Library/Template + Asset Generators + external MCP tools) |
| `src/design_agent/memory/` | Working, Episodic (SQLite), and Semantic/Vector Memory (Qdrant embedded local -> Cloud Qdrant) |
| `src/design_agent/protocols/` | **Protocol-Agnostic Interop** — MCP (Server+Client), A2A (`/.well-known/agent.json`), OpenAI-Compatible (`/v1/chat/completions`), future protocol slots |
| `src/design_agent/channels/` | **Omni-Channel Gateway** — Normalized Web Studio channel + pluggable Telegram/WhatsApp/Messenger/Webhook hooks |
| `src/design_agent/adapters/` | Infrastructure adapters (`litellm_provider.py`, `merge_scada_client.py`, 2D/3D/PNG/Robotics generators) |
| `src/design_agent/transport/` | FastAPI HTTP + SSE streaming API |

## Quick Start (Standalone)

```bash
cd services/design-agent
.venv\Scripts\activate
python main.py
```

Default endpoint: `http://127.0.0.1:8787` (automatically proxied by MERGE AI SCADA SYSTEM BUILDER at `/api/design-agent/*`).
