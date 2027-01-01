"""Multi-Agent Swarm Package — Specialist SCADA engineering agents and registry."""

from .base_agent import AgentContext, BaseSpecialistAgent, EventEmitter
from .cad_robotics_agent import CadRoboticsAgent
from .device_faceplate_agent import DeviceFaceplateAgent
from .lead_architect import LeadArchitectAgent
from .registry import SwarmRegistry
from .reviewer_fixer import ReviewerFixerAgent
from .svg_artisan import SvgArtisanAgent
from .visual_critic import VisualCriticAgent

__all__ = [
    "AgentContext",
    "BaseSpecialistAgent",
    "CadRoboticsAgent",
    "DeviceFaceplateAgent",
    "EventEmitter",
    "LeadArchitectAgent",
    "ReviewerFixerAgent",
    "SvgArtisanAgent",
    "SwarmRegistry",
    "VisualCriticAgent",
]
