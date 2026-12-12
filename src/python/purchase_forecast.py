"""Predict whether a customer will buy in the 30 days after a given date."""

import json
import sys
from bisect import bisect_left
from collections import defaultdict
from datetime import date, timedelta
from statistics import fmean

from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import average_precision_score, brier_score_loss

from customer_features import purchase_features as feature_vector
from customer_model import forest_artifact


HORIZON = timedelta(days=30)
MIN_HISTORY = timedelta(days=90)
MAX_HISTORY = timedelta(days=730)
EVALUATION_CUTS = 3
TOP_CUSTOMERS = 20
REFERENCE_PRIOR = 30


def reference_band(features):
    days_since, _, purchase_days_90, *_ = features
    return bisect_left((30, 60, 90, 180), days_since), min(purchase_days_90, 3)


def fit(examples, cutoff):
    history = [(features, outcome) for end, features, outcome in examples if end <= cutoff]
    if len(history) < 100 or len({outcome for _, outcome in history}) < 2:
        return None
    features, outcomes = zip(*history)
    model = RandomForestClassifier(n_estimators=140, max_depth=8, min_samples_leaf=12,
                                   max_features='sqrt', n_jobs=1, random_state=21)
    prevalence = fmean(outcomes)
    counts = defaultdict(list)
    for row, outcome in history:
        counts[reference_band(row)].append(outcome)
    reference = {band: (sum(labels) + REFERENCE_PRIOR * prevalence) / (len(labels) + REFERENCE_PRIOR)
                 for band, labels in counts.items()}
    return model.fit(features, outcomes), prevalence, reference


def comparison_metrics(labels, probabilities, top_hits, top_total):
    return {
        'brier': round(brier_score_loss(labels, probabilities), 6) if labels else None,
        'averagePrecision': round(average_precision_score(labels, probabilities), 6) if any(labels) else None,
        'top20Hits': top_hits,
        'top20Total': top_total,
    }


def forecast(payload):
    cutoff = date.fromisoformat(payload['asOf'])
    known_days = defaultdict(list)
    for entry in payload['sales']:
        day = date.fromisoformat(entry['date'])
        if day <= cutoff:
            known_days[entry['clientId']].append(day)
    known_days = {customer: sorted(set(days)) for customer, days in known_days.items()}
    first = min((days[0] for days in known_days.values()), default=cutoff)
    earliest = max(first + min(MIN_HISTORY, cutoff - first), cutoff - MAX_HISTORY)
    snapshots = {}
    training = []
    for offset in range((cutoff - earliest) // HORIZON, 0, -1):
        cut = cutoff - offset * HORIZON
        end = cut + HORIZON
        events = []
        for customer, days in known_days.items():
            values = feature_vector(days, cut)
            if values is not None:
                features, _, index = values
                bought = index < len(days) and days[index] <= end
                events.append((customer, features, bought))
                training.append((end, features, bought))
        snapshots[cut] = events

    outcomes, evaluated = [], []
    predictions = {'forest': [], 'recencyFrequency': [], 'historicalRate': []}
    top_hits = dict.fromkeys(predictions, 0)
    top_total = 0
    for cut in sorted(snapshots)[-EVALUATION_CUTS:]:
        fitted = fit(training, cut)
        events = snapshots[cut]
        if fitted and events:
            model, prevalence, reference = fitted
            customers, features, labels = zip(*events)
            outcomes.extend(labels)
            scores = {
                'forest': model.predict_proba(features)[:, 1],
                'recencyFrequency': [reference.get(reference_band(row), prevalence) for row in features],
                'historicalRate': [prevalence] * len(labels),
            }
            top_total += min(TOP_CUSTOMERS, len(labels))
            for method, probabilities in scores.items():
                predictions[method].extend(probabilities)
                ranking = sorted(zip(customers, probabilities, labels), key=lambda row: (-row[1], row[0]))
                top_hits[method] += sum(label for _, _, label in ranking[:TOP_CUSTOMERS])
            evaluated.append(cut.isoformat())

    clients = [(customer, feature_vector(known_days.get(customer, []), cutoff)) for customer in payload['clients']]
    eligible = [(customer, values) for customer, values in clients if values is not None]
    fitted = fit(training, cutoff)
    rows = []
    if fitted and eligible and not payload.get('trainOnly'):
        model, _, _ = fitted
        features = [values[0] for _, values in eligible]
        for (customer, (_, last, prior_days)), probability in zip(eligible, model.predict_proba(features)[:, 1]):
            rows.append({'cliente_id': customer, 'probabilidad': round(float(probability), 6),
                         'ultima_compra': last.isoformat(), 'dias_con_compra': prior_days})

    comparison = {method: comparison_metrics(outcomes, probabilities, top_hits[method], top_total)
                  for method, probabilities in predictions.items()}
    result = {
        'rows': rows,
        'evaluation': {
            'through': (cutoff + HORIZON).isoformat(),
            'testCuts': evaluated,
            'testObservations': len(outcomes),
            'brier': comparison['forest']['brier'],
            'baselineBrier': comparison['historicalRate']['brier'],
            'averagePrecision': comparison['forest']['averagePrecision'],
            'comparison': comparison,
            'unscored': len(clients) - len(rows),
        },
    }
    if payload.get('trainOnly'):
        result['artifact'] = forest_artifact(fitted[0]) if fitted else None
    return result


if __name__ == '__main__':
    sys.stdout.buffer.write(json.dumps(forecast(json.load(sys.stdin.buffer)), allow_nan=False).encode('utf-8'))
