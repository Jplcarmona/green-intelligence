"""Compare the serving population and observed outcomes without fitting models."""

import json
import sys
from bisect import bisect_left
from collections import Counter, defaultdict
from datetime import date
from math import log1p
from statistics import fmean

from customer_features import inactivity_features, purchase_features


MIN_CASES = 30
REVIEW_SHIFT = 15
STRONG_SHIFT = 25
BRIER_INCREASE = 0.03
DAYS = (30, 60, 90, 180)
PURCHASES = (0, 1, 2, 4, 8)


def active_cycle_features(days, cutoff):
    cycle = inactivity_features(days, cutoff)
    if cycle is None or cycle.days_until == 0:
        return None
    return cycle.features, cycle.last, cycle.observed_days


FEATURES = {
    'purchase-forecast': (purchase_features, (
        ('Días desde la última compra', DAYS),
        ('Días con compra en 30 días', PURCHASES),
        ('Días con compra en 90 días', PURCHASES),
        ('Días con compra en 180 días', PURCHASES),
        ('Intervalo mediano entre compras', DAYS),
        ('Intervalo promedio entre compras', DAYS),
        ('Último intervalo entre compras', DAYS),
        ('Duración del historial de compras', (90, 180, 365, 730)),
    )),
    'churn-forecast': (active_cycle_features, (
        ('Días desde la última compra', DAYS),
        ('Ciclo habitual de compra', tuple(map(log1p, DAYS))),
        ('Ciclos transcurridos', (0.5, 1, 1.5, 2)),
        ('Días hasta el umbral', tuple(map(log1p, DAYS))),
        ('Variación de los intervalos respecto al ciclo', (0, 0.25, 0.5, 1)),
        ('Días con compra en 90 días', PURCHASES),
        ('Intervalos de compra disponibles', (2, 3, 4)),
    )),
}


def population(dataset, feature_vector):
    cutoff = date.fromisoformat(dataset['asOf'])
    history = defaultdict(set)
    for sale in dataset['sales']:
        history[sale['clientId']].add(date.fromisoformat(sale['date']))
    result = []
    for customer in dataset['clients']:
        feature = feature_vector(sorted(history[customer]), cutoff)
        if feature is not None:
            result.append(feature[0])
    return result


def shift_in_points(reference, current, index, boundaries):
    buckets = [Counter(bisect_left(boundaries, row[index]) for row in cohort) for cohort in (reference, current)]
    return 50 * sum(abs(buckets[0][i] / len(reference) - buckets[1][i] / len(current))
                    for i in range(len(boundaries) + 1))


def data_drift(reference, current, features):
    shifts = []
    if min(len(reference), len(current)) >= MIN_CASES:
        shifts = [{'label': label, 'points': round(shift_in_points(reference, current, index, boundaries), 2)}
                  for index, (label, boundaries) in enumerate(features)]
    shifts.sort(key=lambda feature: feature['points'], reverse=True)
    return {'referenceCount': len(reference), 'currentCount': len(current),
            'maximum': shifts[0]['points'] if shifts else None, 'features': shifts}


def observed_performance(name, observations, baseline):
    labels = [int(row['purchased'] if name == 'purchase-forecast' else not row['purchased']) for row in observations]
    positive = sum(labels)
    brier = fmean((row['probability'] - outcome) ** 2 for row, outcome in zip(observations, labels)) if labels else None
    comparable = len(labels) >= MIN_CASES and 0 < positive < len(labels) and baseline is not None
    increase = brier - baseline if comparable else None
    return {'count': len(labels), 'positive': positive, 'comparable': comparable,
            'brier': round(brier, 6) if brier is not None else None,
            'baseline': baseline, 'increase': round(increase, 6) if increase is not None else None}


def monitor(payload):
    current = payload['current']
    models = []
    for model in payload['models']:
        name, trained = model['name'], model['trained']
        if not trained:
            models.append({'name': name, 'recommendation': 'untrained', 'trained': None})
            continue
        vector, features = FEATURES[name]
        drift = data_drift(population(model['reference'], vector), population(current, vector), features)
        performance = observed_performance(name, model['observations'], model['baselineBrier'])
        maximum, increase = drift['maximum'], performance['increase']
        if ((maximum is not None and maximum >= STRONG_SHIFT)
                or (increase is not None and increase >= BRIER_INCREASE)):
            recommendation = 'review-training'
        elif maximum is None:
            recommendation = 'insufficient'
        elif maximum >= REVIEW_SHIFT:
            recommendation = 'watch'
        else:
            recommendation = 'stable'
        models.append({'name': name, 'trained': trained, 'drift': drift,
                       'performance': performance, 'recommendation': recommendation,
                       'evaluation': model.get('evaluation')})
    return {'asOf': current['asOf'], 'source': payload['source'], 'models': models,
            'thresholds': {'minimum': MIN_CASES, 'watch': REVIEW_SHIFT, 'review': STRONG_SHIFT,
                           'brierIncrease': BRIER_INCREASE}}


if __name__ == '__main__':
    sys.stdout.buffer.write(json.dumps(monitor(json.load(sys.stdin.buffer)), ensure_ascii=False,
                                       allow_nan=False).encode('utf-8'))
