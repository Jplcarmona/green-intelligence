"""Publish a 12-week sales average and evaluate it against gradient boosting."""

import json
import sys
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from math import cos, pi, sin
from statistics import fmean

from sklearn.ensemble import HistGradientBoostingRegressor


WEEK = timedelta(days=7)
HORIZON = 4
LOOKBACK = 12
MAX_WEEKS = 104
EVALUATION_CUTS = 3


@dataclass(frozen=True)
class ProductWeek:
    product: str
    week: date
    features: list[float]
    scale: float
    average4: float
    average12: float
    actual: float | None


def build_examples(payload, first, observed, gap):
    sales = defaultdict(dict)
    for row in payload['sales']:
        index = (date.fromisoformat(row['week']) - first) // WEEK
        if index < observed:
            sales[row['productId']][index] = float(row['quantity'])

    examples = defaultdict(list)
    training = []
    for product in payload['products']:
        history = sales[product]
        opening = max(0, min(history, default=observed))
        series = [history.get(index, 0.0) for index in range(observed)]
        for cut in range(opening + LOOKBACK, observed + 1):
            recent = series[cut - LOOKBACK:cut]
            average4 = fmean(recent[-4:])
            average12 = fmean(recent)
            scale = max(1, average12)
            lags = [value / scale for value in reversed(recent[-4:])]
            indicators = [*lags, average4 / scale, fmean(recent[-8:-4]) / scale,
                          sum(value > 0 for value in recent) / LOOKBACK]
            for step in range(HORIZON):
                target = cut + gap + step
                target_date = first + target * WEEK
                phase = 2 * pi * (target_date.isocalendar().week - 1) / 52.18
                features = [*indicators, step + gap + 1, sin(phase), cos(phase)]
                actual = series[target] if target < observed else None
                examples[cut].append(ProductWeek(product, target_date, features, scale, average4, average12, actual))
                if actual is not None:
                    training.append((target, features, actual / scale))
    return examples, training


def fit(training, cut):
    available = [(features, target) for target_week, features, target in training if target_week < cut]
    if len(available) < 120 or not any(target > 0 for _, target in available):
        return None
    features, targets = zip(*available)
    model = HistGradientBoostingRegressor(
        loss='poisson', max_depth=4, max_iter=90, learning_rate=0.06,
        min_samples_leaf=15, l2_regularization=1.0, early_stopping=False, random_state=21,
    )
    return model.fit(features, targets)


def estimates(model, examples):
    if model is None or not examples:
        return []
    values = model.predict([row.features for row in examples])
    return [float(value) * row.scale for row, value in zip(examples, values)]


def mean_errors(samples):
    return {
        'baselineMae': round(fmean(row[0] for row in samples), 6) if samples else None,
        'recommendedMae': round(fmean(row[1] for row in samples), 6) if samples else None,
        'modelMae': round(fmean(row[2] for row in samples), 6) if samples else None,
    }


def forecast(payload):
    cutoff = date.fromisoformat(payload['asOf'])
    next_monday = cutoff + timedelta(days=7 - cutoff.weekday())
    latest = cutoff - timedelta(days=cutoff.weekday())
    if cutoff.weekday() == 6:
        latest += WEEK
    gap = (next_monday - latest) // WEEK
    first_sale = date.fromisoformat(payload['firstSale']) if payload['firstSale'] else latest
    first = max(first_sale + timedelta(days=-first_sale.weekday() % 7), latest - MAX_WEEKS * WEEK)
    observed = max(0, (latest - first) // WEEK)
    examples, training = build_examples(payload, first, observed, gap)

    errors = defaultdict(list)
    evaluated = []
    for cut in range(observed - gap - EVALUATION_CUTS * HORIZON, observed - gap, HORIZON):
        rows = examples[cut]
        predictions = estimates(fit(training, cut), rows)
        if predictions:
            evaluated.append((first + (cut + gap) * WEEK).isoformat())
        for row, estimate in zip(rows, predictions):
            errors[row.product].append((abs(row.actual - row.average4), abs(row.actual - row.average12),
                                        abs(row.actual - estimate)))

    rows = examples[observed]
    predictions = estimates(fit(training, observed), rows) or [None] * len(rows)
    published = [
        {'producto_id': row.product, 'semana_inicio': row.week.isoformat(), 'cantidad': round(row.average12, 6),
         'cantidad_referencia': round(row.average4, 6),
         'cantidad_modelo': round(value, 6) if value is not None else None,
         'metodo': 'trailing-average-12'}
        for row, value in zip(rows, predictions)
    ]
    product_ids = sorted({row['producto_id'] for row in published})
    all_errors = [sample for product_errors in errors.values() for sample in product_errors]
    return {
        'rows': published,
        'evaluation': {
            'observedThrough': (latest - timedelta(days=1)).isoformat(),
            'testStarts': evaluated,
            'insufficientProducts': sorted(set(payload['products']) - set(product_ids)),
            'overall': {'observations': len(all_errors), **mean_errors(all_errors)},
            'products': [
                {'productId': product, 'cuts': len(errors[product]) // HORIZON, **mean_errors(errors[product])}
                for product in product_ids
            ],
        },
    }


if __name__ == '__main__':
    sys.stdout.buffer.write(json.dumps(forecast(json.load(sys.stdin.buffer)), allow_nan=False).encode('utf-8'))
