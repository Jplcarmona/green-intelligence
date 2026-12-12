"""Build the same customer features for training and prediction."""

from bisect import bisect_left, bisect_right
from dataclasses import dataclass
from datetime import date, timedelta
from math import ceil, log1p
from statistics import fmean, median


def purchase_features(days, cut):
    index = bisect_right(days, cut)
    if index < 3:
        return None
    last = days[index - 1]
    recent = days[max(0, index - 6):index]
    intervals = [(later - earlier).days for earlier, later in zip(recent, recent[1:])]
    counts = [index - bisect_right(days, cut - timedelta(days=window)) for window in (30, 90, 180)]
    features = [(cut - last).days, *counts, median(intervals), fmean(intervals),
                intervals[-1], (last - days[0]).days]
    return features, last, index


def churn_features(days, cut):
    index = bisect_right(days, cut)
    if index < 3:
        return None
    last = days[index - 1]
    recency = (cut - last).days
    if recency > 90:
        return None

    recent = days[max(0, index - 6):index]
    typical_gap = median((b - a).days for a, b in zip(recent, recent[1:]))
    age = cut - days[0]
    counts = [index - bisect_left(days, cut - min(timedelta(days=window), age)) for window in (30, 90)]
    tenure = (last - days[0]).days
    features = (recency, *counts, log1p(typical_gap), log1p(recency / typical_gap), log1p(tenure))
    return features, last, index


@dataclass(frozen=True)
class PurchaseCycle:
    features: tuple
    last: date
    observed_days: int
    target_date: date
    cycle_days: float
    days_until: int


def inactivity_features(days, cut):
    """Compute the pilot threshold from distinct, sorted, observed purchase dates."""
    index = bisect_right(days, cut)
    if index < 3:
        return None

    last = days[index - 1]
    recent = days[max(0, index - 6):index]
    gaps = [(later - earlier).days for earlier, later in zip(recent, recent[1:])]
    cycle = median(gaps)
    threshold = ceil(2 * cycle)
    if threshold > (date.max - last).days:
        return None

    target = last + timedelta(days=threshold)
    elapsed = (cut - last).days
    remaining = max(0, (target - cut).days)
    dispersion = median(abs(gap - cycle) for gap in gaps) / cycle
    age = cut - days[0]
    days_90 = index - bisect_left(days, cut - min(timedelta(days=90), age))
    features = (elapsed, log1p(cycle), elapsed / cycle, log1p(remaining),
                dispersion, days_90, len(gaps))
    return PurchaseCycle(features, last, index, target, cycle, remaining)
