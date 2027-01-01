"""Harness Hill Climber — Monotonic verify-review-fix quality optimization loop.

Guarantees:
  1. Never regresses past `best_scorecard` (deep-copies winning candidates).
  2. Records full iteration telemetry in `history` for PreviewBundle inspection.
  3. Stops deterministically on target score, improvement plateau, or max iterations.
"""

from __future__ import annotations

from typing import Any, Sequence

from design_agent.domain.contracts import (
    GeneratedAsset,
    QualityScorecard,
    SceneBlueprint,
)


def _critical_issue_count(scorecard: QualityScorecard) -> int:
    return sum(1 for issue in scorecard.issues if issue.severity == "critical")


def _scorecard_rank_key(scorecard: QualityScorecard) -> tuple[bool, int, float]:
    """Strict safety-first monotonic ranking key.

    Order of precedence:
      1. Passing designs (`passed=True`) always outrank failing designs.
      2. Fewer critical issues always outrank more critical issues.
      3. Higher `total_score` wins ties within the same safety tier.
    """
    return (
        bool(scorecard.passed),
        -_critical_issue_count(scorecard),
        float(scorecard.total_score),
    )


class HillClimber:
    """Monotonic hill-climbing state machine for SCADA design verification & repair."""

    def __init__(
        self,
        *,
        target_score: float = 88.0,
        max_iterations: int = 4,
        min_improvement: float = 1.0,
        max_plateau_steps: int = 1,
    ) -> None:
        if not (0.0 <= target_score <= 100.0):
            raise ValueError("target_score must be in [0.0, 100.0]")
        if max_iterations < 1:
            raise ValueError("max_iterations must be >= 1")
        if min_improvement < 0.0:
            raise ValueError("min_improvement must be >= 0.0")
        if max_plateau_steps < 1:
            raise ValueError("max_plateau_steps must be >= 1")

        self.target_score: float = float(target_score)
        self.max_iterations: int = int(max_iterations)
        self.min_improvement: float = float(min_improvement)
        self.max_plateau_steps: int = int(max_plateau_steps)

        self.best_blueprint: SceneBlueprint | None = None
        self.best_assets: list[GeneratedAsset] = []
        self.best_scorecard: QualityScorecard | None = None
        self.history: list[dict[str, Any]] = []

        self.iterations: int = 0
        self._stagnant_steps: int = 0
        self._last_delta: float = 0.0

    def _is_strictly_better(
        self,
        candidate: QualityScorecard,
        current_best: QualityScorecard,
    ) -> bool:
        """Compare candidate against current best using safety-first ranking.

        A failing candidate or one with more critical issues can NEVER overwrite
        a safer passing candidate even if its numeric `total_score` is higher.
        """
        return _scorecard_rank_key(candidate) > _scorecard_rank_key(current_best)

    def record_candidate(
        self,
        blueprint: SceneBlueprint,
        assets: Sequence[GeneratedAsset],
        scorecard: QualityScorecard,
    ) -> bool:
        """Record a candidate design and retain it ONLY if it improves upon best_scorecard.

        Returns:
            `True` if this candidate became the new best candidate, `False` otherwise.
        """
        self.iterations += 1
        prev_best = self.best_scorecard
        cand_critical = _critical_issue_count(scorecard)

        if prev_best is None:
            accepted = True
            regressed = False
            delta = 0.0
            self._stagnant_steps = 0
        else:
            delta = round(scorecard.total_score - prev_best.total_score, 2)
            accepted = self._is_strictly_better(scorecard, prev_best)
            regressed = _scorecard_rank_key(scorecard) < _scorecard_rank_key(prev_best)

            resolved_critical = cand_critical < _critical_issue_count(prev_best)
            meaningful_gain = accepted and (
                (delta >= self.min_improvement)
                or (scorecard.passed and not prev_best.passed)
                or resolved_critical
            )

            if meaningful_gain:
                self._stagnant_steps = 0
            else:
                self._stagnant_steps += 1

        self._last_delta = delta

        if accepted:
            self.best_blueprint = blueprint.model_copy(deep=True)
            self.best_assets = [asset.model_copy(deep=True) for asset in assets]
            self.best_scorecard = scorecard.model_copy(deep=True)

        assert self.best_scorecard is not None
        self.history.append(
            {
                "iteration": self.iterations,
                "score": round(scorecard.total_score, 2),
                "best_score": round(self.best_scorecard.total_score, 2),
                "delta": round(delta, 2),
                "accepted": accepted,
                "regressed": regressed,
                "passed": scorecard.passed,
                "issue_count": len(scorecard.issues),
                "critical_count": cand_critical,
                "breakdown": dict(scorecard.breakdown),
            }
        )
        return accepted

    def should_continue(self, scorecard: QualityScorecard | None = None) -> tuple[bool, str]:
        """Decide whether another repair/refinement iteration should run.

        Stops cleanly when:
          - Best or current scorecard reaches `target_score` with zero critical issues.
          - `iterations >= max_iterations`.
          - Score plateaus (improvement < `min_improvement` for `max_plateau_steps`) or regresses.
        """
        reference = self.best_scorecard or scorecard
        best_score = self.best_scorecard.total_score if self.best_scorecard is not None else (
            scorecard.total_score if scorecard is not None else 0.0
        )

        # 1. Target quality bar reached (must explicitly pass with zero critical issues)
        if self.best_scorecard is not None:
            best_crit = _critical_issue_count(self.best_scorecard)
            if (
                self.best_scorecard.passed
                and best_crit == 0
                and self.best_scorecard.total_score >= self.target_score
            ):
                return (
                    False,
                    f"target_reached: best score {self.best_scorecard.total_score:.2f} "
                    f">= target {self.target_score:.2f}",
                )

        if scorecard is not None:
            cand_crit = _critical_issue_count(scorecard)
            if scorecard.passed and cand_crit == 0 and scorecard.total_score >= self.target_score:
                return (
                    False,
                    f"target_reached: candidate score {scorecard.total_score:.2f} "
                    f">= target {self.target_score:.2f}",
                )

        # 2. Max iterations cap
        if self.iterations >= self.max_iterations:
            return (
                False,
                f"max_iterations_reached: {self.iterations}/{self.max_iterations} "
                f"(best_score={best_score:.2f})",
            )

        # 3. Plateau or regression stop
        if self.iterations >= 2 and self._stagnant_steps >= self.max_plateau_steps:
            return (
                False,
                f"plateau_detected: gain {self._last_delta:.2f} < min_improvement "
                f"{self.min_improvement:.2f} for {self._stagnant_steps} iteration(s); "
                f"preserving best_score={best_score:.2f}",
            )

        # 4. Continue improving
        issue_count = len(reference.issues) if reference is not None else 0
        return (
            True,
            f"continue: iteration {self.iterations}/{self.max_iterations}, "
            f"best_score={best_score:.2f}, target={self.target_score:.2f}, "
            f"open_issues={issue_count}",
        )

    def best_result(
        self,
    ) -> tuple[SceneBlueprint | None, list[GeneratedAsset], QualityScorecard | None]:
        """Return deep copies of the highest-scoring design candidate."""
        return (
            self.best_blueprint.model_copy(deep=True) if self.best_blueprint is not None else None,
            [a.model_copy(deep=True) for a in self.best_assets],
            self.best_scorecard.model_copy(deep=True) if self.best_scorecard is not None else None,
        )

    def summary(self) -> dict[str, Any]:
        return {
            "target_score": self.target_score,
            "max_iterations": self.max_iterations,
            "min_improvement": self.min_improvement,
            "iterations_completed": self.iterations,
            "best_score": self.best_scorecard.total_score if self.best_scorecard else None,
            "passed": self.best_scorecard.passed if self.best_scorecard else False,
            "history": list(self.history),
        }
