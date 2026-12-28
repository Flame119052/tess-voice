"""Sparse decoder output adapter. The optimizer needs no tensor runtime."""

import math
import random
from array import array
from collections import Counter, defaultdict
from dataclasses import dataclass
from operator import mul


MAX_ROWS = 128
MAX_NORM = 1.5
MAX_GAIN = 24.0
MAX_GATES = 16
MIN_SIMILARITY = 0.80
Weights = dict[int, list[float]]


@dataclass(frozen=True)
class Gate:
    target: int
    rivals: list[int]
    center: list[float]
    threshold: float
    gain: float


@dataclass(frozen=True)
class Adapter:
    rows: Weights
    gates: list[Gate]
    terms: tuple[str, ...] = ()


@dataclass(frozen=True)
class Contrast:
    hidden: array  # L2-normalized frozen decoder state at one labelled position
    target: int
    rival: int
    margin: float  # base target logit minus strongest non-target logit

    def adjusted(self, weights: Weights | Adapter) -> float:
        rows = weights.rows if isinstance(weights, Adapter) else weights
        def residual(token):
            return sum(map(mul, rows[token], self.hidden)) if token in rows else 0.0
        margin = self.margin + residual(self.target) - residual(self.rival)
        if isinstance(weights, Adapter):
            winner = self.target if self.margin > 0 else self.rival
            for gate in weights.gates:
                if winner in gate.rivals and sum(map(mul,gate.center,self.hidden)) >= gate.threshold:
                    if gate.target == self.target:
                        margin += gate.gain
                    elif gate.target == self.rival:
                        margin -= gate.gain
        return margin


def loss(samples: list[Contrast], weights: Weights | Adapter) -> float:
    # Numerically stable binary cross entropy on target vs. fixed base rival.
    margins = (sample.adjusted(weights) for sample in samples)
    return sum(max(0, -m) + math.log1p(math.exp(-abs(m))) for m in margins) / len(samples)


def fit(samples: list[Contrast], special: set[int]) -> Weights:
    """Train only rows involved in base errors, keeping all examples as constraints."""
    counts = Counter(token for s in samples if s.margin <= 0
                     for token in (s.target, s.rival) if token not in special)
    weights = {token: [0.0] * len(samples[0].hidden) for token, _ in counts.most_common(MAX_ROWS)}
    rng = random.Random(42)
    order = samples.copy()
    for epoch in range(6):
        rng.shuffle(order)
        for sample in order:
            margin = sample.adjusted(weights)
            step = 0.5 / (math.sqrt(epoch + 1) * (1 + math.exp(min(margin, 80))))
            for token, rate in ((sample.target, step), (sample.rival, -step)):
                if token in weights:
                    row = [w + rate * x for w, x in zip(weights[token], sample.hidden, strict=True)]
                    norm = math.hypot(*row)
                    weights[token] = [v * MAX_NORM / norm for v in row] if norm > MAX_NORM else row
    return weights


def calibrate(groups: list[list[Contrast]], rows: Weights, special: set[int]) -> list[Gate]:
    """Learn a conditional bias for repeat errors beyond the small linear head.

    Fit only on training utterances. Each must independently support the token,
    and only one example per utterance can contribute to its center. Wrong
    predictions on unrelated states or unseen base winners get no such bias.
    """
    supported = defaultdict(list)
    for group in groups:
        seen = set()
        for sample in group:
            if (sample.margin >= 0 or sample.target in special or sample.rival in special
                    or sample.target not in rows or sample.target in seen):
                continue
            supported[sample.target].append(sample)
            seen.add(sample.target)
    gates: list[Gate] = []
    for token, examples in sorted(supported.items(), key=lambda pair: -len(pair[1])):
        if len(examples) < 3 or len(gates) == MAX_GATES:
            continue
        # A compact centroid replaces individual hidden states. Positives must
        # fit even when their own recording is not contributing to the center.
        total = [sum(column) for column in zip(*(s.hidden for s in examples), strict=True)]
        norm = math.hypot(*total)
        if norm < MIN_SIMILARITY * len(examples):
            continue
        center = [x/norm for x in total]
        def held_similarity(sample):
            others = [x-y for x, y in zip(total, sample.hidden, strict=True)]
            return sum(map(mul, sample.hidden, others)) / max(math.hypot(*others), 1e-8)
        supported_here = [s for s in examples if held_similarity(s) >= MIN_SIMILARITY]
        if len(supported_here) < 3:
            continue
        rivals = sorted({s.rival for s in supported_here})
        threshold = max(MIN_SIMILARITY, min(map(held_similarity,supported_here))-0.015)
        # Exclude every training state with the same base winner but a
        # different reviewed target, including already correct words.
        for group in groups:
            for s in group:
                if s.target != token and (s.target if s.margin > 0 else s.rival) in rivals:
                    threshold = max(threshold, sum(map(mul,center,s.hidden)) + 0.015)
        covered = [s for s in supported_here if sum(map(mul,center,s.hidden)) >= threshold]
        if len(covered) < 3:
            continue
        # The smallest gain covering these measured margins with one logit
        # of slack, capped independently of any validation input or label.
        gap = max(-s.adjusted(rows) for s in covered)
        if gap <= 0 or gap >= MAX_GAIN:
            continue
        gates.append(Gate(token,rivals,center,threshold,min(MAX_GAIN, gap + 1)))
    return gates
