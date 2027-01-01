"""Harness Engineering Layer — BudgetGuard, TraceRecorder, HillClimber, PolicyGate, AgentHarness."""

from .budget_guard import BudgetExceededError, BudgetGuard, compute_args_hash
from .engine import AgentHarness, TaskHarnessContext
from .hill_climber import HillClimber
from .policy_gate import PolicyGate
from .trace_recorder import TraceRecorder, TraceSpan

__all__ = [
    "AgentHarness",
    "BudgetExceededError",
    "BudgetGuard",
    "HillClimber",
    "PolicyGate",
    "TaskHarnessContext",
    "TraceRecorder",
    "TraceSpan",
    "compute_args_hash",
]
