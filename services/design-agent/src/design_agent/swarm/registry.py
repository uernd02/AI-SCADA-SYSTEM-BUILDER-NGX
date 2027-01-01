"""Swarm Registry — Registers and resolves specialist agents by declarative route name."""

from __future__ import annotations

from typing import Any

from .base_agent import BaseSpecialistAgent
from .cad_robotics_agent import CadRoboticsAgent
from .device_faceplate_agent import DeviceFaceplateAgent
from .lead_architect import LeadArchitectAgent
from .reviewer_fixer import ReviewerFixerAgent
from .svg_artisan import SvgArtisanAgent
from .visual_critic import VisualCriticAgent


class SwarmRegistry:
    """Registry mapping specialist agent IDs (from `config/routes.yaml`) to agent instances."""

    def __init__(self, agents: list[BaseSpecialistAgent] | None = None) -> None:
        self._agents: dict[str, BaseSpecialistAgent] = {}
        for agent in agents or []:
            self.register(agent)

    @classmethod
    def create_default(cls) -> SwarmRegistry:
        return cls(
            agents=[
                LeadArchitectAgent(),
                DeviceFaceplateAgent(),
                SvgArtisanAgent(),
                CadRoboticsAgent(),
                VisualCriticAgent(),
                ReviewerFixerAgent(),
            ]
        )

    def register(self, agent: BaseSpecialistAgent) -> None:
        name = (agent.name or "").strip()
        if not name:
            raise ValueError("Agent name must be non-empty.")
        self._agents[name] = agent

    def get(self, name: str) -> BaseSpecialistAgent | None:
        return self._agents.get(name)

    def list_agents(self) -> list[dict[str, Any]]:
        return [
            {
                "name": agent.name,
                "role_tier": agent.role_tier,
                "description": agent.description,
                "allowed_tools": list(agent.allowed_tools),
            }
            for agent in self._agents.values()
        ]
